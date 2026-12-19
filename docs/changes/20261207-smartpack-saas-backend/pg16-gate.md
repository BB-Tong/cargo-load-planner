# P0-1 实库门禁证据：全新 PostgreSQL 16 空库

- **执行日期**：2026-12-19（Asia/Shanghai）
- **执行主机**：owner MacBook（Orca 配对服务器 `10.10.20.121`）
- **仓库 / 分支**：`cargo-load-planner` / `feat/smartpack-kd`（基线 HEAD `195b19b`）
- **任务**：P0-1 实库门禁（放行硬门槛之一）
- **结论**：**通过**。在本机 colima 中以 `postgres:16-alpine` 起全新实例，创建带时间戳的全新空库与全新非超级用户（`NOBYPASSRLS`）角色，先执行 `server/db/migrate.ts` 迁移，再执行 7 个实库集成套件与完整 `npm test`；四个门禁命令退出码均为 `0`，实库套件 0 skipped，42501 / 409 / 422 之后的持久化断言成立。

> 脱敏声明：本文所有连接串均以占位符 `<REDACTED>` 表示真实密码；随机密码仅保存在仓库外 owner-only 临时文件（`~/.smartpack-p0-gate/`，目录 `700`、文件 `600`），从未打印、未写入本文档、未提交进仓库。

---

## 1. 前置检查

| 检查项 | 命令 / 方法 | 实测结果 |
| --- | --- | --- |
| Docker CLI | `docker --version` | `Docker version 29.10.1, build c48360f51c` |
| Docker context | `docker context ls` | 当前 context `colima`（`unix:///Users/tongbucke/.colima/default/docker.sock`） |
| Docker Compose | `docker info` 插件段 | `compose v5.8.0` |
| colima | `colima status` / `colima list` | 初始探测时 daemon 可用；随后状态为 `Stopped`（4 CPU / 8GiB / 60GiB），执行 `colima start` 后退出码 `0`，daemon 恢复 |
| 镜像 | `docker pull postgres:16-alpine` | 成功；digest `sha256:e7642ac3e515e24afb33f63eb6a21f3326e4c0ae6110129f5ef206ee48502c93` |
| 本机 PG16 二进制 | `which psql pg_ctl postgres initdb`；`brew list --versions \| grep -i postgres` | 均不存在；无本地 Homebrew PostgreSQL；`lsof -iTCP:5432` 无监听 |
| `TEST_DATABASE_ADMIN_URL` / `TEST_DATABASE_URL` | `env \| grep -iE 'DATABASE\|PG\|POSTGRES'` | 初始均为空（未设置） |
| 实库实例 | `docker run -d --name smartpack-pg16-p0 ... -p 55432:5432 postgres:16-alpine` | 容器 `smartpack-pg16-p0`，`Up`，端口 `0.0.0.0:55432->5432/tcp`；`pg_isready` 第 2 次轮询就绪 |
| PostgreSQL 版本 | `SELECT version();` | `PostgreSQL 16.16 on aarch64-unknown-linux-musl, compiled by gcc (Alpine 15.2.0) 15.2.0, 64-bit` |

容器启动命令（密码由 `openssl rand -hex 24` 现场生成，运行时以变量注入，未落盘到仓库）：

```sh
docker run -d --name smartpack-pg16-p0 \
  -e POSTGRES_PASSWORD="<REDACTED>" \
  -e POSTGRES_USER=smartpack_admin \
  -e POSTGRES_DB=postgres \
  -p 55432:5432 \
  --restart unless-stopped \
  postgres:16-alpine
```

---

## 2. 全新空库与全新非超级用户角色

带时间戳创建（无既有对象重名）：

- 数据库：`smartpack_p0_test_20261219_081832`（`OWNER smartpack_admin`）
- 应用角色：`smartpack_app_p0_20261219_081832`（`LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`）

角色属性实查（`pg_roles`）：

```text
rolname                              | rolsuper | rolbypassrls | rolcreatedb | rolcreaterole | rolinherit | rolcanlogin
smartpack_app_p0_20261219_081832     | f        | f            | f           | f             | f          | t
```

迁移前空库校验：

```text
SELECT count(*) FROM pg_tables WHERE schemaname='public';  --> 0
```

---

## 3. 迁移（`server/db/migrate.ts`）

命令（连接串脱敏）：

