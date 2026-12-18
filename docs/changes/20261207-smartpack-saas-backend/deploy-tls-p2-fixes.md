# Deploy TLS P2 fixes — IPv6 SAN 比较、host 规范化、TLS_CA_BUNDLE

- **日期**：2026-12-19
- **仓库 / 分支**：`cargo-load-planner` @ `feat/smartpack-kd`（修复前 HEAD `2c954f0`）
- **依据**：`review-p1-batch.md` P2-1 / P2-2 / P2-3（`deploy/deploy.sh`）
- **改动范围**：仅 `deploy/deploy.sh`、`deploy/.env.example` 与本文档；未改 compose / 镜像 / Dockerfile / 依赖 / CI。
- **本机环境**：macOS（Darwin 27.2.0）、`bash 3.2.57`、`OpenSSL 4.1.0`、`curl 8.7.1`；无 Docker / PostgreSQL（沿用桩 `docker`/`curl` 做端到端 + 真实 `openssl s_server`/`curl` 做 TLS 探针）。文中地址均脱敏为文档示例地址（RFC 5737 `203.0.113.0/24`、RFC 3849 `2001:db8::/32`、`*.example.com`）。

## 1. 修复前复现（均为本机实跑）

| # | 场景 | 修复前实际结果 |
|---|---|---|
| 1 | `PUBLIC_HOST=2001:db8::1`，证书目录为空（自签生成） | 先生成含 `IP:2001:db8::1` 的证书；OpenSSL 在 SAN 中输出规范展开形式 `IP Address:2001:DB8:0:0:0:0:0:1`，旧逻辑 `to_lower` 文本直接比较不相等 → **exit 1**（`subjectAltName does not cover the access host '2001:db8::1'`），未调用 `docker compose` / `curl` |
| 1b | `PUBLIC_HOST=::1`，证书目录为空 | `LOOPBACK_ONLY=1` 时默认 SAN 仅 `DNS:localhost,IP:127.0.0.1`，不含 `::1` → **exit 1** |
| 2 | `normalize_host "HTTPS://app.example.com"` | 返回 `HTTPS`（`${h#https://}` 区分大小写，随后按 `/`、`:` 截断） |
| 2b | `normalize_host "[2001:db8::1]:8443"` | 原样返回 `[2001:db8::1]:8443`（`\[*\]` 要求整串以 `]` 结尾，端口未剥离） |
| 3 | `.env` 未设 `TLS_CA_BUNDLE`，shell 导出 `TLS_CA_BUNDLE=<绝对路径>/user-ca.pem` | 探针仍执行 `curl -fsS --cacert .../certs/tls.crt ...`，shell 变量被静默忽略 |

## 2. 修改内容

### 2.1 `deploy/deploy.sh`

1. **`normalize_host`（`deploy.sh:63`）**
   - scheme 改为大小写不敏感识别（`https://` / `http://`，通过 `to_lower` 判断后保留主机部分原大小写）。
   - 带方括号的 IPv6 字面量（可带端口）统一拆分为裸地址：`[::1]`、`[::1]:8443`、`[2001:db8::1]:8443/path` → `::1` / `2001:db8::1`。
   - 非方括号形式仍沿用既有规则：单冒号视为 `host:port` 剥离端口；裸 IPv6 字面量保持不变；IPv4 与 DNS 名行为不变。
2. **IPv6 规范比较（`deploy.sh:95` `ipv6_canonical`、`deploy.sh:180` `canonical_ip`、`deploy.sh:243` `cert_covers_host`）**
   - 新增纯 bash（兼容 macOS `bash 3.2`）的 IPv6 展开函数，将地址规范为 8 组小写、4 位零填充十六进制（支持 `::` 压缩与内嵌 IPv4 形式；非法输入原样返回，保持 fail-closed）。
   - IP 证书 SAN 比较改为 `canonical_ip(entry) == canonical_ip(host)`：`::1`、`0:0:0:0:0:0:0:1` 等价；`2001:db8::1` 与 OpenSSL 输出的 `2001:DB8:0:0:0:0:0:1` 等价；不同地址仍判定不覆盖。IPv4 文本比较与 DNS 通配符匹配逻辑未改。
   - 自签证书 SAN 生成（`deploy.sh:397-405`）：`LOOPBACK_ONLY=1` 时 `localhost`/`127.0.0.1` 已在默认 SAN 中；当 `PUBLIC_HOST` 为 `::1` 时额外追加 `IP:::1`，使默认回环证书与 IPv4/DNS 一样可直接通过校验。非回环主机与既有 IPv4/DNS 分支不变。
