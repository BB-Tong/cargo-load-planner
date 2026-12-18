#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: scripts/preflight.sh <epic-slug> [--coder claude|codex] [--reviewer codex|claude] [--run-gate]
EOF
}

if [[ $# -lt 1 ]]; then
  usage >&2
  exit 1
fi

EPIC=""
CODER="claude"
REVIEWER="codex"
RUN_GATE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --coder)
      CODER="${2:-}"
      shift 2
      ;;
    --reviewer)
      REVIEWER="${2:-}"
      shift 2
      ;;
    --run-gate)
      RUN_GATE=1
      shift
      ;;
    -*)
      echo "[PREFLIGHT FAIL] Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
    *)
      if [[ -z "$EPIC" ]]; then
        EPIC="$1"
        shift
      else
        echo "[PREFLIGHT FAIL] Unexpected argument: $1" >&2
        usage >&2
        exit 1
      fi
      ;;
  esac
done

if [[ -z "$EPIC" ]]; then
  echo "[PREFLIGHT FAIL] Missing <epic-slug>." >&2
  exit 1
fi

if [[ "$CODER" != "claude" && "$CODER" != "codex" ]]; then
  echo "[PREFLIGHT FAIL] Unsupported --coder: $CODER (expected claude or codex)" >&2
  exit 1
fi

if [[ "$REVIEWER" != "claude" && "$REVIEWER" != "codex" ]]; then
  echo "[PREFLIGHT FAIL] Unsupported --reviewer: $REVIEWER (expected codex or claude)" >&2
  exit 1
fi

# 1. Valid Git repository
if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "[PREFLIGHT FAIL] Current directory is not inside a Git repository." >&2
  exit 1
fi

REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"

# 2. Never run long-running automation on main/master or detached HEAD
BRANCH="$(git symbolic-ref --short HEAD 2>/dev/null || true)"
if [[ -z "$BRANCH" ]]; then
  echo "[PREFLIGHT FAIL] Detached HEAD is not allowed. Checkout a feature branch first." >&2
  exit 1
fi
if [[ "$BRANCH" == "main" || "$BRANCH" == "master" ]]; then
  echo "[PREFLIGHT FAIL] Refusing to run on protected branch '$BRANCH'. Switch to a feature branch or worktree." >&2
  exit 1
fi

# 3. Required epic files
CHANGE_DIR="docs/changes/$EPIC"
STATE_FILE="$CHANGE_DIR/state.json"
TASKS_FILE="$CHANGE_DIR/tasks.md"
DESIGN_FILE="$CHANGE_DIR/design.md"
BLOCKED_FILE="$CHANGE_DIR/BLOCKED.md"

for req in "$STATE_FILE" "$TASKS_FILE" "$DESIGN_FILE"; do
  if [[ ! -f "$req" ]]; then
    echo "[PREFLIGHT FAIL] Missing required file: $req" >&2
    exit 1
  fi
done

# 4. Halt immediately if BLOCKED.md exists (exit 2)
if [[ -f "$BLOCKED_FILE" ]]; then
  echo "[PREFLIGHT BLOCKED] Found $BLOCKED_FILE — human intervention required:" >&2
  echo "----------------------------------------" >&2
  head -n 25 "$BLOCKED_FILE" >&2
  echo "----------------------------------------" >&2
  exit 2
fi

# 5. Validate state.json syntax
if ! python3 -m json.tool "$STATE_FILE" >/dev/null 2>&1; then
  echo "[PREFLIGHT FAIL] Invalid JSON in $STATE_FILE" >&2
  exit 1
fi

# 6. Tracked working tree must be clean; warn on untracked files outside CHANGE_DIR
if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "[PREFLIGHT FAIL] Working tree has uncommitted changes in tracked files. Commit or stash them first." >&2
  git status -sb >&2
  exit 1
fi

UNTRACKED_OUTSIDE="$(
  git ls-files --others --exclude-standard | while IFS= read -r path; do
    if [[ "$path" != "$CHANGE_DIR"/* ]]; then
      echo "$path"
    fi
  done
)"
if [[ -n "$UNTRACKED_OUTSIDE" ]]; then
  echo "[PREFLIGHT FAIL] Untracked files outside $CHANGE_DIR detected. Commit, stash, or remove them before running:" >&2
  echo "$UNTRACKED_OUTSIDE" | sed 's/^/  - /' >&2
  exit 1
fi

# 7. Required CLIs in PATH
for bin in python3 node npm "$CODER" "$REVIEWER"; do
  if ! command -v "$bin" >/dev/null 2>&1; then
    echo "[PREFLIGHT FAIL] Required binary '$bin' not found in PATH." >&2
    exit 1
  fi
done

echo "[PREFLIGHT OK] branch=$BRANCH epic=$EPIC coder=$CODER reviewer=$REVIEWER"

if [[ "$RUN_GATE" -eq 1 ]]; then
  GATE_CMD="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print((d.get("gateCommand") or "").strip())' "$STATE_FILE")"
  if [[ -z "$GATE_CMD" ]]; then
    echo "[PREFLIGHT FAIL] --run-gate requested but gateCommand is empty in $STATE_FILE" >&2
    exit 1
  fi
  echo "[PREFLIGHT GATE] Running: $GATE_CMD"
  bash -lc "$GATE_CMD"
  echo "[PREFLIGHT GATE OK] Baseline gate passed."
fi
