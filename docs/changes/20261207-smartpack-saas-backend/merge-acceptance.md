# F-6 合并验收记录（修复后复验）：发布清单重判、场景 2 全链路与双语/策略/409 复验

- **执行日期**：2026-12-19（Asia/Shanghai，13:00–14:05）
- **执行主机**：owner MacBook（Orca 配对服务器 `10.10.20.121`，macOS / Colima，Docker 29.10.1 / Compose v5.8.0，Node v24.15.0 / npm 11.12.1）
- **仓库 / 分支 / 复验基线 HEAD**：`cargo-load-planner` / `feat/smartpack-kd` / `fc5b22cb7b5314577639d7e7c03944916f82acc8`（`fix(20261207-smartpack-saas-backend): distinguish ORDER_ALREADY_SELECTED 409 copy, lock candidates under a selected order, and archive specs/learnings`）
- **前置修复提交（只读，不改动）**：`8a145d8`（D-1/D-5/D-7）、`6b6e48b`（D-2/D-3）、`42c9d19`（D-6）、`fc5b22c`（D-4/D-9）
- **任务**：F-6 修复后复验（只做复验取证与文档收口；**未修改任何业务代码、依赖、`deploy/`、`server/`、`src/` 或 CI**）
- **本轮改动文件**：`docs/changes/20261207-smartpack-saas-backend/merge-acceptance.md`（本文件，覆盖更新并保留下轮对比段）、`docs/changes/20261207-smartpack-saas-backend/tasks.md`、`docs/changes/20261207-smartpack-saas-backend/state.json`、`docs/changes/20261207-smartpack-saas-backend/progress.md`、`checklists/saas-release-checklist.md`（仅按 owner 决定将公制/英制项标为已移除/不适用）
- **总体结论**：
  - 发布清单 5 章节共 19 条：**通过 18 条、失败 0 条、未覆盖 0 条、已移除/不适用 1 条**（公制/英制切换，owner 于 2026-12-19 决定视为已移除；不再计入未覆盖/失败）。上一轮为 13 通过 / 5 失败 / 1 未覆盖。
  - 五组场景：**场景 2 本轮完整重跑通过**（真实指针拖拽 → 草稿坐标变化 → 保存 `v2` 与 `v1` 不同 → 回滚 `v1` → 选定 → 导出/打印）；场景 1/3/4/5 上一轮通过，本轮复验了与修复相关的关键路径与边界。详见 §4。
  - 策略（D-2/D-3）、双语（D-6）、409/候选锁定（D-4）、原生拒绝提示（D-5）、过期草稿后缀（D-7）均通过复验；D-9 归档与实库门禁复核通过。
  - **合并放行建议：可合并（放行）**。无阻断级遗留；残留均为非阻断观察/已知残余，列入 §6 与 §7。

> **脱敏声明**：本文不含任何真实密码、令牌、Cookie 值或私钥。所有账号、口令、数据库角色、组织、订单号、虚拟柜号均为现场合成的临时值，文中只记录属性、布尔与计数；验收结束后临时 `deploy/.env`、`deploy/certs/`、临时口令文件、备份转储与浏览器可执行文件/`node_modules` 均已删除。截图仅包含合成业务数据与合成用户名。

---

## 1. 本轮环境与执行方式

### 1.1 隔离生产栈与全新数据库

| 项 | 取值 / 实测 |
| --- | --- |
| Compose 项目 | `smartpack-f6-reverify`（独立网络 `smartpack-f6-reverify_smartpack-net` + 全新命名卷 `smartpack-f6-reverify_pg_data`；收尾 `down -v`） |
| 数据库 / 组织 | `POSTGRES_DB=smartpack_f6v`；`DEFAULT_ORG_CODE=GAC_F6V`（"F-6 Reverify Org"） |
| 非默认 DB 角色 | `POSTGRES_ADMIN_USER=sp_admin_f6v`、`POSTGRES_APP_USER=sp_app_f6v`（口令由 `openssl rand -hex` 现场生成，写入临时 `deploy/.env`，权限 `600`，`git check-ignore -v deploy/.env` → `.gitignore:9:.env`） |
| 入口 / TLS | `PUBLIC_HOST=localhost`、`WEB_HTTPS_PORT=8443`、`WEB_HTTP_PORT=8080`（仅绑定 127.0.0.1）、`TLS_CERT_DIR=./certs`、`COOKIE_SECURE=true` |
| 冷启动实测 | `COMPOSE_PROJECT_NAME=smartpack-f6-reverify PUBLIC_HOST=localhost bash deploy/deploy.sh` → **exit 0**（共两次全新卷冷启动均 exit 0）；`postgres`/`api`/`web` 均 `healthy`；HTTPS 探针不跳过证书校验。 |
| 入口复测 | `curl --cacert deploy/certs/tls.crt https://localhost:8443/api/v1/health` → 200 `{"status":"ok","db":"connected"}`，响应含 `strict-transport-security: max-age=31536000; includeSubDomains`；`GET /` → HTTP/2 200 且含 HSTS；`http://127.0.0.1:8080/api/v1/health` → **426** `{"error":{"code":"HTTPS_REQUIRED","message":"Production API requires HTTPS"}}`。 |
| 应用角色 / RLS | `sp_app_f6v`：`super=false, bypassrls=false, createdb=false, createrole=false, inherit=false, login=true`；19 张表，`relrowsecurity=17 / relforcerowsecurity=17`，`pg_policies=17`。 |
| 最终阈值 / 规格 | 阈值恢复为 `300|1000|5|20`（`maxPalletsPerSolve|maxCsvRows|maxCsvFileMb|maxPlanVersions`）；`20GP.unitLengthLoadKgPerM=4500`（原值）。 |
| 备份可恢复 | `pg_dump --no-owner --no-privileges` → exit 0（790,541 B）；恢复到临时库 `f6v_restore_check` exit 0；两库计数一致：`19 表 | orders=8 | plans=27 | versions=33 | units=75 | audit=62`；随后已 `DROP` 并删除备份文件。 |

**实库 PostgreSQL 16 门禁（P0-1 做法：全新实例 + 全新空库 + 全新非特权角色）**

| 项 | 取值 / 实测 |
| --- | --- |
| 容器 | `postgres:16-alpine`，`PostgreSQL 16.16 on aarch64-unknown-linux-musl`，`127.0.0.1:55433`（独立于 Compose 栈；收尾已 `docker rm -f -v`） |
| 全新库 / 全新角色 | `smartpack_f6v_test_20261219_1300`（迁移前 `pg_tables=0`）；`smartpack_app_f6v_20261219_1300`（`rolsuper=f, rolbypassrls=f, rolcreatedb=f, rolcreaterole=f, rolinherit=f, rolcanlogin=t`） |
| 迁移 | `NODE_ENV=test DATABASE_ADMIN_URL=… npx tsx server/db/migrate.ts` → `Applied migrations: 0001_init.sql`，**exit 0**；迁移后 19 表 / `schema_migrations` 1 行 |
| 授权 | 按 `0001_init.sql:415-423` 与 `deploy/postgres-init.sql` 等价补齐 `CONNECT` / `USAGE` / DML / 序列与默认权限（新角色名非写死的 `smartpack_app`） |
| 实库套件 | 7/7 文件全数执行 **44 passed / 0 failed / 0 skipped**，**exit 0**：`rls 6/6`、`auth.concurrency 4/4`、`orders.active-plan-lock 2/2`、`orders.concurrency 4/4`、`plans.occupancy 5/5`、`plans.solve 19/19`、`units.safety 4/4` |
| 设置 `TEST_DATABASE_*` 的全量 `npm test` | **Test Files 60 passed (60) / Tests 669 passed (669) / 0 skipped**，**exit 0** |

