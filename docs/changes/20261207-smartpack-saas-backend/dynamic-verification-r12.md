# R3-P1-7 / P1-5 动态核验证据记录

- **日期**：2026-12-19
- **分支**：`feat/smartpack-kd`（变更前基线 HEAD `30debf07385f574d5537ec304d60cac1a780a1d2`）
- **环境**：macOS（Darwin 27.2.0），Node `v24.15.0`，npm `11.12.1`
- **对应审查**：[review-12.md:29-36](review-12.md) 第 11 轮 P1 核对表中四项「尚未实测 / 尚未完成 / 尚未运行」的动态核验缺口（拖拽帧写入、光照坐标、纯计算层跨 locale、推荐资格切换）。
- **范围说明**：只改动 `src/scene/DragController.tsx`、`src/smartpack/engine.ts` 及四个对应测试文件；`Viewport.tsx`、`sequence.ts`、`Workbench3DPage.tsx` 未发现需修改的缺陷，仅以回归用例覆盖。未 push、未切分支、未改依赖与 CI。

## 1. 基线（变更前全量测试）

```sh
npm test
```

- 退出码：`0`
- 结果：`Test Files 48 passed | 6 skipped (54)`；`Tests 556 passed | 39 skipped (595)`；耗时 `18.69s`（日志：`/tmp/p1-5-baseline-test.log`）

## 2. 生产代码最小修复

| 文件 | 位置 | 修复内容 |
|---|---|---|
| `src/scene/DragController.tsx` | `:9`、`:495` | 拖拽 ghost 的 body 位置原先手写 `body.position.set(cx, box.min.z, -cy)`；改为 `setThree(body.position, cx, cy, box.min.z)`，轴翻转收口到 `src/scene/coords.ts`（结果逐值等价：`[cx, box.min.z, -cy]`）。 |
| `src/smartpack/engine.ts` | `:316-320` | `canonicalSignatureJson` 的对象键排序原先调用 `a.localeCompare(b)`（不传 collator 时跟随宿主默认 locale）；改为 `(a < b ? -1 : a > b ? 1 : 0)` 的码元序，保证浏览器与 Node/不同宿主 locale 下新鲜度签名键序一致。 |

`Viewport.tsx:273` 已使用 `spanCentreToThree`（`coords.ts` 唯一边界）；`Workbench3DPage.tsx:1145/1155/1186/1494/2114` 已把当前资格判定接入批次默认项、两处推荐徽标与无可行方案提示；`sequence.ts` 无 i18n/浏览器运行时依赖。以上均以回归用例固化，不需要改动业务代码。

## 3. 四组核验用例

### 3.1 连续拖拽帧写计数（性能 / 帧写放大）

对应 `review-12.md:31`。

- `src/scene/scene.test.ts:596` `bounds Zustand writes to discrete transitions across 600 continuous drag frames (R3-P1-7)`
  - 600 帧连续位移（每帧 5 mm）：瞬态帧订阅回调 `600` 次，Zustand `ui.drag` 通知仅 `1` 次；Store 中 ghost 仍停在起始 `x = 0`，而瞬态帧已到 `x = 2.995`。
  - 追加 120 帧有效性/原因离散翻转：仅额外 `1` 次写入（累计 `2`，瞬态帧 `720`）；这 120 帧中的位置变化不改变 `ui.drag` 对象引用。
  - 旋转（离散）再写入 `1` 次（累计 `3`），其后 60 帧位置变化 `0` 次写入（瞬态帧 `781`）。
- `src/scene/scene.test.ts:225` `gates the per-frame update path on transient publishing and guarded discrete commits`
  - 源码契约断言：`DragController.tsx` 每帧入口只调用 `update()`（`if (!readOnlyRef.current && session.current?.dirty) update();`），预览走 `publishDragPreview(frame, store.ui.drag)`，仅在返回提交值时 `if (commit) store.setDrag(commit);`。
- 既有 R11-P1-1 用例（180 帧 1 次写入、投放预览 100 帧 1 次离散事件）同文件继续通过。

结论：连续拖拽帧不存在 Store 写放大；写入次数只与离散状态变化（开始、有效性/原因、朝向、结束）相关。未发现需修复的代码缺陷（除 3.2 的坐标边界手写翻转）。

### 3.2 场景光照坐标等价性（Z-up ↔ Y-up 转换边界）

对应 `review-12.md:32`。

- `src/scene/scene.test.ts:146` `round-trips cargo points, boxes and flat buffers through the coords.ts Y-up boundary`
  - 对 `toThree`、`setThree`、`writeThree`（Float32）、`threeToCargo` 做往返断言；`boxToThree` 的中心 `[1.75, 1.125, -2.5]` 与尺寸 `[1.5, 1.25, 1]` 与货舱盒 `min(1,2,0.5) / max(2.5,3,1.75)` 等价；`spanCentreToThree` 与 `toThree` 一致。
