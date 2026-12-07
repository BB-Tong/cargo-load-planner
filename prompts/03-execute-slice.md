# Step 3：单切片执行与自测 → 按 `tasks.md` 推进

- **适用阶段**：`design.md` 和 `tasks.md` 已人工确认，按切片逐个写代码并验证。
- **会话建议**：每个大切片或跨层切换（如从 `physics/` 切到 `scene/` 或 `ui/`）时，**建议 `/clear` 或新开会话**，保持上下文锐利。
- **工具小贴士**：
  - **Claude Code / Codex**：非常适合直接执行本步，直接在终端跑通 `npm run typecheck`、`npm test`、`npm run build`。
  - **铁律**：如果连续 2 次修不好同一个问题，**不要硬扛**，立刻 `git reset` 回上一个提交，回退检查 `design.md`。

---

## 复制下方 Prompt 使用

```text
请严格阅读以下文件作为本次唯一执行上下文：
- `AGENTS.md`
- `docs/changes/[填入feature-slug]/design.md`
- `docs/changes/[填入feature-slug]/tasks.md`

本次任务：**仅执行 `tasks.md` 中的 `[填入切片编号，如 Slice 1]`**。

执行纪律：
1. 严格遵守该切片规定的“允许改动文件”与“禁止触碰范围”；不要顺手重构无关文件，不要自行引入未在 `design.md` 中批准的新 npm 依赖。
2. 遵循 `AGENTS.md` 中的全部红线（`src/scene/coords.ts` 唯一坐标转换边界、内部公制单位统一、纯计算层不引入浏览器/DOM、`useFrame` 不做 `setState`、Three 资源复用与 `dispose()`、`base: './'` 相对路径、物理/IO 回归单测）。
3. 本切片所有代码必须接通对应入口或上下游调用，不留孤立代码/死代码。
4. 完成后，**必须真实运行** `tasks.md` 中该切片列出的全部验证命令（如 `npm run typecheck`、`npm test`、`npm run build`）。若任何检查失败，先自行修复；若连续 2 次修改仍失败或导致范围失控，**立即停止并向我汇报**，不要强行覆盖或绕过检查（禁止删除或放宽已有测试用例断言）。
5. 全部验证通过后：
   - 更新 `docs/changes/[填入feature-slug]/tasks.md`，勾选该切片完成状态；
   - 汇报改动文件清单、实际跑过的命令及结果；
   - 给出一条可直接使用的 `git commit` 命令供我提交留底，**不要自动帮我做下一片**。
```
