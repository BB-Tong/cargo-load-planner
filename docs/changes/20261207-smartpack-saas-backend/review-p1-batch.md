**放行（可进入 P0 门禁）**

# P1 批次只读对抗性审查报告（P1-1 ~ P1-5）

- **审查日期**：2026-12-19
- **仓库 / 分支**：`/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner` @ `feat/smartpack-kd`，HEAD `e78e699`
- **审查范围**：`0319ddb..e78e699` 内的 5 个 P1 修复提交（相对各自父提交），逐个 `git show` 核对；`c6ec34a`（review-12 基线）是 `0319ddb` 的祖先（`git merge-base --is-ancestor c6ec34a HEAD` 退出码 `0`）。任务说明里的 HEAD `c6ec34a` 与当前分支实际 HEAD 不一致，本报告以实际 HEAD `e78e699` 为准。
- **审查方式**：只读。除新建本报告文件外未修改任何文件、未提交；`git status --short` 仅列出既有未跟踪文件 `docs/changes/20261207-smartpack-saas-backend/schema-drift-0002-auth-session-epoch.md`（非本批次产物）。

| 切片 | 提交 | 题目 |
|---|---|---|
| P1-1 | `bf59ced` | localise workbench key operation prompts |
| P1-2 | `2637002` | skip duplicate void versions and protect SELECT snapshots |
| P1-3 | `a5604ab` | narrow version summary query to metadata columns |
| P1-4 | `30debf0` | enforce deploy TLS SAN check and verified HTTPS probe |
| P1-5 | `e78e699` | complete R3-P1-7 dynamic verification regressions |

`git diff --check 0319ddb..HEAD` 退出码 `0`，无空白错误。

## 结论

**放行（可进入 P0 门禁）。**

- 5 个提交均只改任务范围内文件，未引入新的 P0 或 P1；本报告列出的 P2/P3 均为非阻断项或既有残余，不要求在本批次回退。
- P1-1 补齐了 review-12 点名的四处工作台关键文案，中英词典键集与占位符一致；P1-2 / P1-3 的 SQL 改动语义正确，回滚接口未被误伤；P1-4 的 HTTPS 探针确实不再跳过证书校验（已用真实 `openssl`/`curl` 复核）；P1-5 的两处最小修复等价且 17 个新增用例全部通过。
- **必须修的条目：无。** 进入 P0 门禁前仍需按原门禁补跑实库/Compose（本机无 PostgreSQL/Docker，见 P2-5）。

