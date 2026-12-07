# LoadPlanner 3D & SmartPack KD (`cargo-load-planner`) 发布前自检清单

> 每次向生产环境（公司 Docker/Nginx 私有化部署 `deploy/` 或 GitHub Pages）发布新功能或重要变更前，花 5 分钟过一遍本清单。任何红线项未通过，**严禁发版**。

---

## 1. 构建、类型与测试门禁（阻断级）
- [ ] 本地或 CI 已完整跑通 `npm run typecheck && npm test && npm run build`，16 套核心测试全部通过，无放宽或跳过任何原有断言。
- [ ] `git status` 检查无残留临时文件、无未跟踪调试脚本；新增依赖均已更新进 `package-lock.json` 且可 `npm ci`。
- [ ] 若改动静态资源或路由：兼容 `vite.config.ts` 的 `base: './'`，并在 `npm run preview` 及 `deploy/`（Docker + Nginx）下验证页面与资源加载正常。

## 2. 物理、SmartPack 与数据兼容（阻断级）
- [ ] `domain / physics / rules / packing / sim / smartpack/engine.ts` 保持纯 TS（Node 与 Web Worker 可运行）及 `m / kg / L / km` 内部公制单位。
- [ ] `src/scene/` 中所有 Z-up ↔ Y-up 坐标与尺寸转换均经 `src/scene/coords.ts`，3D 视图与规则校验一致。
- [ ] SmartPack KD（`src/smartpack/`）核心业务流（含 `plannerBridge` 桥接与种子数据）实测走通，无异常报错。
- [ ] 用旧版保存的 Plan JSON、CSV 导入模板与 URL 分享链接实测导入/导出往返一次，确认无报错、不丢字段。
- [ ] 切换公制 / 英制（Metric / Imperial）后，表单输入、KPI 卡片与报表显示数值同步正确。

## 3. 中英双语与交互体验
- [ ] 中英文切换（`src/i18n/zh.ts` ↔ `en.ts`）完整检查，无缺漏 key、无未翻译硬编码文案，`i18n.test.ts` 通过。
- [ ] 拖拽货物、键盘快捷键（`R` / `Delete` / `Ctrl+Z` / `Ctrl+Y` / `1-4` / `Space`）、装箱优化与装卸模拟全部正常。
- [ ] 连续打开/关闭货物 3D 预览弹窗或切换车型 10 次以上，控制台无 `WebGL context lost` 警告，无明显掉帧或内存持续增长。
- [ ] 超大 CSV、异常尺寸/重量输入、无法合法装入的货物均有清晰提示，不会导致页面白屏或 Worker 死锁。

## 4. 脱敏、密钥与私有化部署安全（阻断级）
- [ ] 检查代码、`git diff` 与构建产物 `dist/`，确认无 API Key、内网地址或未脱敏的客户真实数据；确认 `release/` 仍被 `.gitignore` 忽略且未误入 Git 历史。
- [ ] 若改动 `deploy/`（`Dockerfile` / `docker-compose.yml` / `nginx.conf` / `deploy.sh`），已验证容器打包构建与静态缓存/路由转发正常。

## 5. （预留：未来接入后端 / 多租户 SaaS 时必查）
- [ ] 若本次涉及认证与后端 API：所有读写接口均在服务端独立校验登录态、RBAC 与 `organization_id` 隔离（含 DB RLS），并已实测跨租户 `403`。
- [ ] 若本次涉及数据库迁移：SQL 已人工审阅、无破坏性删表/删列且留有回滚方案与备份；`dev / staging / prod` 环境变量严格隔离。

## 6. 回滚与复利收尾
- [ ] 明确若发布后发现严重问题，如何通过 Git revert / 重新构建 Docker 镜像或 GitHub Pages 上一稳定提交快速回退。
- [ ] 已触发或计划执行 Step 5（`prompts/05-compound-and-archive.md`），同步 `docs/specs/` 与 `docs/learnings/`。
