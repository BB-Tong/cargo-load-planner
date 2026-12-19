**签发 P0=0（范围限定：d3629e0...73d8ba8 的已审查切片；不等于合并/上线验收通过）**

# SmartPack KD 第 13 轮 P0 清零复核报告（只读）

- **审查日期**：2026-12-19
- **仓库 / 分支**：`/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner` @ `feat/smartpack-kd`，HEAD `73d8ba8`（`fix(...): fail deploy when health probe fails and extend HSTS coverage`）
- **审查基线**：`d3629e0...73d8ba8`（115 个文件、约 36,271 行新增 / 2,422 行删除；含文档与测试）
- **任务**：P0 清零复核（只读），覆盖安全与凭据、数据持久化与并发、坐标与装柜物理、Three.js 与前端状态、部署与 TLS 五个分片，并逐项核对已知问题 a~e

> 说明：本轮只读。除新建本报告 `docs/changes/20261207-smartpack-saas-backend/review-13.md`（未 `git add`、未 `commit`、未 `push`）外，未修改任何文件；未建库、未建角色、未改 Docker 配置。工作区起始时已跟踪文件干净，无未跟踪文件。

## 一、先行阅读的既有证据（未重复劳动）

| 证据 | 结论摘要 | 本轮采信情况 |
|---|---|---|
| `pg16-gate.md`（P0-1，基线 `195b19b` + `228a200` 新增实库用例） | 全新 PG16 空库 + 全新 `NOINHERIT/NOBYPASSRLS` 角色；7/7 实库套件 44 passed / 0 skipped；完整 `npm test` 628 passed / 0 skipped；四项门禁退出码 0；42501/409/422 持久化断言通过；独立 psql 探针 `forged_rows=0` | 采信；与仓库测试文件名、行号及 `server/db/testGlobalSetup.ts` 对应 |
| `compose-tls-acceptance.md`（P0-2，基线 `228a200`） | 隔离 Compose 项目 + 非默认 DB 角色（`sp_admin_synth`/`sp_app_synth`）+ 含 URI 保留字符口令；8 项清单全过（迁移、种子、健康探针、可信 HTTPS 登录/刷新、两类 `Secure`/`HttpOnly` Cookie、明文 API 拒绝、业务读写、重启留存）；另发现并记录 `deploy.sh` 探针失败仍 exit 0、HSTS 未覆盖 HTML/静态资源 | 采信；其中两项已在 `73d8ba8` 修复，见分片五与问题 e |
| `review-p1-batch.md`（P1-1~P1-5，HEAD `e78e699`） | P1 批次放行；5 P2 + 5 P3 均非阻断；P1-1 文案、P1-2 幂等作废/SELECT 保留、P1-3 版本摘要收窄、P1-4 TLS 探针不跳过校验、P1-5 动态回归 | 采信；其中 P2-1/2/3 已由 `3200e22`、`73d8ba8` 关闭，P2-5 已由 P0-1 关闭，残余见本报告 P3 |
| `dynamic-verification-r12.md`（R3-P1-7 / P1-5） | 600 帧拖拽 1 次 Zustand 通知；坐标/光照等价；跨 locale 输出一致；推荐资格切换 | 采信；对应测试在 `src/scene/scene.test.ts`、`src/sim/sequence.test.ts`、`src/smartpack/engine.test.ts`、`src/smartpack/hardConstraintOutput.test.ts` |
| `deploy-tls-p2-fixes.md` | IPv6 SAN 规范化、`normalize_host`、`TLS_CA_BUNDLE` 环境回退；端到端桩与真实 `openssl`/`curl` 复核 | 采信；`deploy.sh:63-197` 与文档一致 |
| `schema-drift-0002-auth-session-epoch.md` | `0002_auth_session_epoch.sql` / `session_epoch` 在本仓 git 全部对象中不存在；HEAD 代码对该表全部显式列名，无 `SELECT *`；远端漂移来源未闭环 | 采信；属测试库环境漂移，非本仓 HEAD 缺陷（见残余 P2/P3） |

## 二、本轮 HEAD 实跑命令

| 命令 | 退出码 | 实测结果 |
|---|---|---|
| `npm run typecheck` | `0` | 前端 + `tsconfig.server.json` 均无错误 |
| `npm test` | `0` | `Test Files 49 passed | 6 skipped (55)`；`Tests 591 passed | 41 skipped (632)`。6 个跳过文件 / 41 例均为 `TEST_DATABASE_*` 未设置的实库套件（本地无 PG 变量）；实库结果见 P0-1 |
| `npm run build` | `0` | `✓ built in 276ms`（仅既有 chunk 体积提示） |
| `npm run build:server` | `0` | `dist-server/index.mjs` / `dist-server/packingWorkerEntry.mjs` 构建完成 |
| `bash -n deploy/deploy.sh` | `0` | 语法检查通过 |
| `npx vitest run server/db/deploy-script.test.ts` | `0` | `7 passed (7)`（P1-4 / P0-2-fix 的桩驱动场景） |
| `npm audit`（全量） | 非零 | `2 critical`：`vite 8.3.5`、`cross-spawn 7.0.6`（详见问题 d） |
| `npm audit --omit=dev` | 非零 | `1 critical`：`cross-spawn 7.0.6`（详见问题 d） |
| `git diff --check d3629e0...HEAD` | `2` | 仅 `compose-tls-acceptance.md` 的 psql 表格代码块存在行尾空格（12 处）；无空白错误涉及源码 |

> 与 P0-1 的数量差异说明：P0-1 基线 `195b19b` 在新增 `plans.occupancy.integration.test.ts` 525 行（`228a200`）之前为 55 文件 / 628 用例（0 skipped）；此后 `228a200` 新增 2 个实库用例（已包含在 628 中）、`73d8ba8` 为 `deploy-script.test.ts` 新增 4 例（571→591 通过，+4），故当前总数 632 与证据算术一致。`195b19b..HEAD` 对 `server/`、`src/` 生产代码零改动（仅 `deploy/`、`deploy-script.test.ts`、实库测试与文档），因此 P0-1 实库结论对 HEAD 有效。

---

## 三、五个分片审查结论

### 分片 1 · 安全与凭据

**结论：已覆盖，未确认 P0。**

已核查路径与依据：

