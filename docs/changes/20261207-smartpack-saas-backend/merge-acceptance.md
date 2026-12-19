# F-6 合并验收记录（最后一关）：发布清单与五组端到端场景

- **执行日期**：2026-12-19（Asia/Shanghai，10:00–11:10）
- **执行主机**：owner MacBook（Orca 配对服务器 `10.10.20.121`，macOS / Colima，Docker 29.10.1 / Compose v5.8.0）
- **仓库 / 分支 / HEAD**：`cargo-load-planner` / `feat/smartpack-kd` / `b15aae44f736ac4e376c9ba6c235b2a46dec85ab`（`docs(20261207-smartpack-saas-backend): refresh P0-2 compose/TLS acceptance after deploy fix`）
- **任务**：F-6 合并验收（发布清单 + 提案五组端到端场景，真实浏览器）
- **范围**：只做验收取证与文档收口；**未修改任何业务代码、依赖、`deploy/` 或 CI**；仓库内仅新增本记录、更新 `tasks.md` 与 `state.json`。
- **总体结论**：
  - 发布清单 5 个章节共 19 条：**通过 13 条、失败 5 条（其中 2 条为部分失败）、未覆盖 1 条**（详见 §2）。
  - 五组场景：**场景 1、3、4、5 通过；场景 2 部分失败**（核心失败点：原生 3D 拖拽精调结果被回写覆盖，`v2` 与 `v1` 字节一致，见 D-1）。
  - **合并放行建议：不可合并（暂缓合并）** —— 发布清单阻断级 §2 的"五组场景验收通过"与"浏览器端拖拽与服务端结果一致"均因 D-1 未通过；另有多项非阻断缺口与一项流程归档缺口。修复并复验后可通过（见 §7）。

> **脱敏声明**：本文不含任何真实密码、令牌、Cookie 值或私钥。所有账号、密码、数据库角色、组织、订单号、虚拟柜号均为现场生成的合成值，文中只记录长度、属性、布尔与计数；验收结束后临时 `deploy/.env`、`deploy/certs/`、临时口令文件、备份转储与浏览器可执行文件均已删除。截图仅包含合成业务数据与合成用户名。

---

## 1. 环境与执行方式

### 1.1 隔离生产栈（沿用 P0-2 做法）

| 项 | 取值 / 实测 |
| --- | --- |
| Compose 项目 | `smartpack-f6-acceptance`（网络 `smartpack-f6-acceptance_smartpack-net`） |
| 数据卷 | 全新命名卷 `smartpack-f6-acceptance_pg_data`（首次 `deploy.sh` 创建；验收结束 `down -v` 删除） |
| 数据库 / 组织 | `POSTGRES_DB=smartpack_f6`；`DEFAULT_ORG_CODE=GAC_F6`（"F-6 Acceptance Org"） |
| 非默认 DB 角色 | `POSTGRES_ADMIN_USER=sp_admin_f6`、`POSTGRES_APP_USER=sp_app_f6` |
| 临时凭据 | 现场 `openssl rand` 生成：`JWT_SECRET` 64 hex；DB 管理员/应用口令 48 字符（含 URI 保留字符，单引号写入）；初始管理员口令 42 字符；`deploy/.env` 权限 `600`；`git check-ignore -v deploy/.env` → `.gitignore:9:.env` |
| 入口 / TLS | `PUBLIC_HOST=localhost`、`WEB_HTTPS_PORT=8443`、`WEB_HTTP_PORT=8080`（仅绑定 127.0.0.1）、`TLS_CERT_DIR=./certs`；`deploy.sh` 自签证书 SAN `DNS:localhost, IP Address:127.0.0.1`；`COOKIE_SECURE=true`、`CORS_ORIGIN=https://localhost:8443` |
| 冷启动 | `COMPOSE_PROJECT_NAME=smartpack-f6-acceptance bash deploy/deploy.sh` → **exit 0**；`postgres`/`api`/`web` 均 `healthy`；NGINX 反代 + HTTPS 探针（`--cacert`，不跳过校验）通过 |
| 重启验证 | `docker compose down`（不带 `-v`）→ `docker compose up -d --wait` → 3 容器 `healthy`（容器 ID 重建，数据卷保留） |

补充实测（验收期间）：

- `curl --cacert deploy/certs/tls.crt https://localhost:8443/api/v1/health` → `https_health=200 ssl_verify=0`（HTTP/2）。
- `curl http://127.0.0.1:8080/api/v1/health` → `426` + `{"error":{"code":"HTTPS_REQUIRED","message":"Production API requires HTTPS"}}`。
- `https://localhost:8443/` 响应含 `strict-transport-security: max-age=31536000; includeSubDomains`。
- CORS：响应固定 `access-control-allow-origin: https://localhost:8443` + `access-control-allow-credentials: true`（对 `Origin: https://evil.example` 仍返回固定允许源，浏览器端按同源校验拒绝）。
- `deploy/.env` 不含占位符/默认口令（`placeholder-found=NO`）；前端 `dist/` 未包含任何服务端密钥变量名。

### 1.2 真实浏览器与 WebGL 环境（全部装在仓库之外）

| 项 | 取值 |
| --- | --- |
| 工作目录 | `/Users/tongbucke/.smartpack-f6-acceptance`（仓库外；收尾时已删除 Chromium、`node_modules`、临时口令与大文件） |
| 浏览器驱动 | `playwright@1.66.1`（临时目录 `npm install`；**未修改仓库 `package.json` / `package-lock.json`**） |
| 浏览器 | Chrome for Testing **161.0.8219.4**（Playwright chromium v1260），`channel: 'chromium'`，`headless: true` |
| WebGL | **WebGL 2.0 (OpenGL ES 3.0 Chromium)**，`ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device …))` —— 软件渲染 |
| 进程参数 | `--ignore-gpu-blocklist --enable-unsafe-swiftshader --use-angle=swiftshader` |
| 上下文 | `ignoreHTTPSErrors: true`（仅用于浏览器访问自签 `localhost:8443`；证书链另行以 `openssl verify`/`curl --cacert` 验证，见 §1.1）；`locale: zh-CN`，视口 1440×900，另测 1280×720；EN 通过应用内语言按钮切换 |
| 截图目录 | `/Users/tongbucke/.smartpack-f6-acceptance/shots/`（绝对路径见 §9） |
| 结果 JSON | `/Users/tongbucke/.smartpack-f6-acceptance/results/`（`s1.json`、`s2a*.json`、`s2b.json`、`s3.json`、`s3b.json`、`s4.json`、`s4b.json`、`s5a.json`、`s5a2.json`、`s5c.json`、`print-artifact.json` 等） |
| 产物 | `downloads/orders-import-template.csv`、`downloads/steps-zh.csv`、`downloads/construction-print-formal.pdf`（852,643 B） |

### 1.3 脚本/环境问题与产品缺陷的区分

以下均属**测试脚本/环境问题**，已修正后复跑，不计为产品失败：

1. DB 辅助脚本未带 `COMPOSE_PROJECT_NAME` → 找不到容器（修正后重跑场景 1，重置为全新空库）。
2. 托盘表单标签文本与脚本写死的猜测不一致（按实际标签修正）。
3. `练习模式` 测试中在点击打印按钮前切换 `emulateMedia('print')`，导致 `#root{display:none}` 隐藏按钮而定位失败（改为屏幕媒体点击、打印媒体验证）。
4. `context.cookies(url)` 按路径过滤未返回 `Path=/api` 的 Cookie（改用 `context.cookies()` 取全量；只在内存中比较，不输出值）。
5. 阈值页签为 `role="radio"` 而非 `button`（修正选择器）。
6. 柜型 `unitLengthLoadKgPerM` schema 下限为 500，首次尝试写 100 被 400 VALIDATION_ERROR 拒绝（改用 500 触发 HARD_CONSTRAINT_FAILED）。
7. 多份弹窗存在两个同名"关闭"按钮导致 strict mode 冲突（限定 footer 内按钮）。

**产品缺陷/缺口**统一记录于 §5（D-1 ~ D-9），不混入脚本问题。

### 1.4 验收数据摘要（合成）

- 账号：`admin`（BIZ_ADMIN，两品牌；初始强制改密）、`planner_f6`（LOAD_PLANNER，仅 `GAC_AION`）、`operator_f6`（OPERATOR，仅 `GAC_AION`）、`packeng_f6`（PACK_ENG，仅 `GAC_AION`）。
- 订单：演示种子 4 单（62 托，3 个候选方案）；手工单 `F6-MAN-001`（+托盘 `F6-MAN-U01`）；CSV 单 `F6-CSV-001`（12 托，含 RFC-4180 引号/逗号名与公式前缀名）；越权探测单 `F6-TRUMPCHI-001`（GAC_TRUMPCHI）；篡改参数单 `F6-TAMPER-002`；限额单 `F6-LIMIT-001`（12 托）。
- 方案：`SP-1964-01`（选定，v1→v2→v3 回滚→v4 选定）；`SP-21b3-01`（手工单，真实旋转编辑 v2→v3 回滚→v4→v5）；`SP-8b6f-02`（限额单，离线/过期/视口稳健性用）。

