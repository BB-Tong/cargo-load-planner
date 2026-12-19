# LoadPlanner 3D & SmartPack KD (`cargo-load-planner`) 发布前自检清单

> 适用范围：**SmartPack KD 独立闭环全栈版（私有化 Docker Compose：`deploy/` 下的 Web Nginx TLS + Fastify API + PostgreSQL 16）**。每次向测试或生产环境发布前须逐项核验，任何阻断项未通过，**严禁发版**。
>
> 已拍板核销边界（决策 **A2** / **B1**）：
> - **A2（不兼容旧版纯前端方案）**：统一以全栈后端 + PostgreSQL 作为唯一业务与方案数据源；旧版纯前端 Plan JSON 导入/导出、`localStorage` 历史方案读取及 `#plan=` URL 分享链接兼容路径均已关闭，不再作为发布兼容验收项。
> - **B1（仅支持全栈私有化部署）**：已关闭 GitHub Pages 纯静态发布路径；生产仅通过 `deploy/`（`Dockerfile.web` + `Dockerfile.api` + `docker-compose.yml` + `nginx.conf` + `deploy.sh`）以全栈容器化方式交付。

---

## 1. 构建、类型与测试门禁（阻断级）
- [ ] 已完整跑通全部四道本地门禁：`npm run typecheck`（覆盖前端 `tsconfig.json` 与后端 `tsconfig.server.json`）、`npm run build:server`、`npm run build`、`npm test`，无放宽或跳过任何原有断言。
- [ ] 实库 PostgreSQL 16 集成测试（`server/db/rls.integration.test.ts`、`server/routes/orders.concurrency.integration.test.ts`、`server/routes/plans.occupancy.integration.test.ts`、`server/routes/plans.solve.integration.test.ts`、`server/routes/auth.concurrency.integration.test.ts`）已在非特权 `NOBYPASSRLS` 应用账号下全数通过。
- [ ] `git status` 检查无残留临时文件、无未跟踪调试脚本或实库临时容器；依赖变更已同步更新 `package-lock.json` 且可 `npm ci` 复现构建。

## 2. 物理同源、全栈 API 与业务 CSV 往返（阻断级）
- [ ] `src/domain/`、`src/physics/`、`src/rules/`、`src/packing/`、`src/sim/` 与 `src/smartpack/engine.ts` 保持纯 TypeScript（零 DOM / React / Three.js 依赖，Node Worker 与浏览器端 100% 同源），内部存储与计算统一公制（`m / kg / L / km`）。
- [ ] `src/scene/` 中所有货舱坐标系（Z-up）与 Three.js 场景坐标系（Y-up）转换均收口于 `src/scene/coords.ts`，浏览器端拖拽约束核验与服务端保存/算柜复验（含逐柜 `OceanDestRule`、连续 1m 线负荷、最大载重、重心偏心、IMGD/混装）结果一致。
- [ ] **业务 CSV 往返实测**：KD 订单 CSV 批量导入（含缺列/超行/超体积错误提示）与装柜作业步骤表 `GET /api/v1/plans/:id/containers/:containerId/steps.csv`（含 `?lang=zh|en`、RFC-4180 引号/逗号/换行转义与 `= + - @ \t \r` 公式注入中和）往返解析通过。
- [ ] **五组端到端场景验收通过**（对应 `proposal.md` §6）：
  1. 空库一键拉起初始化、首次登录强制改密、订单空态引导与管理员加载演示数据；
  2. 多角色全链路持久化（建单/导单 → 3 策略算柜 → 3D 微调保存 `v2` 与回滚 `v1` → 选定锁定 → 步骤表 CSV 导出 → 实绩复盘），容器重启后 100% 留存；
  3. 认证刷新原子轮换、改密后旧会话立即失效、`RBAC` + 品牌隔离 + PostgreSQL RLS 跨租户拦截；
  4. 多窗口 `409` 乐观锁保护与 `BIZ_ADMIN` 系统阈值配置即时生效；
  5. 非法 CSV、并发重复算柜/选定/部分作废、断网或会话过期下 3D 未保存草稿保留不白屏。
