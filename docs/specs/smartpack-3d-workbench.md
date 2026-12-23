# 模块规格文档（Module Spec）：`smartpack-3d-workbench`（SmartPack 3D 工作台与草稿状态机）

> **定位**：本文件记录 **SmartPack KD 3D 工作台**（`src/smartpack/pages/Workbench3DPage.tsx`、`components/SmartPackViewport.tsx`、`store.ts`、`draftRecovery.ts`、`plannerBridge.ts`、`engine.ts` 展示接线）当前已上线/已确认的真实系统状态（Single Source of Truth）。每次变更归档时同步更新，保持精简准确。

- **最后更新**：`2026-12-19`
- **关联代码目录**：
  - 页面与组件：`src/smartpack/pages/Workbench3DPage.tsx`、`src/smartpack/components/SmartPackViewport.tsx`、`src/smartpack/components/PlanVersionsModal.tsx`
  - 状态与草稿：`src/smartpack/store.ts`、`src/smartpack/draftRecovery.ts`、`src/smartpack/operationalContainers.ts`、`src/smartpack/plannerBridge.ts`
  - 纯计算：`src/smartpack/engine.ts`（与 `server/` 同源）；场景转换边界：`src/scene/coords.ts`
  - 展示本地化：`src/i18n/smartpack.ts`、`src/i18n/zh.ts`、`src/i18n/en.ts`
- **关联经验库**：
  - `docs/learnings/smartpack-engine-and-workbench.md`（草稿回写闭包陈旧、跨宿主 locale 漂移）
  - `docs/learnings/smartpack-backend-and-deploy.md`
- **关联变更归档**：`docs/changes/20261207-smartpack-saas-backend/`（`design.md`、`merge-acceptance.md`、`dynamic-verification-r12.md`、`review-*.md`）

---

## 1. 模块职责与业务边界

- **核心职责**：在浏览器端呈现候选方案与实柜清单，提供原生 3D 视口拖拽/旋转/移出/装回等 3D 精调、实时体检与阻断反馈、草稿持久化与故障恢复、版本历史/回滚、选定与作废、打印预览与步骤表 CSV 导出；所有保存/重排/选定/回滚最终由服务端复验并落库。
- **不负责（Boundaries）**：
  - 不实现第二套装箱/物理算法；浏览器实时评估与服务端复验均调用 `src/smartpack/engine.ts`（`validateUnitMove`、`evaluateContainer`、`repackSingleContainer`）。
  - 不做坐标轴转换：所有 Z-up（货舱）↔ Y-up（Three.js）转换必须经 `src/scene/coords.ts`，SmartPack 通过 `plannerBridge.ts` 复用原生场景数据结构。
  - 不直接写库；`store.ts` 只通过 `plansApi`/`ordersApi`/`masterApi` 调用后端。
  - 不在组件中散落业务文案；所有界面文案走 `src/i18n/`（旧轨迹模板匹配收口在 `ruleTraceDisplay.ts`）。

---

## 2. 业务规则与系统不变量（Invariants）

