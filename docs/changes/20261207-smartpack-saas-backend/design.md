# 技术设计（Design）：SmartPack KD 独立闭环全栈后端、认证权限与数据固化

- **对应提案**：`./proposal.md`（Status: `Approved`）
- **已读关联文档**：
  - `AGENTS.md`
  - `docs/WORKFLOW.md`
  - `docs/smartpack/README.md`、`docs/smartpack/01-architecture-blueprint.md`
  - `checklists/saas-release-checklist.md`
  - 源码现状：`src/main.tsx`、`src/smartpack/{SmartPackApp.tsx,types.ts,store.ts,engine.ts,plannerBridge.ts,pages/*.tsx}`、`deploy/*`、`vite.config.ts`、`tsconfig.json`、`package.json`

---

## 1. 改动全景与受影响文件

采用 **全栈同源 TypeScript 架构（Node.js 24 + Fastify + PostgreSQL 16 原生 RLS）**：在同一仓库新增 `server/` 目录，直接复用现有 `src/smartpack/{types,engine,seedData}.ts` 纯 TS 计算层，不引入多语言拆分与重复算法实现，同时保持根目录原有前端门禁命令（`npm run typecheck && npm test && npm run build`）完全兼容。

| 分层 | 拟新增 / 修改文件 | 职责说明 |
| :--- | :--- | :--- |
| **纯计算层（修复 DOM 泄漏）** | `src/smartpack/engine.ts`、`src/smartpack/csvDownload.ts`（新）、`src/smartpack/engine.test.ts`（新） | 将 `engine.ts` 末尾 `exportContainerStepsCsv` 中的 `Blob`/`document` 剥离到 `csvDownload.ts`，在 `engine.ts` 暴露纯函数 `buildContainerStepsCsv()`，确保 Node 与 Worker 零 DOM 依赖 |
| **后端底座与 DB / RLS** | `tsconfig.server.json`（新）、`server/config/env.ts`、`server/db/pool.ts`、`server/db/migrations/0001_init.sql` & `0001_init.down.sql`、`server/db/migrate.ts`、`server/db/seed.ts`、`server/index.ts` | 环境变量校验、PostgreSQL 连接池与 `withTenantTx(orgId, fn)` RLS 事务上下文封装、可回滚 SQL 迁移与空库种子初始化 |
| **认证、RBAC 与后台管理** | `server/auth/{password.ts,jwt.ts}`、`server/middleware/auth.ts`、`server/routes/{auth.ts,admin.ts}` | `crypto.scrypt` 强哈希、`jose` JWT + HttpOnly Cookie + Refresh Token 轮换与吊销、4 角色 RBAC + 品牌范围校验、用户管理、系统阈值配置与审计日志 |
| **业务 API 与同源算柜引擎** | `server/services/{packingWorker.ts,csvImport.ts}`、`server/routes/{masterData.ts,orders.ts,plans.ts,integration.ts}` | Node `worker_threads` 超时可控算柜（复用 `src/smartpack/engine.ts`）、3D 草稿服务端物理二次复验、方案版本快照与回滚、乐观锁 `409`、CSV 批量导入与复盘日志 |
| **前端 API 层与认证/后台 UI** | `src/main.tsx`、`src/smartpack/api/client.ts`（新）、`src/smartpack/pages/{LoginPage.tsx,AdminSystemPage.tsx}`（新）、`src/smartpack/components/ChangePasswordModal.tsx`（新）、`src/smartpack/SmartPackApp.tsx` | 统一入口（移除 `?mode=legacy` 分支）、登录与改密、移除模拟角色/品牌下拉框、`BIZ_ADMIN` 后台页（用户/阈值/审计）、401 刷新与断网草稿 `sessionStorage` 保护 |
| **前端业务页与 Store 接入** | `src/smartpack/store.ts`、`src/smartpack/types.ts`、`src/smartpack/pages/{OrdersPage.tsx,Workbench3DPage.tsx,MasterDataPage.tsx,IntegrationAndSystemPage.tsx}` | Store 全量改为后端 API 驱动；订单页补手工建单/编辑/CSV 导入/空态引导；3D 工作台接入版本历史与回滚、乐观锁冲突提示、`SELECTED`/只读锁 |
| **双语词典与测试** | `src/i18n/{zh.ts,en.ts}`、`vite.config.ts`、`server/**/*.test.ts`（新） | 同步补充中英文键并通过 `i18n.test.ts`；Vitest 纳入 `server/**/*.test.ts` 覆盖鉴权、RBAC、RLS、乐观锁、阈值拦截、版本回滚与 CSV 边界 |
| **私有化部署套件** | `deploy/{Dockerfile.web,Dockerfile.api,docker-compose.yml,nginx.conf,postgres-init.sql,.env.example,deploy.sh}` | 一键 `docker compose up -d` 拉起 Nginx 前端（反代 `/api/`）+ TS 后端 + PostgreSQL（含非超级用户 `smartpack_app` 确保 RLS 强制生效） |