### 1.2 真实浏览器与 WebGL（全部装在仓库之外）

| 项 | 取值 |
| --- | --- |
| 工作目录 | `/Users/tongbucke/.smartpack-f6-reverify`（仓库外；收尾已删除 `pw-browsers/`、`node_modules/`、`secrets/`；保留 `shots/`、`results/`、`downloads/`、`scripts/`） |
| 浏览器驱动 | `playwright@1.66.1`（临时目录 `npm install`；**未修改仓库 `package.json` / `package-lock.json`**） |
| 浏览器 | Chrome for Testing **161.0.8219.4**（Playwright chromium v1260），`channel: 'chromium'`，`headless: true` |
| WebGL | WebGL 2.0 / ANGLE SwiftShader（软件渲染），启动参数 `--ignore-gpu-blocklist --enable-unsafe-swiftshader --use-angle=swiftshader` |
| 上下文 | `ignoreHTTPSErrors: true`（仅浏览器访问自签 `localhost:8443`；证书链另以 `curl --cacert` 验证）；`locale: zh-CN`，视口 1440×900；EN 通过应用内语言按钮切换 |
| 本轮浏览器运行 | 9 个脚本/10 次运行（`r1`、`r2`、`r2b`、`r3`、`r3b`、`r4`、`r4b`、`r4c`、`r5`），**0 条 `WebGL context lost`、0 `pageErrors`、0 `requestfailed`**；控制台仅有既有 `THREE.Clock`（26 次）与 SwiftShader `ReadPixels` 提示（36 次）及预期 4xx 响应 |

### 1.3 验收数据摘要（合成，全 ASCII 业务数据）

- 账号：`admin`（BIZ_ADMIN，首次登录强制改密）、`planner_f6v`（LOAD_PLANNER，仅 `GAC_AION`，首次登录强制改密）。
- 订单：`F6V-CSV-001`（12 托，常规致密订单，SQL 级与脚本均用同形数据）、`F6V-TAIL-001`（14 托 × 2,000 kg，尾柜降型对照）、`F6V-HEAVY-001`（1 托 4,800 kg，不可行对照）、`F6V-CSV-003`（12 托，候选锁定/409 对照）、`F6V-CSV-Q002`（6 托，RFC-4180/公式注入往返）、`F6V-EN-PALLET-002`（12 托，EN 托盘上限与浏览器/服务端一致性对照）。另 `F6V-CSV-Q001`（首次脚本失败前的同形导入）未被任何断言引用。
- 方案：`SP-7df2-01/02/03`（MIXED 默认策略；`SP-7df2-02` MIN_TEU 40GP 推荐，本轮场景 2 全链路对象）、`SP-7b7f-01/02/03`（SINGLE 仅 40HQ）、`SP-f302-01/02/03`（尾柜降型开）、`SP-f3a9-01/02/03`（尾柜降型关）、`SP-6766-01/02/03`（不可行）、`SP-e08b-01/02/03`（F6V-CSV-003 候选锁定）、`SP-3660-01`（CSV 往返导出）、`SP-43f6-01/02/03`（F6V-EN-PALLET-002 一致性）。

---

## 2. 门禁四项与实库套件（本轮实测退出码）

| 命令 | 退出码 | 实测输出摘要 |
| --- | --- | --- |
| `npm run typecheck` | `0` | `tsc --noEmit && tsc -p tsconfig.server.json --noEmit` 通过 |
| `npm test`（未设 `TEST_DATABASE_*`） | `0` | `Test Files 54 passed | 6 skipped (60)`；`Tests 628 passed | 41 skipped (669)`；跳过数与本轮基线 **41** 一致，未放宽/跳过断言 |
| `npm run build` | `0` | `✓ built in 309ms`（仅 chunk 体积提示） |
| `npm run build:server` | `0` | `dist-server/index.mjs`、`dist-server/packingWorkerEntry.mjs`（73.7kb）构建完成 |
| `npm test`（设置 `TEST_DATABASE_*`，全量） | `0` | `Test Files 60 passed (60)`；`Tests 669 passed (669)`；跳过 0 |
| 7 个 `*.integration.test.ts` 实库套件（JSON 报告） | `0` | `total 44 / passed 44 / failed 0 / pending 0`（逐套件见 §1.1） |
| `npm ci --dry-run` | `0` | lock 与 `package.json` 一致；`git diff HEAD -- package.json package-lock.json` 为空 |

---

## 3. 修复后逐项复验

### 3.1 场景 2 全链路（真实指针拖拽 → 保存 v2 → 回滚 v1 → 选定 → 导出/打印）—— **通过**

对象：`F6V-CSV-001`（12 托）默认策略推荐方案 `SP-7df2-02`（MIN_TEU，40GP，12 托，初始 v1 `INITIAL_SOLVE`）。

| 步骤 | 实测结果 | 截图 |
| --- | --- | --- |
| 工作台 v1 | 绑定 `SP-7df2-02`，状态 `CANDIDATE`、`v1`，无「无可行方案」横幅；`loading_plan_versions` v1 `INITIAL_SOLVE` md5 `be03d84361f7383457ab015cfae504ca`；容器 SHA-256 `f440c7d17b68f2a2ac85c11b8fad446ee55d1512c28c9ce3ca362a3965c6ee22` | `r2-01-workbench-v1.png` |
| 真实指针拖拽（拒绝 + 接受） | 悬停命中 `F6V-CSV-U02`（C 级，1.25×1.00×0.95 m，820 kg，tooltip）。第 1 次 `dx=+100`：原生拖拽提示出现 `Esc`，松手被拒且 **SmartPack 界面显示原生 toast** `无法将 F6V-CSV-U02 · KD Drive Unit Pallet 02 放在此处：底部支撑率仅 35 %（需至少 80 %）`（D-5 复验通过），明细未变；第 2 次 `dx=-100`：落点合法，明细坐标变化（该托 `(5925, 184, 0)` → `(2700, 0, 950)`，layerNo 1→2，loadStepNo 7→5），左侧出现「未保存」，选中面板 `坐标 (2700, 0, 950) mm` | `r2-02-drag-in-progress.png`、`r2-03-draft-dirty.png` |
| 保存 → v2 | `PUT /api/v1/plans/:id/draft` → **200**，toast `已保存并校验 3D 方案（当前版本 v2）`；`currentVersionNo=2`，版本列表 `2:EDIT_3D, 1:INITIAL_SOLVE`；v2 容器 SHA-256 `e18e5fb35fbbdf6ebb6e9c6f2c2def9bab73f640cebefd05d6f8d415f7c75f94` ≠ v1；**v2 落库坐标与浏览器草稿一致**（`2700, 0, 950`）；DB `containers_json` md5：v1 `be03d84361f7383457ab015cfae504ca` → v2 `4b4a29871a4b8ec734c517b72a31e87c`（**不同**）；唯一变更托盘 `F6V-CSV-U02` | `r2-04-saved-v2.png` |
| 历史版本 → 回滚 v1 | 版本弹窗列出 v1 `初次算柜` / v2 `3D 微调`；对 v1 点击「一键回滚」→ **200**，toast `已回滚至版本 v1（当前最新 v3）`，`currentVersionNo=3`；版本 `3:ROLLBACK, 2:EDIT_3D, 1:INITIAL_SOLVE`；回滚后容器与 v1 深度相等 `rolledContainersMatchV1=true`；DB v3 md5 `be03d84361f7383457ab015cfae504ca` 与 v1 相同 | `r2-05-versions-modal.png`、`r2-06-after-rollback-v1.png` |
| 选定（锁定只读） | `POST /select` → **200**，`planStatus=SELECTED`，`currentVersionNo=4`（版本 `4:SELECT`），toast `已中选并生成待作业虚拟柜`，虚拟柜号 `VCTN-df2-02-01`；锁定横幅「已进入锁定只读模式」；保存/选定/移出按钮数均为 0，柜型下拉 `40GP disabled=true`；直接 `PUT /draft` → **409 `PLAN_LOCKED`** `当前方案状态为 SELECTED，已锁定只读` | `r2-07-selected-locked.png` |
| 导出步骤表 CSV | UI 下载 `SmartPack_装柜步骤_VCTN-df2-02-01_40GP.csv`（2,543 B，20 行，数据行 19，表头含 `VCTN-df2-02-01`/`40GP`/`20.21%`）；`?lang=en` → 200 `text/csv; charset=utf-8`，20 行，表头 `SmartPack Container Loading Guide,Virtual Container:,VCTN-df2-02-01,…` 无 CJK | `r2-08-export-steps.png`、产物 `downloads/steps-zh.csv` |
| 打印/导出路径 | 「打印施工图」预览可见（标题/虚拟柜号/步序/现场核对，12 托盘）；点「打印 / 导出 PDF」在 `window.print()` 调用瞬间捕获独立打印宿主 `#smartpack-print-root`：`hostChildCount=1`、`hostHtmlLen=7623`、含标题/虚拟柜号/订单号 `F6V-CSV-001`/托盘号；打印结束宿主清空 `hostLenAfterPrint=0`；将同一捕获 DOM 回填后 `root display:none`、`hostDisplay=block`、`sheetCount=1`、表格 12 行，生成 PDF **837,111 B** | `r2-09-print-preview.png`、`r2-10-print-media-sheet.png`、产物 `downloads/construction-print-formal.pdf`（几何界面下 `page.pdf` 直接产物为临时/无效，正式产物以回填捕获宿主生成，与上一轮同法） |

