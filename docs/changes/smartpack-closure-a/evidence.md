# A 本机证据

基线：d4ebe8cd5c4778c7188eb4cda91b38949469e167；分支 BB-Tong/closure-a。最终本地提交 SHA 由 worker_done 回报。

## 第一轮证据（历史保留，已按第二轮整改修正结论）

- 环境：Node24.24.0、PostgreSQL16.11 私有构建，仅 `127.0.0.1` 随机端口与私有 socket；工具 `/private/tmp/closure-a-pg16.Vg4ZXa/install/bin`；原证据目录 `/private/tmp/closure-a-pg16.Vg4ZXa/` 保留未改。
- 原版首批红例：初始化 SQL 含 `ALTER ROLE` 与宽默认授权；首轮实库 690/691 通过，唯一失败为历史损坏夹具运行角色 DELETE solve_tasks 42501，经协调人批准仅该夹具改管理连接；普通测试与首轮实库结果已记录。
- 第一轮提交 `91f5779` 曾采用“读取旧默认角色 ACL → 执行 0001 → 跨会话差集 REVOKE 抵消”并仅在危险项有限检查后继续；该方案已被独立复核打回，现由下述 SAVEPOINT 与只读漂移方案替代。原 `closure-a-pg16.Vg4ZXa/vitest-live-*.json`、`acl-after.json` 与 `shutdown-evidence.txt` 保持原样作为历史证据，不代表本轮结论。
- 目录锁实验（`/private/tmp/closure-a-lock-probe-x05rpbz_/results.json`）确认普通 NOSUPERUSER 账号对 `pg_namespace` 报 permission denied，未采用目录锁、未加权限、未修改 0001。
- 原第一轮证据中“旧有宽 DML/default ACL 仅报告保留”现精确化为：仅**非目标**旧 `smartpack_app` 的官方历史宽表/序列 DML、默认 ACL 与所有权报告保留；**目标运行角色**的未列 DML、DB CREATE、grant option、默认 ACL/未来转授权、迁移表访问、无关对象/序列、危险属性/成员/所有权会拒绝且不自动回收。原“精确抵消”已改为保存点回滚；原共享 psql 验证现补真实 `psql -f` 首次建角与拒绝存量边界。

## 第二轮整改红/绿证据

- 前序 worker 的 SAVEPOINT 红证保留于 `/private/tmp/closure-a-savepoint-red.log`：`rolePermissions.test.ts` 断言 `migrate.ts` 含 `SAVEPOINT legacy_authorization` / `ROLLBACK TO SAVEPOINT legacy_authorization` 且 `initializeRole.ts` 无跨会话 `REVOKE`，当时 1 失败；本轮实现后同一断言转绿。
- 0001 未改：实测 SHA256 `bfbc1f95cca0362e39ac2fc5d1426d3a44f252df7aed3d8568fa51f3c7c57b45`（与基线一致）；静态断言字节长度 17715、尾换行与哈希；`git diff` 无 `server/db/migrations/0001_init.sql` 变更。
- 最终私有新实例：`/private/tmp/closure-a-final.W1giUU`（`mktemp` 新建 data 目录、随机端口 56558、私有 socket、合成新库 `smartpack_closure_a`；未触碰原实例/生产/既有数据，未联网）。正式入口 CLI 创建全新非默认角色 `closure_a_final_9d18a1b4aa62`，**零手工 GRANT**；工具与依赖仅复用 `/private/tmp/closure-a-pg16.Vg4ZXa/install/bin`、`/private/tmp/node-v24.24.0-darwin-arm64/bin` 与仓库离线 `node_modules`；命令使用 `env -i` 隔离。
  - CLI 首次初始化：`tsx server/db/migrate.ts --initialize-role` 退出 0；输出 `Applied migrations: 0001_init.sql`。
  - 复核重入：同配置再次执行 `tsx server/db/migrate.ts` 退出 0，输出 `No pending migrations.`。
  - 角色与 ACL：`rolcanlogin=t, rolsuper=f, rolcreatedb=f, rolcreaterole=f, rolinherit=f, rolreplication=f, rolbypassrls=f, purpose=smartpack-runtime:16384`；`schema_migrations` 仅 `0001_init.sql`；`pg_default_acl` 空；全部业务表 owner 为 `smartpack_admin`；目标角色直接拥有 46 项表权限项与数据库 CONNECT、public USAGE（详见 `final-acl-summary.txt`）。
  - 真实共享 psql 路径（合成库 `closure_a_psql_check`，仅测试后删除）：`psql -v ON_ERROR_STOP=1 -f deploy/postgres-init.sql` 首次建角退出 0；换密码环境重跑退出 0；旧密码连接退出 0、新密码认证失败退出 2（证明不改密）；无用途注释存量角色被拒退出 3 且提示 `Existing runtime identity requires dedicated ownership verification`、旧密码仍可连退出 0；凭据文件已删除。
  - `AUTO_MIGRATE_ON_BOOT=false` 真实启动：有效双 URL+已正式初始化角色时 `/api/v1/health` 200，SIGTERM 退出 0；仅 runtime URL（缺 admin URL）退出 1 且输出 `Invalid database identity configuration`，无建角/DDL。