---

## 2. 数据契约、PostgreSQL 表结构与迁移策略

### 2.1 类型与单位核对
- `src/domain/types.ts` **无破坏性改动**，物理与 3D 场景内部仍严格使用公制 `m / kg / L / km`；SmartPack 业务层沿用现有 `mm / kg / m³` 契约，并在 `plannerBridge.ts` 统一换算为 `m`。
- `src/smartpack/types.ts` 仅做增量向后兼容扩展：
  - 新增 `AuthUser`、`SystemThresholds`、`PlanVersionSummary`、`PlanVersionDetail`、`AuditLogEntry`、`NavPageId` 扩展 `'admin'`；
  - `KdOrder`、`LoadingUnit`、`LoadingPlanCandidate` 增量添加可选 `version?: number` 与 `currentVersionNo?: number`（兼容现有单元测试与种子对象）。

### 2.2 PostgreSQL 核心表设计（`0001_init.sql`）

所有租户业务表均强制携带 `organization_id UUID NOT NULL REFERENCES organizations(id)`，并启用 PostgreSQL 原生行级安全（`ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`）。

1. **组织、认证与系统配置**
   - `organizations`：`id (PK)`, `code (UNIQUE)`, `name`, `status`, `created_at`, `updated_at`
   - `users`：`id (PK)`, `organization_id`, `username`, `display_name`, `password_hash`, `role_code` (`BIZ_ADMIN | LOAD_PLANNER | PACK_ENG | OPERATOR`), `allowed_brands TEXT[]`, `status` (`ACTIVE | DISABLED`), `must_change_password BOOLEAN`, `external_sso_sub TEXT NULL`（预留 SSO）, `last_login_at`, `created_at`, `updated_at`, `UNIQUE(organization_id, username)`
   - `auth_refresh_tokens`：`id (PK)`, `organization_id`, `user_id`, `token_hash (UNIQUE)`, `expires_at`, `revoked_at`, `created_at`
   - `system_thresholds`：`organization_id (PK)`, `max_pallets_per_solve INT DEFAULT 300`, `solve_timeout_sec INT DEFAULT 30`, `max_csv_file_mb INT DEFAULT 5`, `max_csv_rows INT DEFAULT 1000`, `max_plan_versions INT DEFAULT 20`, `version INT DEFAULT 1`, `updated_by`, `updated_at`
   - `audit_logs`：`id (PK)`, `organization_id`, `actor_user_id`, `actor_username`, `action`, `resource_type`, `resource_id`, `summary`, `payload_json JSONB`, `created_at`
2. **主数据与规则（组织级）**
   - `container_type_specs`：`id`, `organization_id`, `code`, `spec_json JSONB`, `version`, `updated_by`, `updated_at`, `UNIQUE(organization_id, code)`
   - `part_loading_attrs`：`id`, `organization_id`, `part_no`, `brand_code`, `attr_json JSONB`, `version`, `updated_by`, `updated_at`, `UNIQUE(organization_id, part_no)`
   - `ocean_dest_rules`：`id`, `organization_id`, `dest_country`, `shipping_line`, `container_code`, `rule_json JSONB`, `version`, `updated_by`, `updated_at`
   - `org_rule_configs`：`organization_id (PK)`, `loading_rule_json JSONB`, `repack_config_json JSONB`, `version`, `updated_by`, `updated_at`