1. **默认凭据与生产拦截**：`server/config/env.ts` 的 `isForbiddenProductionJwtSecret` / `isForbiddenProductionAdminPassword` / `isForbiddenProductionDbUrl` 在 `NODE_ENV=production` 下拒绝占位符、`Admin@123456`、短 JWT 密钥与弱数据库口令；`deploy/deploy.sh:48-57,301-328` 在启动前拒绝空值/占位符并校验 `JWT_SECRET>=32`、管理员口令 `>=8`；不存在 `.env` 时生成随机密钥并 `chmod 600`。`.dockerignore` 排除 `.env*`、`*.key`、`*.pem`、`certs`、`release`；`.gitignore` 排除 `.env`。P0-2 与 P0-1 的合成凭据验收已覆盖保留字符口令与非默认角色。
2. **会话与 token 生命周期**：`server/auth/session.ts` 统一登录、续期、改密、重置与禁用的 `users` 行锁边界（锁序 `users -> auth_refresh_tokens`）；`server/routes/auth.ts:143-265` 续期先定位 token 行再由 `lockSessionUser` 持锁复读，重复使用旧 token 时区分 `REFRESH_CONFLICT`（存在存活后继，不清 Cookie、不签发）与 `EXPIRED/REVOKED`（清 Cookie）；`ver` 版本号在改密/重置/改角色时递增并由 `server/middleware/auth.ts:133-140` 强制校验；`server/auth/password.ts` 使用随机盐 scrypt 与 `timingSafeEqual`，refresh token 为 `orgId + 32 字节随机`、库内仅存 SHA-256。实库证据见 `auth.concurrency.integration.test.ts`（4 例）与 `rls.integration.test.ts`。
3. **页面会话与跨标签隔离**：`server/auth/pageSession.ts` 签发绑定 userId/orgId/role/allowedBrands 的 HS256 页面会话；`server/middleware/auth.ts:157-185` 对所有非 `/auth/*` 的 Cookie 请求强制 `x-sp-page-session`，且与当前 Cookie 身份逐项比对；访问令牌与页面会话因 claims 结构互斥（访问令牌要求 `username`，页面会话要求 `sid`+`allowedBrands`）不能互相冒用。`src/smartpack/api/client.ts:472-526` 校验登录/刷新/`me`/改密响应的身份一致性并跨标签广播 `identity-changed`/`logout`；`logout` 清空绑定。下载改为带请求头的受控 `fetch`（`requestFile`），页面会话不再进入 URL 与访问日志（`server/app.ts:26-95` 同时做查询串脱敏与日志字段 redact）。
4. **越权与角色边界**：所有业务读取均用 `organization_id` 过滤 + `withTenantTx`（`app.current_org_id` 事务局部设置，`server/db/pool.ts:51-72`）；`requireRoles` 与 `assertBrandAllowed`/`effectiveAllowedBrands` 贯穿订单、算柜、方案、导出、管理接口；`OPERATOR` 仅可读且对方案列表/版本/作业导出走 `isOperationalPlanForOperator`；`PACK_ENG` 仅主数据写；`BIZ_ADMIN` 可管理同组织用户与阈值，自禁用/自降级被拒绝；`admin.*` 目标用户与 `reset-password` 均按 `organization_id` 限定。RLS 17 张租户表 `ENABLE` + `FORCE`（`0001_init.sql:260-413`），P0-1 以全新 `NOBYPASSRLS` 角色实测跨租户写 42501 且伪造行不落库。
5. **生产传输与 Cookie**：`jwt.ts` 生产强制 `Secure`、`HttpOnly`、`SameSite=Lax`、`Path=/api`；`nginx.conf` 仅启用 TLS1.2/1.3，80 端口 `/api/` 恒返回 426，其余 301 到带外部端口的 HTTPS；CORS 为单源 + `credentials: true`。P0-2 已实测 Cookie 属性、明文 API 拒绝与可信 HTTPS（`--cacert`，无 `-k`）。

发现（均为非 P0，详见第五节风险清单）：

- P3：`/auth/change-password` 未挂限流（需已登录 + 当前口令，风险有限）；登录对“组织不存在”和“口令错误”响应一致但存在 scrypt 耗时差（账户/组织枚举旁路，低危）。
- P3：`server/routes/plans.ts:2385` `repack-order` 传给 Worker 的 `taskNo` 仍是 `prep.plan.task_no`（而非新生成的 `repackTaskNo`）；仅影响瞬时候选的 ID/planNo，不落库，无安全影响。

### 分片 2 · 数据持久化与并发

**结论：已覆盖，未确认 P0。**

已核查路径与依据：

1. **事务与租户上下文**：除登录的 `organizations` 查询（无 RLS 根表）外，全部业务路由走 `withTenantTx`；`UUID_RE` 校验 `organization_id`；事务失败统一 `ROLLBACK` + `release`。
2. **乐观锁与版本**：订单、托盘、用户、阈值、主数据、方案均以 `version` + `WHERE version = expectedVersion` 守卫；方案所有写接口（草稿、单柜重排、整单重排、回滚、选定、选定复验、逐柜作废、整单作废）在 `UPDATE` 前校验版本并在 0 行时返回 409；`plans.ts:1898-1933`、`:2174-2256`、`:2400-2502`、`:2572-2701`、`:2714-2955` 均在同一事务内落布局、版本行、审计与 ESB。
3. **并发串行化**：`acquireOrderedOrderLocks` 按排序后的订单 ID 取 `pg_advisory_xact_lock`，所有跨表写路径（改品牌、加/改托盘、算柜、重排、选定、草稿、回滚、作废、复验）遵守同一锁序；主数据写与方案提交共享 `acquireMasterDataCommitLock`（`masterData.ts:22-29`）；`solve`/`repack-order` 在两个事务之间用 `solve_tasks` 的 `RUNNING` 互斥 + 超龄清理 + `claimRunningTaskCompletion` 取写权（`plans.ts:1122-1212`），并在提交事务内以锁复核订单版本/品牌、主数据指纹、参与托盘行版本与全集（`:1660-1711`、`:2174-2210`、`:2400-2438`）；`void-plans` 在订单集合扩大时抛出 `VoidPlansOrderSetExpandedError` 重试（`:3149-3300`）。
4. **幂等与版本保留**：`void-containers` 在无新作废柜、无释放托盘时早退（`:3352-3357`），不写版本/审计/ESB；`appendPlanVersionAndTrim` 裁剪 `change_type <> 'SELECT'` 以保护选定快照（`:1427-1439`）；摘要接口只查 8 个元数据列（`:2537-2544`），回滚仍读取完整 `containers_json/unplaced_unit_ids`（`:2603-2609`）。实库 P1-2/P1-3 用例（`plans.occupancy.integration.test.ts:942,1209`）验证了重复/混合作废、`max_plan_versions=1` 裁剪与回滚恢复。
5. **迁移可重复性与 RLS**：`runMigrations` 以会话级 `pg_advisory_lock(20261207,1)` + 单连接串行化整个入口，每迁移单事务并在失败时回滚，锁在 `finally` 释放（`migrate.ts:28-76`）；`testGlobalSetup.ts` 在全量测试前统一迁移，未设 `TEST_DATABASE_ADMIN_URL` 时为空操作、设置但失败时显式报错；破坏性 `--down` 在 production 硬阻断，并要求显式确认 + 临时库名 + 空表或 `--force-non-empty`（`migrate.ts:140-225`）。P0-1 在全新空库执行 `0001_init.sql` 并验证 17 张表 RLS 全开/强制（P0-2 同样核对 17 张表与表属主）。
6. **安全属性锁定**：`orders.ts:228-357` 判定有效占用（选定方案或部分作废方案中仍位于未作废柜的托盘），占用期间拒绝安全属性/托盘号/订单航线变更；`orders.active-plan-lock.integration.test.ts` 与 `units.safety.integration.test.ts` 以实库覆盖占用锁定、释放解锁及与选定并发的竞态。