- 门禁（Node 直接执行 package.json 对应命令；本次复用 node 分发的 npm CLI 文件在环境中缺失，故记录等价原始命令与真实退出码）：
  - typecheck：`tsc --noEmit` 退出 0；`tsc -p tsconfig.server.json --noEmit` 退出 0（对应 `npm run typecheck`）。
  - 普通测试：`vitest run` 退出 0；63 文件，654 通过 / 57 跳过（未配置实库环境，实库文件跳过属正常）。
  - 双构建：`tsc --noEmit` + `vite build` 退出 0；esbuild 打包 `dist-server/index.mjs` 与 `dist-server/packingWorkerEntry.mjs` 退出 0；两产物 `node --check` 退出 0。
  - 实库全套：`REQUIRE_LIVE_PG=1 TEST_DATABASE_ADMIN_URL=... TEST_DATABASE_URL=... vitest run --reporter=default --reporter=json --outputFile=...` 退出 0；63 文件 711/711 通过，0 失败 0 跳过 0 todo。
  - 原八文件校验：`node scripts/verify-live-pg-report.mjs vitest-live.json` 退出 0；八个文件均通过（`migrate.test.ts` 13、`rls.integration.test.ts` 6、`auth.concurrency.integration.test.ts` 4、`orders.active-plan-lock.integration.test.ts` 2、`orders.concurrency.integration.test.ts` 4、`plans.occupancy.integration.test.ts` 5、`plans.solve.integration.test.ts` 19、`units.safety.integration.test.ts` 4），名单与脚本未改、未放宽。
  - 新增权限测试独立核验：JSON 中 `server/db/rolePermissions.test.ts` 状态 passed，23 条断言全部 passed、0 非通过；`livePgGuard.test.ts` 7 条全部 passed；`migrate.test.ts` 13 条全部 passed。
  - `git diff --check` 退出 0；新增文件另行空白检查。
  - 密文扫描：证据日志对管理员/runtime 明文口令零命中；自建两个 PG 实例均已停止，凭据文件已移除。
