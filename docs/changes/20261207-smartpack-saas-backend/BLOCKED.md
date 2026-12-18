# 熔断挂起单（BLOCKED）

- **挂起时间**：`2026-12-18 14:03`
- **所在阶段 / 切片**：`fix / R9-P0-1`
- **触发原因**：同一切片连续失败 2 次（上限 2）

## 1. 问题与现场说明

- **详细摘要**：日志：`/tmp/long-run-logs/cargo-load-planner/20261207-smartpack-saas-backend/20261218-135003-iter-02-R9-P0-1.log`

最近错误：
```text
Error ⎯⎯⎯⎯⎯⎯⎯⎯
TypeError: code.charCodeAt is not a function
    at extractInlineSourceMap (file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/node_modules/vite/dist/node/module-runner.js:366:57)
    at EvaluatedModules.getModuleSourceMapById (file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/node_modules/vite/dist/node/module-runner.js:355:19)
    at getRunnerSourceMap (file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/node_modules/vite/dist/node/module-runner.js:952:31)
    at mapSourcePosition (file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/node_modules/vite/dist/node/module-runner.js:991:18)
    at wrapCallSite (file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/node_modules/vite/dist/node/module-runner.js:1075:17)
    at Error.prepareStackTrace (file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/node_modules/vite/dist/node/module-runner.js:1102:78)
    at prepareStackTraceCallback (node:internal/errors:145:29)
    at parseErrorStacktrace (file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/node_modules/vitest/dist/chunks/source-map.DdKI5IHB.js:1736:21)
    at Object.parseErrorStacktrace (file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/node_modules/vitest/dist/chunks/index.1TqnEahn.js:3285:11)
    at printErrorInner (file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/node_modules/vitest/dist/chunks/index.1TqnEahn.js:3312:25)
```
- **当前工作区状态**：已清理未提交代码改动，当前 HEAD `5aedb68`

## 2. 人工处理完后的恢复步骤

1. 根据上述摘要拍板或修复阻塞问题（必要时更新 `proposal.md` / `design.md` / `tasks.md`）；
2. 打开 `docs/changes/20261207-smartpack-saas-backend/state.json`，将 `blockedReason` 置为 `null`（如重试同一切片，请将 `retries` 重置为 `0`）；
3. 删除本 `BLOCKED.md` 文件后，重新执行 `python3 scripts/long-run.py --epic 20261207-smartpack-saas-backend` 断点续跑。
