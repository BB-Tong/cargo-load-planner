# 模块规格文档（Module Spec）：`[模块名称，如 physics / rules / packing / scene / io]`

> **定位**：本文件记录该模块**当前已上线或已确认的真实系统状态**（Single Source of Truth）。每次变更归档时（Step 5）同步更新，保持精简准确。

- **最后更新**：`[YYYY-MM-DD]`
- **关联代码目录**：
  - 核心源码：`[如 src/physics/ 或 src/scene/]`
  - 测试文件：`[如 src/physics/physics.test.ts]`
- **关联经验库**：`[如有相关 docs/learnings/xxx.md，在此引用]`

---

## 1. 模块职责与业务边界

- **核心职责**：`[一句话说明该模块解决什么业务/工程问题]`
- **不负责（Boundaries）**：`[例如：physics 层不负责英制单位格式化；scene 层不直接修改领域状态以外的物理推导]`

---

## 2. 业务规则与系统不变量（Invariants）

> 列出任何情况下都**不可破坏**的核心规则（AI 修改代码时必须遵守）。

1. `[例如：领域/物理层一律使用 Z-up 货舱坐标与 m/kg/L 公制内部单位]`
2. `[例如：Three.js 坐标转换必须全部经过 src/scene/coords.ts]`
3. `[例如：纯计算模块禁止引入 DOM / window / React / Three.js 渲染副作用]`

---

## 3. 核心数据结构与状态流（Domain Types / Zustand / IO）

- **关键类型（`src/domain/types.ts`）**：`[列出主要接口与字段约定]`
- **状态流 / 持久化影响**：`[是否影响 Undo/Redo、JSON 导出导入、CSV 映射或 URL 分享压缩格式？]`
- **（若未来接入后端/多租户）权限边界**：`[Owner / Admin / Member / Viewer 的访问与 org_id 隔离规则；当前纯前端版可标 N/A]`

---

## 4. 模块对外接口 / 交互契约

| 函数 / Hook / Worker 消息 | 输入参数（内部公制单位） | 返回值 / 错误处理 | 纯 Node 可测 |
| :--- | :--- | :--- | :---: |
| `[如 solveAxleLoads(plan)]` | `[Plan]` | `[StageResult[]]` | ✅ / ❌ |
| `[如 validateMove(...)]` | `[...]` | `[Violation[]]` | ✅ / ❌ |

---

## 5. Three.js / R3F 渲染与性能约定（如适用）

- **坐标转换**：严格调用 `src/scene/coords.ts`（`toThree`、`boxToThree`、`boxProps` 等）。
- **状态归属**：高频帧状态（拖拽位移、相机过渡、装卸模拟）存 `useRef` 或 Three 对象直接变更；禁止在 `useFrame` 内触发 React `setState` 或高频写 Zustand。
- **缓存与释放**：几何/材质优先复用 `src/scene/goods/cache.ts`，动态资源卸载时显式 `.dispose()`。

---

## 6. 核心验收与回归测试场景

- [ ] `[手算标定案例：如 1000kg 货物在特定轴距下前/后轴荷数值精确匹配]`
- [ ] `[往返一致性：如 JSON/CSV 导出后再导入结果完全一致]`
- [ ] `[交互与 3D：如拖拽/旋转/多视图切换后无异常报错或显存持续增长]`
