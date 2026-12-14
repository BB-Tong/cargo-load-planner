# SmartPack KD 全栈后端第 2 轮对抗性复审

**P0 未清零。当前提交不能进入 `checklists/saas-release-checklist.md` 放行阶段，也不能合并。** 四道命令门禁均通过。仍有可复核的装载安全、品牌隔离、事务一致性和部署问题。

审查提交为 `7543b6f`。完整差异 `origin/feat/smartpack-kd...HEAD` 基于 `325e634`，含 13 个提交、87 个文件。修复差异 `a5ca3c1...HEAD` 含 5 个提交、32 个文件，依次是 `d78c510`、`f53cffa`、`ce48bcc`、`caa1114`、`7543b6f`。审查前 `git status` 只有既有未跟踪的 `review-01.md`，暂存及未暂存的跟踪文件差异均为空。两组 `git diff --check` 均通过。

## 第一部分 · `review-01.md` 逐项核销

### P0 · 阻断上线

| 原编号 | 判定 | 代码、测试证据与遗留修复 |
| --- | --- | --- |
| #1 生产默认凭据与待改密权限 | **原问题关闭** | 生产环境拒绝仓库默认管理员密码与示例 JWT，占位数据库凭据同样拦截。种子写入待改密标记，服务端拦截业务与后台接口。配置和种子测试通过。Fastify 测试实际执行登录、业务及后台 `403`、改密、后台 `200`。首登页面恢复另见第二部分。 [env.ts:22](../../../server/config/env.ts#L22) · [env.ts:96](../../../server/config/env.ts#L96) · [seed.ts:52](../../../server/db/seed.ts#L52) · [auth.ts:137](../../../server/middleware/auth.ts#L137) · [app.test.ts:30](../../../server/app.test.ts#L30) · [app.test.ts:124](../../../server/app.test.ts#L124) · [auth.test.ts:315](../../../server/routes/auth.test.ts#L315) |
| #2 混品牌算柜泄露 | **原问题关闭** | 初算从数据库订单校验品牌并拒绝混批，整单重排校验订单品牌也与方案品牌一致。Fastify 路由测试覆盖双品牌账号的两个入口并断言 `422`，使用模拟数据库。并发改品牌另见 #3。 [plans.ts:523](../../../server/routes/plans.ts#L523) · [plans.ts:1236](../../../server/routes/plans.ts#L1236) · [plans.test.ts:789](../../../server/routes/plans.test.ts#L789) |
| #3 改品牌后子记录隔离 | **未关闭** | 明细、托盘列表已按父订单过滤，编辑托盘也检查父订单品牌，路由测试覆盖已有子记录/方案和静态品牌错位。但改品牌先查子表再更新，新增托盘和 CSV 向已有订单追加时只普通读取父订单。两笔事务可能分别通过检查，品牌切换完成后仍写入按原品牌授权的子记录。父订单 join 修正了之后的读取归属，写权限检查仍可过时。最小修复是让改品牌与所有子记录写入口先锁同一父订单，在锁内重查版本、品牌和子表，增加两连接并发测试。 [orders.ts:250](../../../server/routes/orders.ts#L250) · [orders.ts:449](../../../server/routes/orders.ts#L449) · [orders.ts:469](../../../server/routes/orders.ts#L469) · [orders.ts:550](../../../server/routes/orders.ts#L550) · [orders.ts:662](../../../server/routes/orders.ts#L662) · [orders.ts:795](../../../server/routes/orders.ts#L795) · [orders.test.ts:611](../../../server/routes/orders.test.ts#L611) |
| #4 逐柜物理硬约束 | **未关闭** | 保存和选定均已调用逐柜复验，路由测试覆盖混目的国 VGM、地板载荷和 `HARD` 轴荷的失败路径。但地板峰值存在实算漏判，载荷上限和部分海运配置仍未进入硬拦截，草稿入口也接受未经结构验证的柜状态。风险和修复见第二部分 P0。 [plans.ts:866](../../../server/routes/plans.ts#L866) · [plans.ts:1537](../../../server/routes/plans.ts#L1537) · [packingWorker.ts:250](../../../server/services/packingWorker.ts#L250) · [plans.test.ts:967](../../../server/routes/plans.test.ts#L967) · [plans.test.ts:1094](../../../server/routes/plans.test.ts#L1094) |
| #5 单柜重排的托盘唯一性 | **去重已补，完整性未关闭** | 成功迁入目标柜的托盘会从来源柜移除，整批复验后在一个事务内写方案和版本。测试验证跨柜迁移、单一归属及总货重。但取走支撑件触发来源柜重排时，只采用 `otherRepack.placements`，来源柜新掉出的托盘自动落入 `unplacedUnitIds`，请求仍返回成功。测试未断言受影响柜中其余托盘全部保留。最小修复是比较迁移前后受影响柜的托盘集合，对非用户指定的脱落返回 `422` 或要求显式确认，补来源柜支撑失效用例。 [plans.ts:1043](../../../server/routes/plans.ts#L1043) · [plans.ts:1069](../../../server/routes/plans.ts#L1069) · [plans.ts:1123](../../../server/routes/plans.ts#L1123) · [packingWorker.ts:134](../../../server/services/packingWorker.ts#L134) · [plans.test.ts:1228](../../../server/routes/plans.test.ts#L1228) |
| #6 混柜加权装载率 | **原问题关闭** | 初算和服务端指标共用容积加权函数，排除已废止柜。引擎测试锁定 `40HQ 90% + 20GP 30% = 71.81%`，路由测试执行保存、回滚、选定并核对指标。 [engine.ts:35](../../../src/smartpack/engine.ts#L35) · [engine.ts:878](../../../src/smartpack/engine.ts#L878) · [packingWorker.ts:128](../../../server/services/packingWorker.ts#L128) · [engine.test.ts:85](../../../src/smartpack/engine.test.ts#L85) · [plans.test.ts:861](../../../server/routes/plans.test.ts#L861) |
| #7 恢复旧草稿静默覆盖 | **原问题关闭** | Store 新建草稿取方案锁版本，刷新保留同方案的脏草稿，恢复沿用原 `baseVersion`，保存及重排提交该基准。Store 测试实际调用动作并覆盖刷新、再次编辑、恢复和 `409` 后保留；Fastify 测试断言旧请求不覆盖 v2。数据库为 Mock，浏览器重登录未实测。 [store.ts:215](../../../src/smartpack/store.ts#L215) · [store.ts:313](../../../src/smartpack/store.ts#L313) · [store.ts:595](../../../src/smartpack/store.ts#L595) · [store.ts:948](../../../src/smartpack/store.ts#L948) · [draftRecovery.test.ts:259](../../../src/smartpack/draftRecovery.test.ts#L259) · [plans.test.ts:1475](../../../server/routes/plans.test.ts#L1475) |
| #8 交叉批次、重复选定和僵死任务 | **未关闭** | 初算与选定已按订单有序加锁，选定会淘汰重叠候选，Worker 后的落库异常也进入清理分支。`RUNNING` 超龄清理与正常完成之间仍缺任务状态交接保护。部分/整单废止也可造成方案、订单和托盘占用分裂。测试调用真实 Worker、模拟锁和事务，覆盖正常顺序与故障注入，未覆盖旧任务迟到落库或废止后的占用状态。见第二部分 P0。 [plans.ts:332](../../../server/routes/plans.ts#L332) · [plans.ts:631](../../../server/routes/plans.ts#L631) · [plans.ts:701](../../../server/routes/plans.ts#L701) · [plans.ts:809](../../../server/routes/plans.ts#L809) · [plans.ts:1599](../../../server/routes/plans.ts#L1599) · [plans.test.ts:1260](../../../server/routes/plans.test.ts#L1260) · [plans.test.ts:1420](../../../server/routes/plans.test.ts#L1420) |
| #9 旧 JSON、LocalStorage 和分享链接 | **按 A2 关闭** | 最新提案明确排除三种旧方案入口，`main.tsx` 与 A2 一致。旧格式往返测试随兼容要求一并退出本期范围。 [proposal.md:71](proposal.md#L71) · [main.tsx:7](../../../src/main.tsx#L7) |
| #10 GitHub Pages 发布 | **按 B1 关闭** | 唯一工作流移除了 Pages 权限、上传和发布步骤，仅保留 `npm ci` 与四道门禁。已核对 YAML，四道命令已在本机执行。 [deploy.yml:1](../../../.github/workflows/deploy.yml#L1) · [deploy.yml:21](../../../.github/workflows/deploy.yml#L21) |
| #11 非默认数据库密码空库启动 | **未关闭** | 初始化 SQL 已从运行环境读取和设置应用密码，消除了固定密码。但 API 把原始密码直接拼入连接 URI。含 `#` 的虚构密码在 SQL 侧可按字面量保存，使用 Compose 的拼接格式时 `loadEnv` 拒绝该 URI。运行时确认百分号编码后 `pg` 解析能还原原始密码。现有部署测试主要断言文件包含字符串，本机没有 Docker，未验证空库健康启动。最小修复是使用结构化数据库连接参数，或对 URI 用户名和密码编码后再组装。实库门禁应覆盖非默认角色及含保留字符的密码。 [docker-compose.yml:5](../../../deploy/docker-compose.yml#L5) · [docker-compose.yml:35](../../../deploy/docker-compose.yml#L35) · [postgres-init.sql:4](../../../deploy/postgres-init.sql#L4) · [postgres-init.sql:21](../../../deploy/postgres-init.sql#L21) · [env.ts:36](../../../server/config/env.ts#L36) · [rls.integration.test.ts:57](../../../server/db/rls.integration.test.ts#L57) |