- 关键新增实库证据（`rolePermissions.test.ts` 23 条）：
  - 保存点并发：真实第二连接 + 双屏障；迁移事务打开时外部授权提交，尾块未提交授权对外不可见，回滚后外部授权保留、目标无 0001 宽授权；并发不可归因漂移使整步回滚并记录空 `schema_migrations` 残留，二次重入成功。
  - `0001` 不同 owner 哨兵：superuser 授予记在对象 owner 下的场景由完整目录快照证明精确回滚（日志含 `smartpack_app=arwd/<owner>`），owner 不变、无宽权、目标拒绝哨兵；无授予权（DB owner 非 superuser）在写入前命中 `missing on public.closure_sentinel ... Existing owners were not changed`，无角色/表/版本变化，重入 superuser 成功；无待办时仅命中 `Migration identity lacks required object grant authority`，不进入 0001 边界逻辑。
  - 漂移危险类全部拒绝且原授权保留（未 REVOKE）：目标 DB CREATE、模式 CREATE、schema_migrations、未列 DML、哨兵/序列/列/默认 ACL/grant option、直接 TEMP、TRUNCATE、PUBLIC 显式表/模式授权、危险角色属性、成员/继承；旧角色默认 ACL 未来转授权拒绝并保留。旧角色历史宽表+序列 DML/表+序列默认 ACL/所有权仅报告保留且不阻断新角色，快照不变；旧角色 grant option 拒绝。
  - 默认/非默认两套矩阵：隔离库分别以默认名 `smartpack_app` 与非默认名建角迁移；独立期望字面量（非实现常量推导）校验 46 允许/26 拒绝、数据库 CONNECT/public USAGE 直授、无 CREATE/TEMP 直授、schema_migrations 拒绝、future table/sequence 拒绝、内建 `gen_random_uuid()` 可执行；另校验配置的 `TEST_DATABASE_URL` 主实库运行角色。
  - 初始化阶段：错误 pool 指向 dbA 而配置 dbB 在事务前失败且无新角色/无 DDL；既有角色错密码不改密、旧密码可连；事务内写入后失败回滚（探针表消失、快照/属性/默认 ACL 不变）并重入成功；ROLLBACK 失败报不确定；COMMIT 后真实改密导致连通失败报“可能已提交+Recovery”，不称未修改；脱敏快照/差异覆盖 database/schema/PUBLIC/owner/default ACL/角色属性并验证日志无口令。
  - 共享 psql SQL 执行（经数据库连接执行同一共享 DO 块）：既有角色重跑不改旧密码；无注释、他库用途、危险属性存量角色均拒绝且不改密。

## 第二轮第 2/2 轮（N-01 至 N-04）修正证据