3. **KD 订单、明细与装柜单元（组织级 + 品牌行级隔离）**
   - `kd_orders`：`id`, `organization_id`, `order_no`, `order_batch_no`, `prod_batch_no`, `ship_batch_no`, `brand_code`, `kd_mode`, `dest_country`, `dest_country_name`, `shipping_line`, `vehicle_model`, `set_qty`, `etd_date`, `plan_status`, `version`, `created_by`, `updated_by`, `created_at`, `updated_at`, `UNIQUE(organization_id, order_no)`
   - `kd_order_items`：`id`, `organization_id`, `order_id (FK)`, `brand_code`, `line_no`, `part_no`, `part_name`, `req_qty`, `packed_qty`, `pallet_no`, `loading_unit_id`, `with_rack_flag`, `bearing_level`, `is_hazmat`, `hazmat_class`, `plan_status`, `created_at`, `updated_at`
   - `loading_units`：`id`, `organization_id`, `order_id (FK)`, `order_no`, `brand_code`, `unit_code`, `unit_name`, `part_summary`, `length_mm`, `width_mm`, `height_mm`, `gross_weight_kg`, `bearing_level`, `bearing_source`, `max_load_on_top_kg`, `allow_yaw_90`, `allow_side_lying`, `load_priority`, `is_hazmat`, `hazmat_class`, `un_number`, `is_irregular`, `plan_status`, `current_plan_id`, `current_container_id`, `version`, `updated_by`, `created_at`, `updated_at`
4. **算柜任务、候选方案与版本快照**
   - `solve_tasks`：`id`, `organization_id`, `task_no`, `brand_code`, `order_ids TEXT[]`, `status` (`RUNNING | COMPLETED | FAILED | TIMEOUT`), `strategy_json JSONB`, `error_message`, `created_by`, `started_at`, `finished_at`
   - `loading_plans`：`id`, `organization_id`, `plan_no`, `task_no`, `brand_code`, `kd_mode`, `dest_country`, `order_ids TEXT[]`, `order_nos TEXT[]`, `candidate_idx`, `strategy_code`, `strategy_label`, `is_recommended`, `veto_flag`, `veto_reason`, `plan_status`, `total_containers`, `total_teu`, `weighted_load_pct`, `min_ctn_load_pct`, `total_cargo_kg`, `unplaced_count`, `unplaced_unit_ids TEXT[]`, `containers_json JSONB`, `rule_hits_json JSONB`, `strategy_snapshot_json JSONB`, `current_version_no INT DEFAULT 1`, `version INT DEFAULT 1`, `created_by`, `updated_by`, `created_at`, `updated_at`
   - `loading_plan_versions`：`id`, `organization_id`, `plan_id (FK)`, `brand_code`, `version_no INT`, `change_type` (`INITIAL_SOLVE | EDIT_3D | REPACK | ROLLBACK | SELECT | VOID`), `change_summary`, `metrics_json JSONB`, `containers_json JSONB`, `unplaced_unit_ids TEXT[]`, `created_by`, `created_by_name`, `created_at`, `UNIQUE(plan_id, version_no)`
5. **集成日志与实绩复盘**
   - `inbound_logs`、`esb_outbound_logs`、`actual_loading_records`（均带 `organization_id` 与 `brand_code`）

### 2.3 PostgreSQL RLS 与迁移/回滚方案
- **双重数据库角色**：`deploy/postgres-init.sql` 创建迁移拥有者角色（`smartpack_admin`）与应用运行时非超级用户角色（`smartpack_app`）。后端运行连接使用 `smartpack_app`，确保 PostgreSQL RLS 策略**绝不会被超级用户绕过**。
- **RLS 策略模板**：每张租户表绑定统一策略：
  ```sql
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  ```
- **事务级上下文注入**：`withTenantTx(orgId, fn)` 在事务首句执行 `SELECT set_config('app.current_org_id', $1, true)`（`is_local = true` 事务提交/回滚自动失效，杜绝连接池串租户）。
- **可回滚迁移**：采用带版本记录表 `schema_migrations` 的纯 SQL 迁移（`0001_init.sql` + `0001_init.down.sql`），严格禁止线上隐式破坏性 `DROP`；生产变更前通过 `pg_dump` 备份，必要时可执行回滚脚本或快照恢复。

---

## 3. 纯计算层、服务端鉴权与 API 契约设计

