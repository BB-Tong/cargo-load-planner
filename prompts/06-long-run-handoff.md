# Step 6：长任务跨会话接棒与闭环调度 → `state.json` + `progress.md`

- **适用场景**：任务超过 5 个切片、跨天推进，或需要执行多轮「切片编码 → 独立对抗审查 → `Fix Slice` 修复」长程工作流。
- **核心原则**：**每个切片或每轮审查尽量保持干净上下文**，靠 `state.json`（机器状态）和 `progress.md`（交接棒日志）接力，不靠长对话记忆硬撑。
- **工具建议**：
  - 在 **Antigravity** 中可配合 `/goal` 在单个 Milestone 内持续推进（先建好 `roadmap.md` / `state.json` / `progress.md`）；
  - 在 **Claude Code / Codex** 中，每完成 1~2 个切片 `/clear` 或新开终端会话后，直接贴下方对应 Prompt 即可无缝续跑。

---

## Prompt A：冷启动接棒执行当前切片（支持断后续跑）

```text
请进入【长任务冷启动接棒模式】，严格按顺序先做只读预检，再决定是否写代码：

1. **只读接棒检查（严禁跳过）**：
   - 检查 `docs/changes/[填入epic-slug]/BLOCKED.md` 是否存在：若存在，**立即停止并向我汇报里面的待拍板事项**，严禁修改任何文件；
   - 运行 `git branch --show-current`、`git status`、`git log -n 5 --oneline`：若当前是 `main` 分支或存在未清理的异常脏改动，先停下来询问我；
   - 阅读 `AGENTS.md`、`docs/changes/[填入epic-slug]/state.json`、`docs/changes/[填入epic-slug]/progress.md`（末尾最近 2 条）、`design.md` 与 `tasks.md`。

2. **判断当前状态并仅执行 1 个动作**：
   - 若 `state.json` 中 `phase` 为 `review`：提示我新开干净会话运行 `prompts/04-adversarial-review.md`，不要在当前会话混审；
   - 若 `phase` 为 `execute` 或 `fix`：仅认领 `state.json` 中 `currentSlice` 对应的那 **1 个未完成切片**，严禁跨片修改。

3. **编码与确定性门禁**：
   - 严格遵守该切片在 `tasks.md` 中的文件边界与 `AGENTS.md` 红线；完成后接通上下游，不留孤立代码；
   - 真实运行 `state.json` 中 `gateCommand`（及该切片要求的所有额外验证）。
   - **熔断规则**：若门禁失败且自行最小修复后第 2 次仍失败，或遇到需要新增依赖 / 修改产品范围 / 破坏性数据库操作时：
     1) 回退本轮未提交的业务代码改动（保持工作区干净）；
     2) 在 `progress.md` 末尾追加失败交接记录；
     3) 参考 `docs/changes/_template/BLOCKED.md` 生成 `docs/changes/[填入epic-slug]/BLOCKED.md` 并更新 `state.json` 的 `blockedReason` 后**立即停机**。

4. **通过门禁后的交接仪式（缺一不可）**：
   - 勾选 `tasks.md` 对应切片；
   - 更新 `state.json`（标为 `done`、推进 `currentSlice` 到下一未完成切片、若当前 Milestone 切片全完则将 `phase` 设为 `review` 并把 `retries` 清零）；
   - 在 `progress.md` 末尾追加一条标准 5 行交接记录；
   - 输出改动清单、真实测试结果与可直接执行的 `git commit` 命令（若运行在无人值守模式下且非禁止提交，按约定提交当前切片并停下等待下一棒）。
```

---

## Prompt B：审查报告转入修复回路（`review-0N.md` → `Fix Slice`）

> 当 Step 4 产出 `review-01.md`（或 `review-02.md`）且结论为“不允许合并”时，用本 Prompt 把审查发现结构化写入 `tasks.md` 与 `state.json`，再切回 Prompt A 逐片清零。

```text
请只读阅读：
- `AGENTS.md`
- `docs/changes/[填入epic-slug]/state.json`
- `docs/changes/[填入epic-slug]/tasks.md`
- `docs/changes/[填入epic-slug]/review-[填入轮次如01].md`

请帮我将本轮审查报告拆解为结构化的修复计划，不要直接修改业务源码：
1. **检查复审上限**：若 `state.json` 中的 `reviewRound >= maxReviewRounds` 仍存在 P0，请直接生成 `docs/changes/[填入epic-slug]/BLOCKED.md` 触发人工介入，不要无限循环；
2. **分拣人工决策项**：把审查报告中涉及产品取舍、兼容策略或发布渠道变更的 P0 单独列出；若有未拍板项，先写入 `BLOCKED.md` 等我拍板；
3. **拆解纯技术 `Fix Slice`**：把可确定的 P0 与高危 P1 按模块依赖拆成互不打架的 `Fix Slice 1..N`（每片必须包含“先写复现测试再最小修复”要求），追加写入 `tasks.md` 末尾；
4. **同步更新 `state.json` 与 `progress.md`**：将 `phase` 设为 `fix`、`reviewRound` 加 1、`currentSlice` 指向 `Fix Slice 1`，把新的 Fix Slice 列表写入 `state.json` 的 `slices`，并在 `progress.md` 记录本次拆解摘要。

完成后暂停，等我确认修复切片清单（或拍板阻塞项）后再用 Prompt A 开修。
```