---

## 2. 发布清单逐项结论（`checklists/saas-release-checklist.md`）

> 判定口径：通过 / 失败 / 未覆盖（含"不适用"）。"部分失败"单列并计入失败。

### §1 构建、类型与测试门禁（阻断级）

| 条目 | 结论 | 证据 / 说明 |
| --- | --- | --- |
| 四道本地门禁（`typecheck`、`build:server`、`build`、`test`） | **通过** | `npm run typecheck` exit 0；`npm run build:server` exit 0；`npm run build` exit 0（`tsc --noEmit && vite build`，376ms）；`npm test` exit 0：**Test Files 49 passed / 6 skipped (55)，Tests 594 passed / 41 skipped (635)**。跳过的 6 文件/41 例均为未设 `TEST_DATABASE_*` 的实库套件（见下一条）。未放宽或跳过断言。 |
| 实库 PostgreSQL 16 集成测试（非特权 `NOBYPASSRLS` 应用角色） | **通过（引用 P0-1）** | `pg16-gate.md`（全新 PG16 空库 + 全新 `NOINHERIT/NOBYPASSRLS` 角色）：7/7 实库套件 44 passed / 0 skipped，完整 `npm test` 628 passed / 0 skipped；`42501`/`409`/`422` 持久化断言通过。本次未重跑实库套件（本地无 `TEST_DATABASE_*`），但本次所有浏览器/接口验收均在真实 PostgreSQL 16 容器上执行。 |
| `git status` 无残留临时文件；依赖 lock 同步 | **通过** | 收尾后 `git status --porcelain` 仅包含本次文档改动；`package.json` / `package-lock.json` 未改；浏览器工具全部安装在仓库外；`deploy/.env`、`deploy/certs/` 已删除。 |

### §2 物理同源、全栈 API 与业务 CSV 往返（阻断级）

| 条目 | 结论 | 证据 / 说明 |
| --- | --- | --- |
| 纯计算层保持纯 TS（零 DOM/React/Three） | **通过** | `grep -rnE "window\.|document\.|from 'react'|from 'three'|@react-three" src/domain src/physics src/rules src/packing src/sim src/smartpack/engine.ts` 仅命中注释（"COG window"/"window"词义），无浏览器/框架引用；`i18n.test.ts` 等 Node 套件通过；review-13 复核结论一致。 |
| 坐标转换收口 `src/scene/coords.ts`；浏览器拖拽约束与服务端保存/算柜复验一致 | **失败** | 坐标转换收口经 review-13 审计通过；服务端复验（保存/选定/导出）实测正常（硬约束 422 详情、CSV 导出、选定锁定等）。但**原生 3D 拖拽提交的位移未进入 SmartPack 草稿**（被选择回写用过期 `effectiveContainers` 覆盖，草稿仅被标脏），保存出的 `EDIT_3D v2` 与 `v1` 逐字节相同（MD5 一致）。浏览器拖拽结果与服务端落库结果不一致。详见 **D-1**。 |
| 业务 CSV 往返实测（导入错误、步骤表 zh/en、RFC-4180、公式注入中和） | **通过** | 模板下载 586 B / 21 列表头一致；导入 12 托成功（含 `KD 总成, 含支架 "A"` 与 `=SUM(1,2) 注入测试` 正确解析）；错误路径：空文件 400 `CSV_EMPTY`、缺列 400 `CSV_MISSING_COLUMNS`（列出缺失列）、行校验 400 `CSV_VALIDATION_ERROR`（`rowErrors` 中文逐行）、超体积 413 `CSV_FILE_TOO_LARGE`（>5 MB）、超行数 400 `CSV_ROWS_EXCEEDED`（阈值 10 时 12 行被拦）。步骤表：zh 200（2,547 B，20 行，数据行 19），EN 200（`SmartPack Container Loading Guide,…`，20 行）；公式中和 `"'=SUM(1,2) 注入测试"`；RFC-4180 `"KD 总成, 含支架 ""A"""`。`server/services/csvImport.test.ts` 等单测通过（覆盖 `\t`/`\r` 与 `+ - @` 公式前缀等边界）。截图：`s5-01`~`s5-04`、`s5-11`。 |
| 五组端到端场景验收通过 | **失败** | 场景 1、3、4、5 通过；**场景 2 未通过**——其中"3D 工作台拖拽精调保存生成 v2"因 D-1 失败（拖拽位移丢失、v2≡v1）。其余链路（建号/建单/CSV/算柜/历史版本/回滚/选定锁定/步骤表导出/打印/实绩/刷新/重登/重启留存）通过。详见 §3。 |
| 切换公制/英制（Metric/Imperial）后表单/KPI/报表换算正确 | **未覆盖（不适用）** | 统一入口 `src/main.tsx` 仅挂载 `SmartPackApp`；`App.tsx`/`SettingsDialog`/`TopBar` 的 `unitSystem` 切换器未挂载，SmartPack 界面中 `grep -rn "unitSystem\|imperial" src/smartpack` 无匹配。当前交付形态无此入口，无法实测；清单该条需随 A2/B1 统一入口更新或重新引入切换器。 |

### §3 中英双语与 3D 视口稳定性

| 条目 | 结论 | 证据 / 说明 |
| --- | --- | --- |
| 中英文完整检查、无硬编码业务文案、`i18n.test.ts` 通过；英文下 `ORDER_ALREADY_SELECTED` / `HARD_CONSTRAINT_FAILED` 保留编号与限值 | **部分失败** | `i18n.test.ts`、`workbenchCopy.test.ts`、`viewportReadOnly.test.ts` 等通过（i18n 键集/参数一致）；英文会话错误实测通过：`ORDER_ALREADY_SELECTED` → `Selected order(s) already locked by a selected plan (F6-CSV-001); void the existing plan first`（无中文，保留订单号）；`HARD_CONSTRAINT_FAILED` → `Container #1 (20GP) failed hard constraint checks: Floor Load (720 kg/m, limit ≤ 500 kg/m)`（保留柜号/序号与限值）。**但** EN 下仍有大量硬编码中文：Workbench 主区 30 行中文（`3D 视图`/`侧视图`/`俯视图`/`2D 平面图`/`叉车装柜仿真`/`旋转 90° (R)`/`移至月台 (Del)`/承重图例等）、Admin 页 17 行中文、CSV 导入弹窗与新建订单弹窗整段中文。截图：`s5-06`~`s5-08`、`s5-12`、`s5-13`。详见 **D-6**。 |
| 连续工作台操作 10+ 次无 `WebGL context lost`；几何/材质/纹理缓存与 `.dispose()` | **通过** | 真实 Chromium 连续执行 **32 次**工作台操作（候选方案切换×9、柜清单切换×3、2D↔3D 视图×6、柜型切换 40HQ→原柜型、历史版本/并排对比/规则轨迹/柜级总览弹窗×9 等），**失败操作 0**；`WebGL context lost` 消息 **0 条**；画布 `contextLost=false`，采样 164 个颜色桶 / 1,499 个非背景像素；`pageErrors=[]`。控制台仅有既有 `THREE.Clock` 弃用警告（18 次）与 SwiftShader `ReadPixels` 性能提示（4 次）。缓存/`.dispose()` 代码审计见 review-13。截图：`s5-19`、`s5-20`。 |
| 超大 CSV、超限算柜批次、Worker 超时明确双语提示并回收任务状态，无白屏/孤立 `RUNNING` | **部分失败 / 未覆盖** | 中文路径均清晰：超体积/超行/超托盘上限（`s4-05`、`s4-06`、`s5-04`）；并发算柜 `SOLVE_ALREADY_RUNNING` 中文；`solve_tasks` 全部 `COMPLETED`（无 `RUNNING` 残留）。**英文下 CSV 行上限错误回落为中文**（`s5-11`：`单次导入行数（12 行）超过系统上限（10 行）…`，客户端未映射 `CSV_ROWS_EXCEEDED`/`CSV_FILE_TOO_LARGE`/`PALLET_LIMIT_EXCEEDED`）。Worker 超时（30s）路径未在浏览器实测（单测/实库套件有覆盖）。 |

### §4 私有化部署、认证鉴权与数据库安全（阻断级）

