# 复利经验条目模板（含示范样例）

> 复制下方模板段追加到对应主题文件（如 `threejs-scene-pitfalls.md` 或 `physics-and-packing-rules.md`）中。每条控制在 15 行以内，保持结论明确、可执行。

---

## 条目模板（复制使用）

```markdown
### [YYYY-MM-DD] 一句话概括踩坑主题
- **触发场景**：什么操作 / 模块组合下容易触发？
- **现象与根因**：当时出了什么错？本质原因是什么？
- **明确规则（以后必须怎么做）**：给出可执行、无歧义的动作指令（Do / Don't）。
- **影响范围**：`[domain / physics / packing / scene / ui / io / 全局]`
```

---

## 示范样例（贴合 `cargo-load-planner` 架构，可直接留作参考）

### [示例] 在 Three.js 组件中手写坐标映射导致货物左右或上下错位
- **触发场景**：在 `src/scene/` 新增车辆部件、标注或拖拽逻辑时，直接按 `x, y, z` 传给 `<mesh position={...}>`。
- **现象与根因**：`src/domain/` 与 `src/physics/` 使用 Z-up 货舱坐标系（`x`=长、`y`=宽、`z`=高），而 Three.js 是 Y-up（`X=x, Y=z, Z=-y`），手写变换极易漏掉负号或搞反 `y/z`。
- **明确规则（以后必须怎么做）**：所有 3D 坐标、盒子尺寸与轴旋转转换**必须**调用 `src/scene/coords.ts`（`toThree`、`vecToThree`、`threeToCargo`、`boxToThree`、`boxProps`、`yToCargoAxisRotation`），禁止在场景组件里裸写坐标映射。
- **影响范围**：`scene / 3D 坐标系`

### [示例] 在纯计算模块引入 DOM/React 导致 Vitest 与 Web Worker 报错
- **触发场景**：在 `src/domain/`、`src/physics/`、`src/rules/` 或 `src/packing/` 中直接引用 `window`、Canvas 测宽或 React/Three 渲染对象。
- **现象与根因**：`vite.config.ts` 中 Vitest 运行在 `node` 环境，且 `src/packing/` 运行在独立 ES Web Worker 中，两者均无 DOM 上下文，导致 `npm test` 或优化器后台线程崩溃。
- **明确规则（以后必须怎么做）**：`domain / physics / rules / packing / sim` 保持 100% 纯 TypeScript 与内部公制单位；浏览器测绘或 UI 逻辑必须留在 `src/scene/` 或 `src/ui/`。
- **影响范围**：`domain / physics / packing / 测试`

### [示例] 反复切换车型或货物预览弹窗导致 WebGL Context 丢失
- **触发场景**：用户多次打开 `ItemPreview` 弹窗或频繁重建 3D 货物模型。
- **现象与根因**：未复用 `src/scene/goods/cache.ts` 缓存或组件卸载时未调用 `.dispose()` 释放动态创建的 `BufferGeometry` / `Material` / `Texture`，触发浏览器 WebGL 上下文上限黑屏。
- **明确规则（以后必须怎么做）**：优先复用 `src/scene/goods/cache.ts`；凡组件内新建的几何体、材质或贴图，必须在 `useEffect` cleanup 中显式 `.dispose()`。
- **影响范围**：`scene / WebGL 显存`

### [示例 · 未来接入后端参考] 仅在前端隐藏按钮导致多租户 API 越权
- **触发场景**：未来引入公司账号体系与后端 API 时，前端传递 `org_id` 或方案 `id` 查询云端配载方案。
- **现象与根因**：服务端未从登录 Token 校验当前用户所属组织，篡改请求参数即可读取或修改其他公司的配载数据。
- **明确规则（以后必须怎么做）**：服务端所有租户接口必须独立解析 `current_user` 并在查询条件/RLS 中强制绑定 `organization_id`；`tasks.md` 必须包含跨租户 `403` 测试。
- **影响范围**：`未来后端 / 多租户安全`