1. **双坐标系与公制内部单位**：领域/物理/规则/装箱/引擎使用 Z-up 货舱坐标与 `mm / kg / m³ / TEU / %`；Three.js 侧 `X = cargo.x, Y = cargo.z, Z = -cargo.y` 仅由 `src/scene/coords.ts` 完成；禁止在组件中手写轴翻转。
2. **纯计算层零浏览器依赖**：`src/domain/`、`src/physics/`、`src/rules/`、`src/packing/`、`src/sim/` 与 `src/smartpack/engine.ts` 不得引入 DOM/`window`/React/Three.js；引擎不得使用 `toLocaleString`/`localeCompare` 做签名或数值格式化（签名字符串键序使用码元序）。
3. **草稿乐观锁基线**：`Editor3DDraft.baseVersion` 始终记录创建该草稿时的服务端 `version`（`getPlanLockVersion(plan) = version ?? currentVersionNo ?? 1`）；保存/重排/选定/回滚提交的 `expectedVersion` 必须是草稿基线而非最新服务端版本；409 时基线不前进、草稿与 `sessionStorage` 备份保持原样。
4. **选择不重写内容**：原生视口订阅回写必须区分「布局变化（placementsChanged）」与「纯选择变化（selChanged）」；纯选择只更新 `selectedUnitId`，不重写 `containers` 引用/字节、不置 `dirty`、不递增 `revision`。
5. **订阅回调不读渲染闭包**（F-6 D-1）：`applyNativeStoreChangeToSmartPackDraft` 等 store 订阅处理必须用 `useSmartPackStore.getState()` 取最新草稿容器，禁止引用 React 渲染闭包里的 `effectiveContainers`；否则同事件 `moveUnit` + `select` 的第二次同步通知会用旧布局覆盖刚移动的容器。
6. **单一签名形状**：渲染侧 `formatSmartPackSourceSignature` 与推送/回写侧 `buildSmartPackSourceSignature` 共用同一规范签名（`planId/planStatus/planVersion/frozenInput/specs/units/ctns` 等字段），避免每次编辑触发多余 `replacePlan` 与撤销栈污染；冻结运营快照（`operationalSnapshot`）必须随签名参与比较。
7. **只读/锁定判定收口**：`resolveWorkbenchEditAccess` 统一给出 `lockedStatus`、`lockedBySelectedOrder`、`canEditPlan`、`canEditDraft`：
   - 无写权限角色（非 `BIZ_ADMIN`/`LOAD_PLANNER`）→ 只读；
   - 方案状态 `SELECTED | PARTIAL_VOID | VOIDED` → 只读（状态锁，允许打印/步骤表/查看）；
   - 关联订单已被选定方案锁定（订单 `planStatus = 'SELECTED'`，或同任务/同订单存在其它 `SELECTED` 方案）→ 只读（F-6 D-4，与服务器 `assertOrdersNotSelected` 对齐），横幅与视口提示说明「请先作废原方案」；
   - `draftEditLock`（选定/保存/重排/回滚请求在途）→ 仅锁定草稿编辑（`canEditDraft = false`），不改变计划级 `canEditPlan`。
   `canEditDraft` 同时驱动按钮 `disabled` 与 `SmartPackViewport` 的 `mode/readOnly`（禁用拖拽、旋转、移出与视口工具条）。
8. **409 按错误码分流**（F-6 D-4）：`ORDER_ALREADY_SELECTED` 走专属文案（`sp.toast.orderAlreadySelected`、横幅 `sp.workbench.orderSelectedConflict`，保留服务端消息中的订单号/方案号）；其它 409（`OPTIMISTIC_LOCK_CONFLICT`、`PLAN_LOCKED`）走各自通用冲突文案。409 时脏草稿与 `sessionStorage` 快照均保留。
9. **有效作业柜单一路径**：`getEffectiveOperationalContainers`/`resolveEffectiveActiveContainer` 过滤 `status === 'VOIDED'` 柜；工作台列表、3D 预览、步骤表导出与打印均以有效柜为准。
10. **断网/过期草稿保护**：脏草稿（含原生拖拽产生的变更）写入 `sessionStorage` 键 `smartpack:draft:${userId}:${planId}`（`RecoveredDraftRecord` 含 `userId/planId/baseVersion/savedAt/containers`）；401/过期/断网/重登后检测并提示恢复或放弃；草稿跨用户/跨方案隔离；会话过期且存在草稿时在过期文案后追加保留提示后缀（`hasSavedDraftInSession`）。
11. **渲染与显存安全**：禁止在 `useFrame`/`requestAnimationFrame` 内高频触发 React `setState` 或 Zustand 写入；几何/材质/纹理复用 `src/scene/goods/cache.ts` 并在卸载时显式 `.dispose()`；连续柜型切换/预览/工作台操作 10 次以上不得出现 `WebGL context lost`。
12. **i18n 同步**：新增/修改 UI 文案必须同步 `src/i18n/zh.ts` 与 `src/i18n/en.ts`，`i18n.test.ts` 键集/占位符一致；英文界面不得出现硬编码中文；引擎输出的检查文本保持 locale 无关（展示层由 `src/i18n/smartpack.ts` 按稳定 check code + raw 值重建英文）。
13. **选定前置条件**：存在未保存脏草稿或未处理的本地恢复草稿时禁止选定（`isSelectBlockedByUnsavedDraft` / 待恢复草稿）；`SELECTED` 方案可执行打印/步骤表导出/作废重算，不可编辑。

---

## 3. 核心数据结构与状态流（Domain Types / Zustand / SessionStorage）

### 3.1 核心类型

