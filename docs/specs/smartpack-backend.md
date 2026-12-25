# 模块规格文档（Module Spec）：`smartpack-backend`（SmartPack KD 后端、认证权限与私有化部署）

> **定位**：本文件记录 **SmartPack KD 独立闭环全栈版后端**（`server/` + `deploy/` + `src/smartpack/api/client.ts`）当前已上线/已确认的真实系统状态（Single Source of Truth）。每次变更归档时同步更新，保持精简准确。

- **最后更新**：`2026-12-26`
- **关联代码目录**：
  - 服务端核心：`server/`（`app.ts`、`index.ts`、`config/`、`db/`、`auth/`、`middleware/`、`routes/`、`services/`）
  - 数据库迁移：`server/db/migrations/0001_init.sql`、`0001_init.down.sql`
  - 前端 API 客户端：`src/smartpack/api/client.ts`
  - 私有化部署：`deploy/`（`Dockerfile.web`、`Dockerfile.api`、`docker-compose.yml`、`nginx.conf`、`postgres-init.sql`、`deploy.sh`、`.env.example`）
- **关联经验库**：
  - `docs/learnings/smartpack-backend-and-deploy.md`（`deploy.sh` 探针退出码、`npm audit` 可达性评估、非默认 DB 角色授权缺口）
  - `docs/learnings/smartpack-engine-and-workbench.md`（跨宿主 locale 漂移的规范化排序、草稿回写闭包陈旧）
- **关联变更归档**：`docs/changes/20261207-smartpack-saas-backend/`（`design.md`、`merge-acceptance.md`、`pg16-gate.md`、`compose-tls-acceptance.md`、`review-*.md`）

---

## 1. 模块职责与业务边界

- **核心职责**：为 SmartPack KD 提供唯一业务数据源与权威计算——Fastify HTTP API、认证与刷新轮换、RBAC/品牌范围、PostgreSQL 16 租户级 RLS、同源 Node Worker 算柜（复用 `src/smartpack/engine.ts`）、3D 草稿服务端二次复验与版本快照、CSV 导入/步骤表导出、审计日志，以及一套一键拉起全栈的私有化 Docker Compose 部署套件。
- **不负责（Boundaries）**：
  - 不在服务端渲染 UI 或执行 Three.js；3D 交互与物理反馈在浏览器 `src/smartpack/` 中完成，但保存/算柜必须经服务端复验。
  - 不复刻装箱/物理算法：服务端与 Worker 始终导入 `src/smartpack/engine.ts`，不维护第二套实现。
  - 不信任前端透传的 `organization_id`、角色、品牌；一律以校验后的 Token / 用户行 / `req.auth` 为准。
  - 生产环境禁止破坏性删表迁移（`migrate.ts` 生产环境硬拦截 `--down`）。

---

## 2. 业务规则与系统不变量（Invariants）