## 门禁复核（本机实跑，退出码）

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run typecheck` | `0` | `tsc --noEmit && tsc -p tsconfig.server.json --noEmit` 无错误 |
| `npm test` | `0` | `Test Files 48 passed \| 6 skipped (54)`；`Tests 573 passed \| 39 skipped (612)`；耗时 18.66s |
| `npm run build` | `0` | `✓ built in 314ms`（仅既有 >500 kB chunk 提示） |
| `npm run build:server` | `0` | `dist-server/index.mjs 399.0kb`、`dist-server/packingWorkerEntry.mjs 71.6kb` |
| `bash -n deploy/deploy.sh` | `0` | 语法检查通过 |

与 `progress.md` 各棒记录核对：通过数 554 → 555 → 556 → 556 → 573 与提交新增用例数（+5 / +1 / +1 / +0 / +17）算术一致，当前全量 573 与 P1-5 记录一致（基线 556 为 P1-4 后数值，`dynamic-verification-r12.md` §5）。

## P0：阻断上线

**未确认新的 P0。** 5 个提交均为局部修复/补测，未触及鉴权、RLS、迁移、依赖、CI 或数据写入的跨租户边界。

## P1：强烈建议上线前修复

**未确认新的 P1。** 逐项核销如下（代码路径 + 实跑证据）：

| 切片 | 核查结论 | 证据 |
|---|---|---|
| P1-1 | 已闭环：review-12 P1 #1 点名的四处（版本冲突提示/刷新按钮、草稿恢复提示/忽略与恢复按钮、明细切换与三个页签、推荐/否决徽标）全部改走 `t(...)`；`src/i18n/zh.ts:1848-1861`、`src/i18n/en.ts:1846-1860` 同键新增 14 个键，键集与占位符一致。 | `src/smartpack/pages/Workbench3DPage.tsx:1601`、`:1602`、`:1617-1631`、`:1640`、`:1650`、`:1973-1979`、`:2114-2115`；`src/smartpack/workbenchCopy.test.ts:37-172` 共 5 例；`npm run typecheck`、`npx vitest run src/smartpack/workbenchCopy.test.ts` 通过；`src/i18n/i18n.test.ts:33-49` 键/占位符一致性断言通过。中文渲染与改前逐字等价（如 `检测到 {savedAt} …草稿{versionDetail}，是否恢复？`）。 |
| P1-2 | 已闭环：重复作废已 `VOIDED` 柜时在变更状态前直接返回，不写版本/ESB/审计；混合新旧柜只计新作废柜数；裁剪 SQL 增加 `change_type <> 'SELECT'` 保护选择快照。 | `server/routes/plans.ts:3330-3349`（`newlyVoidedContainerIds` 与早退）、`:3413` / `:3427` / `:3440`（摘要与日志只用新作废数）、`:1421-1431`（`AND change_type <> 'SELECT'`）；`server/routes/plans.test.ts:3383-3603` 覆盖重复作废、混合作废、最后一柜作废、`max_plan_versions=1` 下保留 SELECT 四场景，定向运行通过。早退位于 `esb_outbound_logs`/`recordAuditLog` 写入（`plans.ts:3420-3444`）之前，故“不写 ESB/审计”由代码路径成立（测试未断言，见 P3-1）。 |
| P1-3 | 已闭环：版本摘要列表 SELECT 收窄为 8 个元数据列，不再读取 `containers_json` / `unplaced_unit_ids`；类型 `PlanVersionSummaryRow` 同步收窄；响应字段集合未变（改前也未返回布局字段）。**回滚接口未被误伤**：回滚快照查询仍读取 `containers_json, unplaced_unit_ids`。 | `server/routes/plans.ts:146-148`、`:2528-2534`、回滚 `:2595-2599`；`server/routes/plans.test.ts:3606-3722`（断言摘要 SQL 不含布局列、响应仅 8 个键、回滚 SQL 含两列且回滚后 `containers`/托位数完整），定向运行通过；前端 `src/smartpack/api/client.ts:1096` 消费的 `PlanVersionSummary`（`src/smartpack/types.ts:376-390`）无布局字段，契约不变。 |
| P1-4 | 已闭环（IPv4/DNS 路径）：访问主机解析 + 自签 SAN 纳入 `PUBLIC_HOST` + 启动前 SAN 校验失败即退出 1；HTTPS 探针去掉 `-k`，改为 `--cacert`（自签证书 / `TLS_CA_BUNDLE` / 系统信任链）并保留主机名校验，仅域名/IP 证书时用 `--connect-to` 连回环同时保留 SNI/Host 校验。 | `deploy/deploy.sh:250-325`（主机解析与 SAN 校验）、`:330-375`（探针）；`grep -nE 'curl|insecure| -k|kfsS' deploy/deploy.sh` 无 `-k`/`-kfsS`/`--insecure`；`server/db/rls.integration.test.ts:139-153` 静态断言在 `npm test` 中实际执行（定向 `-t "configures non-superuser"` 1 passed）。真实 `openssl`/`curl` 复核见下节。 |
| P1-5 | 已闭环：`DragController.tsx:495` 手写 `-cy` 改为 `setThree`（与 `coords.ts` 的 `(x, z, -y)` 逐值等价）；`engine.ts:312-321` 的 `canonicalSignatureJson` 键序由宿主 locale 相关的 `localeCompare` 改为码元序；`engine.ts` 不再含 `toLocaleString(` / `localeCompare(`（`grep -n` 仅命中注释），`sequence.ts` 无 i18n 运行时导入。 | `src/scene/DragController.tsx:9,495`；`src/smartpack/engine.ts:316-319`；新增 17 例：`src/scene/scene.test.ts:145-240,596-662`（+7）、`src/sim/sequence.test.ts:96-147`（+2）、`src/smartpack/engine.test.ts:2395-2556`（+3）、`src/smartpack/hardConstraintOutput.test.ts:1459-1683`（+5）；定向 `npx vitest run … -t "R3-P1-7"` 结果为 `17 passed`。证据文档 `docs/changes/20261207-smartpack-saas-backend/dynamic-verification-r12.md`。 |

### P1-4 “确实不再跳过证书校验”的独立复现

在 `/tmp`（不触碰仓库）用 `openssl s_server` 起真实 TLS 服务，证书按 `deploy.sh` 同参数生成（`-addext "subjectAltName=DNS:localhost,IP:127.0.0.1"`）：

| 命令 | 退出码 / 结果 |
|---|---|
| `curl -fsS --cacert tls.crt https://127.0.0.1:18443/` | `0`（自签叶证书 `CA:TRUE`，`--cacert` 可验证） |
| `curl -fsS https://127.0.0.1:18443/`（不加信任锚） | `60`（拒绝，证明未跳过校验） |
| `curl -fsS --cacert tls.crt --connect-to localhost:18443:127.0.0.1:18443 https://localhost:18443/` | `0` |
| 域名证书 + `--connect-to app.example.com:18444:127.0.0.1:18444` + `--cacert` | `200`（rc=0，`app.example.com` 无需可解析） |
| 同证书、目标主机改为 `evil.example.org` | rc=`60`（`no alternative certificate subject name matches target host name`） |
| 同 `--connect-to`、不加 `--cacert` | rc=`60`（证书校验未被跳过） |

用桩 `docker`/`curl` 在 `/tmp/p1deploy` 端到端跑 `deploy.sh`（副本 + 伪造 `.env`）：

| 场景 | 退出码 | 探针实际参数 |
|---|---|---|
| `PUBLIC_HOST` 未设（macOS `hostname -I` 不可用 → loopback） | `0` | `--cacert .../certs/tls.crt https://127.0.0.1:8443/api/v1/health`；输出 loopback-only 警告 |
| `PUBLIC_HOST=app.example.com`（已有仅域名+IP 证书） | `0` | `--cacert .../certs/tls.crt --connect-to app.example.com:8443:127.0.0.1:8443 https://app.example.com:8443/api/v1/health` |
| `PUBLIC_HOST=10.10.20.121`（SAN 含该 IP） | `0` | `--cacert … --connect-to 10.10.20.121:8443:127.0.0.1:8443 https://10.10.20.121:8443/api/v1/health` |
| `PUBLIC_HOST=10.10.20.99`（SAN 不覆盖） | `1` | 未调用 `docker compose`、未发出任何 `curl`，打印修复选项 |
| `PUBLIC_HOST=https://app.example.com:8443/x` | `0` | 归一化为 `app.example.com`，同上 `--connect-to` |

## P2：可延后优化（非阻断）

1. **`deploy.sh` 对 IPv6 字面量自相矛盾，且探针 URL/`--connect-to` 未加方括号。**
   - 位置：[deploy.sh:138-146](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/deploy/deploy.sh:138)、[deploy.sh:289](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/deploy/deploy.sh:289)、[deploy.sh:341-343](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/deploy/deploy.sh:341)。
   - 依据：`cert_covers_host` 对 IP 只做字符串比较（`to_lower`），而 OpenSSL 在 SAN 文本中把 IPv6 规范化为展开式大写（`IP Address:2001:DB8:0:0:0:0:0:1`），与主机 `2001:db8::1` 永不相等。
   - 复现：`PUBLIC_HOST=2001:db8::1 bash deploy.sh`（/tmp 副本）→ 先生成含 `IP:2001:db8::1` 的自签证书，随后同一脚本立即报 `subjectAltName does not cover the access host '2001:db8::1'` 并 `exit=1`。另外 `PROBE_URL="https://${PROBE_HOST}:${WEB_HTTPS_PORT}"` 与 `CONNECT_TO` 对 IPv6 未加 `[...]`，即使 SAN 通过也无法组成合法 URL。属 fail-closed，不影响 IPv4/域名部署，文档也未声明 IPv6 支持；建议后续用 `openssl` 规范化后比较，或显式拒绝 IPv6 并提示。`::1` 属回环回退，因默认 SAN 只含 `DNS:localhost,IP:127.0.0.1` 同样无法通过校验。
2. **`normalize_host` 只剥离小写 scheme，且 `[IPv6]:port` 不被规范化。**
   - 位置：[deploy.sh:63-77](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/deploy/deploy.sh:63)。
   - 依据/复现：`normalize_host "HTTPS://app.example.com"` 返回 `HTTPS`（`h="${h#https://}"` 区分大小写，随后被 `%%/*` 与 `%:*` 截成 `HTTPS`），端到端得到 `subjectAltName does not cover the access host 'HTTPS'`、`exit=1`；`normalize_host "[2001:db8::1]:8443"` 返回原串（`\[*\]` 要求整串以 `]` 结尾，且端口剥离条件 `!= *:*:*` 不成立）。小写 `https://…` 正常。建议先 `to_lower` scheme 或用正则解析 `host[:port]`。
3. **`TLS_CA_BUNDLE` 只从 `deploy/.env` 读取，不读进程环境变量；且 `PUBLIC_HOST`/`TLS_CA_BUNDLE` 未写入模板。**
   - 位置：[deploy.sh:346](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/deploy/deploy.sh:346)、[deploy/.env.example:1-27](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/deploy/.env.example:1)。
   - 依据：`PUBLIC_HOST` 走 `"${PUBLIC_HOST:-}"` 再回退 `read_env_var`（`deploy.sh:250-252`），而 `TLS_CA_BUNDLE` 仅 `read_env_var`；运维若以 shell 导出 `TLS_CA_BUNDLE=/etc/ssl/corp-ca.pem`（私有 CA 场景）会被静默忽略，探针回退到系统信任库而失败。`.env.example` 也没有这两个键的说明。`deploy/.env.example` 不在 P1-4 允许改动范围内，故仅建议在后续文档切片补齐。
4. **`Workbench3DPage.tsx` 仍有 92 行硬编码中文（既有残余，非本批次引入）。**
   - 位置示例：[Workbench3DPage.tsx:1559](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:1559)（选定此方案）、[:1589](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:1589)（废止重算）、[:1832](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:1832)（保存修改）、[:2152](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:2152)。
   - 依据：`grep -cP '[\x{4e00}-\x{9fff}]' src/smartpack/pages/Workbench3DPage.tsx` = `92`。P1-1 只覆盖 review-12 P1 #1 点名的四处（`bf59ced` 的 diff 仅这四处），其余为 R3-P1-2 既有残余，`dynamic-verification-r12.md` §6.4 也已注明超出 P1-5 范围。建议另开切片迁入词典。
5. **实库门禁本机无法执行，P1-2 / P1-3 的 SQL 语义仅在 Mock 与代码阅读层面验证。**
   - 依据：`which psql pg_ctl initdb postgres docker` 全部无输出（退出码 1）；`npm test` 中 6 个实时 PG 套件文件被 `describe.skipIf(!hasLivePg)` 跳过（39 个用例 skipped）。`plans.test.ts` 的 Mock 对裁剪 SQL 是按 SQL 文本 `change_type <> 'SELECT'` 与 `>` 语义自行模拟（`server/routes/plans.test.ts:663-682`），测试通过可证明路由逻辑与 SQL 文本一致，但不能替代 PostgreSQL 实际执行。建议 P0 门禁在有 PG 的环境补跑全量门禁，并为 `plans.occupancy.integration.test.ts` 增补重复作废与低保留上限场景。

## P3：细节 / 测试严谨性（非阻断）

1. **P1-2 测试未断言“不写 ESB/审计”。** `plans.test.ts:229-230` 的 Mock 对 `INSERT INTO audit_logs` / `INSERT INTO esb_outbound_logs` 仅吞掉不入库；新用例（`plans.test.ts:3383-3603`）只断言版本号与版本列表条数。该行为由早退位置（`plans.ts:3346-3349` 位于 `plans.ts:3420-3444` 写入之前）保证，但测试未固化，后续若把 ESB/审计写入提前会漏检。
2. **P1-3 测试对回滚的“动态”验证有限。** Mock 的版本快照查询分支（`plans.test.ts:685-688`）按 `version_no` 直接从内存 `versions` 数组返回整行，不解析列清单；测试对回滚完整性的断言依赖内存行，真正的列清单保护由 SQL 文本断言（`plans.test.ts:3702-3707`）与 `plans.ts:2594-2599` 的代码阅读保证。摘要用例的入参为 2 条小记录，未覆盖大布局传输收益。
3. **P1-1 源码断言为四处切片精确字符串匹配。** `workbenchCopy.test.ts:7-15` 的 `sliceBetween` 依赖注释标记，四处之外新增的中文或把 `t(...)` 写法改成等价但不同格式的调用都不会被覆盖；断言脆弱（注释改名即红），但当前用例真实通过且能防止回退到硬编码。
4. **P1-4 动态场景未落成自动化测试。** `rls.integration.test.ts:139-153` 只做 `deploySh` 子串断言（`toContain`/`not.toContain`）；`progress.md` 中记录的六种桩场景是本棒人工在 /tmp 执行，仓库内无对应脚本或测试。建议后续补一个可重复执行的 shell/Node 用例，覆盖 SAN 不匹配退出 1 与 `--cacert`/`--connect-to` 参数生成。
5. **范围外既有项**（本批次未触碰，避免越界）：`src/scene/DropController.tsx:368/383/392` 与 `src/scene/goods/orientation.ts:15` 的手写坐标翻转；`server/routes/plans.ts:609/615/616` 的 `localeCompare`（`dynamic-verification-r12.md` §6 已记录）。`engine.ts` 键序由 `localeCompare` 改为码元序后，签名在运行时由当前实现现场计算（`engine.ts:485-487` 比较的是两个现场签名，不落库），不会使升级前已保存的 `checks` 快照失效。

## 工作区与流程核对

- 每个 P1 提交均按仓库工作流更新了 `docs/changes/20261207-smartpack-saas-backend/progress.md`（棒次 #92~#96，沿用既有字段）与 `state.json`（追加 `P1-1`~`P1-5` 切片，`status: done`、`commit: null`、`updatedAt` 递增；顶层 `phase: fix`、`reviewRound: 12`、`currentSlice: null`、`retries: 0` 与“P1-5 已收口”状态一致）。
- 本报告新建为 `docs/changes/20261207-smartpack-saas-backend/review-p1-batch.md`；按“只读、不提交”要求未运行 `git add`/`git commit`，由协调者统一提交。未 push、未切分支、未改依赖与 CI。
- 本机 `npm run build` / `npm run build:server` 产生了被 `.gitignore` 忽略的 `dist/`、`dist-server/`；`git status --short` 无已跟踪文件改动。

## 验证边界

- 未在浏览器/WebGL 中实测连续拖拽帧率、手势交互与光照画面（`dynamic-verification-r12.md` §6.1 已声明）；拖拽写入计数为 `publishDragPreview` + Zustand 订阅计数与源码契约验证。
- 本机无 PostgreSQL 与 Docker，未运行实时 PG 套件（6 文件 / 39 用例跳过）、未启动生产 Compose、未做真实镜像构建（`deploy.sh` 端到端为桩 `docker`/`curl` + 真实 `openssl`/`curl` 复核）。
- 未做全仓库安全审计；本报告仅覆盖 `0319ddb..e78e699` 的 5 个 P1 提交及其直接相关调用链。