### 3.2 策略复核（D-2 / D-3）—— **通过**

均经真实 UI 策略弹窗发起 `POST /api/v1/plans/solve`（请求体原样携带策略并落 `strategy_snapshot_json`，DB 抽查 13 条记录与 UI 选项一致）。

| 场景 | 实测候选（策略 → 柜型 / 硬失败 / 推荐） | 结论 |
| --- | --- | --- |
| 默认 MIXED + 尾柜降型，`F6V-CSV-001` 12 托常规订单 | `SP-7df2-01` MAX_UTIL → `40HQ`；`SP-7df2-02` MIN_TEU → `40GP`（**推荐**）；`SP-7df2-03` BALANCED → `40HQ`。三套 `unplacedCount=0`、硬失败 0、均无 20GP（试探 20GP 因 `FLOOR_LOAD` 回退主选柜型并记 WARN 轨迹）；toast `服务端算柜完成，已生成 3 套候选方案并推荐 SP-7df2-02`；工作台无「无可行方案」横幅 | **通过**（至少一套可行候选且恰 1 套推荐；`toast` 与 `isRecommended` 一致） |
| `containerMode=SINGLE`（同一 12 托订单） | `SP-7b7f-01` MAX_UTIL / `SP-7b7f-02` MIN_TEU / `SP-7b7f-03` BALANCED **全部 `40HQ`**；硬失败 0；无 `尾柜降柜型` 轨迹；恰 1 套推荐（`SP-7b7f-01`）；`strategySnapshot.containerMode='SINGLE'` | **通过** |
| `allowTailDowngrade=true`（默认，`F6V-TAIL-001` 14×2000 kg） | 三套候选尾柜均为 `20GP`：`SP-f302-01` 40HQ+20GP、`SP-f302-02` 40GP+20GP、`SP-f302-03` 40HQ+20GP；`strategySnapshot.allowTailDowngrade=true`；因主柜 `FLOOR_LOAD` 硬失败，`isRecommended` 全 false，toast 诚实提示「均存在硬约束失败…无可行方案」 | **通过（对照基线）** |
| `allowTailDowngrade=false`（同一 14×2000 kg 订单） | 所有候选类型均不降型：MAX_UTIL `40HQ+40HQ`、MIN_TEU `40GP+40GP`、BALANCED `40HQ+40HQ`；每套柜型唯一、无 20GP、无 `尾柜降柜型` 轨迹；`strategySnapshot.allowTailDowngrade=false` | **通过（对三套候选全部生效）** |
| 不可行订单 `F6V-HEAVY-001`（1 托 4,800 kg） | 三套均 `FLOOR_LOAD` 硬失败（4,800 kg/m > 4,500 kg/m）、`isRecommended` 全 false；toast `服务端算柜完成，已生成 3 套候选方案，但均存在硬约束失败或未装托盘，无可行方案`（不含「推荐」与方案号）；工作台显示「无可行方案…」横幅 | **通过（诚实提示，D-3 一致）** |

证据：`results/r1-setup.json`、`shots/r1-03-default-strategy-modal.png`、`r1-04-workbench-after-default-solve.png`、`r1-05-single-40hq-strategy-modal.png`、`r1-06-tail-downgrade-off-strategy-modal.png`、`r1-07-infeasible-no-feasible-banner.png`。

### 3.3 EN 双语抽查（D-6）—— **通过（主界面与三类错误零 CJK；残余见 §6 N-2）**

CJK 扫描口径：对 `main` / 弹窗 `dialog` 文本逐行统计 `[\u4e00-\u9fff]`；业务数据全部为 ASCII，品牌名/角色名等走 i18n；页头语言切换按钮在 EN 下有意显示 `中文`（不算残留）。

| 抽查对象 | CJK 行数 | 关键结果 | 截图 |
| --- | ---: | --- | --- |
| 订单页主区（EN） | 0 | 表头/按钮/空态全英文；页头语言按钮 `中文` | `r4-01-en-orders.png` |
| CSV 导入弹窗（EN） | 0 | 标题、限制说明、下载模板、选择文件、开始/关闭按钮全英文 | `r4-02-en-csv-modal.png` |
| 新建订单弹窗（EN） | 0 | 字段、默认目的国/航线、Cancel/Create 全英文 | `r4-03-en-order-modal.png` |
| 工作台主区（EN） | 0 | 状态 `SELECTED`、锁定横幅、视图切换、柜型/图例/三态体检/加固建议/明细表全英文；页头仅语言按钮 `中文`（1 行） | `r4-04-en-workbench.png` |
| 管理后台（EN） | 0 条 UI 文案（1 行为库内数据：预置管理员显示名 `系统管理员`） | 页签/表头/阈值表单/审计表全英文 | `r4-06-en-admin-page.png` |
| 规则轨迹弹窗（EN） | **14（已知残余）** | 引擎 `ruleHits.ruleName/action` 仍为中文（`Step 1 · 数据预校验` 等）；记入 §6 N-2 | `r4-05-en-rule-trace-modal.png` |

**三类上限错误（EN，客户端按错误码 + 实测/限值生成，均保留错误码与数值且无 CJK）**

| 错误 | HTTP / 服务端错误码 | 界面/提示原文（实测） | 断言 | 截图 |
| --- | --- | --- | --- | --- |
| CSV 行上限（阈值临时调至 10，上传 12 行） | 400 `CSV_ROWS_EXCEEDED` | 弹窗：`CSV_ROWS_EXCEEDED · Single import has 12 rows, exceeding the system limit of 10 rows; split the file and import again` | 含错误码、12、10；错误行与整个弹窗无 CJK；阈值已恢复 1000 | `r4-07-en-csv-row-limit.png` |
| CSV 文件体积（5.3 MB > 5 MB） | 413 `CSV_FILE_TOO_LARGE` | 弹窗：`CSV_FILE_TOO_LARGE · CSV file size exceeds the system limit of 5 MB` | 含错误码、5 MB；无 CJK | `r4-08-en-csv-too-large.png` |
| 托盘上限（阈值临时调至 10，12 托订单算柜） | 400 `PALLET_LIMIT_EXCEEDED` | toast：`PALLET_LIMIT_EXCEEDED · This batch has 12 pallets to solve, exceeding the system limit of 10 pallets; solve in smaller batches` | 含错误码、12、10；无 CJK；阈值已恢复 300 | `r4-10-en-pallet-limit.png` |
| （附）CSV 缺列 | 400 `CSV_MISSING_COLUMNS` | 弹窗：`CSV file is missing required columns` | 无 CJK | `r4-09-en-csv-missing-columns.png` |