- **`Editor3DDraft`**（`store.ts`）：`planId`、`baseVersion`、`activeContainerId`、`containers: SolvedContainer[]`、`removedUnits: LoadingUnit[]`、`selectedUnitId`、`dirty: boolean`、`revision: number`。
- **`RecoveredDraftRecord`**（`draftRecovery.ts`）：`{ planId, userId, baseVersion, savedAt, containers }`；`getDraftStorageKey(userId, planId)`。
- **`LoadingPlanCandidate`**（`types.ts`）：`planStatus`（`CANDIDATE | SELECTED | UNSELECTED | PARTIAL_VOID | VOIDED`）、`version`（乐观锁）、`currentVersionNo`（版本号）、`containers`、`strategySnapshot`（含 `operationalSnapshot` 冻结输入）、`ruleHits`、`unplacedCount/unplacedUnitIds`。
- **`planConflictBanner`**：`{ planId, message, code? } | null`——最新 409 冲突横幅；`code` 为服务端错误码，用于区分展示文案。
- **`draftEditLock`**：`{ planId, action: 'select' | 'save' | 'repackContainer' | 'repackOrder' | 'rollback', token } | null`，与 `savingDraft` 配合。

### 3.2 3D 草稿状态机

```
buildDraftForPlan(plan) / openEditorForPlan(planId)
  → CLEAN（dirty=false, revision=0, baseVersion=plan.version）
        │ 本地编辑（拖拽/旋转/移出/装回/换柜型）或原生视口回写
        ▼
     DIRTY（dirty=true, revision+1；persistDraftSnapshot 写 sessionStorage）
        │
        ├─ 保存 saveEditorDraft（PUT /plans/:id/draft，expectedVersion=baseVersion）
        │     ├─ 200 → 以服务端返回 plan 重建 CLEAN 草稿（baseVersion=新 version, dirty=false, revision=0），
        │     │        清除确认备份，toast saveDraftOk，hydrateAll
        │     ├─ 请求在途又有新编辑 → 保留最新草稿与备份，仅把 baseVersion 推进到服务端新版本，toast draftChangedDuringRequest
        │     └─ 409 → 保留 DIRTY 草稿与备份；横幅（code 分流）+ toast（ORDER_ALREADY_SELECTED 专属 / 其它通用）；baseVersion 不变
        ├─ 单柜重排 repackDraftSingleContainer / 整单重排 repackDraftOrder（同样 optimistic lock；其它柜有未保存修改时阻断单柜重排）
        ├─ 回滚 rollbackPlanVersion（写新版本 ROLLBACK，成功后重建 CLEAN 草稿）
        └─ 选定 selectPlan（要求 CLEAN 且无待恢复草稿；成功则清草稿备份并重建 CLEAN）
```

- **恢复流程**：进入工作台且草稿为 CLEAN 时检查 `sessionStorage`；存在恢复草稿则显示恢复/忽略横幅；恢复后进入 DIRTY（`baseVersion` 保留记录值）；若 `baseVersion !== 当前服务端 version`，`planConflictBanner` 显示 `sp.draft.staleBanner` 并在保存前提示冲突保护。
- **冲突处理**：`dismissConflictAndReload()` 清除横幅、`hydrateAll` 后按冲突方案 id 重建最新草稿。
- **角色/状态锁定**：见 §2 不变量 7。

### 3.3 原生 3D 视口同步（`SmartPackViewport.tsx`）

```
SmartPack 草稿 ──smartpackToPlannerPlan/resolvePlanPlanningInputs──▶ 原生 useStore
     ▲                                                                    │
     │ formatSmartPackSourceSignature（渲染）                              │ 原生编辑/撤销/重做
     └──────── applyNativeStoreChangeToSmartPackDraft ◀───────────────────┘
                 ├─ placementsChanged：回写容器（resolveNativeEditWriteBack + 共享签名）并置 DIRTY
                 └─ selChanged：仅更新 selectedUnitId（容器引用不变，dirty/revision 不变）
```

- `pushSmartPackPlanToNativeIfNeeded`：仅在签名变化、只读强制或计划切换时推送；回写 `lastPushedSignature` 与渲染侧共用 `formatSmartPackSourceSignature`。
- 只读模式（`resolveSmartPackViewportReadOnly(mode, readOnly)`）阻止原生拖拽开始、ghost 更新与放置提交，并在锁定激活时清理残留拖拽 ghost。
- 冻结运营方案（`SELECTED` + `operationalSnapshot`）在回写与渲染路径产出相同签名，不触发多余 `replacePlan`。