发现（均非 P0）：

- P2：`revalidate-selection` 每次都追加 `SELECT` 快照，而裁剪显式保护 `SELECT`（`plans.ts:1427-1439`、`:3114-3123`）；对同一已选定方案反复复验会无上限增长历史快照，与 `max_plan_versions` 上限意图存在偏差（仅存储增长，不影响正确性）。
- P3：`void-containers` 未获取主数据提交锁，`loadMasterContext` 仅用于重算 metrics（`plans.ts:3361-3372`）；主数据并发更新可能使该次 metrics 基于新柜型，不影响布局与安全校验。
- P3：`schema-drift-0002-auth-session-epoch.md` 记录的远端测试库漂移仍未闭环（来源不在本仓 git 历史，HEAD 代码所有列显式且无 `SELECT *`）；接入前应清理/重建该漂移库或确认无人依赖。

### 分片 3 · 坐标与装柜物理正确性

**结论：已覆盖，未确认 P0。**

已核查路径与依据：

1. **坐标唯一边界**：`src/scene/coords.ts:17-46` 新增 `CARGO_TO_THREE_MATRIX`/`THREE_TO_CARGO_MATRIX`/`spanCentreToThree`，矩阵语义 `(x,y,z)->(x,z,-y)` 正确；`src/scene/goods/orientation.ts:35-55` 改为引用 `coords.ts` 的矩阵与 `toThree`，实例平移 `[tx,tz,-ty]` 与旧实现逐值等价；`DragController.tsx:495-500`（`applyDragGhostFrame`）改用 `setThree`/`boxToThree`；`DropController.tsx:356-365` 改用 `setThree`/`boxToThree`；`Viewport.tsx:270-274` 光照中心改用 `spanCentreToThree`。全仓 `src/scene` 非测试代码中不再有本次扩散范围内的手写轴翻转（`Annotations.tsx:54` 的预制 three 坐标点属基线既有，未在本次 diff 中改动）。
2. **单位与数值精度**：内部统一 `mm/kg/m³/TEU/%`；`evaluateContainer` 的体积 `(sizeX*sizeY*sizeZ)/1e9`、VGM、净载荷、重心偏心、连续 1m 地板峰值、轴荷比均保留原始精度判定、仅展示时舍入（`engine.ts:1670-2016`）；`formatCheckNumber` 固定 `en-US` 格式，`canonicalSignatureJson` 改为码元序，移除 `toLocaleString`/`localeCompare` 的宿主 locale 依赖（`engine.ts:28-36,312-322`；测试 `engine.test.ts:2284,2552` 断言）。`plans.ts:608-629` 的 `compareCodeUnits`/`canonicalJson` 与引擎一致。
3. **托盘/支撑约束**：`validateUnitMove`（`engine.ts:1490-1652`）校验包络/角件、门框、空间重叠、危品矩阵（`never`/`separate` 最短箱体距离）、危品压顶、承重等级矩阵、支承率、跨托开关、重心投影落于接触凸包、大不压小、对中偏移及上压载荷；`computePlacementSupportLoads`（`:1328-1448`）以静力/力矩平衡计算传递反力，循环/无支撑判 infeasible；`computePeakRunningFloorLoadKgPerM` + `computeFloorLoadPlacements`（`:594-712`）以保守作用区间与杠杆平衡替代旧均布假设；`getHardConstraintFailures` 以 `VGM/PAYLOAD/FLOOR_LOAD/COG_ECCENTRIC/CO_LOAD/HAZMAT/AXLE` 的 FAIL 为硬阻断（`:243-251,715-721`）。
4. **服务端复验一致性**：`server/services/packingWorker.ts` 的 `revalidateDraftContainers`（`:432-675`）与 `qualifyContainerJobOutput`（`:209-408`）复用同一 `validateUnitMove`、`evaluateContainer`、`sequencePlacementsWithSteps`，逐托盘校验并对作废柜只保留不复活；`qualifyFrozenContainerHardConstraints` 对已选定/部分作废方案按当前硬约束算法复核（`:519-556`）。`plans.ts` 的 `assertCandidateInputsFresh`（`:755-897`）阻止过期候选导出（尺寸/重量/危品/朝向许可/参与范围/规则与航线变化）。`sequencePlacementsWithSteps`/`orderSupportSequence` 以同一 20mm 接触容差、100mm² 重叠阈值生成施工顺序与层号（`engine.ts:1070-1149,1480-1487`），`src/sim/sequence.ts` 已去除 i18n 运行时依赖并输出结构化位置（`src/i18n/sequence.ts` 负责展示层翻译）。
5. **测试与证据**：`engine.test.ts`、`hardConstraintOutput.test.ts`、`hazmatMatrixHardConstraint.test.ts`、`constructionSequenceParity.test.ts`、`scene.test.ts`、`sequence.test.ts`、`store.support.test.ts` 以及 P0-1 的实库 409/422 用例覆盖上述路径；本轮 `npm test` 中相关套件全部通过。