**英文会话下结构化错误（保留订单/柜号与限值）**

- `ORDER_ALREADY_SELECTED`（对已选定订单 `F6V-CSV-001` 发起算柜）：`Selected order(s) already locked by a selected plan (F6V-CSV-001); void the existing plan first` — 无 CJK，保留订单号（`r4-11-en-order-already-selected.png`）。
- `HARD_CONSTRAINT_FAILED`（临时将 20GP 地板限值降至 500 kg/m 后在尾柜 `20GP` 容器旋转并保存）：服务端返回 422，详情 `containerSeq=1, containerCode=40HQ, FLOOR_LOAD 6,956.92 kg/m / ≤ 4,500 kg/m`（服务端先对 #1 40HQ 复验）；toast `Container #1 (40HQ) failed hard constraint checks: Floor Load (6,956.92 kg/m, limit ≤ 4,500 kg/m)` — 无 CJK，保留柜号/序号、实测与限值；规格已恢复 4500（`r4-12-en-hard-constraint.png`）。

**业务 CSV 往返（RFC-4180 + 公式注入中和）**：`F6V-CSV-Q002` 导入 6 托，导入后落库原名逐字保留：`KD Assy, bracket "A"`、`=SUM(1,2) inject`、`+1+2 cmd`、`-2-3 cmd`、`@cmd`、`KD line1\nline2`（含引号/逗号/嵌入换行）。`SINGLE` 求解并选定 `SP-3660-01` 后导出 `steps.csv?lang=zh|en`（zh 1,478 B / en 1,519 B，均 15 行）：原文含 `"KD Assy, bracket ""A"""`、`"'=SUM(1,2) inject"`、`'+1+2 cmd`、`'-2-3 cmd`、`'@cmd`、`"KD line1\nline2"`；自写 RFC-4180 解析器还原的 6 个货物名称集合在 zh/en 均等于预期（公式前缀加 `'`、引号/逗号/换行原样往返）。证据：`results/r4-en-errors.json`、`results/r4b-en-errors.json`（`roundTripRecheck`）。

### 3.4 409 / 候选锁定文案复核（D-4）—— **通过（含观察 N-3）**

| 验收点 | 实测 | 结论 |
| --- | --- | --- |
| 无锁定候选可编辑 | `F6V-CSV-003` 候选 `SP-e08b-03`（BALANCED, 40HQ）在订单未选定前可编辑：状态 `CANDIDATE`、保存按钮 1 个、无锁定横幅；移出 1 托后 `未保存` 出现，`sessionStorage` 生成 `smartpack:draft:…` 备份 | 基线正常 |
| 另一窗口选定同订单推荐方案 | `POST /plans/SP-e08b-02/select` → 200 `SELECTED`；同任务兄弟候选 `SP-e08b-03` 变为 `UNSELECTED`、`version 1→2`（容器未变） | 服务端锁定生效 |
| 新鲜上下文打开被锁定候选 | 横幅：`订单 F6V-CSV-003 已选定装柜方案，当前候选方案为只读，无法编辑或保存；请先作废原方案后再操作。` 视口提示：`该订单已选定方案，当前仅可查看（请先作废原方案）`；保存/选定/移出按钮数均 0；柜型下拉禁用；画布拖拽后明细无变化（`rowsChanged=false`） | **通过（准确原因，非通用文案）** |
| 陈旧窗口（选定前已打开）尝试保存 | 服务端返回 **409 `OPTIMISTIC_LOCK_CONFLICT`**（非 `ORDER_ALREADY_SELECTED`，因 `select` 事务先将兄弟候选 `version+1`）；toast `保存冲突：他人已更新此方案，本地修改已备份至浏览器草稿`，横幅 `版本冲突：数据已被他人更新，请刷新最新数据后重试（您当前的 3D 修改已自动备份至浏览器草稿）`；草稿备份保留；失败保存未改动候选版本/容器（version 仍 2，容器哈希不变） | **观察 N-3**：该竞态属真实版本冲突，通用乐观锁文案与事实一致；点击「刷新为服务端最新」后转为上述专用只读锁定横幅（`r3-03-b-refreshed-candidate-locked.png`） |
| 直接对锁定候选提交草稿（携带当前 `expectedVersion`） | `PUT /plans/SP-e08b-03/draft` → **409 `ORDER_ALREADY_SELECTED`** `订单 F6V-CSV-003 已选定装柜方案，请先作废原方案后再操作`（准确文案，保留订单号与原因） | **通过** |
| 客户端 `ORDER_ALREADY_SELECTED` 专属 toast 映射 | 单测 `src/smartpack/orderSelectedConflict.test.ts`（5 例）通过；`resolveConflictToastKey` 按 `err.code` 分流，`OPTIMISTIC_LOCK_CONFLICT` 保持通用文案 | **通过（单测）** |

证据：`results/r3-lock-409.json`、`shots/r3-01-b-candidate-edited.png`、`r3-02-stale-409-after-selection.png`、`r3-03-b-refreshed-candidate-locked.png`、`r3-04-fresh-candidate-locked.png`。

### 3.5 D-5 / D-7 抽查 —— **通过**

- **D-5 原生 toast**：`r2` 拖拽被拒时 SmartPack 页面出现原生 toast `无法将 F6V-CSV-U02 · KD Drive Unit Pallet 02 放在此处：底部支撑率仅 35 %（需至少 80 %）`（`results/r2-drag-chain.json` → `draftEdit.dragAttempts[0].nativeToast`）。
- **D-7 会话过期草稿后缀**：在候选方案（`F6V-TAIL-001`，任务 `TASK-56896641-f3a9`）移出 1 托产生脏草稿与 `sessionStorage` 备份后，将 `sp_access_token`/`sp_refresh_token` 置为无效；点击保存 → 401，返回登录页，提示为 `登录态已失效或过期，请重新登录（未保存的 3D 草稿已自动保留）`；草稿备份仍在 `sessionStorage`。证据：`results/r3b-d7.json`、`shots/r3b-01-dirty-draft-before-expiry.png`、`r3b-02-session-expired-draft-notice.png`。

### 3.6 浏览器拖拽判定与服务端复验一致性（清单 §2）—— **通过（含观察 N-1/N-5）**

- 合法拖拽：见 §3.1，浏览器草稿坐标与服务端落库一致（`2700, 0, 950`），硬约束通过并生成 v2。
- 承重非法拖拽（`F6V-EN-PALLET-002` / `SP-43f6-02`，B 级托盘 `F6V-PLT2-U01` 拖到 B/C 级托盘上方）：原生拖拽落手后，SmartPack 写回即标注与服务端同源的 `validateUnitMove` 结论，工作台显示阻断横幅：`当前候选方案存在作业资格阻断项…逐托盘物理校验(F6V-PLT2-U01：承重冲突：B 级不可叠放在 B 级 (F6V-PLT2-U11) 上方；承重冲突：B 级不可叠放在 C 级 (F6V-PLT2-U04) 上方 / 全部托盘通过)`；保存 → **422 `PHYSICAL_VALIDATION_FAILED`** `第 1 柜托盘 F6V-PLT2-U01 违反物理约束：承重冲突：B 级不可叠放在 B 级 (F6V-PLT2-U11) 上方`，toast `托盘摆放存在越界、干涉或承重物理校验失败`；方案版本仍 1、容器 SHA 与 DB md5 未变。
- 观察：横幅同时出现一条多余的 `硬约束(当前输入与方案快照不一致：规则输入 / 与当前规则输入一致)`（原因为草稿校验项写入 `PHYSICAL_VALIDATION` 而当前输入复算不含该项），记入 §6 N-1。证据：`results/r5-consistency.json`、`shots/r5-01-browser-physical-blocker-banner.png`、`r5-02-physical-save-422.png`。