1. **租户隔离双层兜底**：所有租户表均带 `organization_id` 并启用 `ENABLE + FORCE ROW LEVEL SECURITY`；数据访问必须经 `withTenantTx(pool, orgId, fn)`，其在事务首句执行 `SELECT set_config('app.current_org_id', $1, true)`（`is_local = true`，事务结束失效）；应用角色必须为 `NOSUPERUSER NOBYPASSRLS`。
2. **身份只来自服务端校验**：`req.auth` 由 `requireAuth` 校验 Access Token + 查询 `users` 当前行（`status = 'ACTIVE'`、`version` 与 Token `ver` 一致）后构建；不得读取请求体/Query/Header 中的 `organization_id`/角色/品牌。
3. **页面会话绑定**：同源共享 Cookie 下，非 `/api/v1/auth/*` 的浏览器请求必须携带 `x-sp-page-session` 头（签名 Token，绑定 userId/orgId/role/allowedBrands）；缺失返回 `401 PAGE_SESSION_REQUIRED`，身份不一致返回 `401 SESSION_IDENTITY_MISMATCH`。Token 只走请求头，禁止落入 URL/访问日志。
4. **首次/重置改密强制**：`users.must_change_password = true` 时，除 `/auth/change-password`、`/auth/logout`、`/auth/me` 外一律 `403 PASSWORD_CHANGE_REQUIRED`。
5. **RBAC 与品牌范围**：角色为 `BIZ_ADMIN | LOAD_PLANNER | PACK_ENG | OPERATOR`；写业务（订单/托盘/算柜/草稿/选定/作废/实绩）限 `BIZ_ADMIN`、`LOAD_PLANNER` 且订单/方案品牌必须在 `allowedBrands` 内（否则 `403 FORBIDDEN_BRAND`）；主数据写限 `BIZ_ADMIN`、`PACK_ENG`；后台管理仅 `BIZ_ADMIN`；`OPERATOR` 仅见 `SELECTED` 方案。
6. **刷新会话原子轮换**：Access Token 15 分钟（`ACCESS_TTL_SEC`）、Refresh Token 7 天（`REFRESH_TTL_SEC`，DB 仅存 SHA-256 哈希）；`/auth/refresh` 在同一用户行锁 `lockSessionUser` 下原子吊销旧 Refresh 并签发新对，旧 Refresh 重放返回 `401 REFRESH_CONFLICT`；改密/重置/禁用立即吊销该用户全部 Refresh 并递增 `users.version` 使旧 Access 立即 `TOKEN_INVALID`。登出/禁用/重置路径遵守锁顺序 `users` 行 → `auth_refresh_tokens`。
7. **乐观锁**：方案写操作必须提交 `expectedVersion`；与 `loading_plans.version` 不一致返回 `409 OPTIMISTIC_LOCK_CONFLICT`（不落库）。不同 409 共享状态码但错误码不同，客户端必须按 `error.code` 分流（见 §4）。
8. **状态锁与订单锁**：`SELECTED | PARTIAL_VOID | VOIDED` 方案禁止草稿保存/重排/回滚（`409 PLAN_LOCKED`）；当关联订单已 `SELECTED` 或存在共享订单的其他 `SELECTED`/生效 `PARTIAL_VOID` 方案时，保存/重排/回滚/选定返回 `409 ORDER_ALREADY_SELECTED`（`assertOrdersNotSelected`）。
9. **算柜任务互斥与回收**：`solve_tasks` 状态 `RUNNING | COMPLETED | FAILED | TIMEOUT`；按 `organization_id + order_ids` 事务级 advisory lock 防并发重复算柜；Worker 超时（`solve_timeout_sec`）`worker.terminate()` 并记 `TIMEOUT`，返回 `504 SOLVE_TIMEOUT`；陈旧/孤儿 `RUNNING` 任务在服务启动或新请求时回收为 `FAILED`，避免锁死。
10. **服务端权威复验**：`PUT /plans/:id/draft`、单柜/整单重排、版本回滚在写入前用同一 `engine.ts`（`evaluateContainer` / `validateUnitMove` / `repackSingleContainer`）重算体检；非法布局/硬约束失败返回 `422`（如 `HARD_CONSTRAINT_FAILED` / `PHYSICAL_VALIDATION_FAILED`）且不写库。
11. **主数据与策略同源**：`masterInputsFingerprint` / `canonicalJson` 用码元序（`compareCodeUnits`）而非宿主 `localeCompare`；保存草稿与重排会校验主数据输入未变（变更可触发 `STALE_PLAN_INPUTS` 阻断）。
12. **阈值硬上限**：`system_thresholds` 由 `BIZ_ADMIN` 配置并经边界校验：`maxPalletsPerSolve` 10–1000、`solveTimeoutSec` 5–120、`maxCsvFileMb` 1–20、`maxCsvRows` 10–5000、`maxPlanVersions` 1–100。
13. **部署安全**：直接空库正式入口为源仓 CLI `npm run db:migrate -- --initialize-role` 与 Compose 首次初始化 `deploy/postgres-init.sql`；API 运行镜像不含初始化 CLI（未扩镜像）。共享 psql 路径仅首次建角，既有角色仅接受当前库 OID 用途注释并校验属性/成员/所有权，无法验证的存量身份拒绝且不自动改密或接管；CLI 额外验证既有角色凭据与前后漂移。迁移对核实的原版 `0001_init.sql` 用 SAVEPOINT 隔离并回滚尾块宽授权，写入前做只读漂移检查，危险升级（DB CREATE、grant option、未列 DML、默认 ACL 预授、迁移表访问、危险属性/成员/所有权）拒绝且不自动回收；旧默认角色正常历史宽表/序列授权仅报告保留。`AUTO_MIGRATE_ON_BOOT=false` 仍要求显式双身份/双 URL、正式初始化的专用角色并预先完成迁移，启动只读核验且无旁路。哈希/契约与阶段错误区分见 `docs/changes/smartpack-closure-a/design.md`；`deploy.sh` **fail-closed**——三容器须 `healthy` 且 HTTPS 探针（`--cacert`，禁止 `-k/--insecure`）成功才 `exit 0`，否则打印诊断、保留现场（不 `down`）并 `exit 1`；`nginx.conf` 强制 HTTPS/HSTS（`/healthz` 与探针端点按语义处理），明文 API 拒绝/跳转。
14. **日志脱敏**：结构化日志对 Cookie/Authorization/`x-sp-page-session`/口令/Token 字段统一 `[REDACTED]`；查询串中的敏感键脱敏；CSV 公式注入（`= + - @ \t \r`）在步骤表导出中和。
15. **迁移与备份**：`migrate.ts` 持会话级 advisory lock 串行执行 `server/db/migrations/*.sql`，记录 `schema_migrations`；每步事务化；生产禁止 `--down`；发版前执行 `pg_dump` 并验证可恢复（见 `merge-acceptance.md` §4）。

