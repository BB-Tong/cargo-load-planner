# AGENTS.md — LoadPlanner 3D & SmartPack KD (`cargo-load-planner`) 工程宪章

> 本文件是 **Claude Code / Antigravity / Codex** 的唯一核心规则源。保持精炼（≤150 行），只放高频、不可违反的约束。

## 1. 项目概览与技术栈

- **项目名称**：LoadPlanner 3D / SmartPack KD (`cargo-load-planner`)
- **业务定位**：面向公司物流/配载与 KD 装箱业务的浏览器端 3D 货物装箱与轴荷规划工具（支持 SmartPack KD 业务流程、多车型轴荷静力学、装卸规则校验、启发式装箱优化、油耗估算及中英双语）。
- **运行环境**：Node 20+（推荐 Node 24，与 GitHub Actions CI 一致），包管理器使用 `npm`（维护 `package-lock.json`）。
- **核心栈**：Vite 8 + React 19 + TypeScript 7（`strict: true`）+ Tailwind CSS v4 + 自研 `src/i18n/` 中英双语
- **3D 与状态**：Three.js 0.186 + `@react-three/fiber` v9 + `@react-three/drei` v10 + Zustand 5 + Immer 11
- **数据处理与部署**：PapaParse（CSV）、`lz-string`（URL 分享）、ES Web Worker（`src/packing/`）、Vitest 5（`node` 环境，共 16 套单测）、Docker + Nginx 私有化部署（`deploy/`）及 GitHub Pages 静态部署（`vite.config.ts` 中 `base: './'`）。

## 2. 常用命令（AI 修改代码后必跑）

- 安装依赖：`npm ci`（新增依赖用 `npm install`，须先人工确认）
- 本地开发：`npm run dev`（默认 `http://localhost:5173`）
- 类型检查：`npm run typecheck`（执行 `tsc --noEmit`，含 `noUnusedLocals` / `noUnusedParameters`）
- 单元测试：`npm test`（执行 `vitest run`，覆盖 `src/**/*.test.ts` 共 16 套测试含 `i18n.test.ts`）
- 生产构建：`npm run build`（先 `tsc --noEmit` 再 `vite build` 输出 `dist/`）
- 本地预览：`npm run preview`

> 注：仓库当前未配置 ESLint，不要假设存在 `npm run lint`；以 `npm run typecheck` + `npm test` + `npm run build` 作为强制门禁。

## 3. 代码与文档目录分工

- `src/domain/`、`src/physics/`、`src/rules/`、`src/packing/`、`src/sim/`：领域类型与单位、轴荷静力学、装卸规则、启发式装箱（含 Worker）、模拟序列。
- `src/smartpack/`：SmartPack KD 业务应用（`SmartPackApp.tsx`、`engine.ts`、`plannerBridge.ts`、`store.ts`、`types.ts`、`seedData.ts`、`pages/`、`components/`）。
- `src/i18n/`：中英双语词典与检验（`zh.ts`、`en.ts`、`domain.ts`、`i18n.test.ts`）。
- `src/state/`、`src/scene/`、`src/ui/`、`src/io/`、`src/data/`：Zustand Store、R3F 3D 视口与坐标转换、界面组件、JSON/CSV/URL 持久化与模板。
- `deploy/` & `docs/smartpack/`：Docker + Nginx 私有化部署套件（`Dockerfile`、`docker-compose.yml`、`nginx.conf`、`deploy.sh`）及 SmartPack 既有设计文档。
- 工作流目录：`docs/specs/`（模块活文档）、`docs/changes/<slug>/`（单次变更；长任务含 `roadmap.md`/`state.json`/`progress.md`/`BLOCKED.md`）、`docs/learnings/`（复利经验库）、`checklists/saas-release-checklist.md`。

## 4. 核心领域、3D 与业务红线（不可违反）