---

## 4. 发布清单逐项重判（`checklists/saas-release-checklist.md`）

> 判定口径：通过 / 失败 / 未覆盖 / 已移除（不适用，不计入失败或未覆盖）。本轮总计 19 条：**通过 18、失败 0、未覆盖 0、已移除 1**（上一轮：13 通过 / 5 失败 / 1 未覆盖）。

### §1 构建、类型与测试门禁（阻断级）—— 3/3 通过

| 条目 | 上一轮 | 本轮结论 | 证据 |
| --- | --- | --- | --- |
| 四道本地门禁 | 通过 | **通过** | §2：typecheck `0`、test `0`（628 passed / 41 skipped，与基线一致）、build `0`、build:server `0`；未放宽/跳过断言 |
| 实库 PostgreSQL 16 集成测试（非特权 `NOBYPASSRLS` 角色） | 通过（引用 P0-1） | **通过（本轮实测）** | §1.1：全新 PG16.16 空库/全新角色；7/7 套件 44/44；全量 `npm test` 60 文件 / 669 用例 / 0 跳过；`42501/409/422` 断言在 `rls.integration.test.ts` 通过 |
| `git status` 无残留、依赖 lock 同步、`npm ci` 可复现 | 通过 | **通过** | 收尾后仅本轮 5 个文档/清单文件有改动；`package.json`/`package-lock.json` 未改（`git diff` 空）；`npm ci --dry-run` exit 0；`deploy/.env`、`deploy/certs/` 已删除；`release/` 保持忽略 |

### §2 物理同源、全栈 API 与业务 CSV 往返（阻断级）—— 4 通过 / 1 已移除

| 条目 | 上一轮 | 本轮结论 | 证据 |
| --- | --- | --- | --- |
| 纯计算层保持纯 TS、公制统一 | 通过 | **通过** | 本轮未触碰 `src/domain|physics|rules|packing|sim` 与 `engine.ts`；`i18n.test.ts`/`engine.test.ts` 等 Node 套件通过；`server` 未改动 |
| 坐标转换收口 `coords.ts` 且浏览器拖拽约束与服务端保存/算柜复验一致 | 失败（D-1） | **通过** | §3.1 真实拖拽落库 v2（草稿坐标 = 落库坐标）且 v2≠v1；§3.6 承重非法拖拽浏览器阻断原因与服务端 422 原因同源一致；合法拒绝也显示原生 toast。观察 N-1/N-5 不改变判定 |
| 业务 CSV 往返（错误提示、步骤表 zh/en、RFC-4180、公式中和） | 通过 | **通过（本轮实测）** | §3.3 往返：引号/逗号/换行 + `= + - @` 前缀导入原名保留、导出中和/转义、zh/en 解析一致；缺列/超行/超体积错误（EN，§3.3；zh 上一轮）；模板下载 586 B / 21 列一致；引擎单测覆盖 `\t`/`\r` |
| 五组端到端场景验收通过 | 失败（场景 2） | **通过** | 场景 2 本轮完整重跑通过（§3.1）；场景 1/3/4/5 上一轮通过，本轮复验与修复相关路径见 §5 |
| 切换公制 / 英制（Metric / Imperial） | 未覆盖（入口不存在） | **已移除 / 不适用** | owner 于 2026-12-19 决定：产品侧已确认该能力不在当前版本范围内、验收入口不存在；清单已标注「已移除 / 不适用」并写明依据；**不计入未覆盖/失败**；工程侧不实现切换器 |

### §3 中英双语与 3D 视口稳定性 —— 3/3 通过（含残余说明）

| 条目 | 上一轮 | 本轮结论 | 证据 |
| --- | --- | --- | --- |
| 中英文完整、无硬编码业务文案、`i18n.test.ts` 通过；英文 `ORDER_ALREADY_SELECTED`/`HARD_CONSTRAINT_FAILED` 保留编号与限值 | 部分失败（D-6） | **通过（残余 N-2 不阻断）** | §3.3：订单页/CSV 弹窗/新订单弹窗/工作台主区/管理后台 UI 0 条 CJK；三码上限错误英文且含错误码+限值；`ORDER_ALREADY_SELECTED` 保留订单号、`HARD_CONSTRAINT_FAILED` 保留柜号/序号与限值；`i18n.test.ts`、`englishUiCopy.test.ts` 通过。已知残余：规则轨迹弹窗中引擎规则名/动作仍中文（N-2） |
| 连续工作台操作 10+ 次无 `WebGL context lost`；缓存与 `.dispose()` | 通过 | **通过** | §1.2：本轮 9 脚本/10 次运行、12+ 次工作台装载与 20+ 次交互（拖拽/拒绝/保存/回滚/选定/打印/候选切换/锁定拖拽），**0 条 `WebGL context lost`、0 `pageErrors`**；仅既有 `THREE.Clock` 与 SwiftShader 提示；场景层缓存/释放代码本轮未改（仅 `ViewportOverlay` 文案 i18n），缓存/`.dispose()` 审计沿用上一轮 review-13 |
| 超大 CSV、超限算柜批次、Worker 超时双语提示并回收任务状态、无孤立 `RUNNING` | 部分失败/未覆盖（D-6） | **通过（Worker 超时由实库套件覆盖，未在浏览器强制触发）** | 本轮 EN：`CSV_ROWS_EXCEEDED`（12/10）、`CSV_FILE_TOO_LARGE`（5 MB）、`PALLET_LIMIT_EXCEEDED`（12/10）均带错误码与数值、无 CJK（§3.3）；zh 上一轮；`solve_tasks` 9/9 `COMPLETED`、无 `RUNNING`；`plans.solve.integration.test.ts` 19/19（含超时与任务回收）；`SOLVE_TIMEOUT` zh/en 键存在 |

### §4 私有化部署、认证鉴权与数据库安全（阻断级）—— 4/4 通过

| 条目 | 上一轮 | 本轮结论 | 证据 |
| --- | --- | --- | --- |
| 非默认凭据与 TLS 就绪（随机强口令、证书挂载、`COOKIE_SECURE=true`、安全头） | 通过 | **通过** | §1.1：临时 `.env` 随机 hex 口令（`deploy.sh` 占位符校验通过）；`deploy.sh` 全新卷冷启动 exit 0；HTTPS `--cacert` 健康 200 且含 HSTS；HTTP API 426；`COOKIE_SECURE=true`。Cookie 属性与 CORS 固定源上一轮实测，`deploy/` 本轮未改 |
| 双层租户与权限隔离（`rolsuper=false`/`rolbypassrls=false`；RLS；不信任前端参数；审计） | 通过 | **通过** | §1.1：`sp_app_f6v` 角色属性；RLS enabled/forced/policies = `17|17|17`；实库 `rls.integration.test.ts` 6/6（42501、跨租户、409/422 持久化）；浏览器 RBAC 矩阵上一轮；`audit_logs` 持续写入（最终 62 行） |
| 脱敏与产物安全（无真实数据/私钥/内网地址；`release/` 未跟踪） | 通过 | **通过** | 截图/结果仅合成数据；`release/` 由 `.gitignore:7` 忽略；`deploy/.env`（`.gitignore:9`）与 `deploy/certs/` 已删除；备份转储已删除；`dist/`/`dist-server/` 未含服务端密钥变量名（沿用上一轮扫描，本轮构建产物结构未变） |
| 容器健康与冷启动（`deploy.sh`） | 通过 | **通过** | 本轮两次全新卷 `deploy.sh` 均 exit 0，postgres/api/web 全部 `healthy`，HTTPS 探针通过；`/api/v1/health` → `ok / connected` |

