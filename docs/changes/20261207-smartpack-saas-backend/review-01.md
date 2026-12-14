# SmartPack KD 全栈后端对抗性审查（第 1 轮）

**不允许进入合并与上线检查。** 已确认生产默认凭据、品牌隔离、装柜物理复验和草稿乐观锁存在 P0 问题。现有测试通过，仍有关键业务路径缺少覆盖。

本轮只读审查了 `20261207-smartpack-saas-backend` 的提案、设计和 `origin/feat/smartpack-kd...HEAD` 的 8 个提交。根据提交记录选定该基准。已检查 `git status`、暂存和未暂存 diff，审查时工作区干净。`main...HEAD` 仅核对了变更范围。

## P0｜阻断上线

### 脱敏、安全与租户隔离

1. **默认部署会创建密码公开的生产管理员。** `deploy.sh` 只生成 JWT 密钥，随后直接启动服务。Compose 仍接受仓库中的管理员默认密码，空库将其写入启用状态的 `BIZ_ADMIN`。首次改密由前端弹窗约束，服务端角色守卫仍允许该账号访问后台。手工采用 `.env.example` 时，JWT 占位值也能通过生产环境的长度校验。最小修复是生产启动拒绝默认密码和占位密钥，由环境注入数据库凭据，并在服务端限制待改密会话。 [deploy.sh:29](../../../deploy/deploy.sh#L29) · [docker-compose.yml:40](../../../deploy/docker-compose.yml#L40) · [.env.example:18](../../../deploy/.env.example#L18) · [env.ts:55](../../../server/config/env.ts#L55) · [seed.ts:52](../../../server/db/seed.ts#L52) · [auth.ts:131](../../../server/middleware/auth.ts#L131)
2. **混品牌候选方案会把另一品牌的单号和托盘暴露给单品牌账号。** 算柜入口逐单校验发起人的品牌权限，允许有双品牌权限的用户提交混品牌批次。引擎将整个方案标记为首单品牌，后续列表和步骤表按这个单一品牌授权。最小修复是在服务端拒绝混品牌批次，使方案、版本、摆放和导出共享同一品牌边界。 [plans.ts:403](../../../server/routes/plans.ts#L403) · [engine.ts:751](../../../src/smartpack/engine.ts#L751) · [plans.ts:353](../../../server/routes/plans.ts#L353) · [plans.ts:1517](../../../server/routes/plans.ts#L1517)
3. **改订单品牌后，原品牌账号仍能读取和编辑关联托盘。** 编辑订单只更新 `kd_orders.brand_code`，明细和托盘的列表各按自己的品牌列过滤，修改托盘也只校验托盘行上的品牌。父订单转到新品牌后，子记录仍留在旧品牌授权范围。最小修复是已有明细、托盘或方案时禁止改品牌，读取和写入关联记录时统一校验订单归属。 [orders.ts:250](../../../server/routes/orders.ts#L250) · [orders.ts:465](../../../server/routes/orders.ts#L465) · [orders.ts:647](../../../server/routes/orders.ts#L647)

### 双坐标系、单位与物理准确性

4. **服务端可选定已判定超限的方案，并向现场下发步骤表。** 草稿复验会计算 VGM、地板载荷和公路轴荷等结果，但随后直接保存。选定接口只检查候选状态与版本，未检查硬约束。混柜复验还把首柜查出的目的地规则用于所有柜。最小修复是逐柜按柜型、目的国和船司解析规则，在保存和选定前拦截超重等硬约束失败。 [packingWorker.ts:238](../../../server/services/packingWorker.ts#L238) · [plans.ts:701](../../../server/routes/plans.ts#L701) · [engine.ts:341](../../../src/smartpack/engine.ts#L341) · [plans.ts:1211](../../../server/routes/plans.ts#L1211)
5. **单柜重算能把同一托盘保存到两柜。** 服务端从整批订单的托盘中按请求筛选，只替换目标柜，随后直接计算方案指标。若托盘原先在另一柜，另一柜的摆放仍保留，货重和作业步骤都会重复。最小修复是提交前对完整方案复验托盘归属与唯一性。跨柜转移应在同一事务内更新两柜。 [plans.ts:817](../../../server/routes/plans.ts#L817) · [plans.ts:837](../../../server/routes/plans.ts#L837)
6. **混柜加权装载率在保存前后使用不同公式。** 初算按柜体容积加权，保存和重算按 TEU 加权。用项目柜型实测，`40HQ` 装载率 90%、`20GP` 装载率 30%，初算公式得到 **71.81%**，后端保存公式得到 **70.00%**。布局完全相同也会改变 KPI。最小修复是让初算、保存、重算和历史快照复用相同的容积加权函数。 [engine.ts:733](../../../src/smartpack/engine.ts#L733) · [packingWorker.ts:121](../../../server/services/packingWorker.ts#L121)

### SmartPack 流程与持久化兼容

7. **恢复旧草稿后可静默覆盖他人的新版本。** 本地快照记录了 `baseVersion`，恢复动作只复制摆放，保存时从当前计划重新取 `currentVersionNo`。旧布局因此会携带新版本号通过乐观锁。最小修复是在创建、刷新和恢复草稿时保留其基准 `plan.version`，并始终用该值提交。发现分歧时返回 `409`，保留原草稿。 [store.ts:196](../../../src/smartpack/store.ts#L196) · [store.ts:590](../../../src/smartpack/store.ts#L590) · [store.ts:925](../../../src/smartpack/store.ts#L925) · [plans.ts:695](../../../server/routes/plans.ts#L695)
8. **同一订单可被重复选定，算柜任务也可能永久卡住。** 算柜入口读取订单状态却继续处理已选定订单。选定只淘汰同一 `task_no` 的候选，另一批次中的同单候选仍可被选定，托盘归属随后被覆盖。另外，排他锁按完整订单集合生成，交叉批次可能拿到不同锁。Worker 完成后的落库失败也在失败清理范围之外，已提交的 `RUNNING` 行会持续挡住重试。最小修复是按订单有序加锁，在算柜和选定事务内复核有效占用，并为失败与中断任务提供清理路径。 [plans.ts:391](../../../server/routes/plans.ts#L391) · [plans.ts:499](../../../server/routes/plans.ts#L499) · [plans.ts:555](../../../server/routes/plans.ts#L555) · [plans.ts:1247](../../../server/routes/plans.ts#L1247)
9. **统一入口后，旧 JSON、LocalStorage 方案和 `#plan=` 分享链接失去读取路径。** 提案允许移除 `?mode=legacy`，但入口同时移除了 `bootstrap()`，旧方案导入界面也随原 `App` 脱离入口。数据仍可能留在浏览器或文件中，现有界面无法打开。最小修复是在统一入口加入本地兼容读取和导出流程。 [proposal.md:53](proposal.md#L53) · [main.tsx:7](../../../src/main.tsx#L7) · [bootstrap.ts:36](../../../src/io/bootstrap.ts#L36) · [App.tsx:42](../../../src/App.tsx#L42)

### 部署路径

10. **合并到 `main` 后，现有 GitHub Pages 流程会发布无法登录的前端。** 静态资源仍使用相对路径，但登录请求发送到站点根路径 `/api/v1`。Pages 工作流只上传 `dist`，API 反向代理随 Docker Nginx 部署。最小修复是为静态发布保留可用入口，或为该发布目标配置可达的 API，并验证登录与 Cookie 路径。 [deploy.yml:3](../../../.github/workflows/deploy.yml#L3) · [deploy.yml:30](../../../.github/workflows/deploy.yml#L30) · [client.ts:95](../../../src/smartpack/api/client.ts#L95) · [nginx.conf:23](../../../deploy/nginx.conf#L23)
11. **按生产要求改数据库应用密码后，首次 Compose 部署无法通过 API 健康检查。** Compose 将自定义密码传给应用连接串，PostgreSQL 初始化 SQL 仍以固定密码创建运行角色。最小修复是让初始化脚本与 API 从同一部署配置读取角色和密码，并用非默认值验证空库首次启动。 [docker-compose.yml:33](../../../deploy/docker-compose.yml#L33) · [postgres-init.sql:7](../../../deploy/postgres-init.sql#L7) · [app.ts:86](../../../server/app.ts#L86)

## P1｜强烈建议上线前修复

- **中英双语覆盖存在缺口。** 英文界面的组织切换提示、改密错误和提交按钮仍直接显示中文。现有测试校验词典键和参数对称，覆盖不到组件中的字面量。最小修复是将新增提示移入双语词典，客户端按稳定错误码翻译 API 错误。 [LoginPage.tsx:115](../../../src/smartpack/pages/LoginPage.tsx#L115) · [ChangePasswordModal.tsx:32](../../../src/smartpack/components/ChangePasswordModal.tsx#L32) · [ChangePasswordModal.tsx:74](../../../src/smartpack/components/ChangePasswordModal.tsx#L74) · [i18n.test.ts:26](../../../src/i18n/i18n.test.ts#L26)
- **3D 拖动路径可每帧写 Zustand。** 这是基准已有的行为，当前 SmartPack 继续复用该视口。指针持续移动、候选位置变化时，`useFrame` 调用 `update()` 并发布拖拽状态。最小修复是把高频预览保存在 ref 或 Three.js 对象中，在提交或校验结果改变时写入应用状态。 [SmartPackViewport.tsx:227](../../../src/smartpack/components/SmartPackViewport.tsx#L227) · [DragController.tsx:130](../../../src/scene/DragController.tsx#L130) · [DragController.tsx:242](../../../src/scene/DragController.tsx#L242)
- **会话测试漏掉了自动续期的关键分支。** 当请求携带已过期的 Access Token 时，鉴权失败响应会清掉两种 Cookie，前端随后的 `/auth/refresh` 因此失去仍有效的 Refresh Token。测试只在 `/me` 成功后直接刷新。最小修复是 Access Token 失效时保留刷新凭证，并补测“业务请求 401 → 刷新 → 重试成功”。 [auth.ts:94](../../../server/middleware/auth.ts#L94) · [jwt.ts:79](../../../server/auth/jwt.ts#L79) · [client.ts:127](../../../src/smartpack/api/client.ts#L127) · [auth.test.ts:228](../../../server/routes/auth.test.ts#L228)
- **算柜测试的断言弱于验收契约。** 测试名称写明生成三套候选，实际只要求至少一套。防重测试预先插入 `RUNNING` 行，无法验证交叉批次是否真正互斥。最小修复是断言三套不同候选，并在实库中补交叉批次、旧草稿冲突和硬约束失败用例。 [plans.test.ts:401](../../../server/routes/plans.test.ts#L401) · [plans.test.ts:419](../../../server/routes/plans.test.ts#L419)
- **数据库回退命令可直接删除业务数据。** `--down` 使用管理连接执行初始迁移的回退脚本，脚本会删除订单、托盘和方案版本等表。最小修复是限制初始卸载脚本只可用于空库或临时环境，生产回退走已验证的备份恢复流程。 [migrate.ts:64](../../../server/db/migrate.ts#L64) · [0001_init.down.sql:5](../../../server/db/migrations/0001_init.down.sql#L5)

## P2｜可延后优化

- **版本列表查询读取了不会返回的完整摆放快照。** 查询加载 `containers_json` 和 `unplaced_unit_ids`，响应只返回版本摘要。多柜、多版本会增加数据库传输与 JSON 解码开销。最小修复是列表只查询响应字段，由回滚接口按版本读取快照。 [plans.ts:1063](../../../server/routes/plans.ts#L1063)

## 验证记录

- 类型检查、前端构建和 API／Worker 打包通过。Vitest **327 项通过、1 项跳过**，含双语键一致性测试。另在无预构建产物的临时目录运行了真实 Node Worker 测试。Docker、实库 RLS 和浏览器显存未实测。
- 本次差异未改动 `src/scene/`、`plannerBridge.ts`、`src/io/` 或原有物理测试。未发现本次引入的坐标翻转、英制计算或渲染依赖泄漏。`release/` 仍被忽略，未被 Git 跟踪。新增直接依赖均列于设计清单，人工确认记录未核实。审查过程未修改代码。
