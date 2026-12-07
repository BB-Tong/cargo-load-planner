# 原子切片执行清单（Tasks）：`[TODO: 需求名称]`

> **执行规则**：
> 1. 每次只执行 **1 个切片**，严禁跳过验证直接做下一片。
> 2. 每个切片结束后必须**接通上下游**（禁止留下未被调用的孤立代码/死代码）。
> 3. 必跑门禁全部通过后，勾选对应复选框，并执行一次干净的 `git commit`。
> 4. 同一问题连续修 2 次未果，立即停手并 `git reset` 回退到上一个绿色提交。

---

## Slice 1：`[例如：Domain 类型扩展与纯计算核心（physics / rules / packing）]`
- [ ] **状态**：待开始 / 进行中 / 已完成
- **本片目标**：`[一句话说清这片做完能验证什么]`
- **允许改动文件**：`[如 src/domain/types.ts, src/physics/xxx.ts, src/physics/xxx.test.ts]`
- **禁止触碰**：`[如：暂不修改 src/scene/ 与 src/ui/]`
- **完成标准（接入闭环）**：`[纯 TS 实现、使用内部公制单位、不引入浏览器 API，并附带手算标定/边界单测]`
- **必跑验证命令**：
  - `npm run typecheck`
  - `npm test`
- **Commit 建议**：`feat([slug]): add domain types and core calculation with unit tests`

---

## Slice 2：`[例如：Zustand 状态接入与 IO 往返兼容]`
- [ ] **状态**：待开始 / 进行中 / 已完成
- **本片目标**：`[接通 src/state/ 与 src/io/，保证 Undo/Redo 与旧版 JSON/分享链接兼容]`
- **允许改动文件**：`[如 src/state/..., src/io/..., src/state/evaluate.test.ts]`
- **禁止触碰**：`[如：暂不改动 3D 视口渲染组件]`
- **完成标准（接入闭环）**：`[新逻辑接入主评估流，JSON/CSV 往返测试通过]`
- **必跑验证命令**：
  - `npm run typecheck`
  - `npm test`
- **Commit 建议**：`feat([slug]): wire state evaluation and io compatibility`

---

## Slice 3：`[例如：Three.js 3D 场景与 UI 交互集成]`
- [ ] **状态**：待开始 / 进行中 / 已完成
- **本片目标**：`[完成 src/scene/ 3D 展示（经 coords.ts 转换）与 src/ui/ 面板交互]`
- **允许改动文件**：`[如 src/scene/..., src/ui/...]`
- **完成标准（接入闭环）**：`[界面入口可完整操作，无 useFrame setState，动态 Three 资源有缓存/释放]`
- **必跑验证命令**：
  - `npm run typecheck`
  - `npm test`
  - `npm run build`
- **Commit 建议**：`feat([slug]): integrate 3d scene and ui controls`

---

## Slice 4：`[收尾：边界打磨与完整构建回归（如需要）]`
- [ ] **状态**：待开始 / 进行中 / 已完成
- **本片目标**：`[补齐异常输入处理、相对路径检查或额外回归测试]`
- **必跑验证命令**：
  - `npm run typecheck && npm test && npm run build`
- **Commit 建议**：`chore([slug]): polish edge cases and verify production build`