- `src/scene/scene.test.ts:175` `derives the lighting centre from cargo extents through spanCentreToThree (%s)`（`us-reefer-53`、`eu-rigid-18`、`id-dump-tronton` 三车型）
  - 按 `Viewport.tsx:267-274` 同样的 `layout.extents` + `dock.floor` 取包络后，`spanCentreToThree` 结果与旧手写映射 `[(minX+maxX)/2, 0, -(minY+maxY)/2]` 逐分量相等（Y = 0 为货舱地板），`threeToCargo` 回算等于货舱跨度中心与 `z = 0`。
  - 将 `Lighting.tsx` 的太阳偏移（`SUN_DISTANCE = 40`，`-0.42 / +1 / +0.5`）映射回货舱坐标：`z = +40 m`（地板以上），`x = 中心 - 16.8`，`y = 中心 - 20`，无二次轴翻。
- `src/scene/scene.test.ts:212` `keeps the lighting and drag-ghost coordinate paths on the coords.ts boundary`
  - `Viewport.tsx` 使用 `spanCentreToThree({ x: minX, y: minY }, { x: maxX, y: maxY })` 并传 `<Lighting centre={sun.centre} radius={sun.radius} />`，不再出现 `-(minY + maxY)` 手写翻转；
  - `Lighting.tsx` 直接以 three.js 坐标设置 `target.position.set(cx, cy, cz)` 与太阳位置；
  - `DragController.tsx` 的 ghost body 改用 `setThree(...)`，文件中不再有 `.position.set(..., -letter)` 形式的手写轴翻转。

修复项：`DragController.tsx:495` 手写 `-cy` 已改为 `setThree`（见上表）。

### 3.3 多 locale 下 sequence / engine 输出一致性

对应 `review-12.md:33`。

- `src/sim/sequence.test.ts:96` `cross-locale loading sequence consistency (R3-P1-7 dynamic verification)`
  - `:101` 同一 20 ft 平面布局（前左、中中、后右 + 叠放第 2 层）在 `setLocale('zh')` 与 `setLocale('en')` 下 `loadingSequence` 结果深度相等且 `JSON.stringify` 完全一致；结构化位置保持 `front/middle/rear`、`left/centre/right`、`layer` 枚举；仅 `formatLoadStepPosition` 的中/英展示文案不同（英文无 CJK，中文含 CJK）。
  - `:129` 罐车 `createTankerSeedPlan()` 的 `kind: 'fill'` 步骤同样跨 locale 深度相等与 JSON 一致；英文含 `% full`，中文含 `充装`。
- `src/smartpack/engine.test.ts:2395` `cross-locale engine output consistency (R3-P1-7 dynamic verification)`
  - `:2418` 固定系统时间后用同一 seed 订单在 `zh` / `en` 下跑完整链路：`runPrecheck` → `solveBatch3Candidates` → `evaluateContainer` → `sequencePlacementsWithSteps` → `qualifyPlanInputsAgainstCurrentMaster` → `containerChecksFreshnessSignature` → 固定 `'en'` / `'zh'` 的 `buildContainerStepsCsv`。两份输出 `toEqual` 且 `JSON.stringify` 完全一致，签名相同。
  - `:2496` 检查文本固定为 `1,200 kg/m` / `≤ 4,500 kg/m`；在 `zh`、`en` 下重复评估得到完全相同的 `checks` 与签名；将 `String.prototype.localeCompare` 替换为反向比较（模拟不同宿主 collation）后签名仍与基线一致。
  - `:2549` 源码扫描（去注释后）：`engine.ts` 无 `i18n` 导入、无 `toLocaleString(`、无 `localeCompare(`、无 `window` / `document` / `localStorage`。
- 修复项：`engine.ts:318` 的 `localeCompare` 已改为码元序比较（见上表）。修改前该签名会随宿主 collation 改变键序，是本次动态核验发现的真实 locale 隐患。

### 3.4 推荐资格切换回归

对应 `review-12.md:35`。