| 条目 | 结论 | 证据 / 说明 |
| --- | --- | --- |
| 非默认凭据与 TLS 就绪（随机强口令、证书挂载、`COOKIE_SECURE=true`、同源安全头） | **通过** | 随机 `openssl` 凭据（长度 64/48/48/42，无占位符/默认值）；`deploy/.env` 权限 `600`；自签证书 SAN `DNS:localhost, IP:127.0.0.1`；`curl --cacert` → `200 ssl_verify=0`；明文 `http://127.0.0.1:8080/api/...` → `426 HTTPS_REQUIRED`；HSTS 头存在；刷新响应 Set-Cookie 实测 `sp_access_token`（`Max-Age=900; Path=/api; HttpOnly; Secure; SameSite=Lax`）与 `sp_refresh_token`（`Max-Age=604800; Path=/api; HttpOnly; Secure; SameSite=Lax`）；CORS 固定允许源 + `credentials: true`。 |
| 双层租户与权限隔离（应用角色 `rolsuper=false`/`rolbypassrls=false`；RLS；不信任前端参数；审计） | **通过** | `sp_app_f6`：`super=false, bypassrls=false, createdb=false, createrole=false, canlogin=true, inherit=false`；19 张表、17 张业务表 RLS **enabled=17 / forced=17**、策略 17 条；应用角色无租户设置/错误租户查询 `kd_orders` 均 0 行，真实租户 4 行（P0-1 另证跨租户写 42501 且伪造行 0）。接口实测：planner 查询/修改/加托/算柜 GAC_TRUMPCHI → 403 `FORBIDDEN_BRAND`；篡改 `organization_id`/角色（query/header/body）被忽略（`x-role: BIZ_ADMIN` 访问 admin 仍 403；伪造 body `organization_id` 创建订单落库仍属本租户、伪造组织行数 0；越权品牌未创建）；operator 全量写/管理/集成写接口 403 `FORBIDDEN`（矩阵见 §3 场景 3）；PACK_ENG 可写主数据规则（200，版本 1→2）但业务写/集成写/管理接口均 403；`audit_logs` 实测含 `LOGIN/CREATE_ORDER/IMPORT_ORDERS_CSV/CREATE_UNIT/SOLVE_PLANS/SAVE_PLAN_DRAFT/ROLLBACK_PLAN_VERSION/SELECT_PLAN/CREATE_ACTUAL_RECORD/CHANGE_PASSWORD/ADMIN_CREATE_USER/ADMIN_RESET_PASSWORD/ADMIN_SEED_DEMO/UPDATE_RULES/UPDATE_CONTAINER_SPEC` 等动作（阈值更新动作见 `server/routes/admin.ts:411` `ADMIN_UPDATE_THRESHOLDS`，本次未对其计数断言）。 |
| 脱敏与产物安全（无真实数据/私钥/内网地址；`release/` 未跟踪） | **通过** | `release/` 已忽略（`.gitignore:7:release/`）；`deploy/.env` 已忽略并删除；`deploy/certs/`（临时自签私钥）已删除；`dist/` 无服务端密钥变量；所有截图/日志仅合成数据；`f6-backup.sql` 在恢复核验后删除。 |
| 容器健康与冷启动（`deploy.sh`） | **通过** | `deploy.sh` exit 0；`postgres`/`api`/`web` 均 `healthy`；`down`（无 `-v`）后 `up -d --wait` 重建 3 容器并全部 `healthy`；API 日志无错误，迁移未重复应用（`schema_migrations.applied_at` 不变）。 |

### §5 数据库迁移与回滚预案（阻断级）

| 条目 | 结论 | 证据 / 说明 |
| --- | --- | --- |
| 前向迁移已审阅、幂等可重入；生产 `pg_dump` 备份可读可恢复 | **通过** | 迁移 `0001_init.sql` 首次应用后 `applied_at=2026-12-19 02:07:42.298543+00`，容器重启后未变（幂等）。`pg_dump`（`--no-owner --no-privileges`）728,844 B；恢复到临时库 `smartpack_f6_restore_check` exit 0，恢复后计数 `9 orders | 21 plans | 31 plan_versions | 87 units | 85 audit_logs` 与原库一致（当时点），随后临时库已 `DROP`。`server/db/migrate.test.ts`、`server/db/deploy-script.test.ts` 通过。 |
| `migrate.ts` 生产 `--down` 硬拦截；非生产回退有锁/空表校验 | **通过（测试）** | `server/db/migrate.test.ts` 通过（生产 `NODE_ENV=production` 拒绝、非生产临时库事务内 `ACCESS EXCLUSIVE` 空表校验）；本次未对生产库执行任何 `--down`。 |
| 线上回滚手册（停流→回退镜像/提交→必要时 `pg_dump` 恢复→健康检查） | **通过（流程+备份实测）** | 清单已定义该流程；本次实测 `pg_dump` 可完整恢复（见上），可支撑回退步骤。 |
| 复审与复利归档（复审报告 + 同步更新 `docs/specs/` 与 `docs/learnings/`） | **失败** | 复审报告齐备（`review-01.md`…`review-13.md`、`review-p1-batch.md` 等）；但 `docs/specs/` 仅有 `_template-module-spec.md`，`docs/learnings/` 仅有 `README.md`/`_template-learning.md`，**没有本次变更的模块 spec 或 learnings 条目**。另：`tasks.md` 的"实库门禁/容器冷启动与 TLS"在开工时仍为 `[ ]`（证据文档已存在），本次已在 `tasks.md` 勾选。 |

---

## 3. 五组端到端场景逐项结论（`proposal.md:123-128`）

### 场景 1（一键部署与空库初始化）—— **通过**

| 验收点 | 结论 | 证据（截图绝对路径 / 关键结果） |
| --- | --- | --- |
| `docker compose up -d` 拉起前端/T 后端/PG | **通过** | `deploy.sh` exit 0；3 容器 `healthy`；`/api/v1/health` 200 `{status:ok, db:connected}`；`deploy.log`。 |
| 空库自动初始化默认组织、初始管理员、默认主数据 | **通过** | DB：组织 `GAC_F6|F-6 Acceptance Org|ACTIVE`；管理员 `admin|BIZ_ADMIN|must_change=true`；种子计数 `4|7|4|1|1`（柜型/零件/航线规则/规则配置/阈值）；阈值默认 300/30/5/1000/20；迁移 `0001_init.sql`。接口：`/orders` 0 单 / `/plans` 0 / `master-data` 4/7/4。 |
| 管理员首次登录收到改密提示（强制） | **通过** | 强制改密弹窗与提示语可见；未改密前业务接口 `GET /orders` → 403 `PASSWORD_CHANGE_REQUIRED`；截图 `/Users/tongbucke/.smartpack-f6-acceptance/shots/s1-02-forced-password-change.png`。 |
| 订单空态引导卡片 + 一键加载演示数据 | **通过** | 空态标题"暂无 KD 业务订单"及 3 个按钮（手工新建/CSV 导入/一键加载演示数据）齐全；点击后 toast `演示数据加载成功：新增订单 4、托盘 62、方案 3`；接口订单 4（AION×2、TRUMPCHI×2）、托盘 62、方案 3（`SP--001-01/02/03`，CANDIDATE）；DB 计数 `4|65|62|3`。截图 `s1-03-empty-orders.png`、`s1-04-seeded-orders.png`。 |
| 视口/布局 | **通过** | 1440×900 与 1280×720 均 `horizontalOverflow=false`、无越界元素；`s1-05-seeded-1280x720.png`。 |
| 控制台 | 仅预期错误 | 未登录探测 401（`/auth/me`、`/auth/refresh`、手工 `GET /orders`）与改密前 403；`pageErrors=[]`。 |

截图：`/Users/tongbucke/.smartpack-f6-acceptance/shots/s1-01-login.png`、`s1-02-forced-password-change.png`、`s1-03-empty-orders.png`、`s1-04-seeded-orders.png`、`s1-05-seeded-1280x720.png`。

### 场景 2（全链路持久化与版本管理闭环）—— **失败（部分）**

