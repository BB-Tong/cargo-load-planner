# Schema Drift Investigation — `0002_auth_session_epoch.sql` / `auth_refresh_tokens.session_epoch`

- **Investigated at**: 2026-12-19（MacBook, `10.10.20.121`）
- **Repo**: `/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner`
- **HEAD**: `30debf07385f574d5537ec304d60cac1a780a1d2` on `feat/smartpack-kd`（worktree clean）
- **Origin**: `https://github.com/BB-Tong/cargo-load-planner.git`
- **Constraint**: read-only；未修改任何已跟踪文件，未 `git add` / `commit` / `checkout` / `stash` / `reset` / `push`。

## 1. 迁移文件现状

```
$ ls server/db/migrations/
0001_init.down.sql
0001_init.sql

$ find . -path ./node_modules -prune -o -name '*0002_auth*' -print
（无输出）

$ find . -path ./node_modules -prune -o -name '*.sql' -print
./deploy/postgres-init.sql
./server/db/migrations/0001_init.sql
./server/db/migrations/0001_init.down.sql

$ grep -rn 'session_epoch' --exclude-dir=node_modules --exclude-dir=.git .
（无输出）
```

- 唯一迁移目录：`server/db/migrations/`（`server/db/migrate.ts:7` `MIGRATIONS_DIR`）。
- HEAD 中仅存在 `0001_init.sql` / `0001_init.down.sql`，不存在 `0002_auth_session_epoch.sql`。
- 工作树中没有任何 `session_epoch` 字样（含源码、文档、部署脚本、测试）。

## 2. Git 考古

### 2.1 指定迁移文件的增删改历史（空）

```
$ git log --all --oneline --diff-filter=ADR -- '**/0002_auth_session_epoch.sql'
（无输出）

$ git log --all --oneline -- server/db/migrations
c40ed97 feat(20261207-smartpack-saas-backend): purify engine and scaffold ts backend with pg rls schema
（仅此一条提交触及迁移目录，且只新增 0001_init.sql / 0001_init.down.sql，共 2 files，442 insertions）
```

### 2.2 `session_epoch` 字样历史（空）

```
$ git log --all --oneline -S 'session_epoch' -- server
（无输出）

$ git log --all --oneline -G 'session_epoch|auth_session_epoch' -- .
（无输出）

$ git log --all --oneline --grep='session_epoch' --grep='auth_session_epoch'
（无输出）
```

补充：对**整个对象库（含不可达/悬空对象、stash、Orca/Codex checkpoint refs）**的所有 blob 做全文扫描：

```
$ git cat-file --batch-all-objects --batch-check='%(objectname) %(objecttype)' \
    | awk '$2=="blob"{print $1}' \
    | while read h; do git cat-file blob "$h" | grep -qi 'session_epoch\|auth_session_epoch' && echo "MATCH $h"; done | wc -l
0

# 对照 sanity check（同一脚本搜 auth_refresh_tokens）
48
```

即：该 clone 的全部 git 对象（3010 个对象、1417 个 blob，含 dangling/unreachable 与所有额外 refs）中**没有任何 blob 含 `session_epoch` / `auth_session_epoch`**；所以它从未被 `git add` / commit / stash 进过这个仓库。

### 2.3 分支与 refs

```
$ git branch -a -vv
* feat/smartpack-kd                30debf0 [origin/feat/smartpack-kd] fix(20261207-smartpack-saas-backend): enforce deploy TLS SAN check and verified HTTPS probe (P1-4)
  main                             4c5119f [origin/main] Merge pull request #1 from Riandra4trend/feature/warehouse-stock-forklift
  remotes/origin/HEAD              -> origin/main
  remotes/origin/feat/smartpack-kd 30debf0 ...
  remotes/origin/main              4c5119f ...

$ git ls-remote --heads origin
30debf07385f574d5537ec304d60cac1a780a1d2  refs/heads/feat/smartpack-kd
4c5119f48c0d111ffbfda6e9ee917ee2f4c56c20  refs/heads/main
```

- 远端仓库也只有 `feat/smartpack-kd` 与 `main` 两条分支，无 tags。
- 无本地/远端分支携带该迁移。
- 额外 refs（`refs/orca/checkpoints/*`、`refs/codex/turn-diffs/checkpoints/*`）的 tree 中均只有 `0001_init.sql` + `0001_init.down.sql`。
- reflog 无 `reset` / `checkout`（除 2026-12-01 建分支）/ `merge` / `rebase` 痕迹；无 stash（`git stash list` 空）；3 个 dangling stash 提交（`cd50069` / `4b1150f` / `fdd7675`，2026-12-14）及其 index 提交（`81a6f43` / `cf9e2c2` / `dc48230`）只改 `server/middleware/auth.ts`、`server/routes/{auth,admin}*.ts`，无迁移文件、无 `session_epoch`。
- 其他病态目录：本机 `~/OnlyAntigravity/SmartPackage2` 是另一个 JVM 项目（Flyway `V1/V2/V3`），与 `session_epoch` 无关；全盘 `find /Users/tongbucke /tmp -name '0002_auth_session_epoch*'` 无结果。