- `src/smartpack/hardConstraintOutput.test.ts:1459` `recommendation eligibility switching regression (R3-P1-7 / P1-5 dynamic verification)`
  - `:1469` 当前草稿资格变化：基线 A（持久化 `isRecommended: true`）合格 → 默认项与徽标均指向 A；向当前计划草稿放入 `FLOOR_LOAD=FAIL`（4800 kg / 4500 kg/m）后 A 不合格、B 合格 → 推荐与默认同步切到 B 且 `recommendedPlan.isRecommended === false`（过期持久化标记不再驱动徽标）；撤销草稿后回到 A。
  - `:1518` 主数据阈值切换：旧限值 4500 时 A（1200 kg）合格、B（800 kg，快照已按新限值 1100 生成）相对旧限值过期不合格 → 推荐 A；主数据降到 1100 后 A 因 `FLOOR_LOAD=FAIL` 且快照过期不合格、B 合格 → 推荐与默认切到 B；恢复 4500 后切回 A。
  - `:1578` 资格判定与 locale：`zh` / `en` 下 `heavyPlan` 均不合格、`cleanPlan` 均合格，推荐/默认均指向 `cleanPlan`，阻断标记与失败码一致（含 `FLOOR_LOAD`）；旧选定快照缺口的文案按 locale 输出 `选定快照校验` / `Selection snapshot validation`。
  - `:1647` 语义边界：持久化 `isRecommended` 只在当前合格方案之间作为 tie-breaker；无任何标记时取首个合格方案；靠前的标记方案不合格时让位给后续合格方案；空列表返回 `{ recommendedPlan: undefined, defaultPlan: undefined }`。
  - `:1673` 源码接线断言：`Workbench3DPage` 使用 `resolveWorkbenchRecommendedSelection(groupPlans, isPlanEligible)` 与 `effectiveRecommendedPlan` 驱动两处徽标（`Award` 与 `sp.workbench.badgeSystemRecommended`）、批次下拉用 `defaultPlan`、无可行提示用 `hasRecommendedCandidate = Boolean(effectiveRecommendedPlan)`，且不存在 `p.isRecommended &&` 或 `find(p => p.isRecommended)` 直接渲染/选中。

结论：未发现 `Workbench3DPage.tsx` 推荐资格逻辑需修复的缺陷。

## 4. 定向运行结果

| 命令 | 退出码 | 用例数 |
|---|---|---|
| `npx vitest run src/scene/scene.test.ts` | `0` | `100 passed (100)` |
| `npx vitest run src/sim/sequence.test.ts` | `0` | `5 passed (5)` |
| `npx vitest run src/smartpack/engine.test.ts` | `0` | `33 passed (33)` |
| `npx vitest run src/smartpack/hardConstraintOutput.test.ts` | `0` | `26 passed (26)` |

新增用例共 `17` 例：`scene.test.ts` +7、`sequence.test.ts` +2、`engine.test.ts` +3、`hardConstraintOutput.test.ts` +5。

## 5. 全量门禁（变更后）

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run typecheck` | `0` | `tsc --noEmit && tsc -p tsconfig.server.json --noEmit` 无错误（`/tmp/p1-5-typecheck.log`） |
| `npm test` | `0` | `Test Files 48 passed \| 6 skipped (54)`；`Tests 573 passed \| 39 skipped (612)`；耗时 `18.28s`（基线 `556 passed \| 39 skipped (595)`，净增 `17 passed`） |
| `npm run build` | `0` | `✓ built in 289ms`（仅有既有 chunk > 500 kB 提示，`/tmp/p1-5-build.log`） |
| `npm run build:server` | `0` | `dist-server/index.mjs 399.0kb`、`dist-server/packingWorkerEntry.mjs 71.6kb`（`/tmp/p1-5-build-server.log`） |

整体门禁链 `npm run typecheck && npm test && npm run build && npm run build:server` 退出码 `0`（`/tmp/p1-5-gate.log`；`Tests 573 passed | 39 skipped (612)`）。

## 6. 仍然存在的问题 / 边界

1. **浏览器 / WebGL 实测边界**：本机 Vitest 为 `node` 环境，无法挂载 R3F `<Canvas>` 或 WebGL。拖拽帧写计数由 `publishDragPreview` + Zustand 订阅计数与源码契约验证，不是真实浏览器的帧耗时或手势交互计时；`review-12.md` 提到的「连续拖拽性能和交互」仍需浏览器手测帧率/交互。光照等价性同样是坐标数学与源码边界验证，未做 WebGL 画面截图比对。
2. **范围外的残留手写坐标转换（未改，避免越界）**：
   - `src/scene/DropController.tsx:368` `body.position.set(bx, frame.box.min.z, -by)`、`:383` `[bx, frame.box.max.z + 0.15, -by]`、`:392` `hullPosition = [cx, ..., -cy]`；
   - `src/scene/goods/orientation.ts:15` 的 `CARGO_TO_THREE` 矩阵（goods 实例矩阵内部映射）。
   这些不在本任务允许修改的文件范围内，建议后续单独切片收口到 `coords.ts`。
3. **服务端同类 localeCompare（范围外）**：`server/routes/plans.ts:609/615/616` 的 `canonicalJson` / `masterInputsFingerprint` 仍使用 `localeCompare`。该指纹仅在服务端同一运行时内计算，影响面小于浏览器/服务端交叉比较，但如后续要跨运行时比对，应改为码元序。
4. **`Workbench3DPage.tsx` 其余硬编码中文**：本任务只核验推荐资格接线；评审 P1 #1 点名的四处关键操作文案已由 `P1-1` 处理，其他叙述性中文不在 P1-5 范围。
