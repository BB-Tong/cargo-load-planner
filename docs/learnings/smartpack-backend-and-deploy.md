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
  - 权限按实际 SQL 逐表逐操作维护；当前18表46项允许，26项拒绝，不授迁移表或未来对象。旧0001保持原文，仅对字节核实的原版与唯一尾块用 SAVEPOINT 隔离后 `ROLLBACK TO`/`RELEASE` 抵消本事务尾块效果，绝不靠跨会话前后差集 `REVOKE`；既有漂移只读报告，目标危险权限拒绝而不自动回收。
  - 测试制造历史损坏等管理夹具使用管理连接；业务请求始终使用运行连接。运行角色没有 DELETE solve_tasks，负例应为42501。
  - 迁移拥有者与运行身份分离；已有身份无法证明用途、属性和凭据时选新专用身份，不自动接管或改密。
- **影响范围**：`server/db/migrations/`、`deploy/postgres-init.sql`、实库门禁/部署
- **证据**：`docs/changes/20261207-smartpack-saas-backend/pg16-gate.md` §3（手工授权语句）与 §续「0001_init.sql 授权块仅写死 smartpack_app」；`server/db/migrations/0001_init.sql:415-423`；`deploy/postgres-init.sql:38-43`；`merge-acceptance.md` §2/§4（`sp_app_f6` 属性实测）。

### [2026-12-26] 0001 尾授权块用 SAVEPOINT 抵消，迁移前只读漂移不等于静默回收
- **触发场景**：首次迁移已应用（含默认名 `smartpack_app`）后切换新专用角色，或迁移前存在他人并发授权/不同 owner 哨兵/旧默认 ACL。
- **现象与根因**：旧实现用事务前后目录 ACL 差集跨会话推断并 `REVOKE`，会把并发外部授权误判为 0001 新增，且无法正确处理不同 owner 下 superuser `GRANT` 记入对象 owner 的 grantor。目标角色若带未列 DML/default ACL/DB CREATE/grant option，只 `console.warn` 后照常迁移会扩大运行权限；初始化若把事务前、回滚与 COMMIT 后连通失败合并成“未修改”会误导运维。
- **明确规则（以后必须怎么做）**：
  - `0001_init.sql` 不改字节（SHA256 `bfbc1f95cca0362e39ac2fc5d1426d3a44f252df7aed3d8568fa51f3c7c57b45`）；仅对核实原版与完整唯一尾块按原文执行 DDL，尾块前建 `SAVEPOINT legacy_authorization`，执行原文、记录脱敏差异、`ROLLBACK TO` 与 `RELEASE`，再用完整目录快照证明前后一致。非原版 `0001_init.sql` 或无法确认边界时写入前失败。
  - 写入前只读漂移检查覆盖目标/旧角色、PUBLIC 默认与显式项、数据库/模式、无关对象/哨兵、序列、列、默认 ACL 与 grant option；目标危险权限（DB CREATE、grant option、未列 DML、默认 ACL 预授、迁移表、危险属性/成员/所有权）拒绝且不自动回收。旧 `smartpack_app` 官方历史宽表/序列 DML、默认 ACL 与所有权仅报告保留需 Owner 维护，不阻断干净新角色；旧角色转授权/危险属性仍阻断。
  - 授权前先核实真实 `WITH GRANT OPTION`（数据库 CONNECT、模式 USAGE、18表46操作）；不预授未来对象/序列。PUBLIC 默认 TEMP/CONNECT 与 public USAGE 记为默认基线，显式危险 PUBLIC 授权拒绝但不全局 REVOKE。
  - `initializeRole` 分阶段报告事务前（无修改）、已确认回滚（无提交变更）、COMMIT 后连通失败/回滚未确认（可能已提交及恢复方式），并记录脱敏 ACL/默认 ACL/数据库/模式/PUBLIC/owner/角色属性差异；空 `schema_migrations` 残留记录并安全重入。
  - 正式空库入口仅源仓 CLI 与 Compose 首次初始化；API 运行镜像不含初始化 CLI。共享 psql 路径仅首次建角，既有无 OID 用途注释/他库用途/危险属性角色拒绝且不改密；`AUTO_MIGRATE_ON_BOOT=false` 仍需显式双身份与正式角色且预先迁移，启动只读核验无旁路。
- **影响范围**：`server/db/migrate.ts`、`server/db/initializeRole.ts`、`server/db/authorization.ts`、`server/db/legacyMigration.ts`、`deploy/postgres-init.sql`、`server/db/rolePermissions.test.ts`
- **证据**：`docs/changes/smartpack-closure-a/evidence.md`（第二轮整改）；实库并发屏障/不同 owner/权限不足/阶段失败/共享 psql 验证。

### [2026-12-19] `npm audit` 的 critical 告警要看依赖是否在运行时镜像中可达
- **触发场景**：依赖审计出现 critical/high（尤其是 devDependency 或传递依赖），需要判断是否阻断发布、是否立即升级。
- **现象与根因**：`review-13.md` 实测 `npm audit` 全量报 2 critical（`vite@8.3.5` GHSA-p4f5-76q4-ffq7；`cross-spawn@7.0.6` GHSA-ghv9-86vm-4v8m），`npm audit --omit=dev` 报 1 critical（`cross-spawn`，链路 `@react-three/drei` → `cross-env@7.0.3` → `cross-spawn@7.0.6`）。逐条追溯后：web 镜像最终阶段是 `nginx:1.27-alpine`，`vite` 只在构建期使用且开发服务器不暴露外网；API 入口只有 `node dist-server/index.mjs`（esbuild 打包，`packages=external` 仅加载运行时必需包），代码从不 import `drei`/`cross-env`/`cross-spawn`，且该注入漏洞仅在 Windows 经 `cross-env` CLI 触发，Linux 生产镜像不可达。
- **明确规则（以后必须怎么做）**：
  - 对每条 critical/high 记录**依赖路径 + 是否在最终运行时镜像 + OS/入口可达性**，据此给出「是否阻断运行时」结论；不能只看计数，也不能无依据忽略。
  - 不擅自升级依赖（`AGENTS.md` 要求人工确认）；在复审报告中给出明确的升级建议（`vite >= 8.3.7`、`cross-spawn >= 7.1.1` 或 `overrides`）与复验命令，另开依赖切片处理。
  - 审计后复跑 `npm ci && npm audit && npm run typecheck && npm test && npm run build && npm run build:server` 及 `docker compose build`。
- **影响范围**：`package.json`/`package-lock.json`、`deploy/Dockerfile.*`、依赖安全/发布评审
- **证据**：`docs/changes/20261207-smartpack-saas-backend/review-13.md` §d（含实测命令、GHSA、路径与影响评估）；`merge-acceptance.md`；`docs/changes/20261207-smartpack-saas-backend/compose-tls-acceptance.md` 的构建期 npm audit 观察。