### 3.1 跨层调用链与同源计算隔离
- **浏览器 3D 实时交互**：`Workbench3DPage` → `SmartPackViewport` → `src/smartpack/engine.ts`（`validateUnitMove` / `evaluateContainer`）实时红框反馈，延迟 `< 16ms`。
- **服务端权威算柜**：`POST /api/v1/plans/solve` → 事务检查权限、品牌归属、活跃算柜防重、动态阈值 `max_pallets_per_solve` → 在 Node `worker_threads` 中执行 `src/smartpack/engine.ts#solveBatch3Candidates`（超时 `solve_timeout_sec` 立即 `worker.terminate()` 并返回 `504`） → 事务落库 3 套方案 + `v1` 版本快照 + 更新订单/托盘状态。
- **3D 精调保存二次复验**：`PUT /api/v1/plans/:id/draft` → 校验非 `SELECTED`/`VOIDED` + 校验乐观锁 `expectedVersion === plan.version`（冲突返回 `409`） → 服务端复用 `evaluateContainer` & `validateUnitMove` 重算体检指标并拦截越界/重叠/违背硬约束的非法请求（`422`） → 递增 `version` 与 `current_version_no`，写入新版本快照，按 `max_plan_versions` 清理最旧非选定快照。
- **Node/Worker 纯净性确认**：拆分 `exportContainerStepsCsv` 后，`src/domain/`、`src/physics/`、`src/rules/`、`src/packing/`、`src/sim/` 与 `src/smartpack/engine.ts` 100% 零 `window` / `document` / React / Three.js 渲染副作用。

### 3.2 认证、RBAC 与 API 契约清单（前缀 `/api/v1`）
- **凭证机制**：Access Token（15 分钟）与 Refresh Token（7 天，DB 仅存 SHA-256 哈希）均通过 `HttpOnly; SameSite=Lax; Path=/api` Cookie 传输；登录接口施加频率限制（防暴力破解）；用户被禁用或登出时立即吊销其 Refresh Token。
- **不信任前端透传**：`req.auth = { userId, orgId, role, allowedBrands }` 仅从校验后的 Token 与用户实时状态构建，任何请求体/Query 中的 `organization_id` 或 `role` 字段全部忽略。
- **系统阈值服务端硬上限（Hard Caps）**：防管理员误配拖垮服务端或浏览器 3D：
  - `maxPalletsPerSolve`: `10 ~ 1000`（默认 `300`）
  - `solveTimeoutSec`: `5 ~ 120`（默认 `30`）
  - `maxCsvFileMb`: `1 ~ 20`（默认 `5`）
  - `maxCsvRows`: `10 ~ 5000`（默认 `1000`）
  - `maxPlanVersions`: `1 ~ 100`（默认 `20`）
- **核心路由分组**：
  - `GET /health`（公开，校验 DB 连通）
  - `POST /auth/login`、`POST /auth/refresh`、`POST /auth/logout`、`GET /auth/me`、`POST /auth/change-password`
  - `GET|POST /admin/users`、`PATCH /admin/users/:id`、`POST /admin/users/:id/reset-password`、`GET|PUT /admin/thresholds`、`POST /admin/seed-demo`、`GET /admin/audit-logs`（仅 `BIZ_ADMIN`）
  - `GET /master-data`、`PUT /master-data/containers/:code`、`POST /master-data/parts`、`PUT /master-data/parts/:partNo`、`PUT /master-data/rules`、`POST|PUT /master-data/ocean-rules`（读：全员；写：`BIZ_ADMIN`、`PACK_ENG`）
  - `GET|POST /orders`、`PUT /orders/:id`、`POST /orders/:id/units`、`PUT /units/:id`、`GET /orders/import-template`、`POST /orders/import-csv`（读：按授权品牌全员；写：`BIZ_ADMIN`、`LOAD_PLANNER` 授权品牌）
  - `GET /plans`（`OPERATOR` 仅见 `SELECTED`）、`POST /plans/solve`、`PUT /plans/:id/draft`、`POST /plans/:id/repack-container`、`POST /plans/:id/repack-order`、`GET /plans/:id/versions`、`POST /plans/:id/versions/:versionNo/rollback`、`POST /plans/:id/select`、`POST /orders/:id/void-plans`、`POST /plans/:id/void-containers`、`GET /plans/:id/containers/:containerId/steps.csv`
  - `GET /integration/overview`、`POST /integration/mock-order`、`POST /integration/actual-records`

---

## 4. Three.js 渲染、坐标系、断网草稿与静态资源设计

