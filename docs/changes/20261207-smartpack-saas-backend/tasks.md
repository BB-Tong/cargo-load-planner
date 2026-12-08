# 原子切片执行清单（Tasks）：SmartPack KD 独立闭环全栈后端、认证权限与数据固化

> **执行规则**：
> 1. 每次只执行 **1 个切片**，严禁跳过验证直接做下一片。
> 2. 每个切片结束后必须**接通上下游**（禁止留下未被调用的孤立代码/死代码）。
> 3. 必跑门禁全部通过后，勾选对应复选框，并执行一次干净的 `git commit`。
> 4. 同一问题连续修 2 次未果，立即停手并 `git reset` 回退到上一个绿色提交。
> 5. 在开始 Slice 1 前，必须先获得人工对 `design.md`、`tasks.md` 及新增依赖清单的明确批准。

---

## Slice 1：纯计算层 DOM 解耦、后端工程底座与 PostgreSQL Schema/RLS 迁移
- [x] **状态**：已完成
- **本片目标**：把 `src/smartpack/engine.ts` 彻底纯化（零 DOM），安装经确认的后端依赖，搭建 Fastify 服务骨架、PostgreSQL 连接池（含 `withTenantTx` RLS 注入）、可回滚迁移 SQL（`0001_init.sql` / `.down.sql`）与空库初始化种子脚本，并接通 `GET /api/v1/health`。
- **允许改动文件**：
  - `package.json`、`package-lock.json`、`tsconfig.server.json`、`vite.config.ts`
  - `src/smartpack/engine.ts`、`src/smartpack/csvDownload.ts`（新）、`src/smartpack/pages/Workbench3DPage.tsx`（仅替换 CSV 下载调用）、`src/smartpack/engine.test.ts`（新）
  - `server/config/env.ts`、`server/db/{pool.ts,migrate.ts,seed.ts}`、`server/db/migrations/{0001_init.sql,0001_init.down.sql}`、`server/index.ts`、`server/app.ts`
- **禁止触碰**：暂不修改 `src/scene/`、`src/smartpack/store.ts` 及登录/业务前端页面。
- **完成标准（接入闭环）**：
  - `engine.ts` 无任何 `Blob`/`document`/`window` 引用，Node 环境单元测试验证 `solveBatch3Candidates`、`evaluateContainer`、`buildContainerStepsCsv` 全部通过；
  - `npm run build:server` 可编译打包出 `dist-server/index.mjs`；
  - `GET /api/v1/health` 与迁移/种子脚本可用并附带单元测试。
- **必跑验证命令**：
  - `npm run typecheck`
  - `npm test`
  - `npm run build`
  - `npm run build:server`
- **Commit 建议**：`feat(20261207-smartpack-saas-backend): purify engine and scaffold ts backend with pg rls schema`

---

## Slice 2：认证体系、RBAC 守卫、用户管理与系统阈值配置 API
- [x] **状态**：已完成
- **本片目标**：落地账号密码登录（`scrypt`）、HttpOnly JWT + Refresh Token 轮换与吊销、改密接口、服务端 4 角色 RBAC 与品牌范围守卫，以及 `BIZ_ADMIN` 专属的用户管理、系统阈值配置（含硬上限与乐观锁）、一键加载演示数据与审计日志接口。
- **允许改动文件**：
  - `server/auth/{password.ts,jwt.ts}`、`server/middleware/auth.ts`
  - `server/routes/{auth.ts,admin.ts}`、`server/services/audit.ts`、`server/app.ts`
  - `server/routes/auth.test.ts`、`server/routes/admin.test.ts`
- **禁止触碰**：暂不修改前端 `src/smartpack/` 业务组件。
- **完成标准（接入闭环）**：
  - 全部路由已注册到 `server/app.ts`；
  - 单元测试覆盖：登录/刷新/登出/禁用账号失效、非 `BIZ_ADMIN` 调 `/admin/*` 返回 `403`、篡改 `organization_id`/`role` 无效、系统阈值超硬上限返回 `400`、乐观锁冲突返回 `409`。
- **必跑验证命令**：
  - `npm run typecheck`
  - `npm test`
  - `npm run build:server`
- **Commit 建议**：`feat(20261207-smartpack-saas-backend): add auth, rbac guard, user management and configurable thresholds api`

---