```sh
NODE_ENV=test DATABASE_ADMIN_URL="postgres://smartpack_admin:<REDACTED>@127.0.0.1:55432/smartpack_p0_test_20261219_081832" \
  npx tsx server/db/migrate.ts
```

实测输出与退出码：

```text
Applied migrations: 0001_init.sql
MIGRATE_EXIT:0
```

迁移后数据库状态：

- `schema_migrations`：`0001_init.sql|t`（1 行）
- 表数量：`19`（17 张租户表 + `organizations` + `schema_migrations`）
- 序列数量：`0`（`pg_sequences` 查询结果为 `0`）
- 迁移后初始行数（`pg_stat_user_tables.n_live_tup`）：

```text
actual_loading_records|0        kd_orders|0                 part_loading_attrs|0
audit_logs|0                    loading_plan_versions|0     schema_migrations|1
auth_refresh_tokens|0           loading_plans|0             solve_tasks|0
container_type_specs|0          loading_units|0             system_thresholds|0
esb_outbound_logs|0             ocean_dest_rules|0          users|0
inbound_logs|0                  org_rule_configs|0
kd_order_items|0                organizations|0
```

即：所有业务表均为 0 行，仅 `schema_migrations` 有 1 行已应用版本记录。

---

## 4. 应用角色授权（按 `0001_init.sql` 原文等价补齐）

`server/db/migrations/0001_init.sql:415-423` 的授权块只对写死的 `smartpack_app` 角色生效：

```sql
-- Grant DML privileges to non-superuser runtime role smartpack_app when present
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'smartpack_app') THEN
    GRANT USAGE ON SCHEMA public TO smartpack_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO smartpack_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO smartpack_app;
  END IF;
END $$;
```

因此对新角色 `smartpack_app_p0_20261219_081832` 逐条等价执行（并补齐 `deploy/postgres-init.sql` 中同类的序列与 CONNECT 授权）：

```sql
GRANT CONNECT ON DATABASE smartpack_p0_test_20261219_081832 TO smartpack_app_p0_20261219_081832;
GRANT USAGE ON SCHEMA public TO smartpack_app_p0_20261219_081832;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO smartpack_app_p0_20261219_081832;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO smartpack_app_p0_20261219_081832;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO smartpack_app_p0_20261219_081832;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO smartpack_app_p0_20261219_081832;
```

授权验证结果：

- `information_schema.role_table_grants`：19 张表对新角色均具备 `DELETE, INSERT, SELECT, UPDATE`（例：`kd_orders|DELETE / INSERT / SELECT / UPDATE`）。
- 序列：数据库内 0 个序列，序列授权语句执行成功但无实际对象。
- 表所有者：`SELECT DISTINCT tableowner FROM pg_tables WHERE schemaname='public'` → `smartpack_admin`（新角色不是表所有者，叠加 `FORCE ROW LEVEL SECURITY`，RLS 对其生效）。
- 应用角色空租户上下文冒烟：`current_user=smartpack_app_p0_20261219_081832`，`row_security=on`，`kd_orders` 计数 `0`，`organizations` 计数 `0`。

---

## 5. 门禁四项与退出码

同一终端导出环境变量后依次执行（连接串脱敏）：

```sh
export TEST_DATABASE_ADMIN_URL="postgres://smartpack_admin:<REDACTED>@127.0.0.1:55432/smartpack_p0_test_20261219_081832"
export TEST_DATABASE_URL="postgres://smartpack_app_p0_20261219_081832:<REDACTED>@127.0.0.1:55432/smartpack_p0_test_20261219_081832"

npm run typecheck && npm test && npm run build && npm run build:server
```

逐项真实退出码（分步执行并各自捕获 `$?`）：

| 命令 | 退出码 | 结果摘要 |
| --- | --- | --- |
| `npm run typecheck` | `0` | `tsc --noEmit && tsc -p tsconfig.server.json --noEmit` 通过 |
| `npm test` | `0` | `Test Files 55 passed (55)`，`Tests 628 passed (628)`，失败 `0`、跳过 `0`，`Duration 38.27s` |
| `npm run build` | `0` | `✓ built in 310ms`（仅 chunk 体积提示，无错误） |
| `npm run build:server` | `0` | `dist-server/index.mjs` 与 `dist-server/packingWorkerEntry.mjs` 构建完成 |

