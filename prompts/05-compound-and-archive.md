# Step 5：复利沉淀与归档 → `specs/` + `learnings/` + `archive/`

- **适用阶段**：Step 4 审查通过（P0 清零）、测试构建全部通过并合并上线后。
- **会话建议**：可在审查后或合并后新开短会话执行，耗时约 2~3 分钟。
- **核心价值（Compound Engineering）**：确保文档不腐烂、教训不丢失，下一次做相关模块时 AI 自动变聪明。

---

## 复制下方 Prompt 使用

```text
功能 `[填入feature-slug]` 已通过审查并完成合并，现在请执行收尾的【文档同步、归档与复利沉淀】：

1. **同步更新活文档（`docs/specs/`）**：
   - 对比 `docs/changes/[填入feature-slug]/proposal.md`、`design.md` 以及最终实际代码实现，将新增或变更的业务规则、Domain 数据结构、物理/规则约束、3D 场景约定与核心回归用例，精简更新到 `docs/specs/[对应模块].md`（若为全新模块，参考 `docs/specs/_template-module-spec.md` 新建）。
   - 确保 `docs/specs/` 反映的是“最终合并后的真实代码现状”，而不是早期的草稿假设。

2. **提炼复利教训（`docs/learnings/`）**：
   - 回顾这次开发与审查过程中遇到的真实踩坑、P0/P1 问题、AI 容易误判的坐标系/物理规则或 Three.js/Worker/IO 兼容性坑。
   - 若确实存在值得以后规避的规律性教训（没有则跳过，勿硬凑），参考 `docs/learnings/_template-learning.md` 的格式，整理 1~3 条高密度条目追加到 `docs/learnings/` 对应主题文件中。
   - **克制原则**：除非某条规则属于“全项目高频且致命”，否则不要直接改动 `AGENTS.md`；如确有必要升级进 `AGENTS.md`，请先给我看 diff 建议并确保 `AGENTS.md` 总行数仍不超过 150 行。

3. **归档本次变更目录**：
   - 将 `docs/changes/[填入feature-slug]/proposal.md` 中的状态标为 `Archived`，并把整个 `docs/changes/[填入feature-slug]/` 目录移动到 `docs/changes/archive/[填入feature-slug]/`。

完成后，列出本次更新/归档的文件清单与一条收尾 `git commit` 建议（例如 `docs(spec): sync and archive [feature-slug]`）。
```