发现（均非 P0/P1）：

- P2：引擎规则命中文本仍为中文并与前端前缀匹配耦合（问题 c），详见下文。
- P3：`validateUnitMove` 对空间重叠允许每轴 10mm（`engine.ts:1523`）为基线既有容差，前后端共用同一函数，无两端不一致。

### 分片 4 · Three.js 与前端状态

**结论：已覆盖，未确认 P0；发现 1 项 P1 回归（见下）与若干非阻断项。**

已核查路径与依据：

1. **渲染与帧写入**：`DragController.tsx:64-163` 引入瞬态帧通道（`publishDragFrame`/`subscribeDragFrame`）与 `DragPreviewFrame`；`update()`（`:283-312`）每帧只发布瞬态帧，仅在离散状态变化时 `store.setDrag(commit)`；`useFrame` 仅在非只读且 dirty 时调用 `update`；`DynamicSceneLabel` 用可变 `Vector3` + `useFrame` 更新标签位置，不触发 React/Zustand 写入，并在卸载时 `store.delete(id)`。`DropController.tsx:125-215` 的 `createDropPreviewController` 将指针跟随位置与离散状态分离，`DropGhostView` 用 `useSyncExternalStore` 只订阅离散变化、帧更新走命令式 `applyFrame`；`publish(null)`/卸载清理订阅。`dynamic-verification-r12.md` 的 600 帧 1 次 Zustand 通知与 R11-P1-1 用例继续通过。
2. **只读与锁传播**：`Viewport.tsx:273-302,334-337` 将 `readOnly` 传入 `useDragController`、`useCargoDrops`、`DragGhost` 与 Tipper/Tanker 交互；`resolveNativeDragGate` 在只读时禁止开始/更新/提交，并在锁定生效时取消进行中的拖拽并清除 ghost（`DragController.tsx:53-61,432-446,155-163`）；`SmartPackViewport.tsx:36-44,143-147` 将 `mode!=='edit'` 或 `readOnly` 映射为只读；`viewportReadOnly.test.ts` 覆盖。
3. **显存与资源安全**：本次场景改动未新增动态 `BufferGeometry`/`Material`/`Texture`；继续复用 `UNIT_BOX`、`ghostMaterials`、`LabelStore`；标签在卸载时删除；无 `useFrame` 内 React `setState`/Zustand 写入（瞬态帧经模块级监听器直达 Three 对象）。
4. **前后端状态一致性**：`src/smartpack/store.ts` 引入 `sessionEpoch`/`dataEpoch` 会话上下文校验（每个异步动作捕获 `SessionRequestContext`，迟到响应不落状态）、`draftEditLock`（select/save/rollback 请求期间锁编辑，`isDraftEditLocked` 拦截本地编辑与同步）、草稿 `revision` 与请求快照校验（响应与当前草稿不一致时保留新草稿并把 `baseVersion` 推进到新服务器版本）、恢复草稿校验 userId/planId、`resetSession` 在切换账号/品牌时清空原生 Store 撤销历史；`authStore.ts` 用 `authEpoch` 丢弃迟到登录/改密响应，`logout` 先清本地状态；`api/client.ts` 实现页面会话请求头、并发刷新冲突重试、`sessionStorage`+跨标签广播与过期处理器。
5. **表单/导出前端**：`Workbench3DPage.tsx` 打印走服务端同版本同柜 `job-output-qualification`（`fetchPlanOutputPrintPackage`）二次复核，打印宿主独立于 `#root`（`ensureSmartPackPrintHost`、`resolvePrintableHostSession`），浏览器菜单打印不会输出未授权预览；步骤 CSV 本地导出带 `draftPreview` 标记且复用 `buildContainerStepsCsv` 的公式注入中和；`CsvImportModal` 模板下载改受控 `fetch`。

**P1 #13-1（回归）：每次原生 3D 编辑后触发一次多余的 `replacePlan`，造成重复撤销步与 redo 丢失。**

- 位置：`src/smartpack/components/SmartPackViewport.tsx:231-264`（`sourceSignature` 已扩展为 `planId/planStatus/planVersion/frozenInput/specs/units/ctns`）、`:387-395`（原生订阅回调仍写入仅含 `planId/ctns` 的截断签名到 `lastPushedSignature`）、`:266-301`（推送 effect 比较完整签名与截断签名，必然不等）、`:51-62`、`:78-92`（`replacePlan(plannerPlan,{keepHistory:true})`）；`src/state/store.ts:376-384`（`replacePlan` 将 `current` 压入 `past`、清空 `future` 并重置 `ui`）。
- 依据：基线 `d3629e0` 的 `sourceSignature` 与订阅回写的签名均为 `{planId, ctns}`，二者一致，因此不会二次推送；当前 `sourceSignature` 在 `18fac6f`（R7-P0-3）中增加了 4 个字段，但订阅回写未同步。一次原生编辑（拖拽提交、Delete/撤销/重做、停靠投放）的流程为：原生提交 → 订阅回调写截断签名并 `syncDraftFromPlanner` → 父组件以新 `containers` 重渲染 → 推送 effect 因完整签名 ≠ 截断签名而再次 `syncSmartPackPlanToNativeStore`（`mode='edit'`、`keepHistory=true`）→ `past` 追加一份与当前相同的方案、`future` 清空、`ui` 回到 `initialUi`（随后由选中同步 effect 部分恢复选中/活动柜）。后果：每次原生编辑都会多出一条“无变化”的撤销步（首次 Ctrl+Z 看起来无反应），执行一次原生撤销后 redo 立即被清空；同时每次编辑多重建一次 `Plan` 并重放 `pushingFromSmartPack` 保护。
- 建议（未改，只读）：抽取单一签名构造函数（或只比较 `ctns` 字段）供 `sourceSignature` 与订阅回写共用；补充一条回归用例断言原生编辑后 `past` 不重复增长、`future` 不被误清。非 P0：服务端持久化、方案内容与权限不受影响，草稿会正常置 dirty 并持久化备份。

其他发现（非 P0）：