- N-01（红→绿）：随机管理员 `hrev_adm_d9e4c9e3` 私有 PG16 实例 `/private/tmp/closure-a-red-rnd.g55co4` 上，修正前执行 `REQUIRE_LIVE_PG=1 rolePermissions.test.ts` 退出 1（22 通过/1 失败，失败于 `records redacted authorization snapshots...` 的 `owner=smartpack_admin` 断言，日志 `red-n01.log`）。改为由 `isolated.adminUrl` 动态解析 `adminRoleName`，正则使用 `escapeRegExp`，快照监控角色与 owner/ACL 断言强度不变；同实例转绿 23/23（`green-n01.log`），全文件已无硬编码 `smartpack_admin`。
- N-02（红→绿）：新增实库负例表 `public."constructor"` 与 `public."__proto__"` 授予目标 `SELECT`；修正前断言得到 `allowed.includes is not a function`（`red-n02-n03-n04.log`）。`authorization.ts` 改为 `Object.hasOwn(TABLE_PERMISSIONS, row.name)`；修复后两表均输出结构化 `[dangerous] unrelated-object relation:public.constructor SELECT` / `relation:public.__proto__ SELECT` 报告并拒绝，原授权保留、快照不变（`green-n02-n03-n04-v2.log`）。
- N-04（红→绿）：旧 `smartpack_app` 列级 `REFERENCES` 修正前被归 retained 且迁移解析成功（`red-n02-n03-n04.log` 中 `promise resolved "[]" instead of rejecting`）。改为旧角色列权限仅 `SELECT/INSERT/UPDATE` 且非 grantable 才 retained，其余（含 `REFERENCES` 等非三类权限）统一 dangerous；实库负例先拒绝 `[dangerous] legacy-role column:public.organizations.id REFERENCES`、快照不变且列权限保留，再验证 `SELECT (code)` 列权限仍 retained、迁移成功（`green-n02-n03-n04-v2.log`）。
- N-03（可修，仅展示层）：`captureAuthorizationSnapshot` 默认仅在诊断/差异行格式化时过滤系统模式（`pg_catalog`/`information_schema`/`pg_toast`）的 owned relations/namespaces/procedures/types 展示项；`ROLE_DIAGNOSTICS_SQL`、`checkRuntimeRole` 与漂移判定采集口径完全未改。保存点迁移的精确恢复证明显式使用 `filterSystemForDisplay: false` 的原始快照比较，日志差异使用过滤后的展示快照。日志对比：修正前 `red-n02-n03-n04.log` 1,752,386 字节、最大行 253,256 字符、含 7 行 `pg_catalog` 与 6 行 `information_schema`；修正后 `green-n02-n03-n04-v2.log` 415,357 字节、最大行 13,226 字符、两系统模式 0 命中（最终 `pg-random` 全套日志 457,935 字节、0 命中）。
- 两套全新私有 PG16 最终实库门禁（工具 `/private/tmp/closure-a-pg16.Vg4ZXa/install/bin`；`env -i`；PATH `/private/tmp/node-v24.24.0-darwin-arm64/bin:/usr/bin:/bin:/usr/sbin:/sbin`；两实例均经正式 CLI `--initialize-role` 新建非默认角色、零手工补权）：
  - `/private/tmp/closure-a-final2.8RK9rA/pg-admin`（管理员 `smartpack_admin`）：CLI 首次 0、重复 0（`No pending migrations.`）；`REQUIRE_LIVE_PG=1` 全套 JSON 退出 0，63 文件 712/712 通过、0 失败/跳过/todo；原八文件校验退出 0（migrate 13、rls 6、auth 4、orders-lock 2、orders-concurrency 4、occupancy 5、solve 19、units 4）；`rolePermissions.test.ts` 独立核验 passed 24/24；日志 `pg-admin/`。
  - `/private/tmp/closure-a-final2.8RK9rA/pg-random`（随机管理员 `hrev_adm_c7ac13a9`）：CLI 首次 0、重复 0；全套 JSON 退出 0，63 文件 712/712 通过、0 失败/跳过/todo；原八文件校验退出 0（同上 8 文件）；`rolePermissions.test.ts` 独立 passed 24/24；日志 `pg-random/`。
  - 门禁退出码：typecheck `tsc --noEmit` 0、`tsc -p tsconfig.server.json --noEmit` 0；普通测试退出 0（654 通过/58 跳过）；构建 `tsc` 0、`vite build` 0、esbuild 两产物 0、`node --check` 两产物 0；`git diff --check` 0。`npm` 不可用，沿用 Node 直跑仓内 CLI；原证据、`0001_init.sql` 字节、`livePgTestFiles.json`、`verify-live-pg-report.mjs`、CI 与依赖未改。
- 清理：`pg-admin`、`pg-random` 与红证实例均已停库并删除明文凭据文件；证据日志经口令扫描零命中；原 `/private/tmp/closure-a-pg16.Vg4ZXa/` 与上一轮 `/private/tmp/closure-a-final.W1giUU/` 证据保留。
- 未验边界：无真实 Docker/Compose/CI/远程运行；未做 G3/Owner 签收；N-02/N-04 覆盖原型链表名与列权限两类实库负例，未穷举全部 PostgreSQL 列权限类型（列级 `DELETE` 等非标准语法由统一白名单规则拒绝）；N-03 仅改变展示格式化，原始安全采集与拒绝口径未变。

## 远端 CI 首轮修复（Run 51939817103，仅 live-pg 超时；自动修复第 1/2 轮）

