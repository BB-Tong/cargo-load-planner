# Step 2：只读设计与原子切片 → 生成 `design.md` & `tasks.md`

- **适用阶段**：`proposal.md` 已定稿，准备规划技术方案和拆解实施步骤。
- **会话建议**：**建议新开干净会话**（或 Claude Code 开启 Plan Mode），避免 Step 1 的大量闲聊占满上下文。
- **工具小贴士**：
  - **Claude Code**：建议切换到 Plan Mode 执行本 Prompt，审完再退出。
  - **Antigravity**：若模型给出设计后需要调整边界，直接对话微调 `design.md` 和 `tasks.md`，确认后再进入 Step 3。

---

## 复制下方 Prompt 使用

```text
请进入【只读规划模式】：本轮严禁修改任何业务源码。

请依次完成以下只读检索与文档输出：
1. 阅读核心上下文：
   - `AGENTS.md`
   - `docs/changes/[填入feature-slug]/proposal.md`
   - `docs/specs/` 下与本需求相关的模块活文档
   - `docs/learnings/` 下可能相关的历史踩坑记录（如 3D 坐标系、纯计算层隔离、显存释放、IO 兼容等）
   - 只读检查受影响的现有源码（如 `src/domain/types.ts`、`src/scene/coords.ts` 及相关 `src/` 模块）
2. 参考 `docs/changes/_template/design.md`，生成技术设计并写入 `docs/changes/[填入feature-slug]/design.md`，必须显式包含：
   - 改动文件清单（按 `domain / physics / rules / packing / state / scene / ui / io / tests` 分层列明；若涉及后端/DB 也单独列明）
   - `src/domain/types.ts` 字段变更与旧版 JSON / LocalStorage / URL 分享链接兼容方案
   - 内部公制单位（`m / kg / L / km`）与 `src/domain/units.ts` 展示转换边界确认
   - 纯计算层（`domain / physics / rules / packing / sim`）与浏览器/DOM 解耦确认
   - 若涉及 Three.js：明确如何经 `src/scene/coords.ts` 完成 Z-up ↔ Y-up 映射、`useFrame` 隔离与资源缓存/释放方案
   - 是否需要 `npm install` 新依赖（若无则写明“不新增依赖”）
3. 参考 `docs/changes/_template/tasks.md`，把实现拆解成 2~5 个原子切片，写入 `docs/changes/[填入feature-slug]/tasks.md`：
   - 每个切片必须小而独立、可单独通过 `npm run typecheck && npm test`（收尾片含 `npm run build`），并接通主流程（禁止出现未接入的孤立代码）
   - 每个切片明确写出“允许改动的文件范围”“禁止触碰的范围”“必跑验证命令”与“Git Commit 建议信息”
   - 若涉及 `physics/`、`rules/`、`packing/` 或 `io/`，切片必须包含对应的手算标定或往返序列化单测

完成后，请把核心技术取舍、潜在风险和切片清单总结给我，**暂停等待我拍板确认，不要开始写代码**。
```