### 2.4 作者

- `git log --all --author='Orca'` 仅命中 Orca checkpoint 提交（`f1095ad` 等）；`Riandra4trend` 仅 `main` 上 `4c5119f` 及更早的前端提交。无其他协作者引入该迁移。

## 3. 远端库只读查询尝试（未成功）

按任务提供的命令尝试：

```
$ ssh -o ConnectTimeout=8 -p 22222 ga@172.18.184.176 \
    "docker exec -i smartpack-test-pg psql -U smartpack_admin -d smartpack_test -c '...'"
ssh: connect to host 172.18.184.176 port 22222: Operation timed out

$ nc -z -G 6 172.18.184.176 5432 ; echo $?
1
$ ping -c 2 172.18.184.176
2 packets transmitted, 0 packets received, 100.0% packet loss
$ traceroute -m 2 172.18.184.176
1  istoreos (10.10.20.1)  4.393 ms
2  172.16.0.1 (172.16.0.1)  6.278 ms
（后续无响应）
```

- 当前时刻（2026-12-19）从本机到 `172.18.184.176` 的 5432 / 22 / 22222 均不可达；本机未运行任何 SSH 本地转发/隧道（`lsof -nP -iTCP -sTCP:LISTEN` 无 5432/15432 等）。
- 历史日志显示该库曾于 2026-12-18 从本机可达（`/tmp/long-run-logs/.../20261218-190024-iter-04-R11-P1-3.log:364` 记录 `172.18.184.176:5432` RTT ≈ 38ms），但日志中所有 `[live-pg]` 记录均无 `session_epoch` 字样。
- **因此无法现场核对远端 `schema_migrations` 行与 `auth_refresh_tokens` 列定义**；以下结论基于 repo+git 侧证据。若要闭环，需网络恢复后在可执行机器上跑：
  `SELECT version, applied_at FROM schema_migrations ORDER BY 1;`
  `SELECT column_name, data_type, column_default, is_nullable FROM information_schema.columns WHERE table_name='auth_refresh_tokens' ORDER BY ordinal_position;`

## 4. 结论

1. **`0002_auth_session_epoch.sql` 在此仓库的 git 历史中从未存在过**（不是"曾存在后被删除/回退"）：
   - `--diff-filter=ADR` 查不到任何 A/D/R；
   - 迁移目录自初始提交 `c40ed97` 起只被这一条提交触及过；
   - 全对象库（含悬空对象与 checkpoint refs）1417 个 blob 全文扫描 `session_epoch` 为 0 命中，对照组 `auth_refresh_tokens` 为 48 命中。
2. **`session_epoch` 相关代码改动也不在仓库里**：工作树与全部 git 历史均无 `session_epoch` / `auth_session_epoch`；仓库里同名概念只有前端 `apiSessionEpoch` / `activeRefreshEpoch`（`src/smartpack/api/client.ts:234-273`，标签页内会话代际，纯前端 JS 变量，不落库、与服务端 schema 无关）。
3. 远端库里那条 `0002_auth_session_epoch.sql` **应来自本仓库 git 之外的来源**（例如另一份未推送/已丢弃的工作副本、其他机器上的开发分支、或手工/外部工具直接在该测试库执行的 SQL），依据：
   - 远端 origin 只有两条分支（`feat/smartpack-kd`、`main`），且整个对象库无该内容；
   - 迁移目录自 `c40ed97` 起未被第二条迁移触碰；
   - 若该迁移曾在本仓库被 commit 过，`git log --all -S session_epoch` 与 blob 全文扫描不可能同时为 0（即使被 revert 或 reset，对象/悬空对象通常仍在，而这里连 blob 都没有）。
   - 说明：本机当前无法连到远端 PG，故无法给出 `schema_migrations.version` 的实测行文本；需网络恢复后按第 3 节 SQL 补证。

## 5. 影响评估（HEAD 代码 vs 漂移后的远端测试库）

1. **迁移执行器对"库比仓库新"是静默容忍的，不会报错**：
   - `runMigrations`（`server/db/migrate.ts:30-72`）只做 `SELECT version FROM schema_migrations` 得到 applied set，然后遍历本地 `server/db/migrations/*.sql`，对本地存在的文件才执行；**没有"库中存在但本地缺失的版本"校验/告警**。
   - 因此 HEAD 连到该库时：`0002_auth_session_epoch.sql` 因本地无文件而不会被应用也不会被拒绝；`appliedSet` 仅用于跳过，多出的版本行不影响结果，`runMigrations` 返回 `[]`（"No pending migrations."），启动/测试前置(preflight)不会失败。
   - 潜在冲突：若将来 HEAD 合入另一个**同名** `0002_auth_session_epoch.sql`（内容不同），`appliedSet` 会因文件名相同而直接跳过，新迁移永远不会执行；若命名为 `0002_xxx.sql` 等不同名则会尝试执行，可能与库中已漂移的列/对象冲突。