### §5 数据库迁移与回滚预案（阻断级）—— 4/4 通过

| 条目 | 上一轮 | 本轮结论 | 证据 |
| --- | --- | --- | --- |
| 前向迁移已审阅、幂等可重入；生产 `pg_dump` 可读可恢复 | 通过 | **通过** | `0001_init.sql` 本轮在全新库迁移一次 exit 0（`schema_migrations` 1 行，19 表）；`pg_dump` 790,541 B → 恢复临时库 exit 0，计数一致（`19 表|8|27|33|75|62`）；`migrate.test.ts` 通过 |
| `migrate.ts` 生产 `--down` 硬拦截；非生产回退有锁/空表校验 | 通过（测试） | **通过（测试）** | `server/db/migrate.test.ts`、`deploy-script.test.ts` 在本轮门禁通过；未对生产库执行 `--down` |
| 线上回滚手册（停流→回退镜像/提交→必要时 `pg_dump` 恢复→健康检查） | 通过 | **通过** | 清单流程保留；本轮再次实测备份可完整恢复，可支撑回退步骤 |
| 复审与复利归档（复审报告 + `docs/specs/` 与 `docs/learnings/`） | 失败（D-9） | **通过** | 复核 `docs/specs/smartpack-backend.md`（159 行）、`docs/specs/smartpack-3d-workbench.md`（159 行）、`docs/learnings/smartpack-engine-and-workbench.md`（23 行）、`docs/learnings/smartpack-backend-and-deploy.md`（34 行）均存在且内容到位（职责边界、不变量、契约、经验与证据链接）；复审报告 `review-01…13` 齐备 |

---

## 5. 五组端到端场景逐项结论（`proposal.md:123-128`）

| 场景 | 本轮 / 证据来源 | 结论 |
| --- | --- | --- |
| **场景 1（一键部署与空库初始化）** | 本轮：全新卷 `deploy.sh` 两次 exit 0、3 容器 healthy、空库 + `admin` 首次登录强制改密并成功改密、planner 账号创建（`r1-01`）、HTTPS 健康/426/HSTS；演示数据 seed 与空态引导、1280×720 视口沿用上一轮（`deploy/` 与本轮修复未触碰该链路） | **通过** |
| **场景 2（全链路持久化与版本管理闭环）** | 本轮完整重跑 §3.1：`F6V-CSV-001` 导入 12 托 → 默认策略算柜 3 候选（推荐 `SP-7df2-02`）→ 真实拖拽（拒绝+接受）→ 草稿坐标变化 → 保存 `v2`（v1/v2 容器 SHA 与 DB md5 均不同）→ 历史回滚 `v1`（v3 与 v1 深度相等）→ 选定（v4 `SELECTED`，锁定只读、`PLAN_LOCKED` 409）→ 步骤表 CSV（zh/en）→ 打印预览/独立打印宿主/PDF（837,111 B）；草图/刷新/重登/重启留存见上一轮（选中/回滚/持久化服务端路径未改） | **通过** |
| **场景 3（认证、RBAC 与双层越权拦截）** | 本轮：全新角色/库实库 `rls.integration.test.ts` 6/6（42501 跨租户写入被拒、409/422 持久化）、`auth.concurrency` 4/4（刷新原子轮换），角色属性与 RLS `17|17|17`；planner 仅 `GAC_AION` 且无管理后台页（`r1`）；浏览器 RBAC 矩阵、伪造组织/角色参数、改密旧会话失效、旧 refresh 重放 401 沿用上一轮（`server/` 未改） | **通过** |
| **场景 4（并发乐观锁与阈值即时生效）** | 本轮：阈值 `maxCsvRows→10` 后 12 行导入立即 400 `CSV_ROWS_EXCEEDED`、`maxPalletsPerSolve→10` 后 12 托算柜立即 400 `PALLET_LIMIT_EXCEEDED`，随后均恢复；陈旧窗口保存收到乐观锁 409 且草稿备份保留、服务端方案未被覆盖（§3.4）；双窗口并发（A 保存 v4 / B 基于 v3 409）与「刷新为服务端最新」沿用上一轮 | **通过** |
| **场景 5（异常流与 3D 视口稳健性）** | 本轮：EN 错误路径（缺列/超行/超体积/托盘上限/订单已选定/硬约束）清晰无 CJK；会话过期返回登录页并提示草稿已保留（D-7）且备份保留；非法承重拖拽在浏览器阻断并被服务端 422 拒绝；工作台多轮操作无 `WebGL context lost`/`pageErrors`；中文非法 CSV、并发重复算柜 `SOLVE_ALREADY_RUNNING`、断网、草稿恢复、32 次视口操作沿用上一轮（本轮修复仅触及 D-1/D-5/D-7 路径并已复验） | **通过** |

---

## 6. 本轮发现（仅报告，未修改业务代码）

> 本轮未修改任何 `src/`、`server/`、`deploy/` 或依赖；以下为复验中新发现或确认的残余项，均非阻断。

### N-1（P3，本轮新发现）— 拖拽产生物理校验失败时，阻断横幅额外出现多余的 `STALE_PLAN_INPUTS` 行

- **复现**：在候选方案 `F6V-EN-PALLET-002` / `SP-43f6-02` 中，将 B 级托盘 `F6V-PLT2-U01` 用真实指针拖到已码放托盘顶部（如 `dx=+100`）。落手后工作台横幅显示两条阻断：`硬约束(当前输入与方案快照不一致：规则输入 / 与当前规则输入一致)` 与 `逐托盘物理校验(F6V-PLT2-U01：承重冲突：B 级不可叠放在 B 级 (F6V-PLT2-U11) 上方；承重冲突：B 级不可叠放在 C 级 (F6V-PLT2-U04) 上方 / 全部托盘通过)`。
- **期望**：仅显示真实的物理校验失败原因。
- **实际**：第一条为多余项；点击保存返回 422 `PHYSICAL_VALIDATION_FAILED`（真实原因），数据未受影响。
- **根因（只读定位）**：`resolveNativeEditWriteBack` 调用 `annotatePhysicalValidation` 向容器的 `checks.items` 追加 `PHYSICAL_VALIDATION` 失败项；随后 `qualifyPlanInputsAgainstCurrentMaster`（`src/smartpack/engine.ts:455` 起）用 `containerChecksFreshnessSignature` 对比“草稿容器 checks（含 PHYSICAL_VALIDATION）”与 `evaluateContainerChecksWithCurrentInputs` 复算结果（不含该合成项），签名必然不等；`describeStaleDifference` 只遍历当前复算项，找不到差异时回落输出 `规则输入`（`engine.ts:448`）。影响仅为文案冗余（横幅仍给出正确物理原因，`jobOutputBlocked` 本就为真）。
- **证据**：`/Users/tongbucke/.smartpack-f6-reverify/results/r5-consistency.json`、`shots/r5-01-browser-physical-blocker-banner.png`、`r5-02-physical-save-422.png`。

### N-2（P3，D-6 已记录的已知残余，本轮确认）— 英文界面规则轨迹弹窗仍显示引擎中文规则名/动作