### P1 · 强烈建议上线前修复

| 原编号 | 判定 | 代码、测试证据与遗留修复 |
| --- | --- | --- |
| #1 登录、改密与 API 双语 | **部分关闭** | 组织切换、改密本地校验和按钮已进入词典。实测 `requestJson` 能翻译所列认证错误，源码断言只扫描三个文件。`authStore` 仍有中文异常兜底，客户端对未列入映射的错误直接显示后端文本，新修复的 `ORDER_ALREADY_SELECTED` 和 `HARD_CONSTRAINT_FAILED` 会回落到中文。最小修复是补稳定错误码与结构化细节的双语模板，将认证兜底迁入词典，并扩充英文路径断言。 [LoginPage.tsx:115](../../../src/smartpack/pages/LoginPage.tsx#L115) · [ChangePasswordModal.tsx:32](../../../src/smartpack/components/ChangePasswordModal.tsx#L32) · [authStore.ts:49](../../../src/smartpack/authStore.ts#L49) · [authStore.ts:74](../../../src/smartpack/authStore.ts#L74) · [client.ts:44](../../../src/smartpack/api/client.ts#L44) · [client.ts:78](../../../src/smartpack/api/client.ts#L78) · [i18n.test.ts:158](../../../src/i18n/i18n.test.ts#L158) |
| #3 Access Token 过期清掉 Refresh Cookie | **原问题关闭** | 校验过期凭证只清 Access Cookie。Fastify 测试用真实过期 JWT、Cookie jar 和三次路由请求断言 `401 → refresh 200 → 重试 200`。测试手工驱动续期，客户端自动化与多标签页竞争的覆盖仍有限。 [auth.ts:99](../../../server/middleware/auth.ts#L99) · [client.ts:171](../../../src/smartpack/api/client.ts#L171) · [auth.test.ts:394](../../../server/routes/auth.test.ts#L394) |
| #4 算柜测试真实性 | **部分关闭** | 已严格断言候选数、三种策略、三个索引与 ID 唯一性，并运行真实 Node Worker。旧草稿冲突、重叠批次和硬约束已新增路由测试。锁是内存实现，`COMMIT`/`ROLLBACK` 分支只释放模拟锁，未执行 PostgreSQL 持久化和回滚。实库套件也缺上述三条路由用例。最小修复是在 PostgreSQL 测试环境用独立连接执行交叉批次与双写冲突，校验提交后的数据库状态。 [plans.test.ts:193](../../../server/routes/plans.test.ts#L193) · [plans.test.ts:559](../../../server/routes/plans.test.ts#L559) · [plans.test.ts:630](../../../server/routes/plans.test.ts#L630) · [plans.test.ts:1260](../../../server/routes/plans.test.ts#L1260) · [rls.integration.test.ts:161](../../../server/db/rls.integration.test.ts#L161) |
| #5 破坏性数据库回退 | **生产拦截已补，空库保护未关闭** | `NODE_ENV=production` 硬拒绝初始卸载，测试也验证显式确认无法放行生产。非生产确认后，所谓空库只检查 5 张表，遗漏主数据、配置、集成日志等同样会被 `DROP` 的数据，且检查在执行事务之外。最小修复是用明确的临时库标记和完整的受影响表清单，将检查与卸载置于同一、能排除并发写的事务。 [migrate.ts:44](../../../server/db/migrate.ts#L44) · [migrate.ts:74](../../../server/db/migrate.ts#L74) · [migrate.ts:95](../../../server/db/migrate.ts#L95) · [0001_init.down.sql:2](../../../server/db/migrations/0001_init.down.sql#L2) · [migrate.test.ts:45](../../../server/db/migrate.test.ts#L45) |