## Slice 3：主数据、KD 订单与托盘 API（含手工建单与 CSV 批量导入）
- [x] **状态**：已完成
- **本片目标**：实现主数据与装柜规则持久化接口（`PACK_ENG`/`BIZ_ADMIN` 可写）、订单与托盘 CRUD 接口（按授权品牌强隔离 + `version` 乐观锁），以及受动态系统阈值（`maxCsvFileMb`、`maxCsvRows`）约束的 CSV 模板下载与批量导入接口。
- **允许改动文件**：
  - `server/services/csvImport.ts`、`server/routes/{masterData.ts,orders.ts}`、`server/app.ts`
  - `server/routes/orders.test.ts`、`server/services/csvImport.test.ts`
- **禁止触碰**：暂不修改前端页面。
- **完成标准（接入闭环）**：
  - 路由接入 `server/app.ts`；
  - 单元测试覆盖：仅授权 `GAC_AION` 账号读写 `GAC_TRUMPCHI` 订单返回 `403`、`OPERATOR` 写接口返回 `403`、`PACK_ENG` 可改规则但不可建单、乐观锁冲突 `409`、CSV 合法导入/缺字段中文报错/超行数阈值拦截。
- **必跑验证命令**：
  - `npm run typecheck`
  - `npm test`
  - `npm run build:server`
- **Commit 建议**：`feat(20261207-smartpack-saas-backend): add master data, orders, units and csv import apis`

---

## Slice 4：服务端同源 TS 权威算柜、3D 草稿复验、方案版本管理与集成复盘 API
- [x] **状态**：已完成
- **本片目标**：通过 Node `worker_threads` 接入同源纯 TS 引擎执行算柜与重排（遵守动态 `maxPalletsPerSolve` 与 `solveTimeoutSec` 硬超时 + 同订单防重锁）；实现 3D 草稿保存二次物理复验、方案版本快照与一键回滚、选定锁定与作废、步骤 CSV 导出，以及集成日志/实绩复盘 API。
- **允许改动文件**：
  - `server/services/packingWorker.ts`、`server/routes/{plans.ts,integration.ts}`、`server/app.ts`
  - `server/routes/plans.test.ts`、`server/routes/integration.test.ts`
- **禁止触碰**：暂不修改 `src/scene/` 与前端页面。
- **完成标准（接入闭环）**：
  - 所有核心后端 API 闭环打通；
  - 单元测试覆盖：算柜超托盘阈值拦截、并发重复点击防重、3D 草稿非法重叠payload被服务端 `422` 拒绝、保存递增版本与一键回滚、已 `SELECTED` 方案禁止覆盖、`OPERATOR` 仅可查看已选定方案与导出步骤表。
- **必跑验证命令**：
  - `npm run typecheck`
  - `npm test`
  - `npm run build:server`
- **Commit 建议**：`feat(20261207-smartpack-saas-backend): add worker packing solver, plan versioning and integration apis`

---

## Slice 5：前端统一入口、登录与改密、API 客户端及管理后台页面
- [x] **状态**：已完成
- **本片目标**：统一 `src/main.tsx` 唯一入口为 `SmartPackApp`（移除 `?mode=legacy` 分支）；新增 API 请求层（Cookie 鉴权、401 自动刷新、错误规范化）；上线登录页、首次登录改密弹窗、真实顶部身份栏（移除模拟角色/品牌切换下拉框）以及 `BIZ_ADMIN` 专属后台页（用户管理 + 系统阈值配置 + 审计日志），同步更新中英双语词典。
- **允许改动文件**：
  - `src/main.tsx`、`vite.config.ts`（增加 `/api` 开发代理，保留 `base: './'`）
  - `src/smartpack/types.ts`、`src/smartpack/api/client.ts`（新）、`src/smartpack/authStore.ts`（新）
  - `src/smartpack/SmartPackApp.tsx`、`src/smartpack/pages/{LoginPage.tsx,AdminSystemPage.tsx}`（新）、`src/smartpack/components/ChangePasswordModal.tsx`（新）
  - `src/i18n/{zh.ts,en.ts}`
- **禁止触碰**：暂不改动 `src/scene/`、`src/physics/`、`src/rules/`。
- **完成标准（接入闭环）**：
  - 未登录自动进入登录页，登录后按真实角色显示导航（仅 `BIZ_ADMIN` 见「⑤ 系统与权限」），后台可完整操作用户与阈值；
  - `i18n.test.ts` 键一致性与全量门禁通过。
- **必跑验证命令**：
  - `npm run typecheck`
  - `npm test`
  - `npm run build`
- **Commit 建议**：`feat(20261207-smartpack-saas-backend): unify entry, add login flow and admin management console`

---