---

## 3. 核心数据结构与状态流（Domain Types / DB / Store）

### 3.1 PostgreSQL 表结构（`0001_init.sql`，19 张表、17 张业务表强制 RLS）

- **组织/认证/系统**：`organizations`、`users`（`role_code` 四角色、`allowed_brands TEXT[]`、`must_change_password`、`version`）、`auth_refresh_tokens`（`token_hash UNIQUE`、`expires_at`、`revoked_at`）、`system_thresholds`、`audit_logs`。
- **主数据（组织级）**：`container_type_specs`、`part_loading_attrs`、`ocean_dest_rules`、`org_rule_configs`。
- **业务数据**：`kd_orders`、`kd_order_items`、`loading_units`（`current_plan_id`/`current_container_id` 记录占用，`version` 乐观锁）、`solve_tasks`、`loading_plans`（`containers_json`、`strategy_snapshot_json`、`version`、`current_version_no`）、`loading_plan_versions`（`UNIQUE(plan_id, version_no)`，`change_type` ∈ `INITIAL_SOLVE | EDIT_3D | REPACK | ROLLBACK | SELECT | VOID`）。
- **集成/实绩**：`inbound_logs`、`esb_outbound_logs`、`actual_loading_records`。

### 3.2 认证与会话状态流

```
未登录
  └─ POST /auth/login（限流）→ 200 { user, pageSessionToken } + Set-Cookie(access 15m, refresh 7d)
       ├─ must_change_password=true → 业务接口 403 PASSWORD_CHANGE_REQUIRED → POST /auth/change-password
       └─ must_change_password=false → 业务接口（需 x-sp-page-session）
            ├─ Access 过期/无效 → 前端 401 拦截 → POST /auth/refresh（原子轮换）
            │     ├─ 成功：新 access + 新 refresh + 新 pageSessionToken
            │     ├─ 旧 refresh 重放 → 401 REFRESH_CONFLICT（前端清理/重登）
            │     └─ 身份不一致 → 401 SESSION_IDENTITY_MISMATCH
            ├─ logout / 管理员重置密码 / 禁用账号 → 吊销全部 refresh、users.version++ → 旧 access 立即 TOKEN_INVALID
            └─ 会话过期 → 前端跳转登录页并保留 sessionStorage 中的 3D 草稿
```

### 3.3 方案与订单状态流