| 验收点 | 结论 | 证据 / 结果 |
| --- | --- | --- |
| 管理员后台新建计划员账号并授权品牌 | **通过** | UI 新建 `planner_f6`（LOAD_PLANNER，仅 `GAC_AION`），toast `已创建账号 planner_f6`；API：`role=LOAD_PLANNER, allowedBrands=[GAC_AION], mustChangePassword=true`。截图 `s2-01-admin-created-planner.png`。 |
| 计划员登录（强制改密；仅授权范围） | **通过** | 改密后导航仅 4 项（无"系统与权限"）；品牌仅"广汽埃安"（无筛选下拉）；`/orders` 全部 `GAC_AION`、不含任何 `GAC_TRUMPCHI`；`/plans` 品牌仅 `GAC_AION`。截图 `s2-02-planner-orders-scope.png`。 |
| 手工新建订单 | **通过** | UI 新建 `F6-MAN-001`，toast `已新建订单 F6-MAN-001`；截图 `s2-03-manual-order.png`。 |
| 手工新增托盘 | **通过** | UI 新增 `F6-MAN-U01`，toast `已新增托盘 F6-MAN-U01`。 |
| CSV 导入订单与托盘 | **通过** | 模板下载 586 B（21 列一致）；12 托 `F6-CSV-001` 导入成功（toast `新增 1 笔订单，共 12 个托盘`）；引号/逗号名 `KD 总成, 含支架 "A"` 与公式前缀名 `=SUM(1,2) 注入测试` 原样保留；截图 `s2-04-csv-imported.png`。 |
| 发起服务端算柜生成 3 套候选方案 | **通过（默认策略有缺陷 D-2/D-3）** | 默认策略（MIXED + 尾柜降型）：生成 3 套候选（`SP-4c05-01/02/03`），但全部为 20GP 且 `FLOOR_LOAD` 硬失败（6,880.89 / 6,580.51 / 6,160 kg/m > 4,500），`isRecommended` 全为 false，工作台显示"无可行方案…禁止推荐、打印与导出"横幅（截图 `s2-06-workbench-v1.png`）。取消"尾柜允许降柜型"后重算：生成 3 套（`SP-1964-01` 40HQ 推荐且可行、`SP-1964-02` MIN_TEU 20GP 硬失败、`SP-1964-03` 40HQ 可行）；`SP-1964-01` 推荐。策略弹窗截图 `s2-05a-strategy-modal.png`、`s2-05b-strategy-no-tail-downgrade.png`。 |
| 3D 工作台**拖拽**精调保存生成 `v2` | **失败（D-1）** | 真实指针拖拽：悬停命中托盘 `F6-CSV-U12`（tooltip），拖动时出现 `Esc` 拖拽提示且车轴配重实时变化（有效拖动），松手后左侧出现"未保存"，但底部明细坐标未变；点击"保存修改"→ 200 `已保存并校验 3D 方案（当前版本 v2）`，版本 `v2 EDIT_3D`，**但 v1/v2 `containers_json` MD5 完全相同**（`8e478e52bcd8b7cf143310471f1b72dc`），布局未落库。截图 `s2-06-workbench-v1.png`、`s2-07a-draft-dirty.png`、`s2-07-saved-v2.png`；结果 `s2a-part4.json`。作为对照，在未选定订单 `F6-MAN-001` 的候选方案上使用 SmartPack 右侧"旋转90°"按钮：明细由 `1200×1000×950` 变为 `1000×1200×950`，保存 200 生成 `v2 EDIT_3D`（`containers_json` 哈希变化 `3b40b0a1…→20eea19b…`）——说明显式按钮的 3D 编辑可落库，**唯独原生拖拽路径丢失**。截图 `s2-15-manual-plan-v1.png`、`s2-16-manual-plan-draft-dirty.png`、`s2-17-manual-plan-saved-v2.png`。 |
| 历史版本查看与回滚至 `v1` | **通过** | 历史弹窗列出 `v2 3D 微调` 与 `v1 初次算柜`（截图 `s2-08-versions-modal.png`）；点击 v1"一键回滚"→ 200，生成 `v3 ROLLBACK`，toast `已回滚至版本 v1（当前最新 v3）`，回滚后容器内容与 v1 深度相等（`rolledContainersMatchV1=true`）；手工方案同样 `v1→v2→v3` 回滚且内容恢复 v1。截图 `s2-09-after-rollback.png`、`s2-18-manual-plan-rollback-v3.png`。 |
| 选定方案（确认锁定不可原地编辑） | **通过** | 选定 200，`planStatus=SELECTED`，`currentVersionNo=4`（`SELECT` 版本），toast `已中选并生成待作业虚拟柜`；锁定横幅"已进入锁定只读模式"；保存/选定/移出按钮数量均为 0，柜型下拉 `disabled=true`；直接 `PUT /plans/:id/draft` → **409 `PLAN_LOCKED`** `当前方案状态为 SELECTED，已锁定只读`；分配虚拟柜 `VCTN-964-01-01`。截图 `s2-10-selected-locked.png`。 |
| 导出步骤表 CSV | **通过** | UI"导出步骤卡"下载 `SmartPack_装柜步骤_VCTN-964-01-01_40HQ.csv`（2,547 B，20 行，表头 `SmartPack 装柜作业指导书,虚拟柜号:,VCTN-964-01-01,…`）；`?lang=en` → 200 `text/csv; charset=utf-8`，表头 `SmartPack Container Loading Guide,Virtual Container:,…`；公式前缀中和为 `"'=SUM(1,2) 注入测试"`，RFC-4180 引号保留 `"KD 总成, 含支架 ""A"""`。产物：`/Users/tongbucke/.smartpack-f6-acceptance/downloads/steps-zh.csv`。 |
| 打印/导出路径（此前未验） | **通过** | 点击"打印施工图"打开打印预览（`s2-11-print-preview.png`，含标题/虚拟柜号/步序/现场核对列）；点击"打印 / 导出 PDF"在 `window.print()` 调用瞬间捕获独立打印宿主 `#smartpack-print-root`：`hostChildCount=1`、HTML 7,482 字符、含"SmartPack 现场装箱作业指导书"、虚拟柜号、订单号 `F6-CSV-001` 与托盘号；打印结束后宿主被清空（`innerHTML.length=0`）。打印媒体下 `#root display:none`；将同一捕获 DOM 回填后 `hostDisplay=block`、`sheetCount=1`、表格 12 行，生成 PDF **852,643 B** 与打印媒体截图 `s2-11b-print-media-sheet.png`。产物：`/Users/tongbucke/.smartpack-f6-acceptance/downloads/construction-print-formal.pdf`。 |
| 录入实绩复盘 | **通过** | UI 录入 `VCTN-964-01-01 / CSLU-F6-0001 / 40HQ / 计划 17.9% / 实绩 84.5% / MATCH / F6 验收实绩复盘`，toast `已录入实绩复盘记录 CSLU-F6-0001`；接口返回记录；截图 `s2-12-actual-record.png`。 |
| 刷新浏览器后数据仍在 | **通过** | 刷新后订单含 `F6-MAN-001`、`F6-CSV-001`；方案 `SP-1964-01` `SELECTED v4`，版本 `4:SELECT,3:ROLLBACK,2:EDIT_3D,1:INITIAL_SOLVE`；手工方案 `SP-21b3-01` `CANDIDATE v3`；实绩记录仍在。截图 `s2-13-after-refresh.png`。 |
| 重登（登出→重新登录）后数据仍在 | **通过** | 重登后订单/方案/版本仍在；截图 `s2-14-after-relogin.png`。 |
| 重启全部容器后数据 100% 保留 | **通过** | `down`（无 `-v`）→ `up -d --wait` 容器重建且健康；PLANNER/ADMIN 重新登录：订单 4→（实际 9 单）含目标单；选中方案 `SP-1964-01` 仍 `SELECTED v4`、12 托、`sha256=98f0ec07…` 与重启前一致、版本列表一致；手工方案 `SP-21b3-01` `CANDIDATE v3` 哈希一致；实绩 `CSLU-F6-0001` 在页面可见；管理员登录可用、用户含 `admin:BIZ_ADMIN`、`planner_f6:LOAD_PLANNER`；DB 快照除 `audit` 因新登录 +2（31→33）外全部一致，迁移 `applied_at` 未变。截图 `s2b-01-after-restart-orders.png`、`s2b-02-after-restart-workbench.png`、`s2b-03-after-restart-actual.png`、`s2b-04-admin-after-restart.png`。 |

**场景 2 结论**：除"拖拽精调保存 v2"外全部通过；拖拽失败为产品缺陷 D-1，不可视为通过。

截图绝对路径：`/Users/tongbucke/.smartpack-f6-acceptance/shots/s2-01-admin-created-planner.png`、`s2-02-planner-orders-scope.png`、`s2-03-manual-order.png`、`s2-04-csv-imported.png`、`s2-05a-strategy-modal.png`、`s2-05b-strategy-no-tail-downgrade.png`、`s2-06-workbench-v1.png`、`s2-07a-draft-dirty.png`、`s2-07-saved-v2.png`、`s2-08-versions-modal.png`、`s2-09-after-rollback.png`、`s2-10-selected-locked.png`、`s2-11-print-preview.png`、`s2-11b-print-media-sheet.png`、`s2-12-actual-record.png`、`s2-13-after-refresh.png`、`s2-14-after-relogin.png`、`s2-15-manual-plan-v1.png`、`s2-16-manual-plan-draft-dirty.png`、`s2-17-manual-plan-saved-v2.png`、`s2-18-manual-plan-rollback-v3.png`、`s2b-01-after-restart-orders.png`、`s2b-02-after-restart-workbench.png`、`s2b-03-after-restart-actual.png`、`s2b-04-admin-after-restart.png`。

### 场景 3（认证、RBAC 与双层越权拦截）—— **通过**

