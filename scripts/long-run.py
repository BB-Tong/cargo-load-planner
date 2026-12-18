#!/usr/bin/env python3
"""
Long-running cross-tool orchestrator for solo SaaS vibe coding workflows.

Reads docs/changes/<epic>/state.json, runs scripts/preflight.sh before every turn,
invokes fresh-context Claude Code / Codex sessions per slice or review round,
verifies deterministic gateCommand results, auto-commits passing slices,
and halts with BLOCKED.md + macOS notification on ambiguity or repeated failures.
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import shlex
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any


SENSITIVE_PATH_PATTERNS = (".env", "release/")

CLAUDE_ALLOWED_TOOLS = (
    "Read",
    "Edit",
    "Write",
    "MultiEdit",
    "Glob",
    "Grep",
    "LS",
    "Bash",
)

FATAL_CLI_PATTERNS = (
    "Auto mode can't check actions",
    "Use another permission mode",
    "Invalid API key",
    "authentication_error",
    "Exceeded USD budget",
    "error_max_budget_usd",
)

DEGENERATION_SENTENCE_TOKEN = "begin\u2581of\u2581sentence"
DEGENERATION_DSML_MARKERS = ("<\uff5cDSML\uff5c", "\u2039\uff5cDSML\uff5c")


def sanitize_control_tokens(text: str) -> str:
    cleaned = text.replace(DEGENERATION_SENTENCE_TOKEN, "[BOS_TOKEN]")
    for marker in DEGENERATION_DSML_MARKERS:
        cleaned = cleaned.replace(marker, "[DSML_TAG]")
    return cleaned


def count_degeneration_hits(raw_line: str, stream_json: bool) -> int:
    if stream_json:
        stripped = raw_line.strip()
        if not stripped:
            return 0
        try:
            ev = json.loads(stripped)
        except json.JSONDecodeError:
            return 0
        if not isinstance(ev, dict):
            return 0
        # Only inspect model-generated output; NEVER scan tool_result ("user") or "system" frames.
        if ev.get("type") not in ("assistant", "stream_event", "result"):
            return 0
    hits = raw_line.count(DEGENERATION_SENTENCE_TOKEN)
    if any(marker in raw_line for marker in DEGENERATION_DSML_MARKERS):
        hits += 5
    return hits


def has_non_meta_changes(repo_root: Path, change_rel_dir: str) -> bool:
    res = run_cmd(["git", "status", "--porcelain", "-uall"], repo_root)
    if res.returncode != 0:
        return False
    meta_prefix = f"{change_rel_dir.rstrip('/')}/"
    for raw_line in res.stdout.splitlines():
        if not raw_line.strip():
            continue
        path_part = raw_line[3:].strip()
        if " -> " in path_part:
            path_part = path_part.split(" -> ", 1)[1].strip()
        path_part = path_part.strip('"')
        if path_part and not path_part.startswith(meta_prefix):
            return True
    return False


def detect_fatal_cli_error(output: str) -> str | None:
    for pattern in FATAL_CLI_PATTERNS:
        if pattern in output:
            return pattern
    return None


def now_stamp() -> str:
    return datetime.datetime.now().strftime("%Y%m%d-%H%M%S")


def update_latest_symlink(log_dir: Path, log_file: Path) -> None:
    latest_link = log_dir / "latest.log"
    try:
        if latest_link.is_symlink() or latest_link.exists():
            latest_link.unlink()
        latest_link.symlink_to(log_file.name)
    except OSError:
        pass


def format_stream_json_line(raw_line: str) -> str:
    stripped = raw_line.strip()
    if not stripped:
        return ""
    try:
        ev = json.loads(stripped)
    except json.JSONDecodeError:
        return stripped
    if not isinstance(ev, dict):
        return stripped

    ev_type = ev.get("type", "unknown")
    if ev_type in ("tool_progress", "stream_event"):
        return ""
    if ev_type == "system":
        subtype = ev.get("subtype", "")
        if subtype in ("thinking_tokens", "task_started", "task_progress", "task_notification"):
            return ""
        model = ev.get("model", "")
        perm = ev.get("permissionMode", "")
        return f"[SYSTEM:{subtype}] model={model} permissionMode={perm}".strip()

    if ev_type == "assistant":
        msg = ev.get("message") or {}
        parts: list[str] = []
        for block in msg.get("content") or []:
            if not isinstance(block, dict):
                continue
            btype = block.get("type")
            if btype == "text":
                text = (block.get("text") or "").strip()
                if text:
                    parts.append(f"[TEXT] {text[:4000]}")
            elif btype == "tool_use":
                name = block.get("name", "tool")
                inp = block.get("input") or {}
                if isinstance(inp, dict):
                    detail = inp.get("command") or inp.get("file_path") or inp.get("pattern") or inp.get("path") or ""
                else:
                    detail = str(inp)
                detail_s = str(detail).replace("\n", " ")[:180]
                parts.append(f"[TOOL] {name} {detail_s}".strip())
        return "\n".join(parts)

    if ev_type == "user":
        msg = ev.get("message") or {}
        parts = []
        for block in msg.get("content") or []:
            if not isinstance(block, dict) or block.get("type") != "tool_result":
                continue
            content = block.get("content", "")
            if isinstance(content, list):
                content_str = " ".join(
                    str(c.get("text", "")) for c in content if isinstance(c, dict)
                )
            else:
                content_str = str(content)
            content_str = content_str.strip()
            if block.get("is_error"):
                parts.append(f"[TOOL ERROR] {content_str[:400]}")
            else:
                parts.append(f"[TOOL OK] ({len(content_str)} chars)")
        return "\n".join(parts)

    if ev_type == "result":
        subtype = ev.get("subtype", "")
        is_err = ev.get("is_error", False)
        cost = ev.get("total_cost_usd")
        dur = ev.get("duration_ms")
        errors = ev.get("errors") or []
        result_txt = (ev.get("result") or "").strip()
        tail = " | ".join(str(e) for e in errors) if errors else result_txt[:400]
        cost_s = f"${cost:.4f}" if isinstance(cost, (int, float)) else str(cost)
        return f"[RESULT:{subtype}] is_error={is_err} cost={cost_s} duration={dur}ms | {tail}".strip()

    return f"[EVENT:{ev_type}] {stripped[:240]}"


def stream_cmd_to_log(
    cmd: list[str],
    cwd: Path,
    log_file: Path,
    log_dir: Path,
    *,
    input_text: str,
    timeout: int,
    stream_json: bool = False,
    idle_timeout: int = 0,
) -> tuple[int, str, bool]:
    update_latest_symlink(log_dir, log_file)
    proc = subprocess.Popen(
        cmd,
        cwd=str(cwd),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )

    def feed_stdin() -> None:
        if proc.stdin is None:
            return
        try:
            proc.stdin.write(input_text)
            proc.stdin.close()
        except Exception:
            pass

    timed_out = False
    idle_timed_out = False
    degen_hits = 0
    degen_reason: str | None = None
    last_activity = [time.monotonic()]
    finished = threading.Event()

    def kill_on_timeout() -> None:
        nonlocal timed_out
        timed_out = True
        try:
            proc.kill()
        except Exception:
            pass

    def idle_watchdog() -> None:
        nonlocal idle_timed_out
        while not finished.wait(2.0):
            if time.monotonic() - last_activity[0] > idle_timeout:
                idle_timed_out = True
                try:
                    proc.kill()
                except Exception:
                    pass
                break

    stdin_thread = threading.Thread(target=feed_stdin, daemon=True)
    stdin_thread.start()
    timer = threading.Timer(timeout, kill_on_timeout)
    timer.start()
    if idle_timeout > 0:
        idle_thread = threading.Thread(target=idle_watchdog, daemon=True)
        idle_thread.start()

    collected: list[str] = []
    try:
        with log_file.open("w", encoding="utf-8") as log_fh:
            log_fh.write(f"=== START {now_iso()} | CMD: {shlex.join(cmd)} ===\n")
            log_fh.flush()
            if proc.stdout is not None:
                for raw_line in proc.stdout:
                    last_activity[0] = time.monotonic()
                    degen_hits += count_degeneration_hits(raw_line, stream_json)
                    if degen_hits >= 5:
                        degen_reason = f"Detected runaway model token degeneration loop (hits={degen_hits})"
                        msg = f"[{now_hm()}] [DEGENERATION] {degen_reason}\n"
                        log_fh.write(msg)
                        log_fh.flush()
                        collected.append(f"[DEGENERATION] {degen_reason}\n")
                        try:
                            proc.kill()
                        except Exception:
                            pass
                        break
                    formatted = format_stream_json_line(raw_line) if stream_json else raw_line.rstrip("\r\n")
                    if formatted:
                        line_out = f"[{now_hm()}] {formatted}\n"
                        log_fh.write(line_out)
                        log_fh.flush()
                        collected.append(formatted + "\n")
            rc = proc.wait()
            if degen_reason:
                rc = 125
            elif idle_timed_out:
                msg = f"[{now_hm()}] [IDLE-TIMEOUT] No stream output for {idle_timeout}s\n"
                log_fh.write(msg)
                log_fh.flush()
                collected.append(f"[IDLE-TIMEOUT] No stream output for {idle_timeout}s\n")
                rc = 124
                timed_out = True
            elif timed_out:
                log_fh.write(f"[{now_hm()}] [TIMEOUT] Exceeded {timeout}s\n")
                log_fh.flush()
                rc = 124
    finally:
        finished.set()
        timer.cancel()

    return rc, "".join(collected), timed_out


def now_iso() -> str:
    return datetime.datetime.now().astimezone().isoformat(timespec="seconds")


def now_hm() -> str:
    return datetime.datetime.now().strftime("%Y-%m-%d %H:%M")


def notify_macos(title: str, message: str, enabled: bool) -> None:
    if not enabled:
        return
    safe_title = title.replace("\\", "\\\\").replace('"', '\\"')
    safe_msg = message.replace("\\", "\\\\").replace('"', '\\"')
    script = f'display notification "{safe_msg}" with title "{safe_title}"'
    try:
        subprocess.run(
            ["osascript", "-e", script],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=5,
            check=False,
        )
    except Exception:
        pass


def run_cmd(
    cmd: list[str] | str,
    cwd: Path,
    *,
    shell: bool = False,
    input_text: str | None = None,
    timeout: int | None = None,
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        cmd,
        cwd=str(cwd),
        shell=shell,
        input=input_text,
        text=True,
        capture_output=True,
        timeout=timeout,
        check=False,
    )


def get_repo_root(start_dir: Path) -> Path:
    res = run_cmd(["git", "rev-parse", "--show-toplevel"], start_dir)
    if res.returncode != 0:
        raise RuntimeError("Current directory is not inside a Git repository.")
    return Path(res.stdout.strip())


def get_head_sha(repo_root: Path, short: bool = False) -> str:
    args = ["git", "rev-parse"]
    if short:
        args.append("--short")
    args.append("HEAD")
    res = run_cmd(args, repo_root)
    return res.stdout.strip() if res.returncode == 0 else "unknown"


def get_untracked_files(repo_root: Path) -> set[str]:
    res = run_cmd(["git", "ls-files", "--others", "--exclude-standard"], repo_root)
    if res.returncode != 0:
        return set()
    return {line.strip() for line in res.stdout.splitlines() if line.strip()}


def resolve_review_base(repo_root: Path, explicit_base: str | None) -> str:
    if explicit_base:
        return explicit_base
    for candidate in ("origin/main", "main", "origin/master", "master"):
        res = run_cmd(["git", "rev-parse", "--verify", "--quiet", candidate], repo_root)
        if res.returncode == 0:
            return f"{candidate}...HEAD"
    return "HEAD~1...HEAD"


def load_state(state_file: Path) -> dict[str, Any]:
    with state_file.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def save_state(state_file: Path, state: dict[str, Any]) -> None:
    state["updatedAt"] = now_iso()
    tmp_file = state_file.with_suffix(".json.tmp")
    with tmp_file.open("w", encoding="utf-8") as fh:
        json.dump(state, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    tmp_file.replace(state_file)


def find_target_slice(state: dict[str, Any]) -> dict[str, Any] | None:
    slices = state.get("slices") or []
    current_id = state.get("currentSlice")
    if current_id:
        for item in slices:
            if item.get("id") == current_id and item.get("status") != "done":
                return item
    for item in slices:
        if item.get("status") != "done":
            return item
    return None


def next_pending_slice_id(state: dict[str, Any]) -> str | None:
    for item in state.get("slices") or []:
        if item.get("status") != "done":
            return item.get("id")
    return None


def mark_task_checkbox(tasks_file: Path, slice_id: str) -> None:
    if not tasks_file.exists():
        return
    lines = tasks_file.read_text(encoding="utf-8").splitlines(keepends=True)
    in_section = False
    changed = False
    inline_pattern = re.compile(
        rf"^\s*-\s+\[\s\]\s+(?:\*\*)?{re.escape(slice_id)}(?=[*\s:：·]|$)"
    )
    header_pattern = re.compile(rf"^#{{2,3}}\s+{re.escape(slice_id)}(?:[:：\s]|$)")
    any_header = re.compile(r"^#{2,3}\s+")
    for idx, line in enumerate(lines):
        if inline_pattern.match(line):
            lines[idx] = line.replace("- [ ]", "- [x]", 1)
            changed = True
            break
        if header_pattern.match(line.strip()):
            in_section = True
            continue
        if in_section and any_header.match(line.strip()):
            break
        if in_section and line.lstrip().startswith("- [ ]"):
            lines[idx] = line.replace("- [ ]", "- [x]", 1).replace("待开始", "已完成").replace("进行中", "已完成")
            changed = True
            break
    if changed:
        tasks_file.write_text("".join(lines), encoding="utf-8")


def append_progress(
    progress_file: Path,
    *,
    phase: str,
    slice_id: str,
    result: str,
    summary: str,
    verification: str,
    commit_sha: str,
    notes: str,
    next_entry: str,
) -> None:
    if not progress_file.exists():
        progress_file.write_text("# 长任务跨会话交接日志（Progress Handoff）\n\n", encoding="utf-8")
    existing = progress_file.read_text(encoding="utf-8")
    round_num = len(re.findall(r"^###\s+\[", existing, flags=re.MULTILINE)) + 1
    block = (
        f"\n### [{now_hm()}] 棒次 #{round_num}｜阶段：{phase}｜切片：{slice_id}\n"
        f"- **结果**：`{result}`\n"
        f"- **本棒完成与改动文件**：{summary}\n"
        f"- **真实门禁验证**：{verification} · Commit：`{commit_sha}`\n"
        f"- **踩坑 / 新约束**：{notes}\n"
        f"- **下一棒入口**：{next_entry}\n"
    )
    with progress_file.open("a", encoding="utf-8") as fh:
        fh.write(block)


def write_blocked_file(
    blocked_file: Path,
    *,
    phase: str,
    slice_id: str,
    reason_summary: str,
    details: str,
    head_sha: str,
    epic: str,
) -> None:
    content = (
        "# 熔断挂起单（BLOCKED）\n\n"
        f"- **挂起时间**：`{now_hm()}`\n"
        f"- **所在阶段 / 切片**：`{phase} / {slice_id}`\n"
        f"- **触发原因**：{reason_summary}\n\n"
        "## 1. 问题与现场说明\n\n"
        f"- **详细摘要**：{details}\n"
        f"- **当前工作区状态**：已清理未提交代码改动，当前 HEAD `{head_sha}`\n\n"
        "## 2. 人工处理完后的恢复步骤\n\n"
        "1. 根据上述摘要拍板或修复阻塞问题（必要时更新 `proposal.md` / `design.md` / `tasks.md`）；\n"
        f"2. 打开 `docs/changes/{epic}/state.json`，将 `blockedReason` 置为 `null`（如重试同一切片，请将 `retries` 重置为 `0`）；\n"
        "3. 删除本 `BLOCKED.md` 文件后，重新执行 `python3 scripts/long-run.py --epic "
        f"{epic}` 断点续跑。\n"
    )
    blocked_file.write_text(content, encoding="utf-8")


def restore_clean_worktree(
    repo_root: Path,
    *,
    head_before: str,
    untracked_before: set[str],
    change_rel_dir: str,
) -> None:
    head_now = get_head_sha(repo_root)
    if head_before != "unknown" and head_now != head_before:
        run_cmd(["git", "reset", "--hard", head_before], repo_root)
    else:
        run_cmd(["git", "checkout", "--", "."], repo_root)

    untracked_after = get_untracked_files(repo_root)
    for rel_path in sorted(untracked_after - untracked_before):
        if rel_path.startswith(f"{change_rel_dir}/"):
            continue
        target = repo_root / rel_path
        if target.is_file() or target.is_symlink():
            target.unlink(missing_ok=True)


def _is_sensitive_path(rel_path: str) -> bool:
    norm = rel_path.strip()
    return any(norm == p or norm.startswith(p) or f"/{p}" in norm for p in SENSITIVE_PATH_PATTERNS)


def safe_auto_commit(
    repo_root: Path,
    commit_msg: str,
    *,
    allowed_paths: list[str] | None = None,
    exclude_untracked: set[str] | None = None,
) -> str | None:
    excluded = set(exclude_untracked or set())
    if allowed_paths is not None:
        to_stage: list[str] = []
        for rel in allowed_paths:
            norm = rel.strip()
            if not norm or _is_sensitive_path(norm) or norm in excluded:
                continue
            tracked = run_cmd(["git", "ls-files", "--error-unmatch", "--", norm], repo_root).returncode == 0
            if tracked or (repo_root / norm).exists():
                to_stage.append(norm)
        if to_stage:
            run_cmd(["git", "add", "--", *to_stage], repo_root)
    else:
        run_cmd(["git", "add", "-u"], repo_root)
        new_untracked = [
            rel
            for rel in sorted(get_untracked_files(repo_root) - excluded)
            if not _is_sensitive_path(rel)
        ]
        if new_untracked:
            run_cmd(["git", "add", "--", *new_untracked], repo_root)

    staged = run_cmd(["git", "diff", "--cached", "--name-only"], repo_root)
    staged_lines = [line.strip() for line in staged.stdout.splitlines() if line.strip()]
    leaked_excluded: list[str] = []
    for norm in staged_lines:
        if _is_sensitive_path(norm):
            run_cmd(["git", "reset", "-q", "--", norm], repo_root)
        elif norm in excluded:
            run_cmd(["git", "reset", "-q", "--", norm], repo_root)
            leaked_excluded.append(norm)
        elif allowed_paths is not None and norm not in allowed_paths:
            run_cmd(["git", "reset", "-q", "--", norm], repo_root)
            leaked_excluded.append(norm)

    if leaked_excluded:
        raise RuntimeError(f"Refused to stage out-of-scope files: {', '.join(leaked_excluded)}")

    still_staged = run_cmd(["git", "diff", "--cached", "--quiet"], repo_root)
    if still_staged.returncode == 0:
        return None
    commit_res = run_cmd(["git", "commit", "-m", commit_msg], repo_root)
    if commit_res.returncode != 0:
        raise RuntimeError(f"git commit failed: {commit_res.stderr.strip()}")
    return get_head_sha(repo_root, short=True)


def should_enable_codex_network(args: argparse.Namespace) -> bool:
    if args.codex_network == "on":
        return True
    if args.codex_network == "off":
        return False
    return any(
        bool(os.environ.get(k))
        for k in ("TEST_DATABASE_URL", "TEST_DATABASE_ADMIN_URL", "DATABASE_URL")
    )


def build_coder_command(args: argparse.Namespace, repo_root: Path) -> list[str]:
    if args.coder == "claude":
        cmd = [
            "claude",
            "-p",
            "--no-session-persistence",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--permission-mode",
            args.claude_permission_mode,
        ]
        if args.claude_permission_mode in ("dontAsk", "acceptEdits"):
            cmd.append("--allowedTools")
            cmd.extend(CLAUDE_ALLOWED_TOOLS)
        cmd.extend([
            "--disallowedTools",
            "Bash(git push*)",
            "Bash(git push *)",
            "Bash(rm -rf*)",
            "Bash(rm -rf *)",
            "Bash(*db:migrate*--down*)",
            "Bash(*migrate*--down*)",
            "Bash(sudo *)",
        ])
        if args.coder_model:
            cmd.extend(["--model", args.coder_model])
        if args.claude_effort:
            cmd.extend(["--effort", args.claude_effort])
        if args.max_budget_usd is not None:
            cmd.extend(["--max-budget-usd", str(args.max_budget_usd)])
        return cmd

    cmd = ["codex", "exec", "--ephemeral", "-C", str(repo_root), "-s", "workspace-write"]
    if should_enable_codex_network(args):
        cmd.extend(["-c", "sandbox_workspace_write.network_access=true"])
    if args.coder_model:
        cmd.extend(["-m", args.coder_model])
    cmd.append("-")
    return cmd


def build_reviewer_command(
    args: argparse.Namespace, repo_root: Path, review_file: Path
) -> list[str]:
    if args.reviewer == "codex":
        cmd = [
            "codex",
            "exec",
            "--ephemeral",
            "-C",
            str(repo_root),
            "-s",
            "read-only",
            "-o",
            str(review_file),
        ]
        if args.reviewer_model:
            cmd.extend(["-m", args.reviewer_model])
        cmd.append("-")
        return cmd

    cmd = [
        "claude",
        "-p",
        "--no-session-persistence",
        "--permission-mode",
        "plan",
        "--disallowedTools",
        "Edit",
        "Write",
        "MultiEdit",
        "Bash(git push*)",
        "Bash(rm -rf*)",
    ]
    if args.reviewer_model:
        cmd.extend(["--model", args.reviewer_model])
    if args.max_budget_usd is not None:
        cmd.extend(["--max-budget-usd", str(args.max_budget_usd)])
    return cmd


def build_coder_prompt(
    epic: str,
    slice_id: str,
    phase: str,
    gate_command: str,
    last_error: str | None,
    review_rel_path: str | None = None,
    coder: str = "claude",
) -> str:
    retry_note = ""
    if last_error:
        retry_note = (
            "\n上一轮尝试未通过门禁，以下是失败摘要（请先定位根因再修复）：\n"
            f"```text\n{last_error}\n```\n"
        )
    review_line = f"- `{review_rel_path}`（最新对抗性审查报告，直接按其中指出的精确文件与行号定位问题）\n" if review_rel_path else ""
    codex_fallback = ""
    if coder == "codex":
        codex_fallback = (
            "7. **Codex 沙箱断网兜底**：若沙箱内运行实库集成测试仍因沙箱网络限制触发 `connect EPERM`（并非代码或数据库故障），"
            "**严禁因此写入 `BLOCKED.md` 或撤回已完成代码**；请在沙箱内完成所有离线单测、`typecheck` 与 `build` 自检后直接保留改动并正常结束本轮，"
            "交由外层调度脚本在宿主环境执行含实库的完整门禁验收。\n"
        )
    return (
        f"你正在无人值守长任务流水线中冷启动执行【{epic}】的单个切片。\n\n"
        "请严格阅读：\n"
        "- `AGENTS.md`\n"
        f"- `docs/changes/{epic}/design.md`\n"
        f"- `docs/changes/{epic}/tasks.md`\n"
        f"{review_line}"
        f"- `docs/changes/{epic}/progress.md`（若存在，重点看最近 2 条交接记录）\n\n"
        f"本次任务：当前阶段为 `{phase}`，**仅实现 `tasks.md` 中的 `{slice_id}`**。\n"
        f"{retry_note}\n"
        "严格执行纪律：\n"
        f"1. 仅修改 `{slice_id}` 允许改动的文件，严禁顺手改其他切片或无关模块。\n"
        "2. 严禁自行修改 `state.json`、`progress.md` 或执行 `git commit` / `git push`（这些由外层调度脚本统一验证并提交）。\n"
        "3. 如果遇到需要人工拍板的产品/发布策略取舍、需要新增未在 `design.md` 批准的 npm 依赖、或涉及破坏性数据库操作，"
        f"请不要猜测，直接参考 `docs/changes/_template/BLOCKED.md` 写入 `docs/changes/{epic}/BLOCKED.md` 后停止。\n"
        f"4. 完成编码与对应单元测试后，请运行 `{gate_command}` 自检确认通过再结束本轮。\n"
        "5. 若全量门禁中出现与本切片完全无关的既有基线失败，**严禁反复 `git stash` 耗时排查**；请直接恢复工作区、把失败文件与原因写入 `BLOCKED.md` 停机，交由人工调整切片顺序。\n"
        "6. **快速收敛**：仅读取 `tasks.md` 与最新审查报告点名的相关文件与行号，禁止漫游无关模块，尽快进入编码与测试闭环。\n"
        f"{codex_fallback}"
    )


def build_reviewer_prompt(epic: str, review_base: str, review_round: int) -> str:
    return (
        f"请进入【只读对抗性审查模式】进行第 {review_round} 轮审查，严禁修改任何文件。\n\n"
        "请先阅读：\n"
        "- `AGENTS.md`\n"
        "- `prompts/04-adversarial-review.md`（严格执行其中全部审查维度与 P0/P1/P2 分级标准）\n"
        f"- `docs/changes/{epic}/proposal.md`、`design.md` 与 `tasks.md`\n\n"
        f"请运行 `git diff {review_base}` 与 `git status`（如有必要可查看最近提交），仅基于真实代码证据输出完整的第 {review_round} 轮审查报告（Markdown 格式），"
        "首行给出明确结论：**允许进入合并与上线检查** 或 **不允许进入合并与上线检查**。\n"
    )


def tail_text(text: str, max_lines: int = 30, max_chars: int = 1600) -> str:
    lines = text.strip().splitlines()[-max_lines:]
    joined = sanitize_control_tokens("\n".join(lines))
    if len(joined) > max_chars:
        return joined[-max_chars:]
    return joined


def run_preflight(
    preflight_script: Path,
    repo_root: Path,
    epic: str,
    coder: str,
    reviewer: str,
) -> int:
    res = run_cmd(
        [
            "bash",
            str(preflight_script),
            epic,
            "--coder",
            coder,
            "--reviewer",
            reviewer,
        ],
        repo_root,
    )
    if res.stdout.strip():
        print(res.stdout.strip())
    if res.stderr.strip():
        print(res.stderr.strip(), file=sys.stderr)
    return res.returncode


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Orchestrate fresh-context Claude Code / Codex runs from state.json."
    )
    parser.add_argument("--epic", required=True, help="Slug under docs/changes/<epic>/")
    parser.add_argument("--coder", choices=("claude", "codex"), default="claude")
    parser.add_argument("--reviewer", choices=("codex", "claude"), default="codex")
    parser.add_argument("--coder-model", default=None)
    parser.add_argument("--reviewer-model", default=None)
    parser.add_argument(
        "--claude-permission-mode",
        choices=("dontAsk", "acceptEdits", "auto"),
        default="dontAsk",
    )
    parser.add_argument(
        "--claude-effort",
        choices=("low", "medium", "high", "xhigh", "max"),
        default=None,
    )
    parser.add_argument("--max-runs", type=int, default=8)
    parser.add_argument("--step-timeout", type=int, default=1800)
    parser.add_argument(
        "--idle-timeout",
        type=int,
        default=300,
        help="Kill coder if no stream output arrives for this many seconds (0 disables).",
    )
    parser.add_argument("--max-budget-usd", type=float, default=None)
    parser.add_argument("--no-auto-commit", action="store_true")
    parser.add_argument("--review-base", default=None)
    parser.add_argument("--log-dir", default=None)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--no-notify", action="store_true")
    parser.add_argument(
        "--codex-network",
        choices=("auto", "on", "off"),
        default="auto",
        help="Allow network access inside Codex workspace-write sandbox (auto enables when DB env vars are set).",
    )
    parser.add_argument(
        "--verify-worktree",
        action="store_true",
        help="Run deterministic gateCommand on current worktree edits for the active slice without invoking a coder agent.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    notify_enabled = not args.no_notify

    try:
        repo_root = get_repo_root(Path.cwd())
    except RuntimeError as exc:
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 1

    preflight_script = Path(__file__).resolve().parent / "preflight.sh"
    if not preflight_script.exists():
        print(f"[ERROR] Missing {preflight_script}", file=sys.stderr)
        return 1

    change_rel_dir = f"docs/changes/{args.epic}"
    change_dir = repo_root / change_rel_dir
    state_file = change_dir / "state.json"
    tasks_file = change_dir / "tasks.md"
    progress_file = change_dir / "progress.md"
    blocked_file = change_dir / "BLOCKED.md"

    log_dir = (
        Path(args.log_dir)
        if args.log_dir
        else Path("/tmp/long-run-logs") / repo_root.name / args.epic
    )
    log_dir.mkdir(parents=True, exist_ok=True)

    if args.dry_run:
        rc = run_preflight(preflight_script, repo_root, args.epic, args.coder, args.reviewer)
        if rc != 0:
            return rc
        state = load_state(state_file)
        phase = state.get("phase", "execute")
        print(f"[DRY-RUN] repo={repo_root} epic={args.epic} phase={phase} reviewRound={state.get('reviewRound', 0)}")
        if phase in ("execute", "fix"):
            target = find_target_slice(state)
            if target is None:
                review_round = int(state.get("reviewRound", 0)) + 1
                review_file = change_dir / f"review-{review_round:02d}.md"
                cmd = build_reviewer_command(args, repo_root, review_file)
                prompt = build_reviewer_prompt(args.epic, resolve_review_base(repo_root, args.review_base), review_round)
                print(f"[DRY-RUN] No pending slices -> would transition to review round {review_round}")
                print(f"[DRY-RUN] Reviewer command: {shlex.join(cmd)}")
                print("[DRY-RUN] Prompt preview:\n" + "\n".join(prompt.splitlines()[:12]))
            else:
                cmd = build_coder_command(args, repo_root)
                rev_round = int(state.get("reviewRound", 0))
                rev_rel = f"{change_rel_dir}/review-{rev_round:02d}.md" if rev_round > 0 and (change_dir / f"review-{rev_round:02d}.md").exists() else None
                prompt = build_coder_prompt(
                    args.epic,
                    target["id"],
                    phase,
                    state.get("gateCommand", "npm run typecheck && npm test && npm run build"),
                    target.get("lastError"),
                    rev_rel,
                    coder=args.coder,
                )
                print(f"[DRY-RUN] Target slice: {target['id']} (retries={state.get('retries', 0)})")
                print(f"[DRY-RUN] Coder command: {shlex.join(cmd)}")
                print("[DRY-RUN] Prompt preview:\n" + "\n".join(prompt.splitlines()[:14]))
        elif phase == "review":
            review_round = int(state.get("reviewRound", 0)) + 1
            review_file = change_dir / f"review-{review_round:02d}.md"
            cmd = build_reviewer_command(args, repo_root, review_file)
            prompt = build_reviewer_prompt(args.epic, resolve_review_base(repo_root, args.review_base), review_round)
            print(f"[DRY-RUN] Target review round: {review_round} -> {review_file}")
            print(f"[DRY-RUN] Reviewer command: {shlex.join(cmd)}")
            print("[DRY-RUN] Prompt preview:\n" + "\n".join(prompt.splitlines()[:12]))
        else:
            print(f"[DRY-RUN] Current phase is '{phase}'; waiting for human action or already done.")
        return 0

    if args.verify_worktree:
        branch_res = run_cmd(["git", "rev-parse", "--abbrev-ref", "HEAD"], repo_root)
        branch = branch_res.stdout.strip()
        if branch_res.returncode != 0 or branch in ("main", "master", ""):
            print(f"[ERROR] Refusing to verify/commit on protected branch '{branch}'.", file=sys.stderr)
            return 1
        if blocked_file.exists():
            print(f"[ERROR] BLOCKED.md exists at {blocked_file}. Resolve and remove it first.", file=sys.stderr)
            return 2

        state = load_state(state_file)
        phase = state.get("phase", "execute")
        if phase not in ("execute", "fix"):
            print(f"[ERROR] --verify-worktree requires phase 'execute' or 'fix', got '{phase}'.", file=sys.stderr)
            return 1
        target = find_target_slice(state)
        if target is None:
            print("[ERROR] No pending slice found in state.json.", file=sys.stderr)
            return 1

        slice_id = target["id"]
        gate_command = (state.get("gateCommand") or "npm run typecheck && npm test && npm run build").strip()
        log_file = log_dir / f"{now_stamp()}-verify-{re.sub(r'[^a-zA-Z0-9_-]+', '-', slice_id)}.log"
        update_latest_symlink(log_dir, log_file)
        print(f"[VERIFY-WORKTREE] slice='{slice_id}' gate='{gate_command}' log={log_file}")

        try:
            gate_res = run_cmd(gate_command, repo_root, shell=True, timeout=args.step_timeout)
        except subprocess.TimeoutExpired:
            print(f"[FAIL] {slice_id} gate timed out after {args.step_timeout}s. Worktree preserved.", file=sys.stderr)
            return 1

        gate_output = (gate_res.stdout or "") + "\n" + (gate_res.stderr or "")
        log_file.write_text(
            f"=== VERIFY-WORKTREE ({gate_command}) exit={gate_res.returncode} ===\n{gate_output}\n",
            encoding="utf-8",
        )
        if gate_res.returncode != 0:
            err_tail = tail_text(gate_output)
            if err_tail:
                print(err_tail, file=sys.stderr)
            print(
                f"[FAIL] {slice_id} gate failed (exit={gate_res.returncode}). Worktree preserved (not reverted). See {log_file}",
                file=sys.stderr,
            )
            return 1

        target["status"] = "done"
        target["lastError"] = None
        state["retries"] = 0
        state["blockedReason"] = None
        next_id = next_pending_slice_id(state)
        state["currentSlice"] = next_id
        if next_id is None:
            state["phase"] = "review"
        mark_task_checkbox(tasks_file, slice_id)
        save_state(state_file, state)

        append_progress(
            progress_file,
            phase=phase,
            slice_id=slice_id,
            result="completed",
            summary=f"基于当前工作区补丁完成 `{slice_id}` 实库/全量门禁验收（日志：`{log_file}`）",
            verification=f"`{gate_command}` 通过",
            commit_sha="pending-commit" if not args.no_auto_commit else "no-auto-commit",
            notes="无",
            next_entry=(
                f"进入 `{next_id}`" if next_id else "本阶段切片已全部完成，下一棒进入独立对抗性审查（`review`）"
            ),
        )

        if not args.no_auto_commit:
            prefix = "fix" if phase == "fix" else "feat"
            sha = safe_auto_commit(repo_root, f"{prefix}({args.epic}): complete {slice_id}")
            if sha:
                target["commit"] = sha
                save_state(state_file, state)
                safe_auto_commit(
                    repo_root,
                    f"chore({args.epic}): record commit {sha} for {slice_id}",
                    allowed_paths=[str(state_file.relative_to(repo_root))],
                )
        print(f"[PASS] {slice_id} verified from worktree and committed.")
        notify_macos("Long-Run 工作区验收通过", f"{args.epic}: {slice_id} 已通过门禁并提交。", notify_enabled)
        return 0

    for run_idx in range(1, args.max_runs + 1):
        print(f"\n=== Long-Run Iteration {run_idx}/{args.max_runs} ({args.epic}) ===")
        rc = run_preflight(preflight_script, repo_root, args.epic, args.coder, args.reviewer)
        if rc != 0:
            if rc == 2:
                notify_macos("Long-Run 挂起", f"{args.epic} 存在 BLOCKED.md，需要人工处理。", notify_enabled)
            return rc

        state = load_state(state_file)
        phase = state.get("phase", "execute")

        if phase == "done":
            print("[LONG-RUN DONE] Epic already marked done.")
            notify_macos("Long-Run 完成", f"{args.epic} 已全部完成。", notify_enabled)
            return 0

        if phase in ("blocked", "human_gate"):
            msg = f"State phase is '{phase}'. Resolve state.json before resuming."
            print(f"[LONG-RUN PAUSED] {msg}")
            notify_macos("Long-Run 等待人工确认", f"{args.epic}: {msg}", notify_enabled)
            return 2

        if phase in ("execute", "fix"):
            target = find_target_slice(state)
            if target is None:
                print("[LONG-RUN] All slices in current phase are done -> transitioning to 'review'.")
                state["phase"] = "review"
                state["currentSlice"] = None
                state["retries"] = 0
                save_state(state_file, state)
                if not args.no_auto_commit:
                    safe_auto_commit(
                        repo_root,
                        f"chore({args.epic}): advance state to review phase",
                        allowed_paths=[str(state_file.relative_to(repo_root))],
                    )
                phase = "review"
            else:
                slice_id = target["id"]
                gate_command = (state.get("gateCommand") or "npm run typecheck && npm test && npm run build").strip()
                max_retries = int(state.get("maxRetriesPerSlice", 2))
                retries = int(state.get("retries", 0))

                state["currentSlice"] = slice_id
                target["status"] = "in_progress"
                save_state(state_file, state)

                head_before = get_head_sha(repo_root)
                untracked_before = get_untracked_files(repo_root)
                rev_round = int(state.get("reviewRound", 0))
                rev_rel = f"{change_rel_dir}/review-{rev_round:02d}.md" if rev_round > 0 and (change_dir / f"review-{rev_round:02d}.md").exists() else None
                prompt = build_coder_prompt(
                    args.epic,
                    target["id"],
                    phase,
                    gate_command,
                    target.get("lastError"),
                    rev_rel,
                    coder=args.coder,
                )
                cmd = build_coder_command(args, repo_root)

                log_file = log_dir / f"{now_stamp()}-iter-{run_idx:02d}-{re.sub(r'[^a-zA-Z0-9_-]+', '-', slice_id)}.log"
                print(f"[RUN] phase={phase} slice='{slice_id}' coder={args.coder} retry={retries}/{max_retries} log={log_file}")

                start_ts = time.time()
                agent_rc, agent_out, timed_out = stream_cmd_to_log(
                    cmd,
                    repo_root,
                    log_file,
                    log_dir,
                    input_text=prompt,
                    timeout=args.step_timeout,
                    stream_json=(args.coder == "claude"),
                    idle_timeout=args.idle_timeout,
                )
                elapsed = int(time.time() - start_ts)

                if blocked_file.exists():
                    state["phase"] = "blocked"
                    state["blockedReason"] = f"Coder created BLOCKED.md during {slice_id}"
                    save_state(state_file, state)
                    notify_macos("Long-Run 熔断挂起", f"{args.epic} ({slice_id}) 生成了 BLOCKED.md", notify_enabled)
                    return 2

                fatal_match = detect_fatal_cli_error(agent_out) if (not timed_out and agent_rc != 0) else None
                if fatal_match:
                    err_tail = tail_text(agent_out)
                    restore_clean_worktree(
                        repo_root,
                        head_before=head_before,
                        untracked_before=untracked_before,
                        change_rel_dir=change_rel_dir,
                    )
                    target["status"] = "pending"
                    target["lastError"] = err_tail
                    state["phase"] = "blocked"
                    state["blockedReason"] = f"Fatal CLI/auth error ({fatal_match}) during {slice_id}"
                    save_state(state_file, state)
                    append_progress(
                        progress_file,
                        phase=phase,
                        slice_id=slice_id,
                        result="blocked",
                        summary=f"`{slice_id}` 遇到不可重试的 CLI/权限/认证错误（`{fatal_match}`），立即熔断停机（日志：`{log_file}`）",
                        verification="未执行门禁（CLI 配置/认证失败）",
                        commit_sha=get_head_sha(repo_root, short=True),
                        notes=fatal_match,
                        next_entry="修复 CLI 权限/代理/认证配置并删除 `BLOCKED.md` 后重跑",
                    )
                    write_blocked_file(
                        blocked_file,
                        phase=phase,
                        slice_id=slice_id,
                        reason_summary=f"检测到不可重试的 CLI/权限/认证错误：`{fatal_match}`",
                        details=f"日志：`{log_file}`\n\n输出摘要：\n```text\n{err_tail}\n```",
                        head_sha=get_head_sha(repo_root, short=True),
                        epic=args.epic,
                    )
                    if not args.no_auto_commit:
                        safe_auto_commit(
                            repo_root,
                            f"chore({args.epic}): halt on fatal CLI error during {slice_id}",
                            allowed_paths=[
                                str(state_file.relative_to(repo_root)),
                                str(blocked_file.relative_to(repo_root)),
                            ],
                        )
                    notify_macos("Long-Run CLI 熔断", f"{args.epic}: 遇到 {fatal_match}，已立即停机。", notify_enabled)
                    return 2

                gate_passed = False
                gate_output = ""
                if not timed_out and agent_rc == 0:
                    if not has_non_meta_changes(repo_root, change_rel_dir):
                        gate_passed = False
                        gate_output = (
                            f"Coder exited 0 without modifying any files outside {change_rel_dir}/ "
                            "(possible silent no-op or degenerated turn)."
                        )
                        with log_file.open("a", encoding="utf-8") as fh:
                            fh.write(f"\n=== ZERO-DIFF GUARD FAILED ===\n{gate_output}\n")
                        print(f"[ZERO-DIFF] {gate_output}", file=sys.stderr)
                    else:
                        print(f"[GATE] Running deterministic gate: {gate_command}")
                        gate_res = run_cmd(gate_command, repo_root, shell=True, timeout=args.step_timeout)
                        gate_output = (gate_res.stdout or "") + "\n" + (gate_res.stderr or "")
                        with log_file.open("a", encoding="utf-8") as fh:
                            fh.write(f"\n=== GATE ({gate_command}) exit={gate_res.returncode} ===\n{gate_output}\n")
                        gate_passed = gate_res.returncode == 0
                else:
                    gate_output = f"Coder exited with {agent_rc} (timed_out={timed_out}) after {elapsed}s.\n{agent_out}"

                if gate_passed:
                    target["status"] = "done"
                    target["lastError"] = None
                    state["retries"] = 0
                    next_id = next_pending_slice_id(state)
                    state["currentSlice"] = next_id
                    if next_id is None:
                        state["phase"] = "review"
                    mark_task_checkbox(tasks_file, slice_id)
                    save_state(state_file, state)

                    append_progress(
                        progress_file,
                        phase=phase,
                        slice_id=slice_id,
                        result="completed",
                        summary=f"由 `{args.coder}` 完成 `{slice_id}`（耗时 {elapsed}s，日志：`{log_file}`）",
                        verification=f"`{gate_command}` 通过",
                        commit_sha="pending-commit" if not args.no_auto_commit else "no-auto-commit",
                        notes="无",
                        next_entry=(
                            f"进入 `{next_id}`" if next_id else "本阶段切片已全部完成，下一棒进入独立对抗性审查（`review`）"
                        ),
                    )

                    if not args.no_auto_commit:
                        prefix = "fix" if phase == "fix" else "feat"
                        sha = safe_auto_commit(
                            repo_root,
                            f"{prefix}({args.epic}): complete {slice_id}",
                            exclude_untracked=untracked_before,
                        )
                        if sha:
                            target["commit"] = sha
                            save_state(state_file, state)
                            safe_auto_commit(
                                repo_root,
                                f"chore({args.epic}): record commit {sha} for {slice_id}",
                                allowed_paths=[str(state_file.relative_to(repo_root))],
                            )
                    print(f"[PASS] {slice_id} completed and verified.")
                    continue

                # Gate failed or coder failed/timed out
                retries += 1
                err_tail = tail_text(gate_output)
                restore_clean_worktree(
                    repo_root,
                    head_before=head_before,
                    untracked_before=untracked_before,
                    change_rel_dir=change_rel_dir,
                )
                target["status"] = "pending"
                target["lastError"] = err_tail
                state["retries"] = retries

                append_progress(
                    progress_file,
                    phase=phase,
                    slice_id=slice_id,
                    result="failed_retry" if retries < max_retries else "blocked",
                    summary=f"`{slice_id}` 第 {retries}/{max_retries} 次尝试未通过门禁，已回退脏改动（日志：`{log_file}`）",
                    verification=f"`{gate_command}` 失败",
                    commit_sha=get_head_sha(repo_root, short=True),
                    notes=tail_text(err_tail, max_lines=6, max_chars=400).replace("\n", " | "),
                    next_entry=(
                        f"下一棒冷启动重做 `{slice_id}`"
                        if retries < max_retries
                        else "已达重试上限，写入 `BLOCKED.md` 等待人工介入"
                    ),
                )

                if retries >= max_retries:
                    state["phase"] = "blocked"
                    state["blockedReason"] = f"{slice_id} failed {retries} times"
                    save_state(state_file, state)
                    write_blocked_file(
                        blocked_file,
                        phase=phase,
                        slice_id=slice_id,
                        reason_summary=f"同一切片连续失败 {retries} 次（上限 {max_retries}）",
                        details=f"日志：`{log_file}`\n\n最近错误：\n```text\n{err_tail}\n```",
                        head_sha=get_head_sha(repo_root, short=True),
                        epic=args.epic,
                    )
                    if not args.no_auto_commit:
                        safe_auto_commit(
                            repo_root,
                            f"chore({args.epic}): record blocked state after {slice_id} failures",
                            allowed_paths=[
                                str(state_file.relative_to(repo_root)),
                                str(progress_file.relative_to(repo_root)),
                                str(blocked_file.relative_to(repo_root)),
                            ],
                        )
                    notify_macos("Long-Run 熔断挂起", f"{args.epic}: {slice_id} 连败 {retries} 次已停机。", notify_enabled)
                    return 2

                save_state(state_file, state)
                if not args.no_auto_commit:
                    safe_auto_commit(
                        repo_root,
                        f"chore({args.epic}): record retry {retries} for {slice_id}",
                        allowed_paths=[
                            str(state_file.relative_to(repo_root)),
                            str(progress_file.relative_to(repo_root)),
                        ],
                    )
                print(f"[RETRY] {slice_id} failed ({retries}/{max_retries}), worktree restored.")
                continue

        if phase == "review":
            review_round = int(state.get("reviewRound", 0))
            max_review_rounds = int(state.get("maxReviewRounds", 2))
            if review_round >= max_review_rounds:
                state["phase"] = "blocked"
                state["blockedReason"] = f"Reached maxReviewRounds ({max_review_rounds})"
                save_state(state_file, state)
                write_blocked_file(
                    blocked_file,
                    phase="review",
                    slice_id="Review Gate",
                    reason_summary=f"Review -> Fix 循环已达到上限（{max_review_rounds} 轮）",
                    details="请人工审阅最新 `review-*.md` 并决定下一步。",
                    head_sha=get_head_sha(repo_root, short=True),
                    epic=args.epic,
                )
                notify_macos("Long-Run 达到复审上限", f"{args.epic} 已达 {max_review_rounds} 轮审查上限。", notify_enabled)
                return 2

            next_round = review_round + 1
            review_file = change_dir / f"review-{next_round:02d}.md"
            review_base = resolve_review_base(repo_root, args.review_base)
            cmd = build_reviewer_command(args, repo_root, review_file)
            prompt = build_reviewer_prompt(args.epic, review_base, next_round)
            log_file = log_dir / f"{now_stamp()}-iter-{run_idx:02d}-review-{next_round:02d}.log"
            update_latest_symlink(log_dir, log_file)

            print(f"[REVIEW] Running read-only {args.reviewer} for review-{next_round:02d}.md (base={review_base})")
            try:
                proc = run_cmd(cmd, repo_root, input_text=prompt, timeout=args.step_timeout)
            except subprocess.TimeoutExpired:
                print("[ERROR] Reviewer timed out.", file=sys.stderr)
                notify_macos("Long-Run 审查超时", f"{args.epic} 第 {next_round} 轮审查超时。", notify_enabled)
                return 1

            combined_out = (proc.stdout or "") + "\n" + (proc.stderr or "")
            log_file.write_text(combined_out, encoding="utf-8")

            if proc.returncode != 0:
                print(f"[ERROR] Reviewer exited with {proc.returncode}. See {log_file}", file=sys.stderr)
                notify_macos("Long-Run 审查失败", f"{args.epic} 第 {next_round} 轮审查异常退出。", notify_enabled)
                return 1

            if args.reviewer == "claude" or not review_file.exists() or review_file.stat().st_size == 0:
                if proc.stdout.strip():
                    review_file.write_text(proc.stdout.strip() + "\n", encoding="utf-8")
                else:
                    print(f"[ERROR] Reviewer produced empty output. See {log_file}", file=sys.stderr)
                    return 1

            state["reviewRound"] = next_round
            state["phase"] = "human_gate"
            save_state(state_file, state)
            append_progress(
                progress_file,
                phase="review",
                slice_id=f"review-{next_round:02d}",
                result="completed",
                summary=f"由只读 `{args.reviewer}` 生成 `{change_rel_dir}/review-{next_round:02d}.md`",
                verification=f"独立只读审查完成（基准 `{review_base}`）",
                commit_sha=get_head_sha(repo_root, short=True),
                notes="状态已切换为 `human_gate`，等待人工决定合入或用 `prompts/06-long-run-handoff.md` Prompt B 拆 Fix Slice。",
                next_entry=f"查看 `review-{next_round:02d}.md`",
            )
            print(f"[REVIEW READY] Wrote {review_file}. Phase set to 'human_gate'.")
            notify_macos(
                "Long-Run 审查完成",
                f"{args.epic} 第 {next_round} 轮审查已写入 review-{next_round:02d}.md，请查收。",
                notify_enabled,
            )
            return 0

    print(f"[MAX RUNS] Reached --max-runs={args.max_runs}. Run again to resume from state.json.")
    notify_macos("Long-Run 达到单次轮次上限", f"{args.epic} 已执行 {args.max_runs} 轮，可随时断点续跑。", notify_enabled)
    return 0


if __name__ == "__main__":
    sys.exit(main())