- P2：`DropGhostView` 的离散快照在纯位置帧时未更新（`DropController.tsx:188-194`），父组件无关重渲染时可能短暂使用旧位置，下一帧即被命令式覆盖；仅视觉瞬态。
- P3：`Workbench3DPage.tsx:1626` 草稿恢复时间与 `PlanVersionsModal.tsx:121,127`（基线既有）使用宿主 `toLocaleString()`，未跟随应用语言；后者还有硬编码中文“货重/系统”，非本次 diff 引入，属 R3-P1-2 既有残余。
- P3：`DynamicSceneLabel` 的 `useFrame` 每帧写位置（无 React 写入），高频但开销很小；`view` 切换等场景下模块级 `activeDragFrame` 为全局单例，假定单视口挂载（当前应用满足）。

### 分片 5 · 部署与 TLS

**结论：已覆盖，未确认 P0。**

已核查路径与依据：

1. **证书 SAN 与主机解析**：`deploy/deploy.sh:63-265` 实现大小写不敏感 `normalize_host`、方括号 IPv6 去端口、`ipv6_canonical` 8 组 4 位十六进制规范化、`cert_covers_host` 对 IP 用规范比较、对 DNS 做不区分大小写与单级通配匹配；`PUBLIC_HOST` 支持环境变量/`.env`/`hostname -I`/loopback 回退；自签证书生成在 `PUBLIC_HOST=::1` 时追加 `IP:::1`；SAN 不覆盖时在调用 `docker compose`/`curl` 前 `exit 1`（`deploy.sh:428-438`；`deploy-script.test.ts:211-230`）。
2. **可信 HTTPS 探针**：`https_probe` 仅使用 `--cacert`（自签证书 / `TLS_CA_BUNDLE`（`.env` 优先，shell 回退）/系统信任库），不出现 `-k`/`--insecure`；证书仅覆盖 `PUBLIC_HOST` 时用 `--connect-to` 保留 SNI/Host 校验；IPv6 地址自动加 `[...]`（`deploy.sh:190-197,543-602`；`deploy-script.test.ts:232-283`；`deploy-tls-p2-fixes.md` 的真实 `curl`/`openssl` 复核）。`TLS_CA_BUNDLE` 文件不存在时退出 1。
3. **Cookie、明文拒绝与端口模板**：`deploy/nginx.conf` 由官方模板在容器启动时按 `WEB_HTTPS_PORT` 渲染（`Dockerfile.web` 设置 `NGINX_ENVSUBST_FILTER="^WEB_HTTPS_PORT$"` 防止误替换 `$host` 等 nginx 变量；Compose 为 web 传入 `WEB_HTTPS_PORT`）；80 端口 `/api/` 恒返回 426 `HTTPS_REQUIRED`，其余 301 到 `https://$host:${WEB_HTTPS_PORT}`；443 仅 TLS1.2/1.3；API 与 PostgreSQL 端口不发布到宿主机；`deploy.sh:8-22,307-347` 在启动前检查 docker/compose/daemon、占位符密钥、`COOKIE_SECURE` 与管理员/应用角色不相同。P0-2 §3.4-3.7 已实测全部行为。
4. **构建上下文隔离**：`.dockerignore` 排除 `.env*`、密钥/证书、`release`、`docs`、`scripts` 等；`Dockerfile.web` 仅复制 `tsconfig.json`/`vite.config.ts`/`index.html`/`public`/`src` 构建静态产物，不把 `.env`/服务器代码/证书带入 Web 镜像；`Dockerfile.api` 仅复制构建产物与迁移目录并以 `USER node` 运行。
5. **健康探针与 `73d8ba8` 修复**：见问题 e；结论是修复成立、无新 P0/P1。
6. **HSTS 覆盖**：`nginx.conf:35` 服务器级 HSTS 保留；`/assets/`（`:71`）、`= /index.html`（`:79`）、`/`（`:86`）显式补回 HSTS；`/api/` 无自有 `add_header` 继承服务器级；`/healthz` 因探针端点语义与 `Content-Type` 自有头保持无 HSTS（与 `progress.md` #102 的单容器实测一致）。

发现（非 P0/P1）：

- P2：P0-2 的 8 项完整验收执行于 `228a200`，而 `deploy.sh` 的启动/探针失败语义与 `nginx.conf` 在 `73d8ba8` 中改动；#102 已记录真实 Compose v5.8.0 的 `--wait` 成功/失败与单容器 nginx HSTS 验证，但未在 `73d8ba8` 上重跑完整 8 项清单。建议上线前在目标主机按 `compose-tls-acceptance.md` 复跑一次（或至少执行 `deploy.sh` 正常路径 + 故障路径各一次）。
- P3：`/healthz` 仍有重复 `Content-Type` 头（`nginx.conf:51` `add_header Content-Type` 叠加默认类型），观感问题；`/healthz` 无 HSTS 为有意设计。
- P3：`git diff --check` 在 `compose-tls-acceptance.md` 的 psql 代码块（第 103/118/122/126/214/217/219/221/227/235/240/245 行）报行尾空格；仅文档格式。
- P3：`deploy/.env.example` 中 `PUBLIC_HOST` 与 `TLS_CA_BUNDLE` 说明已由 `73d8ba8`/`3200e22` 补齐（review-p1-batch P2-3 关闭）；`.github/workflows/deploy.yml` 含仅供临时 CI Postgres 服务使用的合成密码，非客户/生产凭据。

---

## 四、五条已知问题的逐条结论

### a. `0001_init.sql:415-423` 只向写死的 `smartpack_app` 授权

- **结论：在受支持的生产 Compose 路径下可接受，不属于 P0；属运维/外部环境设计缺口（P2）。**
- **依据**：`deploy/postgres-init.sql:38-44` 在首次初始化时对任意 `POSTGRES_APP_USER` 执行 `CREATE/ALTER ROLE ... NOSUPERUSER NOBYPASSRLS`、`GRANT CONNECT/USAGE`、`GRANT ... ON ALL TABLES/SEQUENCES`，并用 `ALTER DEFAULT PRIVILEGES` 为其授予后续由同一管理员角色（Compose 中 `POSTGRES_ADMIN_USER` 即 `POSTGRES_USER`）创建的全部表/序列权限。Compose 启动顺序为 postgres 初始化脚本 → postgres healthy → api `AUTO_MIGRATE_ON_BOOT` 以管理员角色执行迁移并创建表，故默认权限覆盖迁移创建的表。P0-2 用非默认角色 `sp_app_synth`（`NOSUPERUSER/NOBYPASSRLS`）实测迁移、种子、登录与业务读写全部通过（`compose-tls-acceptance.md` §3.2/§3.8）。CI 的 `live-pg` job 固定创建 `smartpack_app`，与 `0001_init.sql` 的写死角色名匹配。P0-1 对全新时间戳角色需要按 `0001_init.sql` 等价手工补授权（`pg16-gate.md` §4/§10.1），该事实本身不改变结论。
- **残余风险**：① 非 Compose/外部托管 PostgreSQL 以自定义应用角色跑 `migrate.ts` 时，必须手工补 `GRANT`/`ALTER DEFAULT PRIVILEGES`；② 已有数据卷上更换 `POSTGRES_APP_USER` 时，初始化脚本不会重跑，新角色不会自动获得既有表权限；③ 迁移创建者与初始化脚本执行者若为不同管理员角色，默认权限不生效。建议在 `deploy/` 说明或运维文档中写明，或增加只读检查/授权脚本；不阻断本次 P0 签发。