| 验收点 | 结论 | 证据 / 结果 |
| --- | --- | --- |
| 仅 `GAC_AION` 计划员查询/修改 `GAC_TRUMPCHI` 返回 403 | **通过** | `GET /orders?brandCode=GAC_TRUMPCHI`、`/plans?brandCode=…`、`/integration/overview?brandCode=…`、`PUT /orders/<trumpchiId>`、`POST /orders/<id>/units`、`POST /plans/solve`（该单）全部 **403 `FORBIDDEN_BRAND`** `无权访问品牌 GAC_TRUMPCHI 的数据`；`GET /orders` 仅 AION 4 单且不含 TRUMPCHI；原单 `F6-TRUMPCHI-001|GAC_TRUMPCHI|传祺 GS8` 未被修改。截图 `s3-01-planner-scope.png`。 |
| `OPERATOR` 调用新增/修改/算柜/后台配置接口均 403 | **通过** | 矩阵（全部 403 `FORBIDDEN`）：新增订单、改订单、CSV 导入、算柜、保存草稿、选定、回滚、整单作废、admin 用户读写、admin 阈值、seed-demo、Mock 注入、实绩写入、主数据规则写入；允许：`GET orders/plans/master-data` 200（plans 仅 `SP-1964-01:SELECTED`）、已选定方案 `steps.csv` 200（1,650 B）与资格查询 200、非选定候选方案 `steps.csv` 403 `FORBIDDEN`（"现场作业仅可导出已选定方案的有效集装箱作业步骤表"）。 |
| 篡改 `organization_id` 或角色参数无法越权读写 | **通过** | 加 `x-role/x-user-role/x-organization-id` 访 admin → 403；查询加伪造组织/角色参数仍返回本组织 AION 4 单；带伪造 `organization_id/role` 创建 TRUMPCHI 订单 → 403 且未落库；创建 AION 订单 `F6-TAMPER-002` 201 但 DB `organization_id` 仍为本组织、伪造组织行数 0。 |
| 认证刷新原子轮换 | **通过** | `POST /auth/refresh` 200（`pageSessionToken` 363 字符）；旧/新 access 与 refresh 均变化（长度 307/307、80/80）；Set-Cookie 属性 `Secure/HttpOnly/SameSite=Lax/Path=/api/Max-Age=900|604800`；旧 refresh 重放 → 401 `REFRESH_CONFLICT` `登录会话正在续期，请稍后重试`；当前会话 `GET /auth/me` 200。**观察**：刷新后旧 access JWT 在自然过期前仍可访问（重放 200）——标准短时 JWT 行为，旧 refresh 已原子失效（见 D-8）。 |
| 改密后旧会话立即失效 | **通过** | 通过 UI 修改密码后：Cookie 轮换；旧 access 重放 → 401 `TOKEN_INVALID` `登录态已失效或过期，请重新登录`；旧 refresh 重放 → 401 `REFRESH_CONFLICT`；旧密码登录 401；新密码登录 200；当前会话 `/auth/me` 200。 |
| RBAC + 品牌隔离 + PostgreSQL RLS 跨租户拦截 | **通过** | 角色属性与 RLS 计数见 §2 §4；应用角色无租户/伪造租户读 `kd_orders` 均 0 行，真实租户 4 行；P0-1 另证跨租户写 42501。 |
| 不同角色可见范围 | **通过** | Admin 5 个导航页（含"系统与权限"）；planner/pack_eng/operator 均 4 个（无 admin）；operator 工作台仅见已选定方案（`SP-1964-01`）+ 锁定只读横幅"当前方案状态为 SELECTED，已进入锁定只读模式…"、无保存/选定/移出/旋转控件、柜型下拉禁用；PACK_ENG 可写主数据规则（200，`ruleConfigVersion 1→2`）但订单页只读；计划员订单页无跨品牌数据。截图 `s3-02-operator-orders.png`、`s3-03-operator-workbench.png`、`s3-04-packeng-orders.png`、`s3-05-admin-users.png`。 |

**场景 3 结论**：通过。

截图绝对路径：`/Users/tongbucke/.smartpack-f6-acceptance/shots/s3-01-planner-scope.png`、`s3-02-operator-orders.png`、`s3-03-operator-workbench.png`、`s3-04-packeng-orders.png`、`s3-05-admin-users.png`。

### 场景 4（并发乐观锁与后台自定义阈值生效）—— **通过**

| 验收点 | 结论 | 证据 / 结果 |
| --- | --- | --- |
| 两个浏览器窗口同时打开同一方案并修改保存，后提交者收到中文乐观锁冲突且不覆盖先保存结果 | **通过** | 两独立上下文同时打开 `SP-21b3-01`（均 v3）；窗口 A 旋转 90° → 保存 **200 v4**（1 托、`rotated90=true`）；窗口 B（基于 v3，已移除托盘）保存 → **409 `OPTIMISTIC_LOCK_CONFLICT`** `方案已被他人更新，请刷新最新数据`；toast `保存冲突：他人已更新此方案，本地修改已备份至浏览器草稿`；冲突横幅"版本冲突…刷新为服务端最新"可见；sessionStorage 存在草稿备份（2,583 B）；服务端方案仍为 A 的 v4（与 A 保存结果完全一致，未被 B 覆盖）；B 点击"刷新为服务端最新"后冲突横幅消失、列表恢复为服务端布局（并提示可恢复旧本地草稿——按设计保留备份）。截图 `s4-01-window-a-saved.png`、`s4-02-window-b-conflict.png`、`s4-03-window-b-refreshed.png`。 |
| 管理员调低单批托盘上限（→10）后立即发起超限算柜被中文拦截 | **通过** | UI 保存阈值 300→10（`version 1→2`），toast `系统运行阈值已保存并即时生效`；对 12 托的 `F6-LIMIT-001` 发起算柜 → **400 `PALLET_LIMIT_EXCEEDED`** `本批待算托盘数（12 托）超过系统上限（10 托），请分批算柜`，toast 同文；方案总数 15→15 未新增。截图 `s4-04-thresholds-pallet10.png`、`s4-05-solve-blocked-pallet-limit.png`。 |
| 管理员调低 CSV 行数上限（→10）后超行导入被中文拦截 | **通过** | 阈值 `maxCsvRows 1000→10`（`version 2→3`）；12 行 CSV 导入 → **400 `CSV_ROWS_EXCEEDED`** `单次导入行数（12 行）超过系统上限（10 行），请拆分后导入`，导入弹窗内逐字显示；截图 `s4-06-csv-rows-blocked.png`。 |
| 阈值恢复 | **通过** | 恢复 300/1000（`version 4`，API 实测 `maxPalletsPerSolve=300, solveTimeoutSec=30, maxCsvFileMb=5, maxCsvRows=1000, maxPlanVersions=20`）；截图 `s4-07-thresholds-restored.png`。 |

**场景 4 结论**：通过。截图绝对路径：`/Users/tongbucke/.smartpack-f6-acceptance/shots/s4-01-window-a-saved.png`、`s4-02-window-b-conflict.png`、`s4-03-window-b-refreshed.png`、`s4-04-thresholds-pallet10.png`、`s4-05-solve-blocked-pallet-limit.png`、`s4-06-csv-rows-blocked.png`、`s4-07-thresholds-restored.png`。

### 场景 5（异常流与 3D 视口稳健性）—— **通过（中文主流程）/ 双语残留见 D-6**

| 验收点 | 结论 | 证据 / 结果 |
| --- | --- | --- |
| 非法格式/缺字段 CSV 清晰中文反馈 | **通过** | 空文件 → 400 `CSV_EMPTY` `CSV 文件为空或不包含有效数据行`（`s5-01-empty-csv.png`）；缺列 → 400 `CSV_MISSING_COLUMNS`（列出 `dest_country、unit_code、unit_name、length_mm、width_mm、height_mm、gross_weight_kg、bearing_level`，`s5-02-missing-columns-csv.png`）；行校验 → 400 `CSV_VALIDATION_ERROR` + `rowErrors`（`第 2 行：gross_weight_kg 必须在 0.1~30000 kg 之间`、`bearing_level 必须为 A、B、C 或 D`，`s5-03-row-validation-errors-csv.png`）；超体积（5.3 MB）→ 413 `CSV_FILE_TOO_LARGE` `CSV 文件体积超过系统上限（5 MB）`（`s5-04-too-large-csv.png`）。上述失败均未产生 `F6-BAD-*` 订单。 |
| 快速连续点击算柜清晰中文反馈、不产生孤立 RUNNING | **通过** | 浏览器内并发两次 `POST /plans/solve`：`[201（3 套方案）, 409 SOLVE_ALREADY_RUNNING]` `所选订单已有正在执行的算柜任务（TASK-48959952-5029），请勿重复提交`；UI 同步双击（同一任务内两次 `.click()`）：`[409 SOLVE_ALREADY_RUNNING, 201]`，最终 toast `服务端算柜完成，已生成 3 套候选方案并推荐 SP-8b6f-02`，无求解进度残留；`solve_tasks` 全部 `COMPLETED`（无 `RUNNING`/锁死）。 |
| 断网（离线）清晰中文反馈 + 3D 未保存草稿不丢失 | **通过** | 断网后保存 → toast `网络连接异常，请检查网络或服务状态`，`requestfailed: net::ERR_INTERNET_DISCONNECTED`，页面/画布正常（`contextLost=false`、非背景像素 2,219），"未保存"保持，sessionStorage 草稿仍在（10,176 B）；恢复网络后再次保存 → 200 `已保存并校验 3D 方案（当前版本 v3）`。截图 `s5-14-offline-save-blocked.png`、`s5-15-online-save-recovered.png`。 |
| Token 过期中文反馈 + 3D 草稿保留与恢复 | **通过（含观察 D-7）** | 置无效 access/refresh Cookie 后保存 → 跳转登录页并提示 `登录态已失效或过期，请重新登录`；草稿保留在 sessionStorage（10,175 B）；同标签页重登后进入工作台出现草稿恢复横幅与"恢复本地草稿/忽略并清除"；点击"恢复本地草稿"后"未保存"恢复、明细恢复（10 行）、保存 200 → `v4`。截图 `s5-16-session-expired-login.png`、`s5-17-draft-recovery-banner.png`、`s5-18-draft-restored.png`。观察：专用提示"（未保存的 3D 草稿已自动保留）"未显示（见 D-7）。 |
| 页面与 3D 画布不白屏、不卡死（视口稳健性） | **通过** | 32 次工作台操作全部成功；`WebGL context lost` 0 条；画布 `contextLost=false`、164 个颜色桶/1,499 非背景像素；`pageErrors=[]`；1440×900 与 1280×720 `horizontalOverflow=false`、无越界元素。帧耗时（30 帧 rAF）平均 **81.87 ms/帧**（≈12 fps）——为 **SwiftShader 软件渲染**下的无头环境数值，不代表 GPU 硬件性能；全程无冻结。截图 `s5-19-workbench-after-loop-1440x900.png`、`s5-20-workbench-1280x720.png`。 |
| 英文错误明细（`ORDER_ALREADY_SELECTED` / `HARD_CONSTRAINT_FAILED`） | **通过** | 见 §2 §3；截图 `s5-09-en-order-already-selected.png`、`s5-10-en-hard-constraint.png`。 |
| 英文下超限/超大 CSV 提示 | **失败** | `CSV_ROWS_EXCEEDED` 在 EN 界面显示中文 fallback（截图 `s5-11-en-csv-row-limit.png`）；`CSV_FILE_TOO_LARGE`、`PALLET_LIMIT_EXCEEDED` 同样未映射到 i18n 键。 |
| 英文界面无硬编码中文 | **失败** | 见 §2 §3 与 D-6：Workbench 30 行、Admin 17 行、CSV 导入/新建订单弹窗均中文；截图 `s5-06-en-orders.png`、`s5-07-en-csv-modal.png`、`s5-08-en-order-modal.png`、`s5-12-en-admin-page.png`、`s5-13-en-workbench.png`。 |