3. **IPv6 URL / `--connect-to` 方括号（`deploy.sh:190` `host_for_url`；`deploy.sh:454`、`456`、`520-521`）**
   - `PROBE_URL`、`CONNECT_TO` 与结尾展示的 `URL`/`API Health` 对裸 IPv6 字面量统一加 `[...]`，如 `https://[2001:db8::1]:8443`、`--connect-to [2001:db8::1]:8443:127.0.0.1:8443`。IPv4 / DNS 名输出与修复前逐字一致。
4. **`TLS_CA_BUNDLE` 读取 shell 环境（`deploy.sh:459-464`）**
   - 保留 `deploy/.env`（`read_env_var TLS_CA_BUNDLE`）为优先来源；当 `.env` 未设置或值为空时回退到 shell 导出的 `TLS_CA_BUNDLE`。相对路径仍相对 `deploy/` 解析；文件不存在仍退出 1。

### 2.2 `deploy/.env.example`

- 说明：该文件在仓库中**已存在且已被 git 跟踪**（`git ls-files deploy/.env.example`），并非不存在；为避免破坏冷启动流程（`deploy.sh` 依赖该模板生成随机密钥），本次在既有文件中 `TLS_CERT_DIR=` 之后追加 `TLS_CA_BUNDLE=`（空值）及 4 行说明注释，未新建同名文件，也未写入任何真实路径或密钥。

## 3. 验证过程与结果

### 3.1 语法检查

```
$ bash -n deploy/deploy.sh
exit=0
```

### 3.2 合成证书 + `cert_covers_host` 判定矩阵

用 `openssl req -x509 -addext "subjectAltName=..."` 生成自签测试证书（`/tmp` 下，不触碰仓库），直接加载修改后的函数验证：

| 证书 SAN（OpenSSL 解码输出） | 访问主机 | 结果 | 退出码 |
|---|---|---|---|
| `DNS:localhost, IP Address:127.0.0.1, IP Address:203.0.113.10` | `203.0.113.10` | pass | 0 |
| 同上 | `203.0.113.11` | fail | 1 |
| 同上 | `127.0.0.1` | pass | 0 |
| 同上 | `localhost` | pass | 0 |
| `DNS:app.example.com` | `app.example.com` | pass | 0 |
| 同上 | `APP.EXAMPLE.COM` | pass | 0 |
| 同上 | `other.example.com` | fail | 1 |
| `IP Address:2001:DB8:0:0:0:0:0:1` | `2001:db8::1` | pass | 0 |
| 同上 | `2001:DB8:0:0:0:0:0:1` | pass | 0 |
| 同上 | `2001:db8::2` | fail | 1 |
| 同上 | `127.0.0.1` | fail | 1 |
| `IP Address:0:0:0:0:0:0:0:1`（由 `IP:::1` 生成） | `::1` | pass | 0 |
| 同上 | `0:0:0:0:0:0:0:1` | pass | 0 |
| 同上 | `::2` | fail | 1 |
| 同上 | `127.0.0.1` | fail | 1 |

`normalize_host` 实测输出：

| 输入 | 输出 |
|---|---|
| `HTTPS://app.example.com` | `app.example.com` |
| `HTTP://app.example.com:8443/x` | `app.example.com` |
| `https://[2001:db8::1]:8443/x` | `2001:db8::1` |
| `[2001:db8::1]:8443` | `2001:db8::1` |
| `[::1]` / `[::1]:8443` | `::1` / `::1` |
| `2001:db8::1` | `2001:db8::1` |
| `203.0.113.10:8443` | `203.0.113.10` |
| `localhost:8443` | `localhost` |
| `app.example.com` | `app.example.com` |