- 远端实测：`ci` 通过；`live-pg` 62/63 文件、711/712 用例通过，全部正式 `--initialize-role` 零手工 GRANT 路径通过；唯一失败为 `server/db/rolePermissions.test.ts:996`（`rejects every dangerous escalation category without revoking existing privileges`）在 GitHub Actions 2-vCPU 并发运行下命中 Vitest 默认 5000ms 超时（`Error: Test timed out in 5000ms`）。`security-and-docker` 因主干既有 `papaparse@5.7.0` GHSA-2m3w-6mh6-8j3w 失败，本轮严禁改依赖，未触碰 `package.json`/`package-lock.json`。
- 代码改动仅 `server/db/rolePermissions.test.ts`：为该文件全部 17 条实库 `it(...)` 用例显式补充超时参数，未删减或放宽任何断言；其中 16 条为 `30_000` ms，第 996 行 17 库/全分类循环用例为 `60_000` ms。修改行号：450、489、504、588、628、674、731、788、814、853、1028、1062、1205、1251、1345、1383、1412（仅 `it(...)` 闭合行）。
- 严格范围核对：开工时 HEAD 为 `9bcfbc5cddf8935fb01c2a0c0f7e8d8de7b37a80` 且工作区干净；未改生产代码、`server/db/migrations/0001_init.sql`（SHA-256 仍为 `bfbc1f95cca0362e39ac2fc5d1426d3a44f252df7aed3d8568fa51f3c7c57b45`，17,715 字节）、`.github/workflows/deploy.yml`、部署脚本、依赖或锁文件；仅修改 `server/db/rolePermissions.test.ts` 与本文件，并新增 `logs/ci-fix-2026-12-26/`，未改 `progress.md`/`tasks.md`。
- 本机门禁（`env -i` 隔离，Node 24.24.0 直跑仓内 CLI；本机 npm 不可用，记录等价原始命令与真实退出码）：
  - `tsc --noEmit` 退出 0；`tsc -p tsconfig.server.json --noEmit` 退出 0。
  - 普通全量 `vitest run` 退出 0：63 文件（57 passed / 6 skipped），654 通过 / 58 跳过，零新增跳过。
  - `vite build` 退出 0；`esbuild` 打包 `dist-server/index.mjs` 与 `dist-server/packingWorkerEntry.mjs` 退出 0；两产物 `node --check` 退出 0。
  - `git diff --cached --check` 退出 0；`git diff --check d4ebe8cd5c4778c7188eb4cda91b38949469e167..HEAD` 退出 0；新日志已去除 ANSI 转义与行尾空白。
- 全新一次性随机管理员 PG16（工具 `/private/tmp/closure-a-pg16.Vg4ZXa/install/bin`，数据目录 `/private/tmp/closure-a-ci-fix.swfawg/pg`，`initdb` 随机管理员 `ci_fix_adm_bcf61347`，非默认运行角色 `ci_fix_rt_320882f4b53553c9`，合成库 `smartpack_closure_a`，未触碰既有实例）：
  - 正式 CLI `tsx server/db/migrate.ts --initialize-role` 首次退出 0（`Applied migrations: 0001_init.sql`），零手工 GRANT；同配置重复执行退出 0（`No pending migrations.`）。
  - `REQUIRE_LIVE_PG=1 ... vitest run --reporter=default --reporter=json` 退出 0：63 文件 712/712 通过，0 失败 0 跳过 0 todo；`node scripts/verify-live-pg-report.mjs` 退出 0，原八文件全部逐一核验通过；`rolePermissions.test.ts` 独立核验 24/24 断言通过、0 非通过。第 996 行用例本机实测耗时 2,062 ms（显式超时覆盖 5000ms 默认阈值风险；远端 CI 复跑结果待推送后确认）。
  - 清理：`pg_ctl stop` 退出 0，停后 `pg_ctl status` 退出 3（已停止）；已删除私有 PG 数据目录、socket 与凭据文件（剩余凭据文件 0）；对证据目录全量扫描未发现明文凭据。
- 证据日志：`docs/changes/smartpack-closure-a/logs/ci-fix-2026-12-26/`（`ordinary-vitest.log`、`build-vite.log`、`build-server-index.log`、`build-server-worker.log`、`live-pg-vitest.log`、`pg-cli-initialize-role.log`、`pg-cli-repeat.log`、`verify-live-pg-report.log`、`independent-verify.log`、`pg-cleanup-verify.log`、`pg-stop.log`、`scope-verify.log`、`gates-exit-codes.txt`）；非敏感工作目录 `/private/tmp/closure-a-ci-fix.swfawg` 保留原始日志。本轮仅在 `BB-Tong/closure-a` 本地提交，未 push；远端 CI 重跑与 `security-and-docker` 依赖问题另行跟进。

## 远端 CI 第 2/2 轮修复（Run 51945245559，live-pg 57P01 未处理异常）