### 明确延后项

- **P1 #2** 继续按任务约定延后。原基准拖拽帧写 Zustand，本次两组差异均没有改动 `src/scene/`。 [tasks.md:259](tasks.md#L259) · [DragController.tsx:130](../../../src/scene/DragController.tsx#L130)
- **原 P2** 继续按任务约定延后。版本摘要查询仍读取完整布局。 [tasks.md:261](tasks.md#L261) · [plans.ts:1354](../../../server/routes/plans.ts#L1354)

## 第二部分 · 独立增量对抗审查

### P0 · 阻断上线

1. **地板集中载荷和柜体净载荷可被判为通过。** 同源引擎按 200 mm 步长抽查 1 m 窗口，服务端据此放行。使用仓库 `20GP` 柜型与合成托盘执行 `evaluateContainer`，一个从 100 mm 起、长 1,000 mm、重 4,800 kg 的托盘在实际峰值区间产生 4,800 kg/m，代码报告 **4,320 kg/m / PASS**，柜型上限为 4,500 kg/m，硬失败数组为空。另一次调用将柜型净载荷配置为 1,000 kg，1,100 kg 的装载同样没有硬失败。初装器读取净载荷上限，保存和选定的复验只检查 VGM 等项目。最小修复是按货物端点及端点减窗口长度求精确峰值，在比较前保留精度，并把净载荷独立纳入共享硬约束。补这两个数值边界及选定拒绝测试。 [engine.ts:23](../../../src/smartpack/engine.ts#L23) · [engine.ts:413](../../../src/smartpack/engine.ts#L413) · [engine.ts:512](../../../src/smartpack/engine.ts#L512) · [engine.ts:621](../../../src/smartpack/engine.ts#L621) · [seedData.ts:19](../../../src/smartpack/seedData.ts#L19) · [packingWorker.ts:262](../../../server/services/packingWorker.ts#L262)

2. **逐柜规则已正确找到，但航线重心上限和禁止拼柜仍不起约束作用。** 解析器合并 `maxCogEccentricMm`、`allowCoLoad`，种子也配置了禁止拼柜与毫米级重心上限。`evaluateContainer` 对航线约束实际读取 VGM 覆盖值和木材提示，重心使用通用百分比阈值，复验未拒绝禁止拼柜的多订单布局。风险是超过目的国/船司规则的候选仍可选定。最小修复是明确这两个已有字段的判定语义，在初算和保存/选定的共享复验中落实限制；补同品牌多订单禁拼柜及毫米限值临界测试。 [engine.ts:135](../../../src/smartpack/engine.ts#L135) · [engine.ts:372](../../../src/smartpack/engine.ts#L372) · [engine.ts:452](../../../src/smartpack/engine.ts#L452) · [engine.ts:488](../../../src/smartpack/engine.ts#L488) · [seedData.ts:106](../../../src/smartpack/seedData.ts#L106) · [packingWorker.ts:250](../../../server/services/packingWorker.ts#L250)

3. **草稿可写入柜状态和未经复验的摆放，作业导出信任同一份数据。** 保存入口只校验 `z.array(z.unknown())`，直接转为 `SolvedContainer[]`。复验跳过客户端提交为 `VOIDED` 的整柜，保持其摆放和检查结果原样，活动柜的位置也缺少有限数及严格类型检查。选定只要求至少有一个活动柜，没有检查任何活动柜实际装入托盘；步骤表在所选方案内查到柜 ID 就导出，也没有排除已废止柜。作业人员可能拿到跳过来源校验和物理复验的步骤表。最小修复是仅接收受约束的摆放变更，服务端管理柜 ID、状态并派生步骤，保存时拒绝非法坐标、重复柜及越权托盘，选定和导出只使用有效的非空活动柜。 [plans.ts:63](../../../server/routes/plans.ts#L63) · [plans.ts:866](../../../server/routes/plans.ts#L866) · [packingWorker.ts:184](../../../server/services/packingWorker.ts#L184) · [packingWorker.ts:217](../../../server/services/packingWorker.ts#L217) · [plans.ts:1549](../../../server/routes/plans.ts#L1549) · [plans.ts:1854](../../../server/routes/plans.ts#L1854)

4. **超龄任务结束后仍可落库，整单重排也绕开了算柜任务互斥。** 新算柜会将超龄的重叠 `RUNNING` 行置 `FAILED`，旧任务结束后仅重查选定占用，仍写候选并无条件按任务 ID 标记 `COMPLETED`。限时只覆盖 Worker，本身无法阻止落库事务等待期间任务超龄。整单重排同样调用三候选 Worker，却没有登记 `RUNNING`、对同订单互斥，或在提交前验证订单占用。风险是同批产生两套任务结果，或在另一个方案已锁定订单时仍进行重排。最小修复是复用按订单的任务生命周期，在提交事务持锁并用条件更新确认任务仍有效后才写候选，断言旧任务迟到和两入口并发时只有一个任务能写入。 [plans.ts:631](../../../server/routes/plans.ts#L631) · [plans.ts:687](../../../server/routes/plans.ts#L687) · [plans.ts:701](../../../server/routes/plans.ts#L701) · [plans.ts:792](../../../server/routes/plans.ts#L792) · [plans.ts:1244](../../../server/routes/plans.ts#L1244) · [plans.ts:1266](../../../server/routes/plans.ts#L1266)

5. **废止后的订单、方案和托盘占用会互相矛盾。** 整单废止会废止包含目标订单的所有方案，却只释放目标订单自己的托盘、更新它自己的状态。同品牌合批中其余订单会保留 `SELECTED`，下一次算柜被新加的选定守卫拒绝。逐柜废止即使将最后一柜废止，也没有重算订单状态，而且清理托盘只按 ID，缺少 `current_plan_id` 的归属条件。候选或历史废止可能清除另一方案的当前归属。最小修复是以相关订单一组锁和事务统一完成选定／废止状态迁移，释放条件必须匹配当前方案，按剩余有效柜重算每张订单，覆盖合批整单废止与最后一柜废止后重新算柜。 [plans.ts:345](../../../server/routes/plans.ts#L345) · [plans.ts:1609](../../../server/routes/plans.ts#L1609) · [plans.ts:1684](../../../server/routes/plans.ts#L1684) · [plans.ts:1753](../../../server/routes/plans.ts#L1753) · [plans.ts:1802](../../../server/routes/plans.ts#L1802)

6. **会话过期后换账号，可在同一标签页看到原账号的业务状态。** `markSessionExpired` 只改认证状态，重新登录只同步用户身份及品牌筛选。应用在认证成功后立即渲染工作台，`hydrateAll` 异步覆盖旧状态，失败时保留旧数据。工作台直接使用 Store 中的方案和草稿，未按新用户授权筛选。效果可包括旧品牌的方案编号、托盘和布局在新身份下显示，且旧请求可能迟到写回。最小修复是在身份或授权范围改变时清空内存快照、丢弃旧请求响应，成功加载新身份数据前阻止旧数据渲染；按用户和方案键保留离线草稿。 [authStore.ts:20](../../../src/smartpack/authStore.ts#L20) · [authStore.ts:49](../../../src/smartpack/authStore.ts#L49) · [authStore.ts:87](../../../src/smartpack/authStore.ts#L87) · [SmartPackApp.tsx:39](../../../src/smartpack/SmartPackApp.tsx#L39) · [SmartPackApp.tsx:179](../../../src/smartpack/SmartPackApp.tsx#L179) · [store.ts:293](../../../src/smartpack/store.ts#L293) · [Workbench3DPage.tsx:82](../../../src/smartpack/pages/Workbench3DPage.tsx#L82)

7. **一键生产部署默认在网络端口上使用明文认证。** Compose 以 `NODE_ENV=production` 启动，但将 `COOKIE_SECURE` 默认覆盖为 `false`，并把 Nginx 的 HTTP 端口发布到主机；一键脚本显示主机 HTTP 登录地址。生产环境默认路径会明文传输密码和会话 Cookie。最小修复是生产入口要求 TLS 与 `Secure` Cookie，将内部 HTTP 健康探针单独保留；如由外部代理终止 TLS，默认只让受控代理访问内部端口，检查生产登录和 Cookie 属性。 [docker-compose.yml:30](../../../deploy/docker-compose.yml#L30) · [docker-compose.yml:61](../../../deploy/docker-compose.yml#L61) · [nginx.conf:1](../../../deploy/nginx.conf#L1) · [deploy.sh:134](../../../deploy/deploy.sh#L134) · [jwt.ts:57](../../../server/auth/jwt.ts#L57)

### P1 · 强烈建议上线前修复

1. **首次强制改密后，工作台不会自动补载。** 登录后应用在待改密状态就调用 `hydrateAll`，新增守卫会使这批业务请求返回 `403`。改密更新同一用户的对象，加载效应依赖 `userId`、状态和品牌，均未变化，业务数据仍可能为空直到刷新或切换筛选。最小修复是只在 `mustChangePassword` 为假时加载，并将其列为依赖，覆盖首次登录改密后无需刷新即可看到已授权数据。 [SmartPackApp.tsx:39](../../../src/smartpack/SmartPackApp.tsx#L39) · [SmartPackApp.tsx:190](../../../src/smartpack/SmartPackApp.tsx#L190) · [authStore.ts:74](../../../src/smartpack/authStore.ts#L74) · [auth.ts:137](../../../server/middleware/auth.ts#L137)

2. **实库 RLS 用例的夹具无法插入，负例也可能把别的 SQL 错误当成 RLS 拒绝。** `kd_orders` 要求 `order_batch_no`、`prod_batch_no`、`ship_batch_no`、`dest_country_name`、`shipping_line` 非空且无默认值，实库用例三个 INSERT 都省略这些列。正例先触发约束失败。负例只断言任意异常，即使禁掉策略也不能证明拦截来自 RLS。最小修复是补齐所有字段并要求 RLS 的 SQLSTATE `42501`，同时保留同身份同租户的写入成功对照。 [0001_init.sql:115](../../../server/db/migrations/0001_init.sql#L115) · [rls.integration.test.ts:222](../../../server/db/rls.integration.test.ts#L222) · [rls.integration.test.ts:259](../../../server/db/rls.integration.test.ts#L259)

3. **浏览器精调与服务器逐柜复验选择不同的海运规则。** 编辑 Store 和 3D 视口仍按 `plan.destCountry` 取第一条规则，目标柜型、船司和当前柜实际货物订单未参与选择。多目的国或同一目的国多船司时，保存前的 VGM/检查显示可能与服务端结果相反。最小修复是让每个前端计算入口使用同一逐柜解析器，传入柜型、当前摆放和订单，补同一布局两端检查结果一致的测试。 [store.ts:716](../../../src/smartpack/store.ts#L716) · [store.ts:753](../../../src/smartpack/store.ts#L753) · [SmartPackViewport.tsx:129](../../../src/smartpack/components/SmartPackViewport.tsx#L129) · [packingWorker.ts:250](../../../server/services/packingWorker.ts#L250)

4. **刷新令牌轮换在并发时可产生两个有效后继。** 两个请求可先读到同一未吊销行。虽然 UPDATE 限制 `revoked_at IS NULL`，代码忽略更新行数，两条事务路径都可插入新令牌。已有重放测试按顺序发请求，不能捕获这类竞争。最小修复是将吊销作为原子条件更新，只有 `RETURNING` 命中的事务可创建后继，并用实库并行刷新断言后继唯一。密码变更后还应校验会话纪元，让此前签发的 Access Token 随改密失效。当前改密只吊销 Refresh Token，守卫用实时待改密标志，旧 Access Token 在原有效期内仍可能恢复访问。 [auth.ts:172](../../../server/routes/auth.ts#L172) · [auth.ts:194](../../../server/routes/auth.ts#L194) · [auth.ts:301](../../../server/routes/auth.ts#L301) · [auth.ts:112](../../../server/middleware/auth.ts#L112) · [auth.test.ts:181](../../../server/routes/auth.test.ts#L181)

5. **业务界面和步骤表在英文会话仍输出中文文案，步骤 CSV 同时缺少统一字段转义。** 订单页新增建单、CSV 和空态文案仍是中文，恢复旧草稿的新提示也是硬编码。步骤 CSV 直接拼接可编辑的单号和托盘号，名称、摘要、备注只加外引号。逗号、双引号和换行可能改变列内容，电子表格也可能把输入当成公式。最小修复是将 UI 文案移入双语词典，给 CSV 固定明确的导出语言契约并使用统一的 CSV 转义与公式防护，保留计算引擎的零 DOM 边界。 [OrdersPage.tsx:161](../../../src/smartpack/pages/OrdersPage.tsx#L161) · [store.ts:611](../../../src/smartpack/store.ts#L611) · [engine.ts:1017](../../../src/smartpack/engine.ts#L1017) · [plans.ts:1870](../../../server/routes/plans.ts#L1870)

### P2 · 可延后优化

- **发布清单还引用已撤出的验收目标。** 清单仍列旧 JSON／URL 往返及 Pages 发布、回滚。风险是按当前清单执行时误将 A2、B1 算作验收失败。最小修复是标注本次 A2、B1 适用范围，把对应条目落到全栈 API / CSV 往返和 Compose 回滚验证。此项只涉及清单口径。 [saas-release-checklist.md:3](../../../checklists/saas-release-checklist.md#L3) · [saas-release-checklist.md:16](../../../checklists/saas-release-checklist.md#L16) · [saas-release-checklist.md:34](../../../checklists/saas-release-checklist.md#L34)

## 运行门禁与验证边界

| 命令 | 实测结果 |
| --- | --- |
| `npm run typecheck` | 退出码 `0`，前端与 `tsconfig.server.json` 均通过 |
| `npm test` | 退出码 `0`，27 个测试文件，351 项通过、1 项跳过。跳过项是要求 `TEST_DATABASE_ADMIN_URL` 和 `TEST_DATABASE_URL` 的 PostgreSQL RLS 用例 |
| `npm run build` | 退出码 `0`，完成生产构建。Vite 提示前端主 JS 约 1.91 MB，gzip 约 556 kB。测试另有 Three.js CJS 弃用告警 |
| `npm run build:server` | 退出码 `0`，生成 API 与 Worker 两个 ESM 产物 |
| 临时目录 `npm test -- server/routes/plans.test.ts` | 从 `HEAD` 导出源码，复用现有依赖，无预构建 Worker。11 项通过，覆盖真实 Node Worker 开发入口 |
| `bash -n deploy/deploy.sh` | 通过。`docker compose version` 与 `psql --version` 均提示命令不可用 |

- 数值核验直接调用仓库的 `evaluateContainer` 和 `getHardConstraintFailures`。连接 URI 核验调用 `loadEnv` 和 `pg.Client` 参数解析，使用虚构凭据。并发、认证状态和浏览器流程发现来自代码路径与现有测试核对。实库锁、Compose 空库、浏览器/WebGL 显存和提案的五组端到端场景未获运行证据。 [packingWorker.ts:43](../../../server/services/packingWorker.ts#L43) · [rls.integration.test.ts:161](../../../server/db/rls.integration.test.ts#L161) · [proposal.md:124](proposal.md#L124)
- `src/scene/`、`plannerBridge.ts`、`src/domain/`、`src/physics/`、`src/rules/`、`src/packing/`、`src/sim/` 和 `src/io/` 在完整差异中无改动。SmartPack 保留原 mm/kg/m³ 契约和桥接换算。CSV 浏览器下载副作用位于 `csvDownload.ts`，同源引擎通过 Node 和 Worker 检查。未看到原轴荷静力学和 3D 坐标测试断言被削弱。 [design.md:34](design.md#L34) · [csvDownload.ts:1](../../../src/smartpack/csvDownload.ts#L1) · [engine.test.ts:24](../../../src/smartpack/engine.test.ts#L24)
- `git ls-files` 核对 `release/` 和 `.env` 无跟踪文件，`git check-ignore` 确认可匹配 `release/` 和 `deploy/.env`。本轮只有本报告写入版本控制工作区，构建产物在忽略目录。

## 放行结论

**P0 未清零，不能进入发布自检放行，不能合并。** `tasks.md` 的修复勾选保留为实现记录。复审放行仍取决于关闭上述 P0，补齐可执行的 PostgreSQL 验证，并在支持 Docker 的环境通过非默认凭据空库启动验收。A2、B1 和已明确延后项按拍板执行。 [tasks.md:249](tasks.md#L249) · [tasks.md:259](tasks.md#L259) · [tasks.md:263](tasks.md#L263)