**场景 5 结论**：中文交互与容错链路通过；双语（英文）覆盖未达标（D-6/D-7）。

截图绝对路径：`/Users/tongbucke/.smartpack-f6-acceptance/shots/s5-01-empty-csv.png`、`s5-02-missing-columns-csv.png`、`s5-03-row-validation-errors-csv.png`、`s5-04-too-large-csv.png`、`s5-06-en-orders.png`、`s5-07-en-csv-modal.png`、`s5-08-en-order-modal.png`、`s5-09-en-order-already-selected.png`、`s5-10-en-hard-constraint.png`、`s5-11-en-csv-row-limit.png`、`s5-12-en-admin-page.png`、`s5-13-en-workbench.png`、`s5-14-offline-save-blocked.png`、`s5-15-online-save-recovered.png`、`s5-16-session-expired-login.png`、`s5-17-draft-recovery-banner.png`、`s5-18-draft-restored.png`、`s5-19-workbench-after-loop-1440x900.png`、`s5-20-workbench-1280x720.png`。

---

## 4. 横向记录：视口稳定性 / 权限 / 持久化 / 容器重启 / 打印导出

- **浏览器视口稳定性**：场景 1/4/5 在 1440×900 与 1280×720 下均无水平溢出（`docScrollWidth == clientWidth`，越界元素 0）；工作台 32 次操作后画布仍有内容（164 颜色桶 / 1,499 非背景像素）；`pageErrors` 全程为空；控制台错误仅来自预期 4xx/离线请求与 `THREE.Clock`/SwiftShader 警告，无 `WebGL context lost`。
- **权限**：四角色接口矩阵与 UI 可见范围均符合提案矩阵（BIZ_ADMIN 全量；LOAD_PLANNER 授权品牌读写、无后台；PACK_ENG 主数据写、业务只读、无后台；OPERATOR 仅已选定方案只读 3D/版本/步骤表导出打印）；品牌/租户/角色越权与参数篡改全部被服务端拒绝或忽略。
- **持久化**：浏览器刷新、登出重登、容器 `down→up`（保留卷）后，订单/托盘/方案/版本/选定状态/实绩记录与 `containers_json` 哈希全部一致；`audit_logs` 仅因新登录增加 2 条。
- **容器重启**：3 容器重建并 `healthy`，迁移不重放（`applied_at` 不变），API 日志无错误。
- **打印/导出**：步骤表 CSV（zh/en，RFC-4180 + 公式中和）与打印路径（预览→服务端资格→独立打印宿主→`window.print()`→清理）均实测可用；打印宿主内容与 PDF/打印媒体截图见场景 2。

---

## 5. 发现（产品缺陷与缺口）

> 仅报告，未修改业务代码。按严重度排序；每条给出复现、期望、实际与证据。

### D-1（P1，阻断合并）— 原生 3D 拖拽精调被选择回写覆盖，草稿仅标脏、布局未变，保存出与 v1 相同的 EDIT_3D 版本

- **复现**：`planner_f6` 打开任一可编辑 CANDIDATE 方案（如 `SP-1964-01` v1 / `SP-8b6f-02`），在 3D 视口悬停托盘出现 tooltip，按住拖到合法空白处（拖动时显示 `Esc` 提示与实时配重变化，无红色拒绝提示），松手 → 左侧出现"未保存"；底部明细坐标不变；点"保存修改" → 200 `已保存并校验 3D 方案（当前版本 v2）`。
- **期望**：拖拽位移写入 SmartPack 草稿并在保存后持久化为布局不同的 `v2`。
- **实际**：草稿容器的单元坐标保持原位，`v1` 与 `v2` 的 `containers_json` MD5 完全相同（`8e478e52bcd8b7cf143310471f1b72dc`，`SP-1964-01`）；`SP-8b6f-02` 同类复现。显式按钮"旋转90°"可正常落库（哈希变化），说明仅原生拖拽/月台拖入路径丢失。
- **根因（只读定位）**：`DragController.onUp` 先 `store.moveUnit(...)` 再 `store.select([s.unitId], 'replace')`（同一事件内同步触发两次 store 订阅）；`src/smartpack/components/SmartPackViewport.tsx` 的 native 订阅在 `placementsChanged` 分支已写回移动后的容器，但紧接着 `selChanged` 分支调用 `syncDraftFromPlanner(effectiveContainers, null, selectedId, plan.id)`，其中 `effectiveContainers` 是 effect 闭包中的**旧值**（React 尚未重渲染），把草稿容器覆盖回旧布局，同时 `dirty` 保持为 true（`syncDraftFromPlanner` 在 `nextRemovedUnits === null` 时保留原 dirty）。附带：原生 `Toasts` 仅挂载于 `src/App.tsx`，SmartPackApp 未挂载，原生拖拽拒绝提示（`store.toast`）也不会显示（D-5）。
- **证据**：`/Users/tongbucke/.smartpack-f6-acceptance/results/s2a-part4.json`（`draftEdit`、`saveV2`、`selectLocked`）、`/Users/tongbucke/.smartpack-f6-acceptance/shots/s2-07a-draft-dirty.png`、`s2-07-saved-v2.png`；DB 查询 v1/v2 MD5 相同。

### D-2（P1/P2）— `containerMode` 策略下拉不生效；取消尾柜降型对 MIN_TEU 无效

- **复现**：`F6-CSV-001` 默认策略求解后，在策略弹窗选择"单柜型 (统一 40HQ)"再次求解 → 仍生成 20GP 候选（与默认完全一致）。
- **期望**：SINGLE 仅使用 40HQ；`allowTailDowngrade=false` 对所有候选生效。
- **实际**：`strategy.containerMode` 在 `src/smartpack/engine.ts` 与 `server/routes/plans.ts` 中仅声明/校验、从未被读取；候选容器由硬编码 `preferOrder` 与 `opts.tailDowngrade` 决定，`MIN_TEU` 候选（`engine.ts:2609-2615`）始终 `tailDowngrade: true`，无视 `strategy.allowTailDowngrade`。
- **证据**：`results/s2a-part3.json`（`solveSingle40HQ` 仍为 20GP）、源码 grep（`containerMode` 仅出现在 types/seedData/OrdersPage/solveSchema）。

### D-3（P1/P2）— 默认策略对常规 12 托订单产出 3 套全部硬失败的候选，且 toast 仍称"推荐"

- **复现**：`F6-CSV-001`（12 托，约 700–820 kg/托）使用默认策略（MIXED + 尾柜降型）算柜。
- **期望**：返回至少一套可行（可推荐）候选，或给出不误导的"无可行方案"提示。
- **实际**：3 套候选全部降型为 20GP 并堆叠，`FLOOR_LOAD` 硬失败：6,880.89 / 6,580.51 / 6,160 kg/m（限值 ≤ 4,500 kg/m），`isRecommended=false`；工作台正确显示"无可行方案…禁止推荐、打印与导出"横幅，但 `store.solveOrders` 以 `find(isRecommended) ?? plans[0]` 兜底，toast 仍为"已生成 3 套候选方案并推荐 SP-4c05-01"（自相矛盾）。
- **证据**：`results/s2a.json`/`s2a-part4.json`（`defaultMixedStrategyOutcome`、`solve`）、`shots/s2-06-workbench-v1.png`。