### b. RLS 套件缺少“42501 伪造行不存在”断言

- **结论：可接受为测试严谨性缺口（P2/P3），不阻断 P0。**
- **依据**：`server/db/rls.integration.test.ts:392-410` 在 `withTenantTx` 中捕获跨租户插入错误并断言 SQLSTATE `42501`，但未在捕获后回查伪造行；不过同用例 375-390 已断言同租户写入提交且可见，`withTenantTx` 在异常时执行 `ROLLBACK`（`server/db/pool.ts:51-72`），PostgreSQL RLS `WITH CHECK` 违反会中止语句，伪造行不可能在同事务异常路径提交。P0-1 §7.1 用独立 psql 探针以应用角色实测：`forged_rows=0`、`same_tenant_committed=2`，套件运行后 `SELECT COUNT(*) FROM kd_orders WHERE id LIKE 'ord-rls-forged-%'` 为 `0`（`pg16-gate.md` §7.1/§10.2）。因此持久化为零具备直接证据。
- **建议**：把该回查固化进用例（在 `expect(...code).toBe('42501')` 之后以 `withTenantTx(appPool, orgA, ...)` 或 `adminPool` 查 `id = 'ord-rls-forged-...'` 行数为 0，并断言同租户两行仍在）。这属于测试加固，可在后续切片完成，不要求在本轮只读复核中实施。

### c. 引擎规则命中文案为中文并与前端前缀匹配耦合

- **结论：P2（可延后优化）；不是 P0，也不构成 P1。**
- **依据**：`src/smartpack/engine.ts:2713-2720` 生成 `ruleName: '第10步综合评价'`、`action: '无可行方案：...'`；`src/smartpack/pages/Workbench3DPage.tsx:1189-1193` 以 `h.stepNo === 10 && h.action.startsWith('无可行方案：')` 选取无可行诊断，作为横幅补充说明；注释已明确这是机器匹配 token。现有测试反向锁定了该字面量（`src/smartpack/workbenchCopy.test.ts:352` 断言页面仅剩该行含 CJK，`src/smartpack/engine.test.ts:2050,2087` 断言动作包含“无可行方案”）。若改文案会：① 页面 `noFeasibleDiagnostics` 取不到内容，横幅仍显示翻译键 `sp.workbench.noFeasiblePlanBanner` 的总述但丢失具体原因；② 三个测试需同步更新。影响范围仅为诊断展示文案，不涉及推荐资格（资格由 `hardFailuresByCandidate` / `unplacedCount` 计算）、持久化、打印/CSV 闸门或权限；英文 UI 下规则追踪文本仍为中文，属 R3-P1-2 双语残余的一部分。
- **建议**：在 `ruleHits` 中增加非本地化代码（如 `code: 'NO_FEASIBLE_PLAN'`，JSONB 结构向后兼容，旧方案可保留前缀回退），页面优先按代码匹配；规则追踪整体中文化可另开切片统一处理。

### d. 构建期 `npm audit` 的 critical 告警

- **结论：非阻断（P2 依赖安全项），不影响当前生产运行时，但应在依赖安全切片处理；本轮未升级依赖。**
- **实测**：`npm audit`（全量）报 **2 个 critical**；`npm audit --omit=dev`（对应 API runner 阶段 `npm ci --omit=dev`）报 **1 个 critical**：
  1. **`cross-spawn@7.0.6`**（`--omit=dev` 下的那 1 个 critical；非直接依赖）：链路 `@react-three/drei@10.7.9`（`dependencies`）→ `cross-env@7.0.3` → `cross-spawn@7.0.6`。critical 告警为 Windows 批处理命令注入（GHSA-ghv9-86vm-4v8m，范围 `>=7.0.0 <7.1.0`），另含两条 high（GHSA-m6qr-m48x-3xhh、GHSA-w3gc-668g-rf8f，修复版本 7.1.1）。
  2. **`vite@8.3.5`**（直接 devDependency，全量 audit 的第 2 个 critical）：`GHSA-p4f5-76q4-ffq7`，网络暴露的 Vite 开发服务器可被远程利用执行代码，范围 `>=8.3.0 <8.3.7`，修复版本 `>=8.3.7`。
- **影响评估**：① API runner 镜像虽因 `--omit=dev` 装入 `cross-spawn`，但入口只有 `node dist-server/index.mjs`（esbuild 打包的 Fastify/pg/jose 等，`packages=external` 仅加载运行时所需包），服务器代码从不 `import` `@react-three/drei`/`cross-env`/`cross-spawn`；该漏洞本身仅在 Windows 上通过 `cross-env` CLI 触发，Linux 生产镜像不可达。② `vite` 不在任何运行时镜像内：web 镜像 builder 仅在构建期执行 `vite build`，最终阶段是 `nginx:1.27-alpine`；风险仅在于开发者把 `vite` 开发服务器暴露到不可信网络。③ Web 构建阶段 `npm ci` 会安装两类包，故文档记录“builder 2 critical / runner 1 critical”与当前审计一致。
- **建议**：经人工确认后另开依赖切片（AGENTS 禁止擅自增改依赖）：将 `vite` 升级到 `^8.3.7`（`package.json` 已是 `^8.3.5`，更新 lockfile 即可取修复版本）并增加 `overrides` 使 `cross-spawn >= 7.1.1`（或升级 `cross-env`/`drei` 到不再依赖旧版 cross-spawn 的版本）；随后重跑 `npm ci && npm audit && npm run typecheck && npm test && npm run build && npm run build:server` 及一次 `docker compose build` 验证。当前不阻断 P0。