- **坐标系映射核对**：所有 3D 视口渲染与拖拽继续复用 `SmartPackViewport.tsx`、`plannerBridge.ts` 及 `src/scene/coords.ts` 完成 Z-up ↔ Y-up 映射，本次**不改动 `src/scene/coords.ts` 与任何坐标翻转逻辑**。
- **帧率与显存安全**：3D 工作台维持单柜切换渲染，不在 `useFrame` 内触发 React `setState` 或 API 请求；复用现有 `src/scene/goods/cache.ts` 几何体/材质缓存，避免版本切换与柜切换时显存泄漏。
- **断网 / 会话过期 3D 草稿保护**：当 `editorDraft.dirty === true` 时，自动节流备份到 `sessionStorage`（键名 `smartpack:draft:${userId}:${planId}`）；若提交保存或刷新时遇到断网或 `401` 过期，引导重新登录后检测本地草稿并提示「恢复未保存的 3D 精调草稿 / 放弃」。
- **静态资源路径兼容**：保持 `vite.config.ts` 的 `base: './'` 不变；开发环境通过 `vite.config.ts` 的 `server.proxy['/api']` 转发至本地 TS 后端，生产环境通过 `deploy/nginx.conf` 的 `location /api/` 反向代理至后端容器，API 均使用相对路径 `/api/v1/...`，同时兼容根路径与子路径部署。

---

## 5. 架构取舍、风险与新增依赖确认

### 5.1 关键方案取舍
1. **原生 `pg` + 纯 SQL 迁移 vs ORM（Prisma / Drizzle）**：选用 `pg` + 纯 SQL，避免 Prisma 原生二进制引擎在 Alpine Docker 的构建复杂度，同时使 PostgreSQL RLS 事务注入（`set_config(..., true)`）与可审阅/可回滚 SQL 迁移（`AGENTS.md` §5.2）完全透明可控。
2. **Node 内置 `crypto.scrypt` vs `bcrypt`/`argon2`**：零 C++ `node-gyp` 编译依赖，跨 macOS Apple Silicon 与 Linux Alpine 容器行为 100% 一致，且满足 OWASP 强密码哈希标准。
3. **Node `worker_threads` 执行算柜 vs 主线程同步执行**：避免大托盘批次（如 300 托）阻塞 Fastify HTTP 事件循环，同时能精确落地后台可配的 `solve_timeout_sec` 硬中止保护。
4. **同仓库 `server/` vs 拆分为多包 Monorepo**：直接新增 `server/` 并通过 `tsconfig.server.json` + `esbuild` 打包，零改动既有前端目录与 16 套 Vitest 路径，改造成本最低、风险最小。

### 5.2 已知风险与降级预案
- **并发算柜防重**：通过 PostgreSQL 事务级排他锁（`pg_advisory_xact_lock` 按 `organization_id + order_id`）检查是否存在 `RUNNING` 状态任务，防止双窗口毫秒级并发点击产生重复任务；若后端进程异常重启，启动时将残留超时的 `RUNNING` 任务自动标记为 `FAILED` 释放锁。
- **大 CSV 导入内存风险**：`@fastify/multipart` 在流读取阶段即按 `maxCsvFileMb` 限制请求体大小，解析后超过 `maxCsvRows` 立即拒收，防止大文件打爆内存。
- **Vitest 后端测试依赖 DB 风险**：后端单元测试分为两层——纯逻辑/鉴权/校验/Mock DB 契约测试在无外部 PG 时亦可全量通过 `npm test`；同时提供完整 PostgreSQL RLS 集成测试脚本（检测到 `TEST_DATABASE_URL` 或在 Docker Compose 环境自动全量执行实库 RLS 越权验证）。

### 5.3 需人工确认的新增依赖清单（`AGENTS.md` §4.7 & §6.4）

本次引入后端服务需要通过 `npm install` 新增以下轻量、无原生 C++ 编译依赖的纯 JS/TS 包（请确认后我再执行安装）：

| 包名 | 类型 | 用途说明 |
| :--- | :---: | :--- |
| `fastify` | dependencies | 高性能 TypeScript 友好 HTTP 框架 |
| `@fastify/cookie` | dependencies | HttpOnly 会话 Cookie 读写 |
| `@fastify/cors` | dependencies | 开发/跨域安全头控制 |
| `@fastify/multipart` | dependencies | 流式 CSV 文件上传与体积限制 |
| `@fastify/rate-limit` | dependencies | 登录与敏感接口防暴力破解限流 |
| `pg` | dependencies | PostgreSQL 官方驱动，精准控制 RLS 事务 |
| `zod` | dependencies | 请求体、环境变量、CSV 与阈值强类型校验 |
| `jose` | dependencies | 标准 JWT 签发/校验（零原生依赖，预留 OIDC/SSO JWKS） |
| `@types/pg` | devDependencies | `pg` TypeScript 类型定义 |
| `tsx` | devDependencies | 本地开发热运行 TS 后端与迁移/种子脚本 |
| `esbuild` | devDependencies | 生产打包 `server/` 与共享纯 TS 引擎为独立 ESM 产物 |