### D-4（P2）— 一个方案选定后，同任务其余候选仍可编辑，保存返回 409 `ORDER_ALREADY_SELECTED` 却提示"保存冲突（他人已更新）"

- **复现**：`F6-CSV-001` 的 `SP-1964-01` 选定后，切到候选 `SP-1964-03`（`UNSELECTED`）；"保存修改"按钮/旋转/移出均可操作；修改后保存。
- **期望**：不可编辑的候选应禁用编辑，或按服务端 `ORDER_ALREADY_SELECTED` 显示准确提示。
- **实际**：保存返回 409 `ORDER_ALREADY_SELECTED` `订单 F6-CSV-001 已选定装柜方案，请先作废原方案后再操作`，但 `saveEditorDraft` 将所有 409 统一映射为 `保存冲突：他人已更新此方案，本地修改已备份至浏览器草稿` 并弹出"版本冲突"横幅。
- **证据**：`results/s2a-part5.json`（`candidateCSaveV2`）、`shots/s2-16-candidate-c-saved-v2.png`。

### D-5（P2）— SmartPack 未挂载原生 `Toasts`，原生拖拽拒绝原因不可见

- **说明**：`src/ui/common/Toasts.tsx` 仅被 `src/App.tsx` 渲染；`SmartPackApp` 只渲染 SmartPack toast。`DragController`/native store 的 `store.toast(...)`（如"无法将 … 放在此处：…"）在 SmartPack 界面不显示；与 D-1 叠加时用户既看不到位移生效也看不到拒绝原因。
- **证据**：源码 grep；探针中无效拖拽后 `bodyText` 无"无法将"提示（`results/s5c.json`/探针日志）。本轮拖拽本身为合法拖动（无拒绝），但该路径在 D-1 修复后需要可见反馈。

### D-6（P2）— 英文界面存在硬编码中文；CSV/托盘上限错误在英文下回落中文

- **复现**：切换 `EN` 后查看工作台、管理后台、CSV 导入弹窗、新建订单弹窗；以及 EN 下触发 CSV 行上限/文件体积/托盘上限错误。
- **实际**：
  - Workbench 主区仍 30 行中文：`3D 视图`/`侧视图`/`俯视图`/`2D 平面图`/`叉车装柜仿真`/`旋转 90° (R)`/`移至月台 (Del)`/`承重 A-D`/`危规`/`重量热力`/承重图例等（`src/smartpack/components/SmartPackViewport.tsx`、`src/scene/ViewportOverlay.tsx` 等硬编码）。
  - Admin 页 17 行中文（标题、页签、表头、按钮、弹窗等，`src/smartpack/pages/AdminSystemPage.tsx` 基本未走 i18n）。
  - `CsvImportModal`、`OrderFormModal`、`UnitFormModal`、`PlanVersionsModal`、`IntegrationAndSystemPage`、`MasterDataPage` 等大量硬编码中文。
  - `CSV_ROWS_EXCEEDED` / `CSV_FILE_TOO_LARGE` / `PALLET_LIMIT_EXCEEDED` 未在 `API_ERROR_KEY_MAP` 中，EN 下直接显示服务端中文（`s5-11-en-csv-row-limit.png`）。
- **已达标对照**：`i18n.test.ts`/`workbenchCopy.test.ts` 所覆盖的键集、EN 下 `ORDER_ALREADY_SELECTED` 与 `HARD_CONSTRAINT_FAILED` 均正确且保留编号/限值。
- **证据**：`results/s5a.json`（`englishLocaleScan`、`englishCsvRowLimit`）、`results/s5a2.json`（`englishWorkbenchCjkScan` 30 行、`englishAdminPageCjkScan` 17 行）、截图 `s5-06`~`s5-08`、`s5-11`~`s5-13`。属已知 R3-P1-2 未勾选残余。

### D-7（P3）— 登录态过期时未显示专用"未保存 3D 草稿已自动保留"提示

- **复现**：工作台有未保存编辑时使会话失效（无效 Token 或清除 Cookie）后点击保存。
- **实际**：登录页显示 `登录态已失效或过期，请重新登录`（Token 无效）或 `请先登录系统`（Cookie 缺失），未显示 `sp.auth.sessionExpiredNotice`（"登录态已过期，请重新登录（未保存的 3D 草稿已自动保留）"）。草稿实际保留并可恢复（已实测通过）。
- **原因（只读）**：`setSessionExpiredHandler((msg) => markSessionExpired(msg))` 始终传入 401 错误文案，专用默认文案被覆盖。
- **证据**：`results/s5c.json`（`expiredTokenFlow`）、`shots/s5-16-session-expired-login.png`。

### D-8（P3，观察）— 刷新轮换后旧 Access JWT 在自然过期前仍有效

- `POST /auth/refresh` 原子轮换 refresh（旧 refresh 立即 401 `REFRESH_CONFLICT`），但旧 access JWT（15 分钟）在重放时仍返回 200（`results/s3b.json`）。符合短时无状态 JWT 常见设计；若要"刷新即作废旧 access"，需引入 access 代际/黑名单。改密/重置/禁用路径已立即使旧 access 失效（`TOKEN_INVALID`）。

### D-9（流程/文档）— `docs/specs/` 与 `docs/learnings/` 未归档本次变更；清单"公制/英制切换"无对应入口

- `docs/specs/`、`docs/learnings/` 仅有模板，无本次 saas-backend 的模块 spec 或 learnings 记录（复审报告齐全）。
- 统一入口 SmartPack 无单位制切换入口，清单 §2 该条无法验收（见 §2）。
- `tasks.md` 中"实库门禁""容器冷启动与 TLS"复选框在开工时仍为 `[ ]`（证据文档已存在），本次随合并验收一并勾选。

### 既有非阻断观察（未在本轮重评）

- P0-2 已记录的 `/healthz` 重复 `Content-Type` 与无 HSTS 属有意/观感项；`pg` 在 `Promise.all` 同 client 查询的弃用告警仍可能出现；`THREE.Clock` 弃用警告在每次挂载 Viewport 时出现（非 WebGL 上下文丢失）。

---

## 6. 未覆盖清单

1. **真实操作系统打印对话框/物理打印机**：无头 Chromium 中以 `window.print` 桩捕获打印宿主 DOM，并回填同一 DOM 生成打印媒体 PDF（852,643 B）与 `s5-11b-print-media-sheet.png`；未验证真实打印对话框分页/纸张边距。
2. **Worker 算柜超时（`solve_timeout_sec=30`）**：未在浏览器中强制触发超时（受安全硬上限限制，无法在不改数据的前提下构造超时批次）；单测/实库 `plans.solve.integration.test.ts` 中有超时路径与 `solve_tasks` 回收测试（含 `timeoutMs` 注入），但本轮未重新执行实库套件。
3. **公制/英制切换**：统一入口无该功能（见 D-9）。
4. **非 Chromium 浏览器与 GPU 硬件渲染**：仅 Chrome for Testing 161（headless，SwiftShader 软件渲染）；未测 Safari/Firefox/Edge，未测真实 GPU 帧率（81.87 ms/帧软件渲染数值不代表产品性能）。
5. **实库 PostgreSQL 集成套件本轮未重跑**：依赖 `pg16-gate.md`（全新 PG16，7/7 套件 44 passed）；本地 `npm test` 中 41 例实库用例按环境条件跳过。
6. **CSV 极端字符逐项浏览器实测**：已实测引号/逗号/公式 `=` 前缀与双引号转义；`\t`/`\r` 与 `+`/`-`/`@` 前缀仅由单测覆盖。
7. **并发多端刷新（多标签同时续期）浏览器实测**：P0-2 与单测已覆盖；本轮只测单标签页刷新轮换与旧令牌重放。
8. **移动端/PDA 触控**：提案明确非目标。

---

## 7. 合并放行建议

### **结论：不可合并（暂缓合并）**

**原因（阻断项未全通过）**：

1. **发布清单 §2「五组端到端场景验收通过」= 失败**：场景 2 明确要求"进入 3D 工作台拖拽精调保存生成 v2"，实测拖拽位移被回写覆盖、`v2` 与 `v1` 完全一致（**D-1**）；场景 2 是本次发布的核心业务闭环，不能用显式按钮编辑替代该验收点。
2. **发布清单 §2「浏览器拖拽约束核验与服务端结果一致」= 失败**：同一 D-1；浏览器拖拽结果未能落库，无法与服务端复验/持久化一致。另有 D-2/D-3 使策略配置与"3 套候选推荐"在常见 12 托订单上表现不符合预期（默认策略全不可行且 toast 仍称推荐）。
3. **发布清单 §2「公制/英制切换」= 未覆盖（入口不存在）**：需确认是随统一入口删除该验收项（更新清单）还是补回切换器，否则不能按现行清单判定通过。
4. **发布清单 §5「复审与复利归档」= 失败**：`docs/specs/` 与 `docs/learnings/` 未同步（**D-9**）。
5. 非阻断但应随修复一并收口的清单 §3 项：英文硬编码中文与 CSV/托盘上限英文回落（**D-6**）、过期提示文案（**D-7**）、候选方案编辑与 409 文案（**D-4**）、原生拒绝提示（**D-5**）。