1. **双坐标系与唯一转换边界（极高危）**：
   - 领域/物理/规则/装箱层一律使用 **货舱坐标系（Z-up）**：`x` = 前壁向后门、`y` = 左壁向右、`z` = 距地板高度。
   - Three.js 场景层使用 **Y-up**：`X = cargo.x`，`Y = cargo.z`，`Z = -cargo.y`；地板位于 `Y = 0`，地面位于 `Y = -vehicle.deckHeight`。
   - **铁律**：所有坐标与盒体转换**必须**调用 `src/scene/coords.ts`，严禁在组件中手写轴翻转。
2. **内部公制单位统一**：计算与存储统一使用 `m` / `kg` / `L` / `km` / `L/100 km` / `kg/L`，英制换算与格式化收口在 `src/domain/units.ts`。
3. **纯计算层与浏览器解耦**：`src/domain/`、`src/physics/`、`src/rules/`、`src/packing/`、`src/sim/` 与 `src/smartpack/engine.ts` 必须保持纯 TypeScript，无 DOM / `window` / React / Three.js 渲染副作用，确保可在 Vitest (`node`) 与 Web Worker 中运行。
4. **Three.js 渲染与显存安全**：禁止在 `useFrame` / `requestAnimationFrame` 内高频触发 React `setState` 或 Zustand 写入；动态创建的 `BufferGeometry`、`Material`、`Texture` 须复用缓存（`src/scene/goods/cache.ts`）并在卸载时显式 `.dispose()`。
5. **中英双语同步**：新增或修改 UI/领域文案必须同步更新 `src/i18n/zh.ts` 与 `src/i18n/en.ts`，并通过 `src/i18n/i18n.test.ts` 键一致性校验；禁止在组件中散落硬编码业务文案。
6. **物理、SmartPack 与序列化回归保护**：修改 `physics/`、`rules/`、`packing/`、`io/` 或 `smartpack/engine.ts` & `plannerBridge.ts` 时，必须同步补充/更新 `*.test.ts`，不得削弱已有断言。
7. **脱敏、部署与依赖安全**：`release/` 已被 `.gitignore` 忽略，严禁取消忽略或将含真实客户数据的未脱敏包、私密配置提交进仓库；改动 `deploy/` 与静态资源路径须同时兼顾 Docker Nginx 与 `vite.config.ts` 的 `base: './'`。未经确认不引入新第三方依赖。

## 5. 未来升级为多租户公司 SaaS 时的预留红线（引入后端/登录时启用）

- 当本仓库接入认证、数据库或后端服务时：
  1. 所有读写接口必须在服务端独立校验登录态、RBAC 角色与 `organization_id` 租户隔离（含 DB RLS），不信任前端透传参数；
  2. 数据库变更禁止破坏性删表/删列，迁移 SQL 须人工审阅并留回滚方案；
  3. 严格隔离 `dev / staging / prod` 环境变量，私密密钥绝不暴露到前端 Bundle。

## 6. AI 执行纪律

1. **先读后写**：修改复杂功能前，先只读查阅相关 `docs/specs/`、`docs/smartpack/`、`docs/learnings/` 与源码，输出 `design.md` 与 `tasks.md`，等人工确认后再改代码。
2. **微切片推进**：每次只做 1 个切片，改完即接通主流程（不留孤立代码），必须跑通 `npm run typecheck && npm test && npm run build`，通过后再提示 `git commit`。
3. **两败即回滚**：同一问题连续改 2 次仍未解决或越改越乱时，立即停止，建议回退到上个干净提交重新审视设计。
4. **严禁越权**：未在提案/设计中约定的核心数据结构改动、依赖新增或跨模块重构，必须先向用户确认。
5. **长任务交接与熔断**：若变更目录存在 `state.json` / `progress.md`，冷启动必先只读对齐状态后再开工；存在 `BLOCKED.md` 时严禁推进；每棒结束必更新交接记录并保持工作区可编译。