## Slice 6：前端 Store 与业务页全量接通后端（订单/CSV 导入/主数据/复盘）
- [x] **状态**：已完成
- **本片目标**：将 `src/smartpack/store.ts` 改造为后端 API 驱动状态树；升级 `OrdersPage` 增加空状态引导卡片（含管理员一键加载演示数据）、手工新建/编辑订单与托盘弹窗、CSV 批量导入弹窗；升级 `MasterDataPage` 与 `IntegrationAndSystemPage` 接入持久化读写与角色只读控制。
- **允许改动文件**：
  - `src/smartpack/store.ts`
  - `src/smartpack/pages/{OrdersPage.tsx,MasterDataPage.tsx,IntegrationAndSystemPage.tsx}`
  - `src/smartpack/components/{OrderFormModal.tsx,UnitFormModal.tsx,CsvImportModal.tsx}`（新）
  - `src/i18n/{zh.ts,en.ts}`
- **禁止触碰**：暂不修改 `src/scene/`。
- **完成标准（接入闭环）**：
  - 刷新页面后所有订单、托盘、主数据、规则与复盘记录均从后端实时加载，不再依赖浏览器内存种子；
  - `OPERATOR` / `PACK_ENG` / `LOAD_PLANNER` 按钮级可见性与权限一致。
- **必跑验证命令**：
  - `npm run typecheck`
  - `npm test`
  - `npm run build`
- **Commit 建议**：`feat(20261207-smartpack-saas-backend): connect orders, csv import, master data and integration pages to backend`

---

## Slice 7：3D 装柜工作台接入服务端算柜、方案版本历史回滚与断网草稿保护
- [x] **状态**：已完成
- **本片目标**：将 `Workbench3DPage` 的算柜、单柜/整单重排、3D 精调保存、选定/作废与步骤导出全量切到后端 API；新增「历史版本」抽屉（指标对比 + 一键回滚）、乐观锁冲突 `409` 刷新引导、`SELECTED`/只读锁定，以及断网/Token 过期时的 `sessionStorage` 3D 草稿自动保护与恢复。
- **允许改动文件**：
  - `src/smartpack/store.ts`、`src/smartpack/pages/Workbench3DPage.tsx`
  - `src/smartpack/components/PlanVersionsModal.tsx`（新）
  - `src/smartpack/draftRecovery.ts`（新）、`src/smartpack/draftRecovery.test.ts`（新）
  - `src/i18n/{zh.ts,en.ts}`
- **禁止触碰**：禁止修改 `src/scene/coords.ts` 与坐标系映射，禁止在 `useFrame` 中触发状态或网络写入。
- **完成标准（接入闭环）**：
  - 3D 精调保存生成递增版本并可一键回滚；
  - 冲突提示、只读锁定、断网/重登录草稿恢复均可验证通过，且 3D 视口无显存或坐标回归。
- **必跑验证命令**：
  - `npm run typecheck`
  - `npm test`
  - `npm run build`
- **Commit 建议**：`feat(20261207-smartpack-saas-backend): wire 3d workbench to server solver, plan versioning and draft recovery`

---

## Slice 8：Docker Compose 一键私有化部署套件与端到端实库 RLS 验收
- [x] **状态**：已完成
- **本片目标**：升级 `deploy/` 套件支持 `docker compose up -d` 一键拉起前端 Nginx（含 `/api/` 反向代理）+ TS 后端 + PostgreSQL（含非超级用户 `smartpack_app` RLS 初始化），并执行针对真实 PostgreSQL 的 RLS 跨租户拦截与 5 大提案验收场景端到端回归。
- **允许改动文件**：
  - `deploy/{Dockerfile.web,Dockerfile.api,docker-compose.yml,nginx.conf,postgres-init.sql,.env.example,deploy.sh}`
  - `server/db/rls.integration.test.ts`（新）
- **禁止触碰**：不改动业务逻辑核心代码（若发现缺陷按两败原则评估后再最小修复）。
- **完成标准（接入闭环）**：
  - `docker compose up -d` 一键拉起后，健康检查、空库初始化、真实 PostgreSQL RLS 跨租户测试与 `proposal.md` 全部 5 组验收场景逐项打钩通过；
  - `release/` 与 `.env` 均被 `.gitignore` 严格排除。
- **必跑验证命令**：
  - `npm run typecheck && npm test && npm run build && npm run build:server`
  - Docker Compose 启动与端到端冒烟验证
- **Commit 建议**：`chore(20261207-smartpack-saas-backend): add fullstack docker compose deployment and e2e rls verification`

---