- [ ] **（待产品决定，暂不适用）切换公制 / 英制（Metric / Imperial）**：当前统一入口 `src/main.tsx` 仅挂载 `SmartPackApp`，界面中不存在单位制切换入口（`src/smartpack/` 无 `unitSystem` / `imperial` 引用；旧版 `App.tsx` / `SettingsDialog` / `TopBar` 的 `unitSystem` 切换器未挂载），因此本项无法实测、**不按通过计**。是否保留该能力需**产品决定**，工程侧不自行判定：① 若确认随 A2/B1 统一入口正式移除该能力，则将本条标记为「不适用/已移除」并删除验收要求；② 若确认仍需支持，则需在 SmartPack 界面补回切换器并明确表单输入、KPI 卡片与报表的换算验收口径后再纳入验收。决策记录后请同步更新本条与 `docs/changes/20261207-smartpack-saas-backend/merge-acceptance.md` §7。

## 3. 中英双语与 3D 视口稳定性
- [ ] 中英文切换（`src/i18n/zh.ts` ↔ `src/i18n/en.ts`）完整检查，无未翻译硬编码业务文案，`src/i18n/i18n.test.ts` 通过；英文会话下 `ORDER_ALREADY_SELECTED` 与 `HARD_CONSTRAINT_FAILED` 错误提示仍保留订单/方案号、柜号与限值数值明细。
- [ ] 连续切换柜型、打开/关闭 3D 预览或工作台操作 10 次以上，控制台无 `WebGL context lost` 警告，确认几何体/材质/纹理均复用缓存并在卸载时显式 `.dispose()`。
- [ ] 超大 CSV、超限算柜批次与 Worker 超时均有明确双语提示并正确回收任务状态，不出现前端白屏或后端孤立 `RUNNING` 任务锁死。

## 4. 私有化部署、认证鉴权与数据库安全（阻断级）
- [ ] **非默认凭据与 TLS 就绪**：`deploy/.env` 中 `POSTGRES_ADMIN_PASSWORD`、`POSTGRES_APP_PASSWORD`、`JWT_SECRET`、`DEFAULT_ADMIN_PASSWORD` 均已替换为强随机非默认口令；`deploy/nginx.conf` 已挂载有效 TLS 证书且启用 `COOKIE_SECURE=true` 与同源安全头。
- [ ] **双层租户与权限隔离**：数据库应用账号（`POSTGRES_APP_USER` / `smartpack_app`）确认为 `rolsuper = false` 且 `rolbypassrls = false`；所有业务表均启用 RLS，服务端不信任前端透传的 `organization_id`、角色或品牌参数，关键写操作写入 `audit_logs`。
- [ ] **脱敏与产物安全**：检查代码、`git diff`、`dist/` 与 `dist-server/`，确认无真实客户未脱敏数据、私钥或内网地址；`release/` 保持在 `.gitignore` 中未被跟踪。
- [ ] **容器健康与冷启动验证**：已在干净/匿名环境变量下验证 `docker compose build && docker compose up -d`（`deploy/deploy.sh`），`postgres`、`api`（`/api/v1/health`）与 `web` 服务健康检查全部就绪。

## 5. 数据库迁移与回滚预案（阻断级）
- [ ] 全部前向迁移脚本（`server/db/migrations/*.sql`）已人工审阅并具备幂等可重入性；发布前已对生产 PostgreSQL 执行完整 `pg_dump` 逻辑备份并核验备份文件可读可恢复。
- [ ] `server/db/migrate.ts` 保持 **生产环境破坏性 `--down` 硬拦截**（`NODE_ENV=production` 直接拒绝删表）；非生产 `--down` 仅限已声明的临时库且在同一事务内持 `ACCESS EXCLUSIVE` 锁校验全部受影响表为空。
- [ ] **线上回滚手册（禁止在生产执行 `migrate --down`）**：发现严重故障时，按「停流/切维护页 → 回退上一稳定版本 Docker 镜像 Tag / Git 提交 → 若涉及架构变更则使用发版前 `pg_dump` 备份恢复 → 重建并验证 `/api/v1/health`」流程回退。
- [ ] 复审与复利归档完成：已形成本轮复审报告（如 `review-03.md`）并同步更新相关 `docs/specs/` 与 `docs/learnings/`。
