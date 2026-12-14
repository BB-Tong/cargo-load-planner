# 熔断挂起单（BLOCKED）

- **挂起时间**：`2026-12-14 19:15`
- **所在阶段 / 切片**：`fix / R3-P0-2`
- **触发原因**：同一切片连续失败 2 次（上限 2）

## 1. 问题与现场说明

- **详细摘要**：日志：`/tmp/long-run-logs/cargo-load-planner/20261207-smartpack-saas-backend/iter-02-R3-P0-2.log`

最近错误：
```text
Coder exited with 1 (timed_out=False) after 936s.
Error: Exceeded USD budget (3)
```
- **当前工作区状态**：已清理未提交代码改动，当前 HEAD `1ed6d7a`

## 2. 人工处理完后的恢复步骤

1. 根据上述摘要拍板或修复阻塞问题（必要时更新 `proposal.md` / `design.md` / `tasks.md`）；
2. 打开 `docs/changes/20261207-smartpack-saas-backend/state.json`，将 `blockedReason` 置为 `null`（如重试同一切片，请将 `retries` 重置为 `0`）；
3. 删除本 `BLOCKED.md` 文件后，重新执行 `python3 scripts/long-run.py --epic 20261207-smartpack-saas-backend` 断点续跑。