## 审查修复阶段（基于 `review-01.md`｜含决策 A2 & B1）

> **修复纪律**：每次只执行 1 个 `Fix Slice`，先补可复现测试再做最小修复；跑通门禁立刻 `git commit`；5 片全部清零后必须**新开干净会话**重跑 Step 4（`review-02.md`）复审。

### Fix Slice 1：生产安全凭据、Compose 空库初始化与自动续期修复（P0 #1、P0 #11 + P1 #3、P1 #5）
- [x] **状态**：已完成
- **本片目标**：根除生产默认管理员弱密码与占位 JWT 密钥风险，打通非默认密码下的 Compose 空库首次健康启动，修复 Access Token 过期清掉 Refresh Cookie 导致续期必败的问题，并防护 `migrate.ts --down` 误删生产业务表。
- **允许改动文件**：
  - `deploy/{deploy.sh,docker-compose.yml,.env.example,postgres-init.sql}`
  - `server/config/env.ts`、`server/db/{seed.ts,migrate.ts}`
  - `server/middleware/auth.ts`、`server/auth/jwt.ts`、`server/routes/auth.test.ts`（及相关启动/迁移单测）
- **禁止触碰**：暂不修改 `src/smartpack/` 业务组件及 `server/routes/{orders.ts,plans.ts}`。
- **完成标准（接入闭环）**：
  - 生产环境拒绝默认管理员密码与 `.env.example` 占位 JWT 密钥（fail-fast 启动报错）；空库由环境变量注入初始凭据，且待改密会话在服务端被限制仅可访问改密与登出接口；
  - `postgres-init.sql` 与 `docker-compose.yml` 从同一部署配置读取数据库应用角色与密码；
  - Access Token 过期返回 `401` 时保留 Refresh Cookie，补测“业务请求 401 → `/auth/refresh` → 重试成功”；
  - 限制 `migrate.ts --down` 仅可在非生产/空库或显式确认下用于临时环境，防止误删业务表。
- **必跑验证命令**：
  - `npm run typecheck && npm test && npm run build:server`
  - 非默认数据库密码下的 Compose 空库首次启动与 `/api/v1/health` 验证
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): enforce production secrets, db init creds and token refresh`

---

### Fix Slice 2：品牌与订单多租户隔离加固（P0 #2、P0 #3）
- [x] **状态**：已完成
- **本片目标**：封堵双品牌混批算柜导致的单号/托盘跨品牌泄露，以及改订单品牌后子明细与托盘仍停留在旧品牌授权范围的隔离漏洞。
- **允许改动文件**：
  - `server/routes/{plans.ts,orders.ts}`
  - `server/routes/{plans.test.ts,orders.test.ts}`
- **禁止触碰**：暂不修改前端 `src/smartpack/`、物理装载公式或并发锁逻辑。
- **完成标准（接入闭环）**：
  - 算柜与新建候选接口在服务端校验整批订单同属单一品牌，混品牌批次直接拒绝并返回明确错误（`400`/`422`）；
  - 订单已关联明细、托盘或方案时禁止修改 `kd_orders.brand_code`；读取和修改明细/托盘时统一联查校验父订单归属品牌；
  - 补全单测：双品牌账号提交混品牌算柜被拒、有子记录时改订单品牌被拒、跨品牌读写托盘返回 `403`。
- **必跑验证命令**：
  - `npm run typecheck && npm test && npm run build:server`
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): enforce single-brand batch and parent-order brand isolation`

---

### Fix Slice 3：装柜物理硬约束复验、托盘唯一性与混柜装载率统一（P0 #4、P0 #5、P0 #6）
- [ ] **状态**：待开始
- **本片目标**：确保草稿保存与方案选定均在服务端按逐柜规则拦截超限方案，单柜重算保证全方案托盘不重不漏，并统一前后端混柜装载率计算公式。
- **允许改动文件**：
  - `src/smartpack/engine.ts`、`src/smartpack/engine.test.ts`
  - `server/services/packingWorker.ts`、`server/routes/plans.ts`、`server/routes/plans.test.ts`
- **禁止触碰**：暂不修改 `src/scene/`、`src/smartpack/store.ts` 及前端页面。
- **完成标准（接入闭环）**：
  - 服务端逐柜按各自柜型、目的国与船司解析规则执行复验；保存草稿与**选定方案**前若存在 VGM、地板载荷、公路轴荷等硬约束失败，一律拦截并返回 `422`；
  - 单柜重算提交前校验完整方案的托盘归属与唯一性，跨柜转移在同一数据库事务内同步更新两柜并重算指标；
  - 初算、保存、重算与历史快照统一复用同一容积加权装载率函数；补测验证 `40HQ 90% + 20GP 30%` 恒等于 `71.81%`、混柜多目的国规则拦截与跨柜无重复托盘。