### 3.3 `deploy.sh` 端到端（`/tmp` 副本 + 桩 `docker`/`curl`）

以合成证书替换 `certs/tls.{crt,key}`，经 `PATH` 注入记录参数的桩 `docker`/`curl`，实跑完整脚本：

| 场景 | 退出码 | 关键输出 / 探针实参 |
|---|---|---|
| IPv4 命中：`PUBLIC_HOST=203.0.113.10`（证书含该 IP） | 0 | `TLS certificate SAN check passed for '203.0.113.10'`；`curl -fsS --cacert .../certs/tls.crt https://127.0.0.1:8443/api/v1/health` |
| IPv4 未命中：`PUBLIC_HOST=203.0.113.11` | 1 | `subjectAltName does not cover`；未调用 `docker`/`curl` |
| DNS 命中：`PUBLIC_HOST=app.example.com`（证书仅 DNS） | 0 | `--cacert .../certs/tls.crt --connect-to app.example.com:8443:127.0.0.1:8443 https://app.example.com:8443/api/v1/health` |
| DNS 未命中：`PUBLIC_HOST=other.example.com` | 1 | `subjectAltName does not cover`；未调用 `docker`/`curl` |
| **IPv6 命中（修复前 exit=1 的那条）**：`PUBLIC_HOST=2001:db8::1` | **0** | `--cacert .../certs/tls.crt --connect-to [2001:db8::1]:8443:127.0.0.1:8443 https://[2001:db8::1]:8443/api/v1/health`；输出 `https://[2001:db8::1]:8443/` |
| IPv6 未命中：`PUBLIC_HOST=2001:db8::2` | 1 | `subjectAltName does not cover`；未调用 `docker`/`curl` |
| IPv6 回环命中：`PUBLIC_HOST=::1`（证书 SAN `IP:::1`） | 0 | `--connect-to [::1]:8443:127.0.0.1:8443 https://[::1]:8443/api/v1/health` |
| IPv6 回环未命中：`PUBLIC_HOST=::1`（证书仅 `IP:2001:db8::1`） | 1 | `subjectAltName does not cover` |
| 大写 scheme：`PUBLIC_HOST=HTTPS://app.example.com` | 0 | 归一化为 `app.example.com`，探针同上 `--connect-to app.example.com:...` |
| 方括号+端口：`PUBLIC_HOST=[2001:db8::1]:8443` | 0 | 归一化为 `2001:db8::1`，探针同上 `[2001:db8::1]` |

自签证书生成路径（清空 `certs/` 后运行）：

| `PUBLIC_HOST` | 退出码 | 生成 SAN 实读 | 说明 |
|---|---|---|---|
| `::1` | 0 | `DNS:localhost, IP Address:127.0.0.1, IP Address:0:0:0:0:0:0:0:1` | 新增 `IP:::1`；SAN 校验通过 |
| `2001:db8::1` | 0 | `DNS:localhost, IP Address:127.0.0.1, IP Address:2001:DB8:0:0:0:0:0:1` | 修复前同一命令 exit 1 |
| `203.0.113.10` | 0 | `DNS:localhost, IP Address:127.0.0.1, IP Address:203.0.113.10` | IPv4 既有行为不变 |
| `app.example.com` | 0 | `DNS:localhost, IP Address:127.0.0.1, DNS:app.example.com` | DNS 既有行为不变 |

`TLS_CA_BUNDLE` 行为（`PUBLIC_HOST=127.0.0.1`，桩 `curl` 记录参数）：

| 来源 | 退出码 | 探针实参 |
|---|---|---|
| shell 环境（绝对路径） | 0 | `--cacert .../user-ca.pem` |
| shell 环境（相对路径 `./user-ca.pem`） | 0 | `--cacert <deploy目录>/user-ca.pem` |
| shell 环境（文件不存在） | 1 | `Error: TLS_CA_BUNDLE=... not found at ...` |
| `.env` 与 shell 同时设置 | 0 | `--cacert .../dotenv-ca.pem`（`.env` 优先） |
| `.env` 值为空 + shell 设置 | 0 | `--cacert .../user-ca.pem`（回退 shell） |
| 更新后的 `.env.example` 冷启动 | 0 | 生成 `.env`（含 `TLS_CA_BUNDLE=`），证书生成/校验/探针正常 |