```
POST /plans/solve
  ├─ 校验品牌/订单未 SELECTED/未超托盘上限/无 RUNNING 任务
  ├─ Worker 运行 solveBatch3Candidates（超时→TIMEOUT/504）
  └─ 落库 3 套候选（loading_plans.plan_status='CANDIDATE'，version=1, current_version_no=1, v1 INITIAL_SOLVE）
        └─ orders.plan_status: UNPLANNED/VOIDED → CANDIDATE

CANDIDATE（可编辑）
  ├─ PUT  /plans/:id/draft（expectedVersion）→ 复验成功 → version+1, current_version_no+1, 新版本 EDIT_3D
  ├─ POST /plans/:id/repack-container | repack-order → version+1, 新版本 REPACK
  ├─ POST /plans/:id/versions/:no/rollback → 复验成功 → version+1, 新版本 ROLLBACK
  ├─ 409 守卫：PLAN_LOCKED / OPTIMISTIC_LOCK_CONFLICT / ORDER_ALREADY_SELECTED
  ├─ POST /plans/:id/select → 仅 CANDIDATE；事务内锁定订单行并复验占用/品牌/参与范围
  │     ├─ 本方案 → SELECTED（版本行 SELECT），托盘 current_plan_id/current_container_id 写入
  │     ├─ 同任务其余候选 → UNSELECTED
  │     └─ 订单 plan_status → SELECTED
  ├─ POST /plans/:id/void-containers（SELECTED/PARTIAL_VOID）
  │     ├─ 全部柜 VOIDED → plan_status='VOIDED'
  │     └─ 部分柜 VOIDED → plan_status='PARTIAL_VOID'（释放对应托盘占用）
  └─ POST /orders/:id/void-plans → 订单关联未作废方案 → VOIDED，释放托盘回 UNPLANNED

SELECTED 方案只读（允许打印/步骤表 CSV/查看）；PARTIAL_VOID / VOIDED 同样只读；
订单级 plan_status 由 reconcileOrdersStatus 在 select/void 后按有效占用重算：
  UNPLANNED | CANDIDATE | SELECTED | PARTIAL_VOID | VOIDED
```

### 3.4 算柜任务状态流

`RUNNING`（插入时由 advisory xact lock + 过期回收检查防重）→ `COMPLETED`（Worker 结果经订单锁 + 主数据指纹复核后落库；失配则整单/单柜回退并释放）｜`FAILED`（校验/复核失败）｜`TIMEOUT`（Worker 超时，`504 SOLVE_TIMEOUT`）。遗留 `RUNNING` 按 `max(solve_timeout_sec*2, solve_timeout_sec+30)` 判定过期并回收。

---

## 4. 模块对外接口 / 交互契约

### 4.1 API 分组（前缀 `/api/v1`，JSON；错误体 `{ error: { code, message, details? } }`）

| 路由组 | 代表端点 | 权限 / 守卫 | 关键错误码 |
| :--- | :--- | :--- | :--- |
| 健康 | `GET /health`、`GET /healthz` | 公开 | — |
| 认证 | `POST /auth/login`、`POST /auth/refresh`、`POST /auth/logout`、`GET /auth/me`、`POST /auth/change-password` | 登录限流；refresh 原子轮换 | `INVALID_CREDENTIALS`、`REFRESH_CONFLICT`、`SAME_PASSWORD`、`CURRENT_PASSWORD_WRONG` |
| 管理 | `GET|POST /admin/users`、`PATCH /admin/users/:id`、`POST /admin/users/:id/reset-password`、`GET|PUT /admin/thresholds`、`POST /admin/seed-demo`、`GET /admin/audit-logs` | `BIZ_ADMIN` | `FORBIDDEN`、`VALIDATION_ERROR` |
| 主数据 | `GET /master-data`、`PUT /master-data/containers/:code`、`POST|PUT /master-data/parts`、`PUT /master-data/rules`、`POST|PUT /master-data/ocean-rules` | 读：全员；写：`BIZ_ADMIN`、`PACK_ENG` | `OPTIMISTIC_LOCK_CONFLICT` |
| 订单/托盘 | `GET|POST /orders`、`PUT /orders/:id`、`POST /orders/:id/units`、`PUT /units/:id`、`GET /orders/import-template`、`POST /orders/import-csv` | 读：授权品牌；写：`BIZ_ADMIN`、`LOAD_PLANNER` | `CSV_ROWS_EXCEEDED`、`CSV_FILE_TOO_LARGE`、`PALLET_LIMIT_EXCEEDED`、`CSV_MISSING_COLUMNS`、`CSV_VALIDATION_ERROR`、`FORBIDDEN_BRAND` |
| 方案 | `GET /plans`、`POST /plans/solve`、`PUT /plans/:id/draft`、`POST /plans/:id/repack-container`、`POST /plans/:id/repack-order`、`GET /plans/:id/versions`、`POST /plans/:id/versions/:versionNo/rollback`、`POST /plans/:id/select`、`POST /orders/:id/void-plans`、`POST /plans/:id/void-containers`、`GET /plans/:id/containers/:containerId/steps.csv` | 写：`BIZ_ADMIN`、`LOAD_PLANNER`；`OPERATOR` 仅见 `SELECTED`；品牌范围；`x-sp-page-session` | `PLAN_LOCKED`、`OPTIMISTIC_LOCK_CONFLICT`、`ORDER_ALREADY_SELECTED`、`HARD_CONSTRAINT_FAILED`、`PHYSICAL_VALIDATION_FAILED`、`SOLVE_TIMEOUT`、`SOLVE_ALREADY_RUNNING`、`PRECHECK_FAILED`、`INVALID_PLAN_STATUS`、`UNPLACED_UNITS_REMAIN` |
| 集成/实绩 | `GET /integration/overview`、`POST /integration/mock-order`、`POST /integration/actual-records` | 读：全员；写：`BIZ_ADMIN`、`LOAD_PLANNER` | `FORBIDDEN` |