说明：`628` 用例 = 新增的 2 个实库用例（P1-2 / P1-3）加入后数量；加新用例前同一实库环境下完整 `npm test` 为 `55 passed (55)` / `626 passed (626)` / `0 skipped`，退出码 `0`。两次完整运行均未复现已知 flaky（`server/routes/plans.test.ts` R3-P0-7 与 “keeps remaining effective containers operable after partial void” 两次均通过，无需单独重跑）。

---

## 6. 实库套件逐一执行结果（真实执行，非 skipped）

`npx vitest run --reporter=json` 对 7 个 `*.integration.test.ts` 的实测（退出码 `0`）：

| 套件文件 | 文件状态 | 用例总数 | 通过 | 跳过 | 失败 |
| --- | --- | ---: | ---: | ---: | ---: |
| `server/db/rls.integration.test.ts` | passed | 6 | 6 | 0 | 0 |
| `server/routes/auth.concurrency.integration.test.ts` | passed | 4 | 4 | 0 | 0 |
| `server/routes/orders.active-plan-lock.integration.test.ts` | passed | 2 | 2 | 0 | 0 |
| `server/routes/orders.concurrency.integration.test.ts` | passed | 4 | 4 | 0 | 0 |
| `server/routes/plans.occupancy.integration.test.ts` | passed | 5 | 5 | 0 | 0 |
| `server/routes/plans.solve.integration.test.ts` | passed | 19 | 19 | 0 | 0 |
| `server/routes/units.safety.integration.test.ts` | passed | 4 | 4 | 0 | 0 |
| **合计** | **7/7 passed** | **44** | **44** | **0** | **0** |

- JSON 报告汇总：`suites: 7 | total: 44 passed: 44 failed: 0 pending: 0 todo: 0`。
- 完整 `npm test`：`55` 个测试文件通过、`628` 个用例通过、`0` 跳过。其中非集成套件为 `48` 个文件 / `584` 个用例通过。
- 原「五个实库套件」为旧口径（rls / orders.concurrency / plans.solve / plans.occupancy / auth.concurrency）；当前仓库实际有 7 个 `*.integration.test.ts`，本门禁全部实际执行。

**live-pg 未被 skip 的证据**：

1. 实库套件用 `describe.skipIf(!hasLivePg)` 控制，`hasLivePg = Boolean(process.env.TEST_DATABASE_ADMIN_URL && process.env.TEST_DATABASE_URL)`（如 `server/db/rls.integration.test.ts:12-14`、`server/routes/plans.solve.integration.test.ts:12-14`），本次两个变量均已设置。
2. 未设置变量时的基线（交接记录 #99）：`49 passed / 6 skipped` 文件、`587 passed / 39 skipped` 用例；设置变量后本次：`55 passed / 0 skipped` 文件、`628 passed / 0 skipped` 用例（加新用例前为 `626 passed / 0 skipped`）。
3. JSON 报告中每个集成文件 `status=passed` 且 `skipped=0`；`rls.integration.test.ts` 的 6 个用例（含 42501 与 409/422 两个 live 用例）均出现在 `assertionResults` 中且为 `passed`。
4. 实库副作用可观察：`server/db/testGlobalSetup.ts` 的迁移预检读取 `TEST_DATABASE_ADMIN_URL`；套件实际在 `smartpack_p0_test_20261219_081832` 中创建了组织/订单/方案（运行后库内可见套件写入的 `loading_plans`、`loading_plan_versions` 等行），并清理了各自租户数据（`ord-rls-forged-%` 行数为 `0`）。

---

## 7. 42501 / 409 / 422 之后的持久化断言核对

### 7.1 42501（RLS 拒绝）

- 套件断言：`server/db/rls.integration.test.ts:391-409` 在 `withTenantTx(appPool, orgA, ...)` 中插入 `organization_id = orgB` 的订单，捕获错误并断言 `(rlsErr as { code?: string }).code === '42501'`（第 409 行）。同用例第 375-388 行断言同租户写入已提交且对 `orgA` 上下文可见（`orgARows` 集合等于 `[orderAId, orderASameTenantWriteId]`）。
- 结果：该用例 **passed**。
- 补充持久化核对（独立 psql 探针，应用角色会话，`SET VERBOSITY verbose`）：
  - 跨租户插入输出：`ERROR:  42501: new row violates row-level security policy for table "kd_orders"`；
  - 错误后以管理员查询：`forged_rows=0`、`same_tenant_committed=2`（同租户两条写入保留，伪造行未落库）；探针临时组织已清理。
  - 套件运行后查询 `SELECT COUNT(*) FROM kd_orders WHERE id LIKE 'ord-rls-forged-%'` → `0`。