### e. `deploy.sh` 退出码修复（`73d8ba8`）复核

- **结论：修复正确，未引入新的 P0 或 P1；以下为逐项核对。**
- **依据**：
  - **`--wait` 支持与回退**：`deploy.sh:504-521` 用 `docker compose up --help` 检测 `--wait`；支持时执行 `up -d --build --wait --wait-timeout "${DEPLOY_WAIT_TIMEOUT:-300}"`；不支持时明确告警并回退 `up -d --build` + `wait_for_services_healthy`（`compose ps -q` + `docker inspect`，`:448-502`）。测试 `server/db/deploy-script.test.ts:349-383` 以 `STUB_COMPOSE_SUPPORTS_WAIT=0` 覆盖健康退出 0 / 不健康退出 1，且断言未使用 `--wait`。帮助文本探测为启发式，误判方向是回退到轮询（仍会失败关闭）或传了 `--wait` 但旧 Compose 不认 `--wait-timeout` 时 `up` 返回非零退出 1；均不会“未健康却成功”。若 Compose 本地化/改写 help 输出导致漏检，同样走向安全回退。
  - **启动失败判定**：`UP_EXIT != 0` 直接输出失败原因与 `docker compose ps -a`、`logs --no-color --tail=50 web api postgres` 并 `exit 1`（`:533-541`）；`up --wait` 返回 0 后再显式用 `unhealthy_services` 复核 postgres/api/web 三容器状态必须为 `healthy`（`:523-531`），避免 Compose 对无健康检查/仅运行态服务的宽松成功。Compose 的 postgres/api 使用 compose 内建 healthcheck，web 使用 `Dockerfile.web` 的 `HEALTHCHECK`，三服务都有健康检查；若运维日后移除某服务 healthcheck，脚本会将其判为失败（fail-closed），这是设计上的安全方向但应写入运维说明。
  - **探针失败判定**：`https_probe` 捕获 curl 退出码与 stderr 文本；HTTP `/healthz` 失败时记录退出码并把 HTTPS 标为 skipped；`READY=0`（含 `curl` 未安装）一律打印失败原因、HTTP/HTTPS 退出码与错误文本、信任锚说明与容器诊断后 `exit 1`（`:579-647`）；成功路径输出与退出码 0 保持原样（`:631-634,648-663`）。测试 `deploy-script.test.ts:285-347` 覆盖成功、HTTPS 探针持续失败（exit 22）与 `up --wait` 失败（STUB_DOCKER_UP_EXIT=1）三路径，并断言失败时无 `down`。
  - **失败时是否残留容器**：是**有意保留现场**——`print_failure_diagnostics` 明确提示未执行 `docker compose down`，输出 `ps -a` 与日志尾部供排查（`:474-486`）；测试断言日志包含 `Containers were left in place` 且无 `down`。现场残留（含 `restart: unless-stopped` 下的重启循环与端口占用）需要运维手动清理，属可接受的排查优先取舍。
  - **真实 Compose 旁证**：`progress.md` 棒次 #102 记录用 Compose v5.8.0 单容器实测：健康 `up --wait` exit 0；healthcheck 持续失败 exit 1（`container ... is unhealthy`）；崩溃循环至 `--wait-timeout` exit 1（`application not healthy after 10s`）；P0-2 首次验收记录的“web 崩溃 → deploy.sh exit 0”路径已被本次修复与测试覆盖。
  - **残余观察（非 P0/P1）**：① 崩溃循环到 `--wait-timeout` 才失败，默认 300s（可用 `DEPLOY_WAIT_TIMEOUT` 调小，已在 `.env.example`/脚本注释说明）；② 失败时打印三服务日志尾部（不含密码/令牌，Fastify 日志已脱敏，deploy.sh 日志只读容器 stdout/stderr）；③ 失败时容器保留是运维/可观测性取舍（P3）；④ `/healthz` 重复 Content-Type 与无 HSTS 见分片五。

---

## 五、总体判定

### 判定：**签发 P0=0**

**范围**：`d3629e0...73d8ba8` 中全部生产源码（`server/`、`src/`、`deploy/`、`.github/`、`vite.config.ts`）与对应测试/文档；已按五个分片逐项审阅，并以 P0-1/P0-2 实库与容器证据补足动态验证。第 5~12 轮列出的 P0 阻断项在代码路径与实库/容器证据上均已关闭；本轮在已审查范围内未确认新的 P0（含安全边界、租户/品牌隔离、RLS、并发锁序、权限与凭据、坐标/单位/支撑与硬约束、拖拽只读与打印闸门、部署 TLS 与探针退出码）。**此签发不等于合并/上线验收通过**：发布清单中的浏览器 WebGL/打印/五组端到端场景与 `tasks.md` 合并验收仍未完成，见下。

**依据的证据**：

1. P0-1：全新 PG16 空库 + 全新 `NOINHERIT/NOBYPASSRLS` 角色，7/7 实库套件 44 passed / 0 skipped，完整 `npm test` 628 passed / 0 skipped，`npm run typecheck && npm test && npm run build && npm run build:server` 全部退出码 0；42501/409/422 之后的持久化断言与独立探针（`forged_rows=0`）成立（`pg16-gate.md`）。
2. P0-2：隔离空卷、非默认 DB 角色、含 URI 保留字符合成口令的生产 Compose 冷启动 8 项全过（迁移、种子、健康探针、可信 HTTPS 登录/刷新、两类 `Secure`/`HttpOnly` Cookie、明文 API 拒绝、业务读写、重启留存）（`compose-tls-acceptance.md`）。
3. 本轮 HEAD 门禁：`npm run typecheck` exit 0、`npm test` exit 0（49 passed / 6 skipped 文件，591 passed / 41 skipped 用例；跳过均为未设置 `TEST_DATABASE_*` 的实库套件）、`npm run build` exit 0、`npm run build:server` exit 0、`bash -n deploy/deploy.sh` exit 0、`deploy-script.test.ts` 7 passed；`195b19b..HEAD` 对 `server/`、`src/` 生产代码零改动。
4. 既有审查证据：`review-p1-batch.md`（P1 批次放行）、`dynamic-verification-r12.md`（拖拽写放大/坐标/跨 locale/推荐资格）、`deploy-tls-p2-fixes.md`（IPv6 SAN/host 规范化/CA bundle）、`schema-drift-0002-auth-session-epoch.md`（迁移漂移不影响 HEAD）。