### 3.4 展示层与导出

- **资格/推荐**：`isPlanCurrentlyEligible`、`resolveWorkbenchRecommendedSelection`、`getPlanJobOutputQualification` 决定推荐徽标、批次默认与无可行方案横幅；`isRecommended` 仅作当前合格候选间的 tie-breaker。
- **打印/步骤表闸门**：`evaluatePlanPrintGate` 结合本地资格阻断与服务端资格校验；`jobOutputBlocked`（硬约束失败或未装托盘）禁用推荐、打印与导出；步骤表 `exportContainerStepsCsv` 使用与 `GET .../steps.csv` 一致的构造顺序（`sequencedContainerPlacements`）。
- **双语文案**：`src/i18n/smartpack.ts` 的 `localizeCheckLabel/ActualText/ThresholdText/BraceSuggestion/BraceNote/BearingStopName` 将引擎中文检查文本按稳定 code + raw 数值重建为英文，中文原样返回。

---

## 4. 模块对外接口 / 交互契约

| 函数 / 常量 | 输入 | 返回 / 行为 | 纯 Node 可测 |
| :--- | :--- | :--- | :---: |
| `resolveWorkbenchEditAccess(params)` | `{ canWriteRole, plan, orders, plans?, draftEditLocked }` | `{ lockedStatus, lockedBySelectedOrder, canEditPlan, canEditDraft }` | ✅ |
| `isPlanBlockedBySelectedOrder(params)` | `{ plan: {id, orderIds, planStatus}, orders: [{id, planStatus}], plans? }` | 订单已 `SELECTED` 或存在共享订单的其它 `SELECTED` 方案 → `true`（自身状态锁方案返回 `false`） | ✅ |
| `resolveConflictToastKey(err, genericKey)` / `buildConflictBanner(planId, err)`（`store.ts`） | `ApiError`、通用键 | `ORDER_ALREADY_SELECTED` → `sp.toast.orderAlreadySelected`；横幅携带 `code` | ✅ |
| `selectMatchedWorkbenchDraft(...)` | hydrated/scopeKey/currentPlan/editorDraft | 仅当草稿与当前方案及作用域匹配时返回草稿 | ✅ |
| `isPlanCurrentlyEligible(...)` / `resolveWorkbenchRecommendedSelection(...)` | 方案、当前草稿/上下文、units、locale | 当前合格性、推荐/默认候选 | ✅ |
| `evaluatePlanPrintGate(...)` | 方案版本、草稿脏状态、本地/服务端资格 | 是否允许正式打印（草稿仅离线预览） | ✅ |
| `applyNativeStoreChangeToSmartPackDraft(...)` | 原生 store 同步参数 + 游标 | 写回最新草稿（布局变化）或仅更新选中项 | ✅ |
| `formatSmartPackSourceSignature` / `buildSmartPackSourceSignature` | 方案、容器、输入参数 | 规范签名字符串 | ✅ |
| `getEffectiveOperationalContainers` / `resolveEffectiveActiveContainer` | 容器列表 | 过滤 `VOIDED` 后的有效柜 | ✅ |
| `getDraftStorageKey` / `saveDraftToSession` / `loadDraftFromSession` / `clearDraftFromSession` / `hasSavedDraftInSession` | userId/planId/记录 | `smartpack:draft:${userId}:${planId}` 读写与校验 | ✅ |
| `getPlanLockVersion` / `isDraftVersionStale` | 方案/版本号 | 乐观锁基线与陈旧判定 | ✅ |
| `sequencedContainerPlacements` / `buildContainerStepsCsv` / `exportContainerStepsCsv` | 柜与输入 | 同源步骤序列与 RFC-4180 CSV | ✅（导出 DOM 下载除外） |
| `isPlanLockedBy...` 服务端对应错误 | `PUT /plans/:id/draft` 等 | 409 `PLAN_LOCKED` / `OPTIMISTIC_LOCK_CONFLICT` / `ORDER_ALREADY_SELECTED`；422 复验失败 | 集成测试 |

**页面状态提示键（节选）**：`sp.workbench.versionConflict`、`sp.workbench.orderSelectedConflict`、`sp.workbench.lockedStatusBanner`、`sp.workbench.orderSelectedLockedBanner`、`sp.workbench.orderSelectedLockedHint`、`sp.workbench.readOnlyRoleBanner`、`sp.workbench.readOnlyViewportHint`、`sp.toast.saveDraftConflict`、`sp.toast.orderAlreadySelected`、`sp.toast.selectConflict`、`sp.toast.repackConflict`、`sp.toast.rollbackConflict`。

