# 技术设计（Design）：`[TODO: 需求名称]`

- **对应提案**：`./proposal.md`
- **已读关联文档**：
  - `AGENTS.md`
  - `docs/specs/[相关模块].md`
  - `docs/learnings/[相关坑点].md`

---

## 1. 改动全景与受影响文件

| 分层 | 拟新增 / 修改文件 | 职责说明 |
| :--- | :--- | :--- |
| **Domain / Physics / Rules** | `[src/domain/... / src/physics/... / src/rules/...]` | `[类型、物理计算、规则校验（纯 TS，无浏览器依赖）]` |
| **Packing / Sim / State** | `[src/packing/... / src/sim/... / src/state/...]` | `[装箱优化/Worker、模拟、Zustand Store]` |
| **Three.js / R3F Scene** | `[src/scene/...]` | `[3D 模型、拖拽、坐标转换（经 coords.ts）与资源释放]` |
| **UI / IO** | `[src/ui/... / src/io/...]` | `[面板组件、CSV/JSON/URL 分享与单位显示]` |
| **测试（Vitest）** | `[src/**/*.test.ts]` | `[手算标定案例、规则测试、往返序列化测试]` |
| **（可选）未来后端 / DB** | `[仅引入服务端后填写，纯前端需求写 N/A]` | `[API 契约、RBAC/RLS、可回滚迁移 SQL]` |

---

## 2. 数据契约、单位与持久化兼容

- **Domain 类型变更（`src/domain/types.ts`）**：`[说明新增/修改字段及默认值，若无变更写“无”]`
- **内部单位核对**：确认计算与存储层全部使用 `m / kg / L / km / L/100 km / kg/L`，展示转换收口在 `src/domain/units.ts`。
- **存量方案兼容（JSON / LocalStorage / URL 分享）**：`[旧版保存的 Plan JSON 或压缩分享链接导入时如何兼容缺省字段？]`
- **（若涉及后端 DB）迁移与回滚**：`[严禁 DROP 等破坏性操作，写明回滚方案；不涉及写 N/A]`

---

## 3. 纯计算层与 Worker / UI 边界设计

- **跨层调用链**：`[例如：UI 触发 Zustand action → 调用 rules/validateMove → 触发 packing Web Worker]`
- **Node/Worker 环境隔离确认**：确认 `domain/`、`physics/`、`rules/`、`packing/`、`sim/` 未引入 `window`、`document`、React 或 Three.js 渲染器对象。
- **（若涉及后端 API）鉴权与契约**：`[服务端独立鉴权与 organization_id 隔离说明；不涉及写 N/A]`

---

## 4. Three.js 渲染、坐标系与显存设计（不涉及可标注 N/A）

- **坐标系映射核对**：明确所有 3D 位置/尺寸均通过 `src/scene/coords.ts` 完成 Z-up ↔ Y-up 映射，绝不手写轴翻转。
- **帧率与状态隔离**：确认不在 `useFrame` / `requestAnimationFrame` 内调用 React `setState` 或高频写 Zustand。
- **缓存与资源释放（Cleanup）**：复用 `src/scene/goods/cache.ts` 或在 `useEffect` cleanup 中显式释放动态创建的 `geometry / material / texture`。
- **静态资源路径**：确认符合 `vite.config.ts` 的 `base: './'` 相对路径规则。

---

## 5. 架构取舍与潜在风险（Alternatives & Risks）

- **方案取舍**：`[为什么选当前实现而非另一种方案？优先简单、可测试]`
- **已知风险与降级**：`[例如启发式优化器耗时上限、大批量货物渲染 InstancedMesh 性能边界]`
- **不引入的新依赖确认**：`[本次是否需要 npm install 新包？如有，列出包名、体积与理由待人工拍板]`