- 远端实测：`ci` 通过；`live-pg` 63/63 文件、712/712 用例全部通过（超时已解决），但 Vitest 捕获 1 条未处理异常 `error: terminating connection due to administrator command`（`code: '57P01'`, `severity: 'FATAL'`, `routine: 'ProcessInterrupts'`），涉事客户端 `database: 'closure_a_custom_matrix_...'`、`_ending: true`，定位 `server/db/rolePermissions.test.ts` 中 `verifies the exact 46/26 matrix independently for default and non-default roles with future objects denied` 清理阶段，导致退出 1。`security-and-docker` 仍仅因主干既有 `papaparse@5.7.0` 失败，本轮严禁改依赖，未触碰 `package.json`/`package-lock.json`。
- 根因（只读核对 `node_modules/pg-pool` 实现与测试文件）：`cleanupIsolated` 在 `await isolated.owner.end()` 后立即执行 `pg_terminate_backend`；pg-pool 的 `Pool.end()` 在从 `_clients` 移除 idle client 后即 resolve，而底层 `client.end()` 的 socket 关闭仍在进行（`_ending: true`），此时 `pg_terminate_backend` 发出 `57P01`，已 `end()` 的 Pool 通过 idleListener `emit('error')` 且无监听器，触发 EventEmitter 未捕获异常。原生 `verifyRuntimeConnection` 内部临时 Pool 亦可能有同类关闭竞态，故在清理前等待临时库 client backend 全部退出。
- 修复（仅 `server/db/rolePermissions.test.ts`）：
  - 新增测试内统一安全连接封装：`createManagedPool`（160 行）覆盖文件内全部 35 处 `createPool` 调用并绑定 `pool.on('error', ...)`；`trackClient`/`connectTrackedClient`（172/180 行）为全部显式 `pool.connect()` 客户端（`snapshotFor`、`default-matrix-drift` 585 行、`wrapPool` 334 行、`rollbackWrapped` 1210 行、`rbFailWrapped` 1245 行、`psql-*` 1379/1403/1426/1449 行）绑定安全 `on('error')`。
  - `isExpectedCleanupTermination`（134 行）仅忽略清理期 `57P01` 且 pool 已进入 `ending` 或 client 处于 `_ending` 的状态；其余错误由 `recordUnexpectedConnectionError` 以无凭据摘要 `console.error` 记录并累计，`afterAll`（466 行）断言零非预期连接错误；不包装或吞掉任何业务断言。
  - `cleanupIsolated`（276 行）先以 `endManagedPoolsForDatabase`（184 行）结束所有匹配该临时库的测试 Pool（含未在 finally 结束的兜底），再 `owner.end()`；随后 `waitForDatabaseBackendsToExit`（191 行）等待该库 client backend 归零后才按需 `pg_terminate_backend` 并 `DROP DATABASE IF EXISTS`（298 行），消除关闭竞态；未引入 `WITH (FORCE)`。
  - 未改 `server/db/pool.ts`、生产代码、断言、`0001_init.sql`、workflow、依赖或锁文件。