### 3.4 真实 TLS 探针（`openssl s_server` + 真实 `curl 8.7.1`）

在 `/tmp` 启动真实 TLS 服务（`openssl s_server -accept 127.0.0.1:18443 -www`），用与 `deploy.sh` 相同的 `--cacert` / `--connect-to` 形式实测：

| 场景 | 证书 SAN | 失败/成功 | curl 退出码 |
|---|---|---|---|
| `--cacert cert https://127.0.0.1:18443/` | 含 `IP:127.0.0.1` | 成功 | 0 |
| 同上但不加 `--cacert` | 同上 | 失败（`self signed certificate`） | 60 |
| `--cacert cert --connect-to app.example.com:18443:127.0.0.1:18443 https://app.example.com:18443/` | `DNS:app.example.com` | 成功 | 0 |
| `--cacert cert https://127.0.0.1:18443/`（主机不匹配） | 同上 | 失败（`no alternative certificate subject name matches`） | 60 |
| `--cacert --connect-to evil.example.org:...` | 同上 | 失败（主机名不匹配） | 60 |
| `--connect-to app.example.com:...` 但不加 `--cacert` | 同上 | 失败（证书校验未跳过） | 60 |
| `--cacert --connect-to '[::1]:18443:127.0.0.1:18443' 'https://[::1]:18443/'` | `IP:::1` | 成功 | 0 |
| 同上但不加 `--cacert` | 同上 | 失败 | 60 |
| `--cacert https://127.0.0.1:18443/`（主机不匹配） | `IP:::1` | 失败（`target ipv4 address`） | 60 |
| `--cacert --connect-to '[2001:db8::1]:18443:127.0.0.1:18443' 'https://[2001:db8::1]:18443/'` | `IP:2001:db8::1` | 成功 | 0 |
| 同上但主机改为 `[2001:db8::2]` | 同上 | 失败（`target ipv6 address`） | 60 |
| `--connect-to '[2001:db8::1]:...'` 但不加 `--cacert` | 同上 | 失败（证书校验未跳过） | 60 |

结论：探针不跳过证书校验；`--cacert` 为必需信任锚，主机名/IP 不匹配时 `curl` 返回 60（脚本探针因此判失败）；IPv6 方括号形式在真实 `curl` 下可用。

### 3.5 门禁四项（仓库根目录实跑）

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run typecheck` | 0 | `tsc --noEmit && tsc -p tsconfig.server.json --noEmit` 无错误 |
| `npm test` | 0 | `Test Files 48 passed \| 6 skipped (54)`；`Tests 573 passed \| 39 skipped (612)`；`Duration 18.52s`（含 `server/db/rls.integration.test.ts` 对 `deploy.sh` 的静态断言，通过） |
| `npm run build` | 0 | `✓ built in 294ms`（仅既有 >500 kB chunk 提示） |
| `npm run build:server` | 0 | `dist-server/index.mjs 399.0kb`、`dist-server/packingWorkerEntry.mjs 71.6kb` |

## 4. 验证边界与未做项

- 本机无 Docker 与 PostgreSQL：端到端为 `/tmp` 副本 + 桩 `docker`/`curl`，未启动 Compose、未做真实镜像构建、未跑实时 PG 套件（6 个文件 / 39 个用例按既有条件跳过）。
- 未在真实 IPv6 网络上做容器端口绑定与浏览器访问；IPv6 相关验证覆盖 SAN 判定、证书生成、URL/`--connect-to` 参数生成以及真实 `curl` 对 `[::1]`/`[2001:db8::1]` 的主机名校验路径。
- `PUBLIC_HOST` 仍未写入 `deploy/.env.example`（review P2-3 曾提及，但不在本次三项修复范围内，按最小改动未顺手处理）。
- 未修改 `progress.md`、`state.json` 或其他文件；未改 compose、Dockerfile、依赖与 CI。
