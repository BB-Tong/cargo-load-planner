# fix-papaparse-audit evidence

## 范围与基线

- 基线提交：`d4ebe8cd5c4778c7188eb4cda91b38949469e167`（原 `origin/main`）；工作分支 `BB-Tong/fix-papaparse` 经协调者确认后由 `b33f3d9` 本地快进至该基线，未改动 `main`，未推送。
- 拦截项：远端 `security-and-docker` 的 `node scripts/verify-prod-audit.mjs` 报告生产依赖漏洞 `papaparse (node_modules/papaparse@5.7.0) | HIGH | GHSA-2m3w-6mh6-8j3w | PapaParse: quadratic-time quoted CSV parsing causes denial of service`；修复版本 `5.7.1`，位于既有 `"papaparse": "^5.7.0"` 范围内。
- 本次仅修改：
  - `package.json`：仅 `dependencies.papaparse` 由 `"^5.7.0"` 改为 `"^5.7.1"`。
  - `package-lock.json`：仅 `packages[""].dependencies.papaparse` 由 `"^5.7.0"` 改为 `"^5.7.1"`，以及 `packages["node_modules/papaparse"]` 的 `version`、`resolved`、`integrity` 更新为 `5.7.1` 对应值（`license: MIT` 未变）。全文件仅此 3 行 + root 依赖声明 1 行发生变更；无其他 `papaparse` 嵌套条目（仅 `node_modules/@types/papaparse`，未改动）；缩进/键序/换行格式与原文件一致，JSON 可解析。
  - `docs/changes/fix-papaparse-audit/evidence.md` 与 `docs/changes/fix-papaparse-audit/logs/*.log`。
- 未修改任何源码（`src/*`、`server/*`、`scripts/*`、`.github/*`、`deploy/*`）、其他依赖、测试豁免或审计白名单。

## 官方元数据与完整性核验

- 元数据来源：`https://registry.npmjs.org/papaparse/5.7.1`
  - `version` = `5.7.1`
  - `dependencies` 缺省（无新增依赖）
  - `license` = `MIT`
  - `dist.tarball` = `https://registry.npmjs.org/papaparse/-/papaparse-5.7.1.tgz`
  - `dist.integrity` = `sha512-qOR+UDWv6D3hMxnWWOk0ZpBdCkd+kw5Yh7aXOaNSQU8A+73EA2bhW7EiUix/hY0yulUi5FRvt7PpYSI2VDvY0g==`
  - `dist.shasum` = `8952b4d3efe36e9a7d1ced702792e746ca34558a`
- 将 tarball 下载至独占临时目录（`mktemp -d /private/tmp/fix-papaparse.XXXXXX`），分别用 Node `crypto.createHash('sha512')`（Base64）与 `crypto.createHash('sha1')`（hex）计算：
  - 实际 SHA-512 Base64 与 `dist.integrity` 逐字符一致（`sha512 match: true`）；`shasum -a 512` 的 hex 摘要与 Node 计算一致。
  - 实际 SHA-1 与 `dist.shasum` 一致（`sha1 match: true`）。
  - `package-lock.json` 中 `integrity` 与上述 `dist.integrity` 完全一致。
- 将核验过的 `papaparse-5.7.1.tgz` 解包替换本工作区未跟踪的 `node_modules/papaparse`，`require('./node_modules/papaparse/package.json').version` 输出 `5.7.1`；`node_modules/` 被 `.gitignore` 忽略，未提交入库。临时目录 `/private/tmp/fix-papaparse.*` 已删除。
- 证据日志：`logs/11-papaparse-571-integrity.log`、`logs/01-quoted-csv-regression.log`。

## 本地隔离门禁结果

执行环境：`env -i HOME="$HOME" PATH=/private/tmp/node-v24.24.0-darwin-arm64/bin:/usr/bin:/bin:/usr/sbin:/sbin`，Node `v24.24.0`，直接调用 `node` 与 `node_modules/.bin/*` CLI。