- 说明：套件本身在捕获 42501 后未再回查伪造行是否不存在（事务在 `withTenantTx` 的 `catch` 中 `ROLLBACK`，见 `server/db/pool.ts`）；上述探针补齐了「错误后无残留」的直接证据。

### 7.2 409（并发 / 乐观锁）

- 套件断言：`server/db/rls.integration.test.ts:547-555`：窗口 A 保存 v1→v2 后，窗口 B 以过期 `expectedVersion = 1` 提交草稿，断言 `statusCode === 409` 且 `error.code === 'OPTIMISTIC_LOCK_CONFLICT'`。
- 持久化断言：`server/db/rls.integration.test.ts:579-587` 以租户事务直接查询 `loading_plans`，断言 `dbPlan.version === 2` 且 `containers_json[0].placements[0].posXMm === committedX`（窗口 A 已提交坐标）。
- 结果：该用例 **passed**，409 之后已提交版本与布局未被覆盖。

### 7.3 422（业务校验）

- 套件断言 1：`server/db/rls.integration.test.ts:557-576`：收紧柜型 `maxPayloadKg = 500` 后保存草稿，断言 `statusCode === 422` 且 `error.code === 'HARD_CONSTRAINT_FAILED'`；随后同一直接查询 `:579-587` 断言 `version` 仍为 `2`、`posXMm` 仍为 `committedX`。
- 套件断言 2：`server/routes/plans.occupancy.integration.test.ts:740-759`：对含未放置托盘的候选执行 select，断言 `statusCode === 422`、`error.code === 'UNPLACED_UNITS_REMAIN'`，并对 orders / plan / loading_plan_versions / loading_units / esb_outbound_logs / audit_logs 的快照执行 `expect(after).toEqual(before)`（第 759 行）。
- 结果：两处用例均 **passed**，422 之后无状态变更。

---

## 8. 新增实库用例（P1-2 / P1-3）

文件：`server/routes/plans.occupancy.integration.test.ts`

- 辅助查询：`setMaxPlanVersions`（:224）、`fetchPlanVersionRows`（:233）、`countVoidLogs`（:257）、`fetchPlanPersistedState`（:276）。
- **P1-2 实库用例**（:942）：`persists no-op semantics for repeated/mixed container void and keeps SELECT snapshots under max_plan_versions=1 trimming (P1-2, live PostgreSQL)`，断言：
  - 首次作废 1 柜：真实 `loading_plan_versions` 行为 `1:INITIAL_SOLVE, 2:SELECT, 3:VOID`，`change_summary` 含「作废 1 个集装箱」与「释放 N 托」，`containers_json` 中目标柜 `VOIDED`、其余柜非 `VOIDED`；`audit_logs`（`VOID_CONTAINERS`）与 `esb_outbound_logs`（`PLAN_VOIDED`）各 +1。
  - 重复作废同一已作废柜：HTTP 200，`version`/`currentVersionNo` 不变，版本行仍为 3 行（无新 VOID），`audit`/`esb` 计数不变；直接查询 `loading_plans` 的 `version` 与 `current_version_no` 均未变。
  - 混合作废（已作废 + 新柜）：仅新增 1 条 `4:VOID`，摘要只计新作废的 1 柜及其释放托盘数，`VOIDED` 柜恰为 2 个；`audit`/`esb` 各再 +1；再次提交混合请求为幂等 no-op（版本行仍 4 行，日志计数不变）。
  - 低保留上限：先以 `max_plan_versions=20` 选定方案（`1:INITIAL_SOLVE, 2:SELECT`），再 `UPDATE system_thresholds SET max_plan_versions=1`，作废前缀柜后真实 SQL 裁剪删除 `INITIAL_SOLVE`，保留 `SELECT` 快照与 `3:VOID`（结果 `2:SELECT, 3:VOID`）；作废最后一柜后二次裁剪（结果 `2:SELECT, 4:VOID`），`SELECT` 快照的完整布局载荷仍在（柜数与托盘数与原方案一致）；`loading_plans` 持久化为 `VOIDED`、订单为 `VOIDED`、全部托盘释放为 `UNPLANNED` 且 `current_plan_id/current_container_id` 为 `NULL`；重复作废最后一柜仍为 no-op。