**仍未满足/未做的非 P0 验收项**：

- 浏览器/WebGL 实测（帧率、手势、显存释放、真实打印对话框）、提案五组端到端场景、`checklists/saas-release-checklist.md` 逐项勾选与 `tasks.md` 的“合并验收”仍未完成；`tasks.md` 中“实库门禁”“容器冷启动与 TLS”复选框也仍为 `[ ]`（证据文档已存在，属协调者记账项，需在合并前勾选）。
- 完整 8 项 Compose 冷启动/TLS 验收执行于 `228a200`；`73d8ba8` 对 `deploy.sh`/`nginx.conf` 的增量由桩测试（7 例）与 #102 的真实 Compose/nginx 单容器检查覆盖，但未重跑完整 8 项清单（建议上线前在目标主机复跑一次）。
- 本轮本地 `npm test` 中 41 个实库用例按环境条件跳过（本机未设置 `TEST_DATABASE_*`），实库结论依赖 P0-1 已记录执行；`schema-drift-0002` 所述远端测试库漂移来源尚未查明/清理。
- `git diff --check` 因 `compose-tls-acceptance.md` 代码块行尾空格返回 2（仅文档）。

### 仍然成立的风险清单（P1 / P2 / P3）

**P1（强烈建议上线前修复）**

1. **#13-1 每次原生 3D 编辑触发多余 `replacePlan`，导致重复撤销步并清空 redo。** `src/smartpack/components/SmartPackViewport.tsx:231-264` 的 `sourceSignature` 与 `:387-395` 订阅回写的 `lastPushedSignature` 结构不一致（完整 6 键 vs 截断的 `{planId, ctns}`），推送 effect（`:266-301`）每次编辑后再次 `replacePlan(...,{keepHistory:true})`；`src/state/store.ts:376-384` 将当前方案重复压入 `past`、清空 `future` 并重置 `ui`。建议统一签名构造函数并补回归用例。

**P2（可延后 / 运营与测试加固）**

2. **#13-2 `0001_init.sql:415-423` 角色授权写死。** 在受支持 Compose 生产路径可接受（`deploy/postgres-init.sql` 已用 `ALTER DEFAULT PRIVILEGES` 覆盖任意 `POSTGRES_APP_USER`，P0-2 实测 `sp_app_synth` 通过）；外部 DB/已有卷换角色/不同管理员角色场景需手工授权，建议文档化或补授权检查。
3. **#13-3 RLS 套件缺“42501 后伪造行不存在”回查断言。** `server/db/rls.integration.test.ts:392-410`；P0-1 独立探针已补证（`forged_rows=0`），建议固化进用例。
4. **#13-4 引擎无可行诊断用中文前缀耦合。** `src/smartpack/engine.ts:2713-2720` ↔ `Workbench3DPage.tsx:1191-1193`；改文案会丢诊断详情并触发 `workbenchCopy.test.ts:352`、`engine.test.ts:2050,2087` 断言；建议增加结构化 `code`（如 `NO_FEASIBLE_PLAN`）并保留前缀回退；规则追踪整体中文化属 R3-P1-2 残余。
5. **#13-5 依赖审计：`vite@8.3.5`（critical，dev）与 `cross-spawn@7.0.6`（critical+2 high，经 `@react-three/drei→cross-env` 进入 `--omit=dev` 安装但生产 API 运行时不加载）。** 不阻断当前部署；经审批后升级 `vite >=8.3.7` 与 `cross-spawn >=7.1.1` 并重跑构建/镜像验证。
6. **#13-6 `73d8ba8` 后未重跑完整 Compose/TLS 8 项验收。** 建议上线前按 `compose-tls-acceptance.md` 在目标主机复跑（含正常与探针失败路径）。
7. **#13-7 `revalidate-selection` 反复追加受保护的 `SELECT` 快照可突破 `max_plan_versions` 上限。** `server/routes/plans.ts:3114-3123`、`:1427-1439`；仅历史表增长，建议改成保留最新一个 `SELECT` 或按上限收敛。
8. **#13-8 发布验收未完成。** 浏览器 WebGL/打印/五组端到端场景、发布清单勾选与 `tasks.md` 合并验收仍待执行（属流程门禁，不是 P0 代码缺陷）。

**P3（细节 / 文档 / 测试严谨性）**

9. `plans.ts:2385` `repack-order` 传 `prep.plan.task_no` 给 Worker（仅瞬时候选 ID/planNo，建议传 `repackTaskNo`）。
10. `deploy/deploy.sh:474-541` 失败时保留容器且 `--wait` 对崩溃循环需等满 `DEPLOY_WAIT_TIMEOUT`（默认 300s）；若未来移除某服务 healthcheck 会按失败处理，建议写入运维文档。
11. `deploy/nginx.conf:51` `/healthz` 重复 `Content-Type`；`/healthz` 无 HSTS 为有意设计（`/`、`/index.html`、`/assets/`、`/api/` 已覆盖）。
12. 文档格式：`git diff --check` 因 `compose-tls-acceptance.md` 的 12 处 psql 表格行尾空格失败；`tasks.md` 的实库/Compose 复选框未随证据勾选。
13. 前端展示本地化残余：`Workbench3DPage.tsx:1626`、`PlanVersionsModal.tsx:121,127`（后者含硬编码“货重/系统”，属基线既有）使用宿主 `toLocaleString()`。
14. `DropController.tsx:188-194` 纯位置帧不更新离散快照（父组件重渲染瞬间可能用旧位置，下一帧被覆盖）；`viewportReadOnly.test.ts`/`workbenchCopy.test.ts` 的部分断言为源码字符串匹配，重构时需同步维护。
15. `/auth/change-password` 无限流；登录对组织不存在与口令错误的耗时差（低危枚举旁路）；`.github/workflows/deploy.yml` 含仅供临时 CI Postgres 服务使用的合成密码（非客户/生产凭据）。
16. `schema-drift-0002-auth-session-epoch.md` 所述远端测试库漂移未查明来源/未重建；不影响 HEAD 代码，但后续复用该库的实库门禁需先清理。

---

*本轮仅只读复核；未修改任何已跟踪文件，未 `git add`/`commit`/`push`，未启动容器或数据库。*
