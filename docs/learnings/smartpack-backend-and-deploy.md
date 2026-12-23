# 复利经验：SmartPack 后端、部署与数据库迁移（smartpack-backend-and-deploy）

> 适用范围：`deploy/`（`deploy.sh`、`postgres-init.sql`、`nginx.conf`、`docker-compose.yml`）、`server/db/`、依赖审计与生产数据库角色。按 `docs/learnings/_template-learning.md` 体例追加。

### [2026-12-19] `deploy.sh` 在 HTTPS 健康探针失败时仍返回退出码 0（假成功）
- **触发场景**：修改 `deploy/deploy.sh` 的容器启动/探针逻辑，或用 curl 打印结果但未捕获其退出码、未做最终 `READY` 判定。
- **现象与根因**：P0-2 首次容器验收中，web 容器崩溃重启时 HTTPS 探针因 `set -e`/管道/只打印不传递状态而仍以 `exit 0` 结束，脚本报告成功而栈并未就绪；旧脚本也未在 Compose 返回后复核三容器真实健康状态。
- **明确规则（以后必须怎么做）**：
  - 启动阶段优先 `docker compose up -d --build --wait --wait-timeout`，不支持 `--wait` 时回退 `compose ps -q` + `docker inspect` 轮询；`--wait` 返回 0 后仍显式复核 `postgres`/`api`/`web` 三容器均为 `healthy`。
  - 探针显式捕获 `curl` 退出码与 stderr；HTTP `/healthz` 与 HTTPS `/api/v1/health`（`--cacert`，禁止 `-k/--insecure`）都成功才 `READY=1`，否则打印退出码、错误文本、信任锚与容器诊断后 `exit 1`。
  - 失败时保留现场（不执行 `down`）便于排查，但在输出中明确说明；成功路径退出码必须为 0。
  - 用桩 `docker`/`curl` 实跑脚本（`server/db/deploy-script.test.ts`）覆盖成功、HTTPS 探针持续失败、web 启动崩溃、`--wait` 不支持回退四条路径，断言失败时退出码非 0 且无 `down`。
- **影响范围**：`deploy/deploy.sh`、`deploy/nginx.conf`、`server/db/deploy-script.test.ts`
- **证据**：`docs/changes/20261207-smartpack-saas-backend/compose-tls-acceptance.md`（旧版记录的问题与 §5.1 复核）；`merge-acceptance.md`；`review-13.md` §e；提交 `73d8ba8`；回归 `server/db/deploy-script.test.ts` 的「exits non-zero with probe diagnostics when the HTTPS health probe keeps failing」「exits non-zero with container diagnostics when web crashes during startup」「falls back to health polling when --wait is unsupported and exits 0 only when containers are healthy」。

### [2026-12-19] 非默认数据库应用角色在独立迁移路径缺少授权（硬编码 `smartpack_app`）
- **触发场景**：用非默认 `POSTGRES_APP_USER`（例如验收用的 `sp_app_f6`）或全新数据库角色直接执行 `server/db/migrate.ts` / `0001_init.sql`，而不是经生产 Compose 首次初始化。
- **现象与根因**：`server/db/migrations/0001_init.sql:415-423` 的授权块只检查并向 `smartpack_app` 授权（`GRANT USAGE ON SCHEMA`、`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES`、`ALTER DEFAULT PRIVILEGES ... TABLES`），且不含 `CONNECT` 与序列权限。P0-1 用全新非默认角色跑实库门禁时，必须先手工补齐 `GRANT CONNECT`、`USAGE`、表/序列 `SELECT/INSERT/UPDATE/DELETE` 与 `ALTER DEFAULT PRIVILEGES`（生产容器新库则由 `deploy/postgres-init.sql:38-43` 按 `POSTGRES_APP_USER` 参数化授权，因此不受影响）。
- **明确规则（以后必须怎么做）**：
  - 新库必须使用正式初始化入口创建全新专用受限角色，再由显式同库不同身份配置执行迁移；不得用测试或部署手工补 GRANT 换绿灯。
  - 权限按实际 SQL 逐表逐操作维护；当前18表46项允许，26项拒绝，不授迁移表或未来对象。旧0001保持原文，仅事务内精确抵消本次新增权限；既有漂移另行只读报告与审批。
  - 测试制造历史损坏等管理夹具使用管理连接；业务请求始终使用运行连接。运行角色没有 DELETE solve_tasks，负例应为42501。
  - 迁移拥有者与运行身份分离；已有身份无法证明用途、属性和凭据时选新专用身份，不自动接管或改密。
- **影响范围**：`server/db/migrations/`、`deploy/postgres-init.sql`、实库门禁/部署
- **证据**：`docs/changes/20261207-smartpack-saas-backend/pg16-gate.md` §3（手工授权语句）与 §续「0001_init.sql 授权块仅写死 smartpack_app」；`server/db/migrations/0001_init.sql:415-423`；`deploy/postgres-init.sql:38-43`；`merge-acceptance.md` §2/§4（`sp_app_f6` 属性实测）。

### [2026-12-19] `npm audit` 的 critical 告警要看依赖是否在运行时镜像中可达
- **触发场景**：依赖审计出现 critical/high（尤其是 devDependency 或传递依赖），需要判断是否阻断发布、是否立即升级。
- **现象与根因**：`review-13.md` 实测 `npm audit` 全量报 2 critical（`vite@8.3.5` GHSA-p4f5-76q4-ffq7；`cross-spawn@7.0.6` GHSA-ghv9-86vm-4v8m），`npm audit --omit=dev` 报 1 critical（`cross-spawn`，链路 `@react-three/drei` → `cross-env@7.0.3` → `cross-spawn@7.0.6`）。逐条追溯后：web 镜像最终阶段是 `nginx:1.27-alpine`，`vite` 只在构建期使用且开发服务器不暴露外网；API 入口只有 `node dist-server/index.mjs`（esbuild 打包，`packages=external` 仅加载运行时必需包），代码从不 import `drei`/`cross-env`/`cross-spawn`，且该注入漏洞仅在 Windows 经 `cross-env` CLI 触发，Linux 生产镜像不可达。
- **明确规则（以后必须怎么做）**：
  - 对每条 critical/high 记录**依赖路径 + 是否在最终运行时镜像 + OS/入口可达性**，据此给出「是否阻断运行时」结论；不能只看计数，也不能无依据忽略。
  - 不擅自升级依赖（`AGENTS.md` 要求人工确认）；在复审报告中给出明确的升级建议（`vite >= 8.3.7`、`cross-spawn >= 7.1.1` 或 `overrides`）与复验命令，另开依赖切片处理。
  - 审计后复跑 `npm ci && npm audit && npm run typecheck && npm test && npm run build && npm run build:server` 及 `docker compose build`。
- **影响范围**：`package.json`/`package-lock.json`、`deploy/Dockerfile.*`、依赖安全/发布评审
- **证据**：`docs/changes/20261207-smartpack-saas-backend/review-13.md` §d（含实测命令、GHSA、路径与影响评估）；`merge-acceptance.md`；`docs/changes/20261207-smartpack-saas-backend/compose-tls-acceptance.md` 的构建期 npm audit 观察。