---

## 5. Three.js / R3F 渲染与性能约定

- **坐标转换**：严格调用 `src/scene/coords.ts`（`toThree`/`vecToThree`/`setThree`/`threeToCargo`/`boxToThree`/`boxProps` 等）；`src/scene/goods/orientation.ts` 复用导出的转换矩阵，不再内联轴翻转。
- **状态归属**：高频帧状态（拖拽位移、相机过渡、装卸模拟）保存在 `useRef` 或 Three 对象中；原生 store 订阅写回仅在离散事件（放置提交/撤销/重做/选择）时发生，禁止在 `useFrame` 内触发 React `setState` 或高频写 Zustand。
- **缓存与释放**：几何/材质优先复用 `src/scene/goods/cache.ts`；动态创建资源在 `useEffect` cleanup 中显式 `.dispose()`。
- **视口只读**：`readOnly` 同时关闭编辑工具条与原生拖拽入口；预览/回放不产生草稿写入。

---

## 6. 门禁命令与核心验收/回归测试

- **强制门禁（四道）**：`npm run typecheck` → `npm test` → `npm run build` → `npm run build:server`（无 `npm run lint`）。未设置 `TEST_DATABASE_*` 时本地 `npm test` 跳过 41 例实库用例，属正常基线。
- **工作台相关回归套件**：
  - `src/smartpack/viewportReadOnly.test.ts`：只读门控、拖拽阻断/ghost 清理、冻结方案推送、单一 undo 步骤/redo 保留、原生拖拽 `moveUnit`+`select` 保留位移（D-1）、草稿保存 v2 布局与 v1 不同、纯选择不变（D-1）。
  - `src/smartpack/orderSelectedConflict.test.ts`：409 `ORDER_ALREADY_SELECTED` 专属文案与其它 409 通用文案（D-4）、保存/选定/重排/回滚分流、订单锁定判定与工作台只读接线、双语键集。
  - `src/smartpack/draftRecovery.test.ts` / `accountIsolation.test.ts`：`baseVersion` 乐观锁、409 保留脏草稿与备份、跨用户/跨作用域隔离、选定前置阻断、请求在途保护。
  - `src/smartpack/workbenchCopy.test.ts` / `englishUiCopy.test.ts` / `src/i18n/i18n.test.ts`：文案键集与占位符、无硬编码 CJK、英文检查文本本地化。
  - `src/smartpack/hardConstraintOutput.test.ts` / `constructionSequenceParity.test.ts` / `printContainer.test.ts` / `operationalContainers.test.ts` / `engine.test.ts`：资格与推荐、步骤序列与打印、有效柜、引擎同源与 locale 无关签名。
  - `src/smartpack/api/client.test.ts` / `api/pageSession.test.ts` / `sessionExpiredNotice.test.ts` / `nativeToastMount.test.ts`：401 刷新与页面会话、过期草稿提示后缀、原生 toast 挂载。
- **人工/浏览器验收**：`docs/changes/20261207-smartpack-saas-backend/merge-acceptance.md`（场景 1–5）；修复后需复跑场景 2（原生拖拽 → 保存 v2 哈希变化 → 回滚 v1 → 选定 → 打印/导出）与 EN 双语抽查。

---

## 7. 已知边界与未决项（当前真相）

- 规则轨迹经 `ruleTraceDisplay.ts` 只读适配：优先可选 `traceCode/params`，兼容旧模板；未知旧记录以规则/步骤与事件序号定位并保留原文数据。中文原样显示，英文不写回方案。契约见 `docs/changes/smartpack-closure-g/design.md`。
- `engine.ts` 的检查文本参与 `containerChecksFreshnessSignature`，不得按 locale 修改引擎输出；英文仅在展示层由 `src/i18n/smartpack.ts` 重建。
- `CSV_VALIDATION_ERROR.details.rowErrors` 仍原样显示服务端中文（`CSV_*` 通用文案已英文）。
- 租户/业务数据（订单/托盘/零件名称、用户显示名、`oceanRules.ippcWoodNotice`）按库内原文显示，不属硬编码界面文案。
- 浏览器端真实 GPU 渲染与性能未测（验收仅 headless Chromium + SwiftShader）；移动端/PDA 触控为非目标。
