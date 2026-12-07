# LoadPlanner 3D (`cargo-load-planner`) 个人标准工作流模板套件

> 专为「**产品/创作者视角 + 一定技术基础 + 公司业务独立产品/SaaS**」打造，已按 **BB-Tong/cargo-load-planner**（Vite 8 + React 19 + TypeScript 7 + Three.js / R3F v9 + Zustand 5 + Vitest 5，预留未来后端/多租户 SaaS 演进红线）完成成品化定制。
> 兼容工具：**Claude Code / Antigravity / Codex**。

---

## 一、核心理念

1. **80/20 精力分配**：AI 写代码极快，个人开发者的核心价值在于**规划清晰（Plan）与严格把关（Review）**。
2. **Spec 与变更分离**：`docs/specs/` 永远只存系统“当前真相”；新需求放进 `docs/changes/<feature-slug>/`，上线后同步并归档，防止文档过期与上下文污染。
3. **复利沉淀（Compound）**：每次踩过的坑（如绕过 `src/scene/coords.ts` 导致轴向错乱、纯计算层引入浏览器 API 弄挂 Vitest/Worker、Three.js 显存未释放）沉淀进 `docs/learnings/`，让下一次 AI 规划直接绕开。
4. **先稳后快**：涉及 `physics/`、`rules/`、`packing/` 或 3D 交互的改动，先花 15 分钟写清 `proposal.md` 与 `tasks.md`，避免陷入“越改越崩”的调试黑洞。

---

## 二、3 分钟接入 `cargo-load-planner` 指南

1. **复制文件（注意不要覆盖原仓库的 `README.md`）**：
   - 将本套件中的 `AGENTS.md`、`CLAUDE.md`、`docs/`、`prompts/`、`checklists/` 复制到 `cargo-load-planner/` 根目录；
   - 可将本 `README.md` 重命名为 `docs/WORKFLOW.md` 放进原仓库备查。
2. **注意原仓库已有 `docs/screenshot.png`**：
   - 复制 `docs/` 时是**合并目录**，保留原 `docs/screenshot.png`，不要误删。
3. **建立 1~2 份初始活文档（推荐）**：
   - 新开会话让 AI 只读扫描 `src/domain/`、`src/physics/`、`src/scene/`，按 `docs/specs/_template-module-spec.md` 生成首批现状文档（如 `docs/specs/physics-and-rules.md`、`docs/specs/3d-scene.md`）。

---

## 三、三工具协同与本地门禁命令

| 工具 | 读取的规则文件 | 最擅长的环节 | 使用小贴士 |
| :--- | :--- | :--- | :--- |
| **Claude Code** | 自动读 `CLAUDE.md`（通过 `@AGENTS.md` 继承） | Step 2 规划、Step 3 多文件切片开发、终端跑测 | 规划用 Plan Mode；切切片或进入 Step 4 前敲 `/clear` |
| **Antigravity** | 读取 `AGENTS.md` | Step 1 需求访谈、Step 2 架构设计、Step 4 独立安全审查 | 善用独立新会话做 Step 4 交叉审查 |
| **Codex** | 原生读取 `AGENTS.md` | Step 3 明确切片实现、单元测试补全（Vitest） | 把 `tasks.md` 单个切片与精确路径直接喂给它 |

- **本仓库强制门禁命令**：`npm run typecheck && npm test && npm run build`（无 `lint` 脚本，与 `.github/workflows/deploy.yml` 一致）。

---

## 四、单次需求 5 步标准节奏速查表

| 步骤 | 目标 | 使用 Prompt | 建议会话策略 | 关键产出与卡点 |
| :--- | :--- | :--- | :--- | :--- |
| **Step 1：需求访谈** | 把模糊产品想法逼出边界、数据影响与非目标 | [01-interview-proposal.md](prompts/01-interview-proposal.md) | 新会话 | 产出 `docs/changes/<slug>/proposal.md` |
| **Step 2：只读设计与切片** | 先读现状与历史踩坑，再拆原子任务 | [02-plan-and-slice.md](prompts/02-plan-and-slice.md) | 新会话 | 产出 `design.md` + `tasks.md`，**必须人工拍板** |
| **Step 3：切片执行与测试** | 每次只做一个切片，跑通门禁就 Commit | [03-execute-slice.md](prompts/03-execute-slice.md) | 跨大模块建议换干净上下文 | 修改代码 + `typecheck/test/build` + **`git commit`** |
| **Step 4：对抗性二审** | 专查坐标系、纯计算隔离、显存释放与回归测试 | [04-adversarial-review.md](prompts/04-adversarial-review.md) | **必须新开干净会话** | 输出 P0/P1/P2 清单，修完 P0 才能上线 |
| **Step 5：复利沉淀与归档** | 同步活文档，把教训存进知识库 | [05-compound-and-archive.md](prompts/05-compound-and-archive.md) | 短会话 | 更新 `docs/specs/`、归档 `changes/`、写入 `docs/learnings/` |

> **上线前最终防线**：准备合并 `main` 发布前，对照 [checklists/saas-release-checklist.md](checklists/saas-release-checklist.md) 逐项打钩。

---

## 五、目录文件总览

```text
.
├── README.md                              # 本使用指南（接入原仓库时建议存为 docs/WORKFLOW.md）
├── AGENTS.md                              # 跨工具唯一项目宪章（LoadPlanner 3D 定制版）
├── CLAUDE.md                              # Claude Code 极简入口（@AGENTS.md）
├── docs/
│   ├── specs/_template-module-spec.md     # 业务模块活文档模板
│   ├── changes/
│   │   ├── _template/                     # 单次需求模板（proposal / design / tasks）
│   │   └── archive/                       # 已上线需求归档目录
│   └── learnings/
│       ├── README.md                      # 复利知识库管理规则
│       └── _template-learning.md          # 踩坑/经验记录模板与示范样例
├── prompts/
│   ├── 01-interview-proposal.md           # Step 1 Prompt
│   ├── 02-plan-and-slice.md               # Step 2 Prompt
│   ├── 03-execute-slice.md                # Step 3 Prompt
│   ├── 04-adversarial-review.md           # Step 4 Prompt
│   └── 05-compound-and-archive.md         # Step 5 Prompt
└── checklists/
    └── saas-release-checklist.md          # 发布前自检清单
```