### 4.2 前端错误映射契约（`src/smartpack/api/client.ts`）

- `requestJson` 将非 2xx 响应解析为 `ApiError(status, code, translateApiError(code, status, serverMessage, locale, details), details)`。
- 稳定错误码 → i18n 键映射（`API_ERROR_KEY_MAP` + 专用格式化函数）：`ORDER_ALREADY_SELECTED` 保留订单号/方案号（`_DETAIL`）、`HARD_CONSTRAINT_FAILED` 保留柜号/序号/限值、`CSV_ROWS_EXCEEDED`/`CSV_FILE_TOO_LARGE`/`PALLET_LIMIT_EXCEEDED` 保留实测/限值数值；中英文均可用。
- 409 分流契约（F-6 D-4）：`ORDER_ALREADY_SELECTED` 走专属文案（`sp.toast.orderAlreadySelected`、横幅 `sp.workbench.orderSelectedConflict`）；`OPTIMISTIC_LOCK_CONFLICT` / `PLAN_LOCKED` 等其它 409 仍走各自通用冲突文案。

### 4.3 部署脚本契约（`deploy/deploy.sh`）

| 阶段 | 行为 | 失败处理 |
| :--- | :--- | :--- |
| 环境/证书校验 | 校验合成的/既有 TLS 证书 SAN 覆盖 `PUBLIC_HOST`；禁止默认凭据 | 先退出 `exit 1`，不启动栈、不探测 |
| 启动 | 支持时 `docker compose up -d --build --wait --wait-timeout`，否则回退轮询 `compose ps -q` + `docker inspect`；随后显式复核 postgres/api/web 均 `healthy` | 打印 `ps -a` 与三服务日志尾部，保留现场（不 `down`），`exit 1` |
| 探针 | HTTP `/healthz` 与 HTTPS `/api/v1/health`（`--cacert`，必要时 `--connect-to`，绝不 `-k`） | `curl` 缺失/失败/非 200 均 `exit 1` 并输出退出码与 stderr |
| 成功 | 输出入口地址与凭据提示（不打印口令） | `exit 0` |

---

## 5. 门禁命令与验收/回归测试

- **强制门禁（四道）**：`npm run typecheck`（`tsc --noEmit` + `tsc -p tsconfig.server.json --noEmit`）→ `npm test`（Vitest node 环境）→ `npm run build`（前端 `tsc --noEmit && vite build`）→ `npm run build:server`（esbuild 打包 `dist-server/index.mjs` 与 `packingWorkerEntry.mjs`）。
- **单测（无外部 PG 即可通过）**：
  - `server/app.test.ts`、`server/routes/{auth,admin,orders,plans,masterData/...}.test.ts`：鉴权、RBAC、品牌、乐观锁、状态机、阈值、版本、CSV；
  - `server/services/*.test.ts`：Worker 调用、CSV 导入、OceanDest 规则、装箱策略/序列/承重一致性；
  - `server/db/migrate.test.ts`、`server/db/deploy-script.test.ts`（桩 `docker`/`curl` 实跑 `deploy.sh`：SAN 校验、`--cacert`、`--wait`/回退、探针失败退出 1、web 崩溃退出 1）；
  - `server/db/livePgGuard.test.ts`（`REQUIRE_LIVE_PG`、admin-only 与双 URL 语义一致、八文件名单校验）；
  - `server/auth/pageSession.test.ts`；`src/i18n/i18n.test.ts`（键集/参数一致、错误码文案、源码无硬编码 CJK）。