- 严格范围核对：开工时 HEAD 为 `6193ac0b822f97d69e4a468bcbf0a2a80d093e2b` 且工作区干净；0001 SHA-256 仍为 `bfbc1f95cca0362e39ac2fc5d1426d3a44f252df7aed3d8568fa51f3c7c57b45`（17,715 字节）；受保护路径 diff 0；仅修改 `server/db/rolePermissions.test.ts` 与本文件，并新增 `logs/ci-fix-2-2026-12-26/`，未改 `progress.md`/`tasks.md`。
- 本机门禁（`env -i` 隔离，Node 24.24.0 直跑仓内 CLI；本机 npm 不可用，记录等价原始命令与真实退出码）：
  - 双 `tsc --noEmit` 退出 0；普通全量 `vitest run` 退出 0（63 文件 57 passed/6 skipped，654 通过/58 跳过，零新增跳过）；`vite build` 退出 0；双 `esbuild` 与两产物 `node --check` 均退出 0。
  - 全新一次性随机管理员 PG16（工具 `/private/tmp/closure-a-pg16.Vg4ZXa/install/bin`，数据目录 `/private/tmp/closure-a-ci-fix2.lXFwMC/pg`，`initdb` 随机管理员 `ci_fix2_adm_0e8b1190`，非默认运行角色 `ci_fix2_rt_3656109c4b0f0b3a`，合成库 `smartpack_closure_a`，未触碰既有实例、零手工 GRANT）：正式 CLI `--initialize-role` 首次退出 0（`Applied migrations: 0001_init.sql`），重复执行退出 0（`No pending migrations.`）。
  - `REQUIRE_LIVE_PG=1` 定向 `server/db/rolePermissions.test.ts` 连续两次均退出 0：各 24/24 通过、0 失败/跳过/todo；JSON 与日志独立核验 `57P01`/Unhandled/Uncaught/超时/非预期 Pool 错误命中均 0。
  - `REQUIRE_LIVE_PG=1` 全套退出 0：63 文件 712/712 通过、0 失败/跳过/todo；`node scripts/verify-live-pg-report.mjs` 退出 0 且原八文件逐一核验通过；独立扫描全量日志未处理异常命中 0；PG `server.log` 中 `terminating connection` 行 0、`57P01` 行 0（负例测试的密码认证失败行见 `pg-server-log-scan.log`）。
  - 清理：`pg_ctl stop` 退出 0，停后 `pg_ctl status` 退出 3（已停止）；删除私有 PG 数据目录、socket 与凭据文件（剩余凭据文件 0）；证据目录全量扫描 0 明文凭据；`git diff --cached --check` 与 `git diff --check d4ebe8cd5c4778c7188eb4cda91b38949469e167..HEAD` 退出 0；新日志已去除 ANSI 转义与行尾空白。
- 证据日志：`docs/changes/smartpack-closure-a/logs/ci-fix-2-2026-12-26/`（`ordinary-vitest.log`、`build-vite.log`、`build-server-index.log`、`build-server-worker.log`、`role-permissions-run1.log`、`role-permissions-run2.log`、`live-pg-vitest.log`、`verify-live-pg-report.log`、`independent-verify.log`、`pg-cli-initialize-role.log`、`pg-cli-repeat.log`、`pg-cleanup-verify.log`、`pg-stop.log`、`pg-server-log-scan.log`、`scope-verify.log`、`gates-exit-codes.txt`）；非敏感工作目录 `/private/tmp/closure-a-ci-fix2.lXFwMC` 保留原始日志。本轮仅在 `BB-Tong/closure-a` 本地提交，未 push；远端 CI 复跑与 `security-and-docker` 依赖问题另行跟进。

## 验证范围与限制（不得夸大）

- 未运行真实 Docker/Compose、GitHub Actions 或远程 CI，未 push/合并/联网/改其他分支；未操作已有实例、生产或真实配置。
- 共享 psql 路径仅验证首次建角、幂等重验属性与拒绝无法验证存量；它不能校验既有角色口令，存量身份凭据验证由 `initializeRole` CLI 完成，未声称 psql 路径可接管或修改存量。
- 未执行 Owner 定向存量宽 ACL/default ACL 专项维护；旧角色历史宽权按报告保留，未自动回收。
- 并发屏障覆盖外部授权提交、未提交尾块隔离与不可归因回滚；未穷举所有外部并发 DDL/角色属性竞争。事务失败/ROLLBACK 失败场景用真实连接包装器注入故障（写入在真实事务内）；COMMIT 后连通失败用真实改密触发。
- `rolePermissions.test.ts` 默认角色用例要求隔离集群不存在既有同名 `smartpack_app`，否则拒绝运行而非触碰；本机新实例与 CI 均为全新实例。
- 未做独立 G3 复核或 Owner 五场景签收；本文件不代替闸门通过声明。回退须先停后继；代码可撤回本地提交，已提交角色/ACL 不能假定随代码回退，数据库补偿须核对精确差异并另获批准，不删业务数据或重放已执行迁移。