2. **`auth_refresh_tokens` 多出 `session_epoch` 列本身的风险取决于列约束**（当前无法查库确认）：
   - 代码所有对该表的读写都显式列名，**没有 `SELECT *`**：
     - 写入：`server/auth/session.ts:89-90`、`server/routes/auth.concurrency.integration.test.ts:297-298` 只插入 `(organization_id, user_id, token_hash, expires_at)`；
     - 读取：`server/routes/auth.ts:175,194,212,275,283`、`server/auth/session.ts:68,75` 只选/更新 `id,user_id,token_hash,revoked_at,expires_at`。
   - 若 `session_epoch` 是 `NULL` 允许或有 `DEFAULT`：HEAD 代码可正常读写，无报错。
   - 若 `session_epoch` 为 `NOT NULL` 且**无默认值**：所有 `INSERT INTO auth_refresh_tokens` 会报 PostgreSQL `23502`（not-null violation），受影响：
     - 运行时登录/刷新：`issueRefreshToken`（`server/auth/session.ts:89`）；
     - 实库集成测试：`server/routes/auth.concurrency.integration.test.ts` 内多处直插 token 的用例（约 293-300 行段）、RLS 套件中经 `runInitialSeed` 登录/刷新产生的 token；
     - 纯 Mock 单测（`server/routes/auth.test.ts` 等）不受影响，所以仅实库套件会暴露。
   - 若这是 `CHECK`/唯一索引/生成列等其他约束，也可能影响插入或与旧代码语义冲突，需看实际 DDL。
3. **行为/安全语义缺口（推断，需迁移内容确认）**：
   - 列名 `auth_refresh_tokens.session_epoch` 语义上通常是"会话代际/强制下线版本"（改密/重置/禁用时提升 epoch 令旧 refresh token 失效）。HEAD 代码完全没有读写该列：若远端应用/另一分支依赖它做全局会话失效，那么 HEAD 服务连同一库运行时**不会更新也不会校验 epoch**，相关强制下线语义会失效（功能/安全回归），且与写入该列的其他版本服务并存时可能互相看不懂对方会话。
4. **测试/CI 影响**：
   - 单元/静态测试不受影响：`app.test.ts:256-273`、`rls.integration.test.ts:40-63` 只读本地 `0001_init.sql/.down.sql` 文本断言 17 张租户表与 RLS，不检查远端库列集合；`migrate.test.ts` 不检查未知 applied 版本。
   - 实库套件（`hasLivePg` 为真时，如设置了 `TEST_DATABASE_ADMIN_URL`/`TEST_DATABASE_URL` 指向 `172.18.184.176/smartpack_test`）：`testGlobalSetup.ts` 的 `runMigrations` 预检会通过（多出的 0002 被忽略）；风险集中在上述 `INSERT auth_refresh_tokens` 报错（若 NOT NULL 无默认）以及并发/RLS 套件里对 token 数量/撤销行为的断言若隐含 epoch 语义则会偏差。CI（`.github/workflows/deploy.yml:54-55`）用本机全新 `smartpack_ci`，只应用本地 0001，不涉及该漂移。
   - 部署（`deploy/Dockerfile.api:21` 只拷贝本地 `server/db/migrations`；生产 compose 用新 volume + `AUTO_MIGRATE_ON_BOOT=true`）：与远端测试库无关，但同一个 issue 意味着：**任何基于该漂移库的验收结论（12-18 在 172.18.184.176 上跑过的实库门禁）都建立在一个仓库不认识的 0002 迁移之上，无法由 HEAD 复现**，需尽快找到该迁移来源并纳入版本控制，或在确认无人依赖后从测试库回滚/重建。

## 6. 建议（只读阶段不改代码）

1. 网络恢复后用第 3 节两条 SELECT 拉取 `schema_migrations` 版本行与 `auth_refresh_tokens` 完整列定义（含 default / not null），据此确认 `session_epoch` 的约束与是否伴生其他对象变更。
2. 在所有可能产出过该迁移的机器/副本上搜索 `0002_auth_session_epoch.sql` 与 `session_epoch`（本机本仓、本机其他目录、Mac mini/其他协作者副本、CI 缓存）；若找到则补提 PR 合回 `feat/smartpack-kd` 并补回 `.down.sql` + 测试。
3. 若确认无来源/不再需要：在**可写且经批准的**环境里把 `smartpack_test` 重建为只含 `0001_init.sql` 的 schema（或编写一条兼容迁移/回滚脚本），避免实库门禁继续建立在漂移 schema 上。