- **必跑验证命令**：
  - `npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): enforce physics hard checks, pallet uniqueness and volume-weighted utilization`

---

### Fix Slice 4：并发锁防重复选定、Worker 僵死清理与前端草稿乐观锁闭环（P0 #7、P0 #8 + P1 #4）
- [ ] **状态**：待开始
- **本片目标**：修复恢复旧草稿静默覆盖他人新版本的并发漏洞，封堵重复选定同一订单与交叉批次绕过排他锁的问题，并清理异常卡死的 `RUNNING` 任务状态。
- **允许改动文件**：
  - `src/smartpack/store.ts`、`src/smartpack/draftRecovery.ts`、`src/smartpack/draftRecovery.test.ts`
  - `server/routes/plans.ts`、`server/routes/plans.test.ts`
- **禁止触碰**：暂不修改 `src/scene/` 坐标系与 3D 渲染层。
- **完成标准（接入闭环）**：
  - 前端创建、刷新与恢复草稿均保留并校验其原始基准 `baseVersion`，保存时始终以该基准版本号提交；发生版本分歧返回 `409` 并保留用户当前草稿不被清空；
  - 算柜与选定入口在事务内复核订单有效占用并拒绝已选定订单；排他锁按排序后的 `order_id` 有序加锁防交叉批次绕过与死锁；Worker 落库失败或中断异常时确保清理 `RUNNING` 状态以允许重试；
  - 补强 `plans.test.ts`：严格断言生成 3 套不同候选、交叉批次互斥、已选定订单不可重复选定、旧草稿 `409` 冲突。
- **必跑验证命令**：
  - `npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): fix draft baseVersion lock, order lock ordering and solver cleanup`

---

### Fix Slice 5：产品/CI 拍板收口（决策 A2 & B1）与中英双语补全（P0 #9、P0 #10 + P1 #1）
- [ ] **状态**：待开始
- **本片目标**：落地产品与发布策略拍板（A2 不兼容旧纯前端数据并修订提案；B1 将 GitHub Actions 改为纯 CI 门禁停用 Pages 发布），并补齐登录/改密界面的中英双语翻译。
- **允许改动文件**：
  - `docs/changes/20261207-smartpack-saas-backend/proposal.md`
  - `.github/workflows/deploy.yml`
  - `src/smartpack/pages/LoginPage.tsx`、`src/smartpack/components/ChangePasswordModal.tsx`、`src/smartpack/api/client.ts`
  - `src/i18n/{zh.ts,en.ts,i18n.test.ts}`
- **禁止触碰**：不改动服务端业务逻辑与 3D 视口。
- **完成标准（接入闭环）**：
  - **决策 A2**：更新 `proposal.md` 明确将“旧版纯前端 JSON、LocalStorage 方案与 `#plan=` 分享链接兼容”列为 Non-Goals，统一以全栈后端为唯一方案入口；
  - **决策 B1**：更新 `.github/workflows/deploy.yml` 仅保留 `npm ci / typecheck / test / build / build:server` 纯 CI 门禁，移除 GitHub Pages 静态发布步骤（生产部署统一走 `deploy/` Docker Compose）；
  - 将 `LoginPage.tsx`、`ChangePasswordModal.tsx` 中硬编码的中文组织切换提示、改密报错和按钮文案迁入 `src/i18n/{zh.ts,en.ts}`，客户端按稳定错误码翻译 API 错误，`i18n.test.ts` 与全量构建通过。
- **必跑验证命令**：
  - `npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`chore(20261207-smartpack-saas-backend): align ci workflow, non-goals and i18n copy`

---

### 明确延后项（本轮不混修，防止引入额外回归）
- **P1 #2（`DragController.tsx` 3D 拖动 `useFrame` 写 Zustand）**：为原基准既有行为、非本次后端接入引入，合并上线后单开独立前端性能切片优化。
- **P2（`plans.ts` 版本列表多查 `containers_json`）**：上线后按需做小查询优化。

### 复审卡点
- `Fix Slice 1 ~ 5` 全部勾选并提交后，**新开干净会话**使用 `prompts/04-adversarial-review.md` 对照 `review-01.md` 进行第 2 轮对抗性复审（产出 `review-02.md`），确认 P0 清零后再过 `checklists/saas-release-checklist.md` 并合并。
