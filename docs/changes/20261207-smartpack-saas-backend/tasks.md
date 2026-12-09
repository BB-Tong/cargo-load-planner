# 原子切片执行清单（Tasks）：SmartPack KD 独立闭环全栈后端、认证权限与数据固化

> **当前状态（第 2 轮复审，`7543b6f`）**：P0 未清零，暂缓进入发布自检与合并。Slice 1–8 和 Fix Slice 1–5 的勾选记录已提交的实现。后续工作见文末[第 2 轮复审修复任务](#第-2-轮复审修复任务)。[复审报告](review-02.md)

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
- [x] **状态**：已完成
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
- [x] **状态**：已完成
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
- [x] **状态**：已完成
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

## 第 2 轮复审修复任务

第一轮已关闭 P0 #1、#2、#6、#7、#9（A2）、#10（B1）及 P1 #3。仍需核销 P0 #3、#4、#5、#8、#11 和 P1 #1、#4、#5。下文“原”指第一轮编号，“复审”指第二轮报告**第二部分**各级内的编号。原 P1 #2 和版本列表查询优化继续按上方延后项处理。[逐项核销与独立发现](review-02.md)

每个复选框为一个切片（统一编号 `R2-P0-1`～`R2-P0-10`、`R2-P1-1`～`R2-P1-7`、`R2-P2-1`）。涉及代码的切片先补对应回归用例，接通业务入口，再执行 `npm run typecheck && npm test && npm run build && npm run build:server`。涉及实库、部署或浏览器的验收，在对应环境记录运行结果后勾选。

### P0 · 阻断上线

#### `R2-P0-1`：订单改品牌与子记录写入（原 P0 #3）
- [x] **状态**：已完成（提交 `dfe7832`，已在远端 PostgreSQL 16 双连接实库验证通过）
- **允许改动文件**：`server/routes/{orders.ts,orders.test.ts,orders.concurrency.integration.test.ts}`
- **禁止触碰**：`server/routes/plans.ts`、`src/`、`deploy/`、`server/db/`
- **完成标准**：在 `server/routes/orders.ts` 让改品牌、手工加托盘和 CSV 追加先锁同一父订单，再校验当前归属。用 PostgreSQL 两个连接覆盖两种提交顺序；先追加则改品牌被拒，先改品牌则旧授权写入被拒，核对父子记录最终品牌。
- **必跑验证命令**：实库双连接并发测试 + `npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): serialize order brand change and child writes with row locks`

---

#### `R2-P0-2`：地板峰值与柜体净载荷（原 P0 #4，复审 P0 #1）
- [x] **状态**：已完成
- **允许改动文件**：`src/smartpack/{engine.ts,engine.test.ts}`、`server/routes/plans.test.ts`（仅当共享复验接入需调整时改 `server/services/packingWorker.ts` / `server/routes/plans.ts`）
- **禁止触碰**：`src/scene/`、`src/smartpack/store.ts`、`src/smartpack/pages/`、`deploy/`、`server/routes/orders.ts`
- **完成标准**：
  - 在共享引擎 `evaluateContainer` 按连续 1 m 窗口（货物端点及端点减窗口长度）求精确地板集中载荷峰值，比较前保留精度；
  - 将柜体净载荷（`cargoWeightKg <= container.maxPayloadKg`）作为独立硬约束纳入 `HARD_CONTAINER_CHECK_CODES`（与 VGM 独立判定）；
  - 锁定 `20GP` 回归样例：起点 `100 mm`、长 `1,000 mm`、重 `4,800 kg` 托盘得到 `4,800 kg/m`（超过 `4,500 kg/m`）；`maxPayloadKg = 1,000 kg` 时 `1,100 kg` 失败；覆盖等于限值的合法布局，以及超限草稿保存和选定均返回 `422`。
- **必跑验证命令**：`npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): enforce exact 1m floor-load peak and max payload hard check`

---

#### `R2-P0-3`：逐柜航线硬约束 `maxCogEccentricMm` / `allowCoLoad`（原 P0 #4，复审 P0 #2）
- [x] **状态**：已完成
- **允许改动文件**：`src/smartpack/{engine.ts,engine.test.ts}`、`server/services/packingWorker.ts`、`server/routes/{plans.ts,plans.test.ts}`
- **禁止触碰**：`src/scene/`、`src/smartpack/store.ts`、`src/smartpack/pages/`、`deploy/`、`server/routes/orders.ts`
- **完成标准**：在 `src/smartpack/engine.ts` 明确并执行 `maxCogEccentricMm` 与 `allowCoLoad`。用同品牌不同订单、不同船司和偏心临界值，验证初算遵守限制，保存与选定拒绝违规布局。
- **必跑验证命令**：`npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): enforce per-container maxCogEccentricMm and allowCoLoad constraints`

---

#### `R2-P0-4`：草稿输入结构校验、选定与步骤导出（原 P0 #4，复审 P0 #3）
- [x] **状态**：已完成
- **允许改动文件**：`server/routes/{plans.ts,plans.test.ts}`、`server/services/packingWorker.ts`
- **禁止触碰**：`src/smartpack/engine.ts` 物理公式、`src/scene/`、`src/smartpack/pages/`、`deploy/`
- **完成标准**：在 `server/routes/plans.ts` 和 `server/services/packingWorker.ts` 校验摆放结构与有限坐标，柜身份、状态和步骤由服务端确定。验证重复柜、外部托盘和非法状态均无法持久化，空活动柜不能充当选定依据，已废止柜不能导出施工步骤；保留合法草稿、选定和导出的成功对照。
- **必跑验证命令**：`npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): validate draft payload structure, non-empty selection and active step export`

---

#### `R2-P0-5`：跨柜转移后的托盘集合（原 P0 #5）
- [x] **状态**：已完成
- **允许改动文件**：`server/routes/{plans.ts,plans.test.ts}`、`server/services/packingWorker.ts`
- **禁止触碰**：`server/routes/orders.ts`、`src/scene/`、`src/smartpack/store.ts`、`deploy/`
- **完成标准**：单柜重排取走支撑件时，核对来源柜重排前后其余托盘的集合。若发生非预期脱落，整次操作返回 `422`，两柜布局、方案版本均保持原值。成功转移时逐托核对来源、去向与唯一性。
- **必跑验证命令**：`npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): prevent silent pallet drop on source container repack`

---

#### `R2-P0-6`：算柜任务写入权与整单重排互斥（原 P0 #8，复审 P0 #4）
- [x] **状态**：已完成
- **允许改动文件**：`server/routes/{plans.ts,plans.test.ts}` + 实库算柜任务并发集成测试
- **禁止触碰**：前端 `src/`、`deploy/`、`server/routes/orders.ts`
- **完成标准**：初算与整单重排共用按订单有序加锁和任务状态检查。实库覆盖交叉批次、两入口并发、超龄任务迟到、Worker 后落库失败再重试；验收时读取任务、候选和版本表，确认仅有效任务能提交且失败任务不能恢复为 `COMPLETED`。
- **必跑验证命令**：远端 PostgreSQL 实库测试 + `npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): guard solve and repack-order writes with active task handoff`

---

#### `R2-P0-7`：选定与废止后的订单/方案/托盘占用（原 P0 #8，复审 P0 #5）
- [x] **状态**：已完成
- **允许改动文件**：`server/routes/{plans.ts,plans.test.ts}` + 实库占用状态集成测试
- **禁止触碰**：前端 `src/`、`deploy/`、`server/routes/orders.ts`
- **完成标准**：在同一事务中按受影响订单和有效柜更新订单、方案及托盘，仅释放当前方案持有的托盘。覆盖合批整单废止、部分废止、最后一柜废止和重复操作；有有效占用时拒绝重复选定，全部释放后能重新算柜，其他方案占用完整。
- **必跑验证命令**：远端 PostgreSQL 实库测试 + `npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): reconcile order, plan and unit occupancy on select and void`

---

#### `R2-P0-8`：同标签页换账号的数据隔离（复审 P0 #6）
- [x] **状态**：已完成
- **允许改动文件**：`src/smartpack/{authStore.ts,store.ts,SmartPackApp.tsx,pages/Workbench3DPage.tsx}` + 前端单测
- **禁止触碰**：`src/scene/coords.ts`、后端 `server/`、`deploy/`
- **完成标准**：在 `authStore.ts`、`store.ts` 和工作台加载入口处理身份或授权变化，清理业务内存并忽略旧请求的迟到响应。用两个不同授权账号验证会话过期后换人登录，在慢网和加载失败时均看不到旧方案或托盘；原用户重新登录仍能恢复自己的离线草稿。
- **必跑验证命令**：`npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): isolate in-memory store and stale responses across account switches`

---

#### `R2-P0-9`：非默认数据库凭据的首次启动（原 P0 #11）
- [x] **状态**：已完成
- **允许改动文件**：`deploy/{docker-compose.yml,postgres-init.sql,.env.example,deploy.sh}`、`server/config/env.ts`、`server/db/rls.integration.test.ts`（配置断言）
- **禁止触碰**：业务路由 `server/routes/`、前端 `src/`，严禁提交 `.env`
- **完成标准**：统一 Compose、PostgreSQL 初始化和 API 对数据库用户名、密码的处理，正确传递 URI 保留字符。用隔离的空数据卷、非默认运行角色和含 `#` 的测试密码在远端 Docker 实际启动，核对迁移、种子、API 健康检查及一次业务读写，记录结果时隐藏凭据。
- **必跑验证命令**：远端 Docker Compose 空库启动实测 + `npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): support reserved password chars and non-default db creds on cold boot`

---

#### `R2-P0-10`：生产 HTTPS 登录与 `Secure` Cookie（复审 P0 #7）
- [x] **状态**：已完成
- **允许改动文件**：`deploy/{docker-compose.yml,nginx.conf,deploy.sh,.env.example}`、`server/auth/jwt.ts`、`server/config/env.ts` + 对应单测
- **禁止触碰**：业务路由 `server/routes/{orders,plans}.ts`、前端 `src/`
- **完成标准**：落实生产 TLS 入口及 `Secure` 会话 Cookie。若由外部代理终止 TLS，限制内部 HTTP 端口的可达范围。通过生产入口实际登录、刷新并检查两类 Cookie 的属性，确认明文入口无法提交凭据且容器内部健康探针可用。
- **必跑验证命令**：远端 Docker TLS 登录实测 + `npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): enforce production TLS entry and Secure auth cookies`

---

### P1 · 强烈建议上线前修复

#### `R2-P1-1`：实库 RLS 与业务回归（原 P1 #4，复审 P1 #2）
- [x] **状态**：已完成
- **允许改动文件**：`server/db/rls.integration.test.ts`（及必要实库业务回归测试）
- **禁止触碰**：业务路由与前端代码（除非实库回归暴露真实缺陷）
- **完成标准**：修复 `server/db/rls.integration.test.ts` 的订单必填字段；配置 `TEST_DATABASE_URL` 与 `TEST_DATABASE_ADMIN_URL`，用非超级用户、无 BYPASSRLS 的运行角色验证同租户写入成功、跨租户不可读、跨租户写入的 SQLSTATE 为 `42501`。复用该环境验证上述交叉批次，以及两窗口保存的旧版本 `409`、硬约束失败 `422` 后数据库布局与版本不变。
- **必跑验证命令**：远端 PostgreSQL 实库运行 `rls.integration.test.ts` + `npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`test(20261207-smartpack-saas-backend): fix live pg rls fixtures and verify SQLSTATE 42501 and locking`

---

#### `R2-P1-2`：首次强制改密后的加载（复审 P1 #1）
- [x] **状态**：已完成
- **允许改动文件**：`src/smartpack/{SmartPackApp.tsx,authStore.ts}` + 对应单测
- **禁止触碰**：`src/scene/`、`server/`、`deploy/`
- **完成标准**：工作台在改密完成后自动加载授权数据。用已有订单的待改密账号验证首次登录、改密前业务拒绝、改密后无需刷新即可看到订单。
- **必跑验证命令**：`npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): hydrate authorized data immediately after forced password change`

---

#### `R2-P1-3`：浏览器与服务端逐柜规则一致（复审 P1 #3）
- [x] **状态**：已完成
- **允许改动文件**：`src/smartpack/{store.ts,components/SmartPackViewport.tsx,engine.ts}` + 对应单测
- **禁止触碰**：`src/scene/coords.ts`、`deploy/`
- **完成标准**：将 Store 编辑与 3D 拖拽路径接入共享逐柜规则解析器。对同一布局分别验证多目的国、同一目的国不同船司与不同柜型，核对两端采用的 VGM 限值及判定结果。
- **必跑验证命令**：`npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): unify per-container ocean rule resolution between browser and server`

---

#### `R2-P1-4`：并发续期与改密后旧会话失效（复审 P1 #4）
- [x] **状态**：已完成（`server/auth/jwt.ts` 签发并校验 `ver` 令牌版本；`server/middleware/auth.ts` 校对 `claims.ver === user.version` 使改密前签发的 Access Token 立即失效；`server/routes/auth.ts` 在刷新链路使用 `UPDATE auth_refresh_tokens ... WHERE id = $1 AND revoked_at IS NULL RETURNING id` 原子吊销后才签发后继令牌并在 `change-password` 递增后回传最新 `version`；已通过 `server/routes/auth.test.ts` 与远端 PG 16 实库 `server/routes/auth.concurrency.integration.test.ts` 5 路并发刷新/改密后旧会话拒签测试及全套门禁）
- **允许改动文件**：`server/routes/{auth.ts,auth.test.ts}`、`server/middleware/auth.ts` + 实库并发续期测试
- **禁止触碰**：前端 `src/`、`deploy/`
- **完成标准**：刷新令牌只允许成功吊销旧令牌的事务签发后继。实库并发刷新只产生一个有效后继；改密前签发的 Access Token 在改密后失效，新会话仍可用，并保留已通过的过期续期链路。
- **必跑验证命令**：远端 PostgreSQL 并发续期测试 + `npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): enforce atomic refresh token rotation and revoke prior access tokens on password change`

---

#### `R2-P1-5`：认证、订单和草稿双语（原 P1 #1，复审 P1 #5）
- [x] **状态**：已完成（在 `src/i18n/{zh.ts,en.ts}` 补齐认证异常兜底、订单空态/操作/弹窗、3D 草稿恢复/冲突提示与业务错误码词典；更新 `src/smartpack/api/client.ts` 对 `ORDER_ALREADY_SELECTED` 与 `HARD_CONSTRAINT_FAILED` 按双语格式化并保留订单/方案/柜号与限值明细；完成 `authStore.ts`、`store.ts`、`OrdersPage.tsx` 全面 `i18n` 接入并通过 `i18n.test.ts` 键/参数一致性、无残留 CJK 源码校验及全套门禁）
- **允许改动文件**：`src/smartpack/{authStore.ts,api/client.ts,pages/OrdersPage.tsx,store.ts}`、`src/i18n/{zh.ts,en.ts,i18n.test.ts}`
- **禁止触碰**：`src/scene/`、`server/`、`deploy/`
- **完成标准**：补齐认证异常兜底、订单空态及操作、草稿恢复提示和业务错误码词典。用英文会话触发 `ORDER_ALREADY_SELECTED`、`HARD_CONSTRAINT_FAILED`，验证柜号和限值细节仍可读；同时检查中文及双语键、参数一致性。
- **必跑验证命令**：`npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): localize auth fallbacks, orders empty states, draft prompts and api errors`

---

#### `R2-P1-6`：步骤 CSV 契约（复审 P1 #5）
- [x] **状态**：已完成（在 `src/smartpack/engine.ts` 新增纯函数 `escapeCsvCell` 统一 RFC-4180 引号/逗号/换行转义与 `= + - @ \t \r` 公式注入防护，`buildContainerStepsCsv` 支持显式 `'zh' | 'en'` 输出并全列转义；`server/routes/plans.ts` 步骤导出接口支持 `?lang=en|zh` 查询参数；`engine.test.ts` 与 `plans.test.ts` 完成 `Papa.parse` 16 列对齐、特殊字符往返、公式中和及双语导出口径校验，全套门禁通过）
- **允许改动文件**：`src/smartpack/{engine.ts,engine.test.ts}`、`server/routes/{plans.ts,plans.test.ts}`
- **禁止触碰**：`src/scene/`、`deploy/`，保持 `engine.ts` 零 DOM 依赖
- **完成标准**：明确导出语言，统一所有字段的引号、逗号、换行转义并处理公式型文本。对实际步骤导出执行解析往返，核对列数、货物名称、备注和装载数值，保持 CSV 生成可在 Node 中运行。
- **必跑验证命令**：`npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): harden container steps csv escaping and formula injection guard`

---

#### `R2-P1-7`：非生产数据库回退保护（原 P1 #5）
- [x] **状态**：已完成（在 `server/db/migrate.ts` 新增 `extractDroppedTables` 与 `isEphemeralDatabaseName`，在单一 `withTx` 事务内校验临时库名、对卸载脚本涉及的全部 18 张受影响表执行 `LOCK TABLE ... IN ACCESS EXCLUSIVE MODE` 后再做非空检查，覆盖主数据/配置/集成日志表并保留生产环境硬拦截；`server/db/migrate.test.ts` 已补齐相关断言并通过全套门禁）
- **允许改动文件**：`server/db/{migrate.ts,migrate.test.ts}`
- **禁止触碰**：`0001_init.sql`、业务路由、前端 `src/`
- **完成标准**：在 `server/db/migrate.ts` 按卸载脚本的完整受影响表检查数据，明确临时库标识并在同一事务内防止检查后发生并发写入。仅有主数据、配置或集成日志的库也应触发保护；在专用临时库验证允许路径，保留生产环境硬拦截断言。
- **必跑验证命令**：`npm run typecheck && npm test && npm run build && npm run build:server`
- **Commit 建议**：`fix(20261207-smartpack-saas-backend): protect all tables and serialize non-prod rollback check`

---

### P2 · 可延后优化

#### `R2-P2-1`：发布清单对齐 A2、B1（复审 P2）
- [x] **状态**：已完成（已更新 `checklists/saas-release-checklist.md`，按决策 A2/B1 核销旧前端 Plan JSON/URL 分享与 GitHub Pages 静态发布，并将范围全面对齐全栈 API 门禁、实库 PG 16 集成校验、业务 CSV 往返、`deploy/` TLS + 非默认凭据私有化部署与生产 `pg_dump` 镜像回滚手册，与 `proposal.md` / `deploy/` 口径一致）
- **允许改动文件**：`checklists/saas-release-checklist.md`
- **禁止触碰**：`src/`、`server/`、`deploy/`
- **完成标准**：调整 [SaaS 发布清单](../../../checklists/saas-release-checklist.md) 的适用范围，以全栈 API、业务 CSV 往返和 Compose 回滚覆盖本产品。旧前端方案兼容与 Pages 发布继续按已拍板决策核销。
- **必跑验证命令**：核对清单与 `proposal.md` / `deploy/` 口径一致
- **Commit 建议**：`docs(20261207-smartpack-saas-backend): align saas release checklist with A2 and B1 decisions`

### 第 3 轮复审与放行

- **第 2 轮验证基线**：四道命令通过，Vitest 351 项通过、1 项实库 RLS 跳过；无预构建 Worker 的专项测试 11 项通过。Compose 空库、实库事务、浏览器显存和提案五组端到端验收仍缺运行记录。[验证边界](review-02.md)
- [ ] 修复提交完成后，新开干净会话运行 [对抗性复审](../../../prompts/04-adversarial-review.md)，以 `7543b6f...HEAD` 核对增量并复查完整变更，将逐项结论、实库与 Compose 证据记录在同目录 `review-03.md`。
- [ ] 第 3 轮确认 P0 清零、实库验证和非默认凭据空库启动通过后，进入发布自检；在清单和提案五组场景验收中补齐浏览器与端到端记录，通过后方可合并。