| # | 门禁 | 真实结果 | 退出码 | 日志 |
| --- | --- | --- | --- | --- |
| 1 | 带引号字段 CSV 解析回归（含 BOM、内嵌逗号/双引号/换行、中文）与 5 万组引号/分隔符大输入计时 | 期望行完全匹配；大输入毫秒级完成；未闭合引号按预期返回 `MissingQuotes` | 0 | `logs/01-quoted-csv-regression.log` |
| 2 | 针对性单测 `server/services/csvImport.test.ts` + `server/ci/verifyProdAudit.test.ts` | `Test Files 2 passed (2)`；`Tests 13 passed (13)` | 0 | `logs/02-vitest-targeted.log` |
| 3 | `tsc --noEmit`（客户端） | 无输出（通过） | 0 | `logs/03-tsc-client.log` |
| 4 | `tsc -p tsconfig.server.json --noEmit`（服务端） | 无输出（通过） | 0 | `logs/04-tsc-server.log` |
| 5 | 全量 `vitest run` | `Test Files 56 passed \| 6 skipped (62)`；`Tests 644 passed \| 41 skipped (685)`；与主干 `d4ebe8c` 基线一致，零新增跳过 | 0 | `logs/05-vitest-full.log` |
| 6 | `vite build` | `2610 modules transformed`，`built in 630ms`（仅既有 chunk >500 kB 提示） | 0 | `logs/06-vite-build.log` |
| 7 | `esbuild server/index.ts --bundle --platform=node --format=esm --target=node20 --packages=external --outfile=dist-server/index.mjs` | 生成 `dist-server/index.mjs`（401.3kb） | 0 | `logs/07-esbuild-server.log` |
| 8 | `esbuild server/services/packingWorkerEntry.ts ... --outfile=dist-server/packingWorkerEntry.mjs` | 生成 `dist-server/packingWorkerEntry.mjs`（73.7kb） | 0 | `logs/08-esbuild-worker.log` |
| 9 | `node --check dist-server/index.mjs` 与 `node --check dist-server/packingWorkerEntry.mjs` | 两产物语法检查均通过 | 0 / 0 | `logs/09-node-check.log` |
| 10 | 凭据扫描（变更集 + 全量跟踪文件） | 变更/新增文件（`package.json`、`package-lock.json`、本变更目录）0 命中；全量跟踪文件私钥/云商与平台令牌/JWT 模式 0 命中；带凭据连接串模式仅命中既有合成 CI/测试夹具与占位符（`.github/workflows/deploy.yml`、`server/app.test.ts`、`server/config/env.ts` 及既有变更记录，日志中 userinfo 已脱敏），本次变更文件内 0 命中 | 0 | `logs/10-credential-scan.log` |
| 11 | 日志清理 | `logs/` 全部入库日志行尾空格已清除，EOF 无多余空行（单换行结尾） | 0 | — |
| 12 | `git diff --cached --check`（提交前） | 无输出 | 0 | — |
| 13 | `git diff --check d4ebe8cd5c4778c7188eb4cda91b38949469e167..HEAD`（提交后） | 无输出 | 0 | — |

补充说明：

- 针对全量跟踪树的带凭据连接串扫描命中的均为变更前既有内容：`.github/workflows/deploy.yml` 中仅供临时 CI Postgres 使用的合成口令（既有审查记录已说明非客户/生产凭据）、`server/app.test.ts` 中测试夹具、`server/config/env.ts` 中模板/本地默认值、以及既有文档中的 `<REDACTED>` 占位；本次变更未触碰这些文件。
- 提交后工作区干净（`git status --porcelain` 无输出），仅被 `.gitignore` 忽略的 `node_modules/`、`dist/`、`dist-server/` 存在于本地。

## 未验边界与远端核验项

- 本机无可用 `npm` CLI：`/private/tmp/node-v24.24.0-darwin-arm64/bin/npm` 符号链接指向的 `../lib/node_modules/npm/bin/npm-cli.js` 缺失，且系统无全局 `npm`。因此以下项目**未在本机实测**，须在 PR 远端 GitHub Actions 核验：
  - 完整 `npm ci`（按更新后的 lockfile 全新安装并验证 registry tarball 完整性）；
  - `node scripts/verify-prod-audit.mjs`（含 `papaparse@5.7.1` 的 0 high / 0 critical 实测）；
  - `live-pg`（PG16）与 `security-and-docker`（生产审计、Compose、双镜像构建）作业；
  - 远端 `ci` 作业（`npm ci`、类型检查、单测、构建）。
- 本地 `node_modules` 系从同级工作区 `closure-k` 克隆（`cp -cR`，未修改 `closure-k`）后仅用核验过的 5.7.1 tarball 替换 `node_modules/papaparse`；本地门禁不等同于远端 `npm ci` 的解析结果，lockfile 正确性最终由远端 `npm ci` 验证。
- 本次仅本地提交，未 push、未开 PR、未合并、未改动其他工作区；后续由协调者进行独立异构 H 档复核后再推送并运行远端三项 CI。

## 回退方案

- 回退命令：`git revert <implementation commit SHA>`。
- **风险接受**：回退将恢复 `package.json`/`package-lock.json` 中的 `papaparse@5.7.0`，即重新引入已知 HIGH 漏洞 `GHSA-2m3w-6mh6-8j3w`（quadratic-time quoted CSV parsing DoS），因此执行回退须有明确风险接受与记录。