- **复现**：切 EN 后进入工作台，点击 `Rule Trace (7)`。
- **实际**：弹窗 14 行中文（如 `Step 1 · 数据预校验`、`Step 3 · 尾柜降柜型`、`20GP 试装触发硬约束失败，回退主选柜型 40GP`、`Step 10 · 第10步综合评价`）。这些字符串来自纯引擎 `ruleHits.ruleName/action`（参与服务端/浏览器新鲜度签名，不可按 locale 改动），不属于硬编码 UI 文案；工作台主区、订单页、CSV/新建订单弹窗、管理后台 UI、三类上限错误均已无 CJK。
- **证据**：`results/r4-en-errors.json`（`enRuleTraceModalScan`）、`shots/r4-05-en-rule-trace-modal.png`。

### N-3（P3，观察）— 陈旧窗口在他人选定同订单方案后保存得到 `OPTIMISTIC_LOCK_CONFLICT`（通用乐观锁文案）而非 `ORDER_ALREADY_SELECTED`

- **复现**：窗口 B 在订单未选定前打开候选 `SP-e08b-03` 并移出 1 托（脏草稿）；窗口 A 选定同订单推荐方案 `SP-e08b-02`；窗口 B 点击保存。
- **实际**：`select` 事务将同任务/同订单的 `CANDIDATE` 兄弟候选 `version+1`（`SP-e08b-03` 1→2），故 B 发送旧 `expectedVersion=1` → 409 `OPTIMISTIC_LOCK_CONFLICT`（`方案已被他人更新，请刷新最新数据`）；toast/横幅为通用乐观锁文案，草稿备份保留、服务端方案未被覆盖；点击「刷新为服务端最新」后候选转为专用只读锁定横幅。新鲜上下文直接打开候选时本就显示专用只读锁定横幅（无保存/选定/移出按钮与拖拽编辑）；对锁定候选携带当前版本直接 `PUT /draft` 返回 409 `ORDER_ALREADY_SELECTED`（准确文案）；客户端专属 toast 映射由 `orderSelectedConflict.test.ts` 覆盖。
- **判断**：不构成 D-4 缺陷复现——版本确实变化，通用文案与事实一致，且正常路径已被 UI 只读锁定拦截。若希望竞态窗口也显示“订单已选定”专属文案，可作为后续小切片优化，不阻断合并。
- **证据**：`results/r3-lock-409.json`、`shots/r3-02-stale-409-after-selection.png`、`r3-03-b-refreshed-candidate-locked.png`、`r3-04-fresh-candidate-locked.png`。

### N-4（P3，观察）— CSV 导入弹窗的「当前系统导入限制」为登录时缓存的阈值

- **复现**：管理员在另一会话将 `maxCsvRows` 调至 10；计划员页面未刷新直接打开 CSV 导入弹窗。
- **实际**：弹窗限制说明仍显示 `Max rows per import 1000 rows`，上传 12 行后被服务端以 `CSV_ROWS_EXCEEDED`（限值 10）正确拦截，错误提示含真实限值。服务端执行不受影响；仅提示文字在跨会话改阈值后滞后，刷新页面即更新。
- **证据**：`results/r4b-en-errors.json`（`enCsvRowLimitError`）、`shots/r4-07-en-csv-row-limit.png`。

### N-5（P3，观察）— 原生 3D 拖拽手势中不预先以红色阻断“承重不相容”落点，落手后由写回标注并拒绝保存

- **说明**：原生 `DragController` 的几何/碰撞/支撑校验在拖动中生效（如支撑率不足会直接拒绝并显示原生 toast，见 §3.5），但承重层级（如 B 叠 B）不在拖拽手势的预判内；落手后 SmartPack 写回调用与服务端相同的 `validateUnitMove` 标注 `PHYSICAL_VALIDATION` 阻断并在保存时 422（§3.6）。判定结论与服务端一致，但用户在落手前看不到红色阻断。可作为后续交互优化项，不阻断合并。
- **证据**：`results/r5-consistency.json`、`shots/r5-01-browser-physical-blocker-banner.png`。

> 另：EN 管理后台扫描中的唯一 1 行 CJK 为数据库预置管理员显示名 `系统管理员`（业务数据原样显示，非界面文案）；EN 页头语言切换按钮按设计显示 `中文`；均不计为 D-6 残留。

---

## 7. 仍未覆盖清单

1. **真实操作系统打印对话框 / 物理打印机**：与上一轮相同，以 `window.print()` 桩捕获独立打印宿主 DOM，并回填同一 DOM 生成打印媒体截图与 PDF（837,111 B）；未验证真实打印对话框分页/纸张边距。
2. **浏览器内强制触发的 Worker 超时（30 s）**：未在浏览器构造超时批次；超时与 `solve_tasks` 回收由本轮实库运行的 `plans.solve.integration.test.ts`（19/19，含 `timeoutMs` 注入与任务回收）及 `SOLVE_TIMEOUT` 双语键覆盖。
3. **场景 1/3/4/5 的完整浏览器重跑**：本轮完整重跑了场景 2 与 EN/策略/409/D-5/D-7/一致性；场景 1（演示数据 seed、空态、1280×720）、场景 3（浏览器 RBAC 矩阵、刷新重放细节）、场景 4（双窗口并发、阈值后台表单 UI）、场景 5（中文非法 CSV、断网、草稿恢复、32 次视口循环）沿用上一轮在 `~/.smartpack-f6-acceptance` 的证据（服务端与场景层本轮未改），本轮仅复验了与修复相关的关键路径（冷启动/改密、实库 RLS、阈值即时生效、乐观锁 409、EN 错误、会话过期草稿保留、工作台操作稳定性）。
4. **非 Chromium 浏览器与 GPU 硬件渲染**：仅 Chrome for Testing 161（headless，SwiftShader 软件渲染）；未测 Safari/Firefox/Edge 与真实 GPU 帧率。
5. **多标签并发刷新（多端同时续期）浏览器实测**：由 `auth.concurrency.integration.test.ts`（4/4）与上一轮单标签实测覆盖，本轮未重跑浏览器多标签。
6. **CSV 极端字符逐项浏览器实测**：本轮实测引号/逗号/嵌入换行及 `= + - @` 前缀在导入与步骤表导出中的往返；`\t` / `\r` 前缀、行级 `CSV_VALIDATION_ERROR` 明细仅由单测/上一轮覆盖。
7. **移动端 / PDA 触控**：提案明确非目标。
8. **公制/英制切换**：owner 已决定视为已移除，不再作为验收项（不实现切换器）。

---

## 8. 合并放行建议

### **结论：可合并（放行）**

**理由**：

1. **上一轮阻断项全部清零并复验**：D-1（原生拖拽落库，`v2≠v1`，含真实指针拖拽与回滚/选定/导出/打印全链路）、D-2/D-3（`containerMode=SINGLE` 仅 40HQ、`allowTailDowngrade=false` 对三套候选生效、默认策略 12 托可行推荐、不可行订单诚实提示）、D-9（`docs/specs/` 与 `docs/learnings/` 已归档且内容到位）均在本轮实测通过。
2. **非阻断项复验通过**：D-4（候选锁定只读 UI 与专用文案、服务端 `ORDER_ALREADY_SELECTED` 文案、客户端映射单测）、D-5（原生拒绝 toast 在 SmartPack 可见）、D-6（工作台/订单/CSV/新订单/管理后台/三类上限错误英文零 CJK，结构化英文错误保留编号与限值）、D-7（过期提示带「未保存的 3D 草稿已自动保留」后缀）。
3. **门禁与实库门禁全绿**：四道本地门禁退出码均为 0（`npm test` 628 passed / 41 skipped 与基线一致）；全新 PG16 空库 + 非特权 `NOBYPASSRLS` 角色实库 7/7 套件 44/44、全量 `npm test` 669/669 通过；Compose 冷启动/健康/TLS/明文拒绝/RLS/备份恢复复测通过。
4. **发布清单重判**：19 条中 **18 通过 / 0 失败 / 0 未覆盖 / 1 已移除（不适用）**，无阻断级失败；公制/英制按 owner 决定视为已移除，不再计入未覆盖/失败。