- **实库集成套件（需 `TEST_DATABASE_*`；未设置时本地 `npm test` 自动跳过 57 例，属正常）**：
  - 原八文件：`server/db/migrate.test.ts`、`server/db/rls.integration.test.ts`、`server/routes/orders.concurrency.integration.test.ts`、`server/routes/orders.active-plan-lock.integration.test.ts`、`server/routes/plans.occupancy.integration.test.ts`、`server/routes/plans.solve.integration.test.ts`、`server/routes/auth.concurrency.integration.test.ts`、`server/routes/units.safety.integration.test.ts`；名单 `server/db/livePgTestFiles.json` 与 `scripts/verify-live-pg-report.mjs` 保持不变。
  - 新增权限测试 `server/db/rolePermissions.test.ts`（24 条：SAVEPOINT/并发屏障/不同 owner/危险漂移/默认与非默认矩阵/阶段失败/共享 psql 边界/原型链表与列权限负例等；管理员名动态解析）按 JSON 文件与断言独立核验；不改变八文件强制名单。
  - 实库门禁证据见 `docs/changes/20261207-smartpack-saas-backend/pg16-gate.md`（历史 7/7 套件 44 passed）与 `docs/changes/smartpack-closure-a/evidence.md`（当前隔离 PG16 双全新实例 63 文件 712/712、零跳过）。
- **容器/TLS 验收证据**：`docs/changes/20261207-smartpack-saas-backend/compose-tls-acceptance.md`、`merge-acceptance.md`。

---

## 6. 已知边界与未决项（当前真相）

- 依赖审计：`npm audit` 全量 2 critical / `--omit=dev` 1 critical（`vite@8.3.5`、`cross-spawn@7.0.6`）；当前运行时镜像不可达，升级须另开依赖切片并经人工确认（详见 `review-13.md` §d 与 `docs/learnings/smartpack-backend-and-deploy.md`）。
- `0001_init.sql` 保持原字节（SHA256 `bfbc1f95cca0362e39ac2fc5d1426d3a44f252df7aed3d8568fa51f3c7c57b45`）。正式迁移对字节核实的原版 0001 按原文执行 DDL，并用 SAVEPOINT 隔离尾授权块后 `ROLLBACK TO`/`RELEASE` 只抵消本事务该块效果，再按明确矩阵授权与有效权限核验；无待办仍独立事务协调。写入前只读漂移拒绝目标危险权限（DB CREATE、grant option、未列 DML、默认 ACL/未来转授权、迁移表、无关对象/序列、危险属性/成员/所有权）；旧 `smartpack_app` 既有宽表/序列授权、默认 ACL 与所有权仅报告保留，需 Owner 定向批准维护，不自动撤权。初始化分事务前/回滚/COMMIT 后阶段报告，不虚称未修改；详见 `docs/changes/smartpack-closure-a/`。
- 刷新轮换后旧 Access JWT 在 15 分钟内仍有效（无状态 JWT 设计，`merge-acceptance.md` D-8 观察）；改密/重置/禁用路径已立即失效。
- `pg` 在 `Promise.all` 同 client 查询的弃用告警与 `THREE.Clock` 弃用警告为已知非阻断观察。
- 实库集成套件需在具备 `TEST_DATABASE_*` 的 Pg16 环境运行；当前普通环境 `npm test` 为 654 通过、58 跳过；本轮隔离 PG16（smartpack_admin 与随机管理员两套全新实例，正式 CLI 新建非默认角色、零手工补权）各为全套 63 文件 712/712 通过（0 失败/跳过/todo），原八文件校验退出 0，`rolePermissions.test.ts` 24 条独立断言通过，详见 `docs/changes/smartpack-closure-a/evidence.md`。本轮未运行真实 Docker/CI，不代表 G3/G4 放行。
