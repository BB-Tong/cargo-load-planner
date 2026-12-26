# 复利经验：SmartPack 引擎签名与 3D 工作台草稿（smartpack-engine-and-workbench）

> 适用范围：`src/smartpack/engine.ts`、`server/routes/plans.ts` 规范化排序与指纹、`src/smartpack/components/SmartPackViewport.tsx` 与 `src/smartpack/store.ts` 的 3D 草稿回写链路。按 `docs/learnings/_template-learning.md` 体例追加。

### [2026-12-19] 规范化 JSON/指纹使用无 collator 的 `localeCompare` 导致跨宿主键序漂移
- **触发场景**：在浏览器与 Node 服务端都会计算的签名、缓存键或主数据指纹中，用 `Object.keys(x).sort((a, b) => a.localeCompare(b))` 排序对象键，或依赖 `toLocaleString` 做参与签名的数值格式化。
- **现象与根因**：`String.prototype.localeCompare` 不传 locale/collator 时跟随宿主默认 locale；不同浏览器/Node 运行时的 collation 对 `a`/`B`、`z`/`ä` 等顺序不一致，导致同一数据在浏览器与服务端算出不同的新鲜度签名/指纹（`R3-P1-7` / `P3-5` 动态核验实际发现：`src/smartpack/engine.ts` 的 `canonicalSignatureJson` 与 `server/routes/plans.ts` 的 `canonicalJson`/`masterInputsFingerprint` 均有此问题）。
- **明确规则（以后必须怎么做）**：
  - 任何参与签名、指纹、规范化 JSON 或跨运行时比较的排序，一律用码元序辅助函数 `a < b ? -1 : a > b ? 1 : 0`（`server/routes/plans.ts:608` 的 `compareCodeUnits`，与 `src/smartpack/engine.ts:312-321` 的 `canonicalSignatureJson` 一致）。
  - 纯计算层（`engine.ts`）禁止 `localeCompare(` 与 `toLocaleString(`；固定格式数值用固定 locale 的格式化函数。
  - 测试要模拟「反转的 `localeCompare`」与「抛错的 `localeCompare`」两种宿主，断言输出逐字节不变（`src/smartpack/engine.test.ts` 的「keeps the pure engine free of i18n runtime, host-locale formatting and host-collation sorting」、`server/routes/plans.test.ts` 的「keeps canonicalJson and masterInputsFingerprint identical when the host localeCompare changes」）。
- **影响范围**：`smartpack/engine`、`server/routes/plans`、`i18n/签名/缓存/测试`
- **证据**：`docs/changes/20261207-smartpack-saas-backend/dynamic-verification-r12.md` §1 表与 §4；`review-p1-batch.md` P1-5；`src/smartpack/engine.test.ts`、`server/routes/plans.test.ts`。仅剩 `src/ui/data/ItemTable.tsx:357` 的交互表格排序（显式 `{ numeric: true }`，不参与签名）属 UI 排序，未改。

### [2026-12-19] 原生 3D 拖拽后草稿被读取渲染闭包的过期 `effectiveContainers` 覆盖（F-6 D-1）
- **触发场景**：在 `SmartPackViewport` 的原生 store 订阅回调里，用 React 渲染闭包捕获的 `effectiveContainers` 作为 `syncDraftFromPlanner` 的输入，回写布局或选择变化。
- **现象与根因**：`DragController.onUp` 在同一事件内先 `store.moveUnit(...)` 再 `store.select(...)`，触发两次同步订阅通知。第一次 `placementsChanged` 分支已用移动后的坐标回写草稿，但 React 尚未重渲染；紧接着的 `selChanged` 分支调用 `syncDraftFromPlanner(effectiveContainers, null, ...)`，把闭包里的**旧容器**写回草稿，拖拽位移被覆盖，且 `dirty` 保持 `true`，导致保存出的 `v2` 与 `v1` 字节一致（`merge-acceptance.md` D-1）。
- **明确规则（以后必须怎么做）**：
  - store 订阅/异步回调中读取当前状态一律用 `useSmartPackStore.getState()`（或回调入参传入的最新快照），禁止引用 React 渲染闭包里的 `effectiveContainers`/`editorDraft`。
  - 布局变化与纯选择变化分开处理：`placementsChanged` 才回写容器并置脏；`selChanged` 只更新 `selectedUnitId`，容器按引用传回，不改几何、不递增 `revision`、不改 `dirty`。
  - 回归测试必须用真实 `useStore`（原生）+ `useSmartPackStore` 驱动导出的 `applyNativeStoreChangeToSmartPackDraft`，并显式保留一份「拖拽前渲染闭包容器」验证其未被取用；断言拖拽后草稿坐标变化、保存载荷为移动后的坐标、undo/redo 栈不被污染、纯选择无重写。
- **影响范围**：`smartpack/components/SmartPackViewport`、`smartpack/store`、`scene/3D 交互`
- **证据**：`docs/changes/20261207-smartpack-saas-backend/merge-acceptance.md` §5 D-1；`src/smartpack/components/SmartPackViewport.tsx:392`（`applyNativeStoreChangeToSmartPackDraft`）；回归 `src/smartpack/viewportReadOnly.test.ts` 的「keeps the moved geometry when DragController fires moveUnit and select in the same event」「saves a v2 whose layout differs from v1 after a native drag and preserves undo/redo」「selection-only changes never rewrite draft containers, dirty state or revision」；提交 `8a145d8`。

### [2026-12-23] 旧规则轨迹的英文展示必须保留诊断参数
- 引擎原文和检查文本可参与签名，不得随语言切换改写。可选 traceCode/params 仅用于只读展示，旧字段必须共存。
- 旧模板解析要覆盖带括号的标签、柜号、检查子码、实测与阈值单位；复合记录中未知片段不得吞掉已识别诊断。未知规则以规则/步骤和事件序号定位，原始 JSON 保持不变。
- 证据：`src/smartpack/ruleTraceDisplay.test.ts`、`docs/changes/smartpack-closure-g/`。