**非阻断遗留（不阻止合并，建议后续排期）**：N-1（物理失败时横幅多一条 `STALE_PLAN_INPUTS` 文案）、N-2（EN 规则轨迹弹窗引擎中文）、N-3（陈旧窗口乐观锁通用文案）、N-4（CSV 弹窗限制文字跨会话滞后）、N-5（承重不相容落点拖拽中不预红框）；以及 §7 未覆盖项（真实打印对话框、浏览器强触发 Worker 超时、非 Chromium/GPU、多标签并发、`\t`/`\r` 浏览器往返）。

> 本放行建议为工程侧复验结论；最终合并、`git push` 与可能的豁免决策由 owner/协调者执行。

---

## 9. 历史对比：上一轮合并验收结论（2026-12-19 10:00–11:10，HEAD `b15aae4`，commit `6a500eb`）

- **结果**：发布清单 19 条 **通过 13 / 失败 5（含 2 项部分失败）/ 未覆盖 1**；场景 1/3/4/5（中文主流程）通过，**场景 2 失败**（D-1：原生 3D 拖拽位移被选择回写覆盖，`v2` 与 `v1` 字节一致）；**合并放行建议：不可合并（暂缓合并）**。
- **当时阻断项**：D-1（P1，拖拽回写覆盖）、D-2/D-3（策略 `containerMode`/尾柜降型不生效、默认策略 12 托全硬失败且 toast 仍称推荐）、D-9（`docs/specs/`/`docs/learnings/` 未归档）；非阻断：D-4（候选 409 文案）、D-5（原生 toast 未挂载）、D-6（英文硬编码中文与三码上限错误回落中文）、D-7（过期提示缺草稿保留后缀）、D-8（观察：旧 access JWT 自然过期前仍有效，属短时无状态 JWT 设计）。
- **处置**：随后依次以 `8a145d8`（D-1/D-5/D-7）、`6b6e48b`（D-2/D-3）、`42c9d19`（D-6）、`fc5b22c`（D-4/D-9）修复；本轮复验确认上述阻断项全部关闭，非阻断项的当前状态见 §3、§6。
- 上一轮完整记录（环境、五组场景细节、D-1…D-9 原始证据、上一轮清理记录与截图索引）可通过 `git show 6a500eb:docs/changes/20261207-smartpack-saas-backend/merge-acceptance.md` 查阅；其截图与结果仍保留在 `/Users/tongbucke/.smartpack-f6-acceptance/`（仅大文件已删除）。

---

## 10. 清理与收尾确认（本轮）

```text
COMPOSE_PROJECT_NAME=smartpack-f6-reverify docker compose --env-file deploy/.env -f deploy/docker-compose.yml down -v   # exit 0
  Removed: smartpack-f6-reverify-web-1 / api-1 / postgres-1
  Removed: volume smartpack-f6-reverify_pg_data
  Removed: network smartpack-f6-reverify_smartpack-net

docker rm -f -v smartpack-pg16-f6reverify          # 全新实库门禁容器（含匿名卷）已删除
docker ps -a                                        # 仅既有 smartpack-pg16-p0（开工前已存在，未触碰）
docker volume ls / docker network ls                # 无本轮残留卷/网络
lsof -iTCP:8443 / 8080                              # 无监听

deploy/.env                                         # 已删除（写入前确认被 .gitignore:9 忽略）
deploy/certs/                                       # 已删除（临时自签私钥/证书）
/Users/tongbucke/.smartpack-f6-reverify/pw-browsers # 已删除（浏览器可执行文件）
/Users/tongbucke/.smartpack-f6-reverify/node_modules# 已删除
/Users/tongbucke/.smartpack-f6-reverify/secrets     # 已删除（临时口令）
/tmp/f6-reverify/pg/*.pw                            # 已删除（临时数据库口令）与临时备份转储
仓库工作区                                          # 仅本轮 5 个文档/清单文件改动；未改 package.json / package-lock.json / deploy / server / src；未 git push
```

- 保留的验收产物（仓库外，约数 MB）：`/Users/tongbucke/.smartpack-f6-reverify/shots/`、`results/`、`downloads/`、`scripts/`、`fixtures/`；上一轮产物 `/Users/tongbucke/.smartpack-f6-acceptance/` 保持不变。

---

## 11. 证据索引（绝对路径）

- **截图目录**：`/Users/tongbucke/.smartpack-f6-reverify/shots/`
  - 初始化与策略：`r1-01-admin-created-planner.png`、`r1-02-csv-imported-12-pallets.png`、`r1-03-default-strategy-modal.png`、`r1-04-workbench-after-default-solve.png`、`r1-05-single-40hq-strategy-modal.png`、`r1-06-tail-downgrade-off-strategy-modal.png`、`r1-07-infeasible-no-feasible-banner.png`
  - 场景 2 全链路：`r2-01-workbench-v1.png`、`r2-02-drag-in-progress.png`、`r2-03-draft-dirty.png`、`r2-04-saved-v2.png`、`r2-05-versions-modal.png`、`r2-06-after-rollback-v1.png`、`r2-07-selected-locked.png`、`r2-08-export-steps.png`、`r2-09-print-preview.png`、`r2-10-print-media-sheet.png`
  - 409 / 锁定 / D-7：`r3-01-b-candidate-edited.png`、`r3-02-stale-409-after-selection.png`、`r3-03-b-refreshed-candidate-locked.png`、`r3-04-fresh-candidate-locked.png`、`r3b-01-dirty-draft-before-expiry.png`、`r3b-02-session-expired-draft-notice.png`
  - EN 双语与错误：`r4-01-en-orders.png`、`r4-02-en-csv-modal.png`、`r4-03-en-order-modal.png`、`r4-04-en-workbench.png`、`r4-05-en-rule-trace-modal.png`、`r4-06-en-admin-page.png`、`r4-07-en-csv-row-limit.png`、`r4-08-en-csv-too-large.png`、`r4-09-en-csv-missing-columns.png`、`r4-10-en-pallet-limit.png`、`r4-11-en-order-already-selected.png`、`r4-12-en-hard-constraint.png`
  - 拖拽一致性：`r5-01-browser-physical-blocker-banner.png`、`r5-02-physical-save-422.png`
- **结果 JSON / 日志**：`/Users/tongbucke/.smartpack-f6-reverify/results/`（`r1-setup.json`、`r2-drag-chain.json`、`r2b-print-artifact.json`、`r3-lock-409.json`、`r3b-d7.json`、`r4-en-errors.json`、`r4b-en-errors.json`、`r4c-hard.json`、`r5-consistency.json`、`r1-state.json`、`r2-state.json`、`r3-state.json`、`r3b-state.json`、`r4-state.json`、`r4b-state.json`、`r4c-state.json`、`r5-state.json`）
- **产物**：`/Users/tongbucke/.smartpack-f6-reverify/downloads/orders-import-template.csv`（586 B）、`steps-zh.csv`（2,543 B）、`construction-print-formal.pdf`（837,111 B）
- **脚本**：`/Users/tongbucke/.smartpack-f6-reverify/scripts/`（`lib.mjs`、`db-query.sh`、`r1-setup.mjs`、`r2-drag-chain.mjs`、`r2b-print-artifact.mjs`、`r3-lock-409.mjs`、`r3b-d7.mjs`、`r4-en-errors.mjs`、`r4b-en-errors.mjs`、`r4c-hard.mjs`、`r5-consistency.mjs`）
- **本轮文档提交**：提交信息 `fix(20261207-smartpack-saas-backend): re-verify F-6 fixes and update merge acceptance to pass`（提交 sha 以 `git log -1` 为准；未 push）。
