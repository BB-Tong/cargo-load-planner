# 长任务里程碑路线图（Roadmap）：`[TODO: Epic 名称]`

- **Epic Slug**：`[TODO: YYYYMMDD-epic-slug]`
- **对应分支**：`[TODO: feat/xxx，严禁直接在 main 运行长任务]`
- **关联文档**：`./proposal.md` · `./design.md` · `./tasks.md` · `./state.json` · `./progress.md`
- **适用准则**：超过 **5 个切片**、需要**跨多次会话/跨天**或多轮「编码 → 独立审查 → 修复」闭环时启用。

---

## 1. 顶层目标与验收终态

- **业务终态**：`[一句话描述全部 Milestone 完成后交付的真实业务能力]`
- **总门禁命令**：`[如 npm run typecheck && npm test && npm run build]`（若含服务端，同步加上 `npm run build:server`）

---

## 2. 里程碑拆分（每个 Milestone 必须可独立验收）

| 里程碑 | 目标范围 | 包含切片 | Exit Gate（过闸硬条件） | Human Gate（人工拍板点） |
| :--- | :--- | :--- | :--- | :--- |
| **M1：`[底座/核心域]`** | `[如：Schema、纯计算核心与基础 API]` | `Slice 1 ~ Slice 3` | 全部单测与类型检查通过 + 独立审查 P0=0 | `[需人工确认：迁移 SQL 与新依赖清单]` |
| **M2：`[业务流集成]`** | `[如：前端 Store、页面与 3D 联动]` | `Slice 4 ~ Slice 6` | 前后端构建/测试全绿 + 独立审查 P0=0 | `[需人工确认：核心 UI 与交互体验]` |
| **M3：`[收尾与上线加固]`** | `[如：边界测试、双语与部署验证]` | `Slice 7 ~ Slice 8` | 全量门禁 + Release Checklist 核对通过 | `[需人工确认：是否合入发布]` |

---

## 3. 人工闸门与自动边界（Halt Conditions）

- **允许 AI 自动推进**：按已批准的 `tasks.md` 执行单个切片、运行门禁命令、修补纯技术编译/单测报错、提交切片 Commit、执行 Step 4 对抗性审查并拆解纯技术 `Fix Slice`。
- **必须立刻写入 `BLOCKED.md` 并停机等人**：
  1. 涉及产品范围、历史兼容取舍或发布渠道变更（如是否放弃旧格式、是否调整 CI 发布目标）；
  2. 需要 `npm install` 新依赖或涉及破坏性数据库操作；
  3. 同一切片连续修改 **2 次** 仍未通过门禁；
  4. Review → Fix 回路已跑完 **2 轮** 仍存在未清零的 `P0`。

---

## 4. 总止损与回滚边界

- 每个切片通过门禁后**必须**独立 `git commit`，确保随时可精准回退到上一个全绿节点；
- 若某一棒中途异常中断，下一棒冷启动前先用 `git status` 与 `state.json` 对齐，发现未提交脏改动且无法快速收敛时，优先 `git reset --hard HEAD` 回退再从 `progress.md` 上一条交接记录恢复。