### 已通过、无需重做的部分

- 构建/类型/单测/构建门禁；P0-1 实库门禁（引用）；P0-2 容器/TLS 与本次 deploy 冷启动/重启；五组场景中 **1、3、4 全部通过**与 **5 的中文主流程通过**；RBAC/品牌隔离/RLS/参数篡改；刷新原子轮换与改密旧会话失效；CSV 往返与错误提示（中文）；乐观锁 409 与阈值即时生效；离线/过期草稿保留与恢复；刷新/重登/容器重启持久化；步骤表 CSV（zh/en、RFC-4180、公式中和）；打印宿主/打印媒体 PDF；备份 `pg_dump` 可恢复；视口 32 次操作无 WebGL 上下文丢失与无溢出。

### 放行前最小修复与复验清单（建议）

1. **D-1（必须）**：修复 `SmartPackViewport` 选择同步分支使用过期 `effectiveContainers` 覆盖草稿的问题（例如在 `selChanged` 且无内容变化时仅更新选中项/复用最新 `editorDraft.containers`，或合并 `placementsChanged` 与 `selChanged` 的写回；补充"原生拖拽提交后草稿坐标变化、保存后 v2 容器哈希不同于 v1"的回归测试）。复验：场景 2 真实拖拽 → 保存 v2（哈希不同）→ 回滚 v1 → 选定 → 导出/打印。
2. **D-2/D-3（强烈建议）**：让 `containerMode`/`allowTailDowngrade` 真正参与候选容器选择（含 MIN_TEU），并对"无可行候选"时的 toast/推荐文案与 `isRecommended` 保持一致；复验默认策略对 12 托订单至少给出可行候选或准确提示。
3. **D-6（清单 §3）**：将 Workbench 视图/柜型/图例、Admin、CSV/订单/托盘/版本弹窗迁入 i18n，并为 `CSV_ROWS_EXCEEDED`/`CSV_FILE_TOO_LARGE`/`PALLET_LIMIT_EXCEEDED` 增加英文错误键；复验 EN 下五组关键路径无 CJK。
4. **D-4/D-5/D-7**：候选方案不可编辑状态或 409 文案区分；SmartPack 挂载原生 toast 或把拖拽拒绝原因转写；过期提示使用专用文案。
5. **D-9**：补充 `docs/specs/` 模块 spec 与 `docs/learnings/` 条目（或记录豁免）；更新清单的 Metric/Imperial 条目；在合并前勾选 `tasks.md` 实库/容器项（本次已勾选）。
6. 修复后至少重跑：四道本地门禁、场景 2 全链路（含拖拽与打印/导出）、EN 双语抽查、一条实库集成套件（或按 CI 执行）。

> 若人工门禁决定对 D-1 等采用"已知问题豁免/后续切片修复"的方案，应由 owner 在合并前书面确认；本记录按"不通过即不放行"的清单规则给出**不可合并**建议。

---

## 8. 清理与收尾确认

```text
docker compose --env-file deploy/.env -f deploy/docker-compose.yml down -v   # exit 0
  Removed: smartpack-f6-acceptance-web-1 / api-1 / postgres-1
  Removed: volume smartpack-f6-acceptance_pg_data
  Removed: network smartpack-f6-acceptance_smartpack-net

docker ps -a          → 仅既有 smartpack-pg16-p0（未触碰）
docker volume ls      → 仅既有 f8b0b8b4…（未触碰）；无 f6 卷
docker network ls     → bridge / host / none；无 f6 网络
lsof 8443/8080        → 无监听

deploy/.env           → 已删除（写入前已确认被 .gitignore:9 忽略）
deploy/certs/         → 已删除（临时自签私钥/证书）
临时凭据目录 secrets/  → 已删除
浏览器大文件          → 已删除 pw-browsers（593 MB）、node_modules、fixtures、f6-backup.sql；保留截图/结果/脚本/小产物（约 15 MB）
```

- 仓库内仅本次文档改动（`merge-acceptance.md` 新增、`tasks.md`/`state.json` 更新）；未改业务代码、`deploy/`、依赖或 CI；未 `git push`。
- 最终 `git status --porcelain` 仅含本次提交涉及的三个文件（提交后工作区干净）。

---

## 9. 证据索引（绝对路径）

- **截图目录**：`/Users/tongbucke/.smartpack-f6-acceptance/shots/`
  - 场景 1：`s1-01-login.png`、`s1-02-forced-password-change.png`、`s1-03-empty-orders.png`、`s1-04-seeded-orders.png`、`s1-05-seeded-1280x720.png`
  - 场景 2：`s2-01-admin-created-planner.png`、`s2-02-planner-orders-scope.png`、`s2-03-manual-order.png`、`s2-04-csv-imported.png`、`s2-05a-strategy-modal.png`、`s2-05b-strategy-no-tail-downgrade.png`、`s2-06-workbench-v1.png`、`s2-07a-draft-dirty.png`、`s2-07-saved-v2.png`、`s2-08-versions-modal.png`、`s2-09-after-rollback.png`、`s2-10-selected-locked.png`、`s2-11-print-preview.png`、`s2-11b-print-media-sheet.png`、`s2-12-actual-record.png`、`s2-13-after-refresh.png`、`s2-14-after-relogin.png`、`s2-15-manual-plan-v1.png`、`s2-16-manual-plan-draft-dirty.png`、`s2-17-manual-plan-saved-v2.png`、`s2-18-manual-plan-rollback-v3.png`、`s2-16-candidate-c-saved-v2.png`（D-4 证据）、`s2b-01-after-restart-orders.png`、`s2b-02-after-restart-workbench.png`、`s2b-03-after-restart-actual.png`、`s2b-04-admin-after-restart.png`
  - 场景 3：`s3-01-planner-scope.png`、`s3-02-operator-orders.png`、`s3-03-operator-workbench.png`、`s3-04-packeng-orders.png`、`s3-05-admin-users.png`
  - 场景 4：`s4-01-window-a-saved.png`、`s4-02-window-b-conflict.png`、`s4-03-window-b-refreshed.png`、`s4-04-thresholds-pallet10.png`、`s4-05-solve-blocked-pallet-limit.png`、`s4-06-csv-rows-blocked.png`、`s4-07-thresholds-restored.png`
  - 场景 5：`s5-01-empty-csv.png`、`s5-02-missing-columns-csv.png`、`s5-03-row-validation-errors-csv.png`、`s5-04-too-large-csv.png`、`s5-06-en-orders.png`、`s5-07-en-csv-modal.png`、`s5-08-en-order-modal.png`、`s5-09-en-order-already-selected.png`、`s5-10-en-hard-constraint.png`、`s5-11-en-csv-row-limit.png`、`s5-12-en-admin-page.png`、`s5-13-en-workbench.png`、`s5-14-offline-save-blocked.png`、`s5-15-online-save-recovered.png`、`s5-16-session-expired-login.png`、`s5-17-draft-recovery-banner.png`、`s5-18-draft-restored.png`、`s5-19-workbench-after-loop-1440x900.png`、`s5-20-workbench-1280x720.png`
- **结果 JSON / 文本**：`/Users/tongbucke/.smartpack-f6-acceptance/results/`（`s1.json`、`s2-state.json`、`s2a.json`、`s2a-part1.json`、`s2a-part3.json`、`s2a-part4.json`、`s2a-part5.json`、`s2a-part6.json`、`s2b.json`、`s2-db-before.txt`、`s2-db-after.txt`、`s3.json`、`s3b.json`、`s4.json`、`s4b.json`、`s4.json`（含 `thresholdRestore`）、`s5-state.json`、`s5a.json`、`s5a2.json`、`s5c.json`、`print-artifact.json`）
- **产物**：`/Users/tongbucke/.smartpack-f6-acceptance/downloads/steps-zh.csv`、`orders-import-template.csv`、`construction-print-formal.pdf`（852,643 B）
- **脚本**：`/Users/tongbucke/.smartpack-f6-acceptance/scripts/`（`lib.mjs`、`s1.mjs`、`s2a-part*.mjs`、`s2b-after-restart.mjs`、`s3-rbac.mjs`、`s3b-session-fix.mjs`、`s4-concurrency.mjs`、`s4b-thresholds.mjs`、`s4c-restore.mjs`、`s5a.mjs`、`s5a2.mjs`、`s5c.mjs`、`print-artifact.mjs`、`db-query.sh`）