- **P1-3 实库用例**（:1209）：`omits layout columns from the version summary endpoint while rollback restores the full snapshot (P1-3, live PostgreSQL)`，断言：
  - 真实库中 `loading_plan_versions` 行本身包含完整 `containers_json`（v1 `INITIAL_SOLVE`、v2 `EDIT_3D`）。
  - `GET /api/v1/plans/:id/versions` 捕获到的 SQL（`ORDER BY version_no DESC`）不含 `containers_json`/`unplaced_unit_ids`，并包含 `id, plan_id, version_no, change_type, change_summary, metrics_json, created_by_name, created_at` 八个列；响应项键集恰为 `changeSummary, changeType, createdAt, createdByName, id, metrics, planId, versionNo`，无任何布局字段。
  - `POST /api/v1/plans/:id/versions/1/rollback` 捕获到的快照查询（`version_no = $3`）含 `containers_json`、`unplaced_unit_ids`；回滚响应恢复出 v1 的完整布局（柜 ID 顺序、每柜托盘数、每个托盘的 `unitId/posXMm/posYMm/posZMm/rotated90`、`unplacedUnitIds` 均与候选一致）。
  - 持久化核对：新生成 `3:ROLLBACK` 快照行与 `loading_plans` 行的 `containers_json`/`unplaced_unit_ids` 均携带完整布局，`current_version_no` 与响应一致。

定向实测（实库环境变量下）：

```text
 ✓ server/routes/plans.occupancy.integration.test.ts > ... > releases all orders and units ... 522ms
 ✓ ... rejects selecting a candidate with unplaced units ... 87ms
 ✓ ... rolls back and retries void-plans ... 173ms
 ✓ ... persists no-op semantics ... (P1-2, live PostgreSQL) 218ms
 ✓ ... omits layout columns ... (P1-3, live PostgreSQL) 83ms

 Test Files  1 passed (1)
      Tests  5 passed (5)
     Duration  1.34s
OCCUPANCY_EXIT:0
```

随后完整门禁 `npm test` 中该文件计入 `55 passed / 628 passed / 0 skipped`。

---

## 9. 脱敏与清理

- 报告/提交中不含真实密码或真实连接串；连接串均以 `postgres://<user>:<REDACTED>@127.0.0.1:55432/<db>` 占位。
- 随机密码仅存于 `~/.smartpack-p0-gate/admin.pw`、`~/.smartpack-p0-gate/app.pw`（目录 `700`、文件 `600`，仓库外，未提交）。
- 数据库/角色名含时间戳：`smartpack_p0_test_20261219_081832` / `smartpack_app_p0_20261219_081832`。
- 容器保留运行以便后续 P0-2 / 复跑；**清理命令**：

```sh
docker rm -f smartpack-pg16-p0
rm -rf ~/.smartpack-p0-gate
```

- 注意：colima 在本次执行开始时处于 `Stopped`，需先 `colima start`。

---

## 10. 仍然存在的问题 / 未做事项

1. **角色名与迁移授权块的差异**：`0001_init.sql:415-423` 仅向写死的 `smartpack_app` 授权；本门禁用全新时间戳角色，因此按原文等价手工补齐授权（含 `deploy/postgres-init.sql` 的序列与 CONNECT 授权）。生产由 `deploy/postgres-init.sql` 在容器初始化时创建 `smartpack_app` 并授权，顺序上无冲突；若未来改用其他角色名，需要同步授权逻辑。
2. **42501 套件缺少错误后回查断言**：`server/db/rls.integration.test.ts` 在断言 42501 后未直接回查伪造行不存在；本次用独立 psql 探针补证（`forged_rows=0`），后续可考虑把该回查固化进套件（本次未改该文件以遵守文件范围）。
3. **测试运行后的库内残留**：初始新库为空（仅 `schema_migrations` 1 行）；全套件运行后库内留有套件创建的数据（如 `GAC_DEFAULT` 组织 1 条、`loading_plans` 33 条、`loading_plan_versions` 57 条等，部分套件在 `afterAll` 中仅清理自身租户）。如需再次以「全新空库」复跑，应重建新库或清理残留，不要复用本次已被套件写入过的库作为空库证据。
4. **未复现的 flaky**：`plans.test.ts` 的 R3-P0-7 用例在本环境两次完整 `npm test` 中均通过；后续并行负载下若超时，仍需按交接约定单独重跑区分。
5. **未执行**：未 `push`（由协调者统一推送）；P0-2（生产 Compose 验收）由另一 worker 并行执行，不在本任务范围。
