# 复利知识库（Compound Learnings）使用指南

> 灵感来自 Every 团队的 **Compound Engineering**：普通 AI 开发做完一个功能，经验随对话关闭而蒸发；复利工程要求**每次修完棘手 Bug 或上线功能，把教训沉淀回本目录**，让以后的每次规划更稳、返工更少。

---

## 一、什么时候应该新增一条 Learning？

满足以下任意一条就值得花 2 分钟记下来：
1. **AI 犯了隐蔽但昂贵的错**（例如：绕过 `src/scene/coords.ts` 手写轴翻转导致车宽/高度对调、在 `src/physics/` 引入浏览器 API 弄挂 Vitest/Worker、Three.js 几何/材质未释放导致 WebGL Context 丢失）。
2. **你和 AI 折腾超过 2 轮才定位到的根因**（轴荷力矩正负号、坐标系变换、URL 压缩兼容、Vite `base: './'` 相对路径问题）。
3. **物流与业务领域“反直觉规则”**（例如：多站卸货的阶段性轴荷、半挂车王销分配、危化隔离矩阵或特殊车型预设约定）。

> **不需要记的**：一次性的拼写错误、纯临时需求变更、已经在 `AGENTS.md` 里写烂的常识。

---

## 二、文件命名与组织建议

按主题或问题域按文件存放，方便 Step 2 规划时 AI 按文件名快速精准检索，避免全量加载浪费上下文：

- `docs/learnings/threejs-scene-pitfalls.md`（坐标映射、R3F 帧循环、显存释放与拖拽交互坑）
- `docs/learnings/physics-and-packing-rules.md`（轴荷力学、分站阶段、单位换算与装箱优化坑）
- `docs/learnings/io-and-build-pitfalls.md`（JSON/CSV/URL 分享兼容、Web Worker 与 Vite 构建坑）
- `docs/learnings/domain-business-rules.md`（公司业务领域的车型/货物/合规特例）
- （未来接入后端时可新增：`docs/learnings/backend-auth-and-rls.md`）

初期条目少时，也可以先用 1~2 个文件，超过 10 条后再拆分。

---

## 三、复利升级机制（防止 `AGENTS.md` 膨胀）

1. **平时默认沉淀在 `docs/learnings/`**，不要什么坑都往 `AGENTS.md` 塞（`AGENTS.md` 超过 150 行后，AI 注意力会下降）。
2. **Step 2（`design.md`）时强制 AI 先按主题检索 `docs/learnings/`**，把相关规则显式带入当前设计。
3. **只有当某条教训“全项目高频触发且违反后果严重”**，才在 Step 5 中将它提炼成 **1~2 行硬规则** 升级进 `AGENTS.md`（同时考虑淘汰 `AGENTS.md` 里过时的条款）。
