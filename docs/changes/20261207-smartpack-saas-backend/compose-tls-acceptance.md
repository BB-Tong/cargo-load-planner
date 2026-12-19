# P0-2 容器冷启动与 TLS 验收记录（生产 Compose，HEAD `73d8ba8` 复跑）

- **执行日期**：2026-12-19（Asia/Shanghai，09:31–09:45）
- **执行主机**：owner MacBook（Orca 配对服务器 `10.10.20.121`，macOS / Colima）
- **仓库 / 分支**：`cargo-load-planner` / `feat/smartpack-kd`，HEAD `73d8ba8`（`fix(20261207-smartpack-saas-backend): fail deploy when health probe fails and extend HSTS coverage`）
- **任务**：P0-2 容器冷启动与 TLS 验收（放行硬门槛之二，对应 `tasks.md:157` 与 `checklists/saas-release-checklist.md` §4）
- **范围**：只做验收取证，未改动 `deploy/`、`server/`、`src/`、依赖与 CI；未 `git add` / `git commit`。
- **结论**：清单 8 项（a 迁移/种子、b 健康探针、c 可信 HTTPS 登录与刷新、d 两类 Cookie 属性、e 明文 API 拒绝、f 业务读写、g 重启留存、h 证书 SAN 覆盖）**全部通过**。`deploy/deploy.sh` 正常路径退出码 `0`；SAN 不覆盖 `PUBLIC_HOST` 时在调用 Compose 前失败退出 `1`。本轮未发现阻断项。
- **与旧记录的基线关系**：本文件此前的版本记录的是 `228a200` 基线的验收；本版为 `73d8ba8`（含 `deploy.sh` 探针失败语义与 `nginx.conf` HSTS 覆盖两处修复）在全新隔离栈上的完整复跑，替代旧版验收结论。旧版列出的两项问题在本轮已确认修复/保持（见 §5.1、§5.2）。

> **脱敏声明**：本文不包含任何真实密码、令牌或 Cookie 值。所有凭据均为现场生成的临时合成值，仅记录来源、长度与字符类属性；验收结束后 `deploy/.env`、`deploy/certs/`（临时自签私钥）与工作目录（Cookie jar、令牌、临时口令文件）均已删除。HTTP 响应中的登录用户名 `admin`、组织 `GAC_P02`、订单号 `P02-COLDSTART-001` 均为合成验收数据。

---

## 1. 环境与前置检查

| 检查项 | 命令 / 方法 | 实测结果 |
| --- | --- | --- |
| Colima | `colima status` / `colima list` / `colima start` | 开工时 `default Stopped`（与任务描述不符）；执行 `colima start` 退出码 `0`，恢复为 `running`，daemon Server `29.5.2` |
| Docker CLI / Compose | `docker --version`、`docker compose version` | `Docker version 29.10.1, build c48360f51c`；`Docker Compose version v5.8.0` |
| 基础镜像 | `docker images` / `docker image inspect` | 本地已有：`node:24-alpine`（`sha256:deb5d6677935…`，239MB）、`postgres:16-alpine`（`sha256:e7642ac3e515…`，426MB）、`nginx:1.27-alpine`（`sha256:65645c7bb6a0…`，76.8MB）；无需额外拉取 |
| 既有容器 | `docker ps -a` | 仅 `smartpack-pg16-p0`（并行 P0-1 遗留，`55432->5432`）；本验收全程未触碰 |
| 端口 | `lsof -nP -iTCP:8443/8080 -sTCP:LISTEN` | 开工时均为空；验收期间由 `web` 占用；清理后再次为空 |
| 隔离项目 | `COMPOSE_PROJECT_NAME=smartpack-p02-acceptance` | `docker compose config` 解析为 `project: smartpack-p02-acceptance`；`docker volume ls` 在启动前无同名卷、无同名网络 |
| `deploy/.env` 忽略规则 | `git check-ignore -v deploy/.env` | `.gitignore:9:.env	deploy/.env`（已确认被忽略后才写入） |

---

## 2. 隔离环境与合成凭据设计

### 2.1 隔离与拓扑

| 项 | 取值 |
| --- | --- |
| Compose 项目名 | `smartpack-p02-acceptance`（网络 `smartpack-p02-acceptance_smartpack-net`） |
| 数据卷 | 首次 `up` 新建空卷 `smartpack-p02-acceptance_pg_data`；清理时 `down -v` 删除 |
| 数据库 / 组织 | `POSTGRES_DB=smartpack_p02`；`DEFAULT_ORG_CODE=GAC_P02`，`DEFAULT_ORG_NAME=P0-2 Acceptance Org` |
| 非默认数据库角色 | 管理员 `sp_admin_synth`、应用 `sp_app_synth`（均非模板默认 `smartpack_admin` / `smartpack_app`） |
| 入口 | `PUBLIC_HOST=localhost`、`WEB_HTTPS_PORT=8443`、`WEB_HTTP_PORT=8080`（仅绑定 `127.0.0.1`）、`COOKIE_SECURE=true`、`CORS_ORIGIN=https://localhost:8443` |
| TLS | `TLS_CERT_DIR=./certs`（即 `deploy/certs`，默认自签生成路径，相对挂载在 Colima 下可用）；`TLS_CA_BUNDLE=` 留空，由 `deploy.sh` 识别自签并自动以 `deploy/certs/tls.crt` 作为信任锚 |
| 临时文件 | `deploy/.env`（权限 `600`，验收后删除）、`deploy/certs/tls.key`（`600`）与 `tls.crt`（`644`，验收后删除）、`$HOME` 下仓库外工作目录（`700`，验收后删除） |

### 2.2 合成凭据设计说明（含 URI 保留字符）

- `JWT_SECRET`：`openssl rand -hex 32`（64 位十六进制）。
- `POSTGRES_ADMIN_PASSWORD` / `POSTGRES_APP_PASSWORD`：`openssl rand -base64 24`（去换行）再追加 URI 保留/子分隔字符集合；最终均 48 字符，且 `docker compose config` 实测包含 `:` `@` `/` `?` `#` `%` `+` `&` `=` `*` `(` `)` `,` `;` `!` `~`（本轮未额外追加 `$`）。两个密码彼此独立。
- `DEFAULT_ADMIN_PASSWORD`：`Sp26` + `openssl rand -base64 18` + 同一组保留字符，44 字符；首次登录后通过 API 改密为另一组同强度随机值（`Sp27` + 随机串 + 保留字符），改密口令同样只存在于临时文件并在验收后删除。
- `deploy/.env` 中所有含特殊字符的密钥值均以**单引号**包裹：Compose 的 dotenv 解析对单引号取值按字面量处理，不会触发 `$VAR` 插值，也不会把 `#` 当作注释；`deploy/deploy.sh` 的 `read_env_var`（`deploy/deploy.sh:34-45`）会去掉首尾单引号后用于占位符/长度校验；`deploy/postgres-init.sql:4-5` 通过 `\getenv` 读取 `POSTGRES_APP_USER`/`POSTGRES_APP_PASSWORD`，并用 `format(..., %L)` 安全建角色；API 侧 `server/config/env.ts:46-52 buildPostgresUrl` 用 `encodeURIComponent` 组装 `DATABASE_URL`。
- 验证方式：`docker compose --env-file deploy/.env -f deploy/docker-compose.yml config --format json` 中逐项比对了 `postgres`/`api` 的密码值与 `.env` 原值（脚本内比较，不打印值）；另在 `postgres` 容器内以 `PGPASSWORD="$POSTGRES_APP_PASSWORD" psql -h 127.0.0.1 -U "$POSTGRES_APP_USER" ...` 走真实 TCP + SCRAM 认证成功（见 §3.6），证明保留字符在 Compose → 容器环境 → URI → `pg` 驱动与 PostgreSQL 认证全链路无损。

`sanitized compose config` 摘要（命令：`docker compose --env-file deploy/.env -f deploy/docker-compose.yml config --format json`）：

```text
compose config exit=0
project: smartpack-p02-acceptance  services: api,postgres,web  volumes: pg_data  networks: smartpack-net
postgres.POSTGRES_PASSWORD: len=48 matches_env=true reserved_present=:@/?#%+&=*(),;!~
postgres.POSTGRES_APP_PASSWORD: len=48 matches_env=true reserved_present=:@/?#%+&=*(),;!~
api.POSTGRES_APP_PASSWORD: len=48 matches_env=true reserved_present=:@/?#%+&=*(),;!~
api.POSTGRES_ADMIN_PASSWORD: len=48 matches_env=true reserved_present=:@/?#%+&=*(),;!~
api.JWT_SECRET: len=64 matches_env=true reserved_present=
api.DEFAULT_ADMIN_PASSWORD: len=44 matches_env=true reserved_present=:@/?#%+&=*(),;!~
postgres init mount ro: [{"source":"pg_data","target":"/var/lib/postgresql/data"},{"source":"<deploy>/postgres-init.sql","target":"/docker-entrypoint-initdb.d/01-postgres-init.sql","read_only":true}]
web ports: [{"published":"8443","target":443},{"host_ip":"127.0.0.1","published":"8080","target":80}]
web cert mount: [{"source_suffix":"deploy/certs","target":"/etc/nginx/certs","read_only":true}]
api ports published: null
postgres ports published: null
api.env NODE_ENV/AUTO_MIGRATE_ON_BOOT/COOKIE_SECURE: production true true CORS_ORIGIN=https://localhost:8443
db users: sp_admin_synth sp_app_synth db=smartpack_p02 org=GAC_P02
```

---

## 3. 逐项验收结果（a–h）

### 3.1 镜像构建与冷启动

命令：`COMPOSE_PROJECT_NAME=smartpack-p02-acceptance bash deploy/deploy.sh`（首次冷启动，复用本机已有层缓存）。

```text
Generated self-signed TLS certificate in .../deploy/certs with SAN: DNS:localhost,IP:127.0.0.1 (replace with CA-signed cert for public domains).
Warning: loopback-only acceptance mode — access host resolved to 'localhost' (PUBLIC_HOST (environment or .../deploy/.env)).
  Remote clients will fail TLS hostname verification. Set PUBLIC_HOST=<server-ip-or-domain> in .../deploy/.env before exposing the service.
TLS certificate SAN check passed for 'localhost' (PUBLIC_HOST (environment or .../deploy/.env)).
Building and starting SmartPack KD full-stack containers...
Waiting up to 300s for postgres, api and web to become healthy (docker compose up --wait)...
time="2026-12-19T09:36:33+08:00" level=warning msg="buildx Docker CLI plugin not found: falling back to the classic builder. ..."
...
Successfully built 923230df417a
Successfully tagged smartpack-p02-acceptance-api:latest
...
Successfully built 6de5e0292ac7
Successfully tagged smartpack-p02-acceptance-web:latest
 Volume smartpack-p02-acceptance_pg_data Creating
 Network smartpack-p02-acceptance_smartpack-net Creating
 ...
 Container smartpack-p02-acceptance-postgres-1 Healthy
 Container smartpack-p02-acceptance-api-1 Healthy
 Container smartpack-p02-acceptance-web-1 Healthy
Waiting for HTTPS web & api health checks on https://127.0.0.1:8443...

NAME                                  IMAGE                          COMMAND                  SERVICE    CREATED          STATUS                    PORTS
smartpack-p02-acceptance-api-1        smartpack-p02-acceptance-api   "docker-entrypoint.s…"   api        16 seconds ago   Up 10 seconds (healthy)   3001/tcp
smartpack-p02-acceptance-postgres-1   postgres:16-alpine             "docker-entrypoint.s…"   postgres   16 seconds ago   Up 15 seconds (healthy)   5432/tcp
smartpack-p02-acceptance-web-1        smartpack-p02-acceptance-web   "/docker-entrypoint.…"   web        16 seconds ago   Up 5 seconds (healthy)    127.0.0.1:8080->80/tcp, 0.0.0.0:8443->443/tcp, [::]:8443->443/tcp

SmartPack KD is live and healthy (TLS certificate verified without skipping validation):
  URL:            https://localhost:8443/
  API Health:     https://localhost:8443/api/v1/health
  Initial Admin:  admin (password stored in .../deploy/.env; must be changed on first login)
  Host source:    PUBLIC_HOST (environment or .../deploy/.env) (localhost)
deploy.sh exit=0 elapsed=19s
```

- **耗时**：`deploy.sh` 全流程（证书生成 + SAN 校验 + 两镜像构建 + `up --wait` + 健康探针）墙钟 **19s**（`date +%s` 差值）。
- **本次用到的镜像**（`docker images` / `docker image inspect`）：

| 镜像 | 镜像 ID | 体积 | 说明 |
| --- | --- | --- | --- |
| 基础 `node:24-alpine` | `sha256:deb5d6677935…` | 239MB | 本地已有（builder/runner 共用） |
| 基础 `postgres:16-alpine` | `sha256:e7642ac3e515…` | 426MB | 本地已有 |
| 基础 `nginx:1.27-alpine` | `sha256:65645c7bb6a0…` | 76.8MB | 本地已有 |
| `smartpack-p02-acceptance-api:latest` | `923230df417a` | 549MB（108,215,952 B） | 20 步全部命中层缓存（`Step 8/20 RUN npm run build:server` 执行后产物层与既有镜像一致，最终 ID 未变） |
| `smartpack-p02-acceptance-web:latest` | `6de5e0292ac7` | 79MB（22,519,245 B） | 因 `73d8ba8` 修改 `deploy/nginx.conf`，`Step 10-16`（模板、ENV、dist 拷贝、HEALTHCHECK）重建；builder 阶段 `npm ci`/`npm run build` 命中缓存 |

> 下一轮缓存提示：基础镜像与两套镜像层均已缓存；本轮未从零重建（未清空 builder 缓存），因此“无缓存 npm ci”耗时未在本轮重测，需按需预留数分钟。Compose 在无 buildx 插件时回退 classic builder（环境既有告警，构建成功）。

### 3.2 a. 数据库迁移与种子

`postgres` 首次初始化日志：

```text
postgres-1  | /usr/local/bin/docker-entrypoint.sh: running /docker-entrypoint-initdb.d/01-postgres-init.sql
postgres-1  | PostgreSQL init process complete; ready for start up.
postgres-1  | 2026-12-19 01:36:37.584 UTC [1] LOG:  database system is ready to accept connections
```

迁移记录（`api` 容器 `AUTO_MIGRATE_ON_BOOT=true` 启动时以管理员角色执行）：

```text
    version    |          applied_at
---------------+-------------------------------
 0001_init.sql | 2026-12-19 01:36:42.148258+00
(1 row)
```

结构与 RLS（管理员查询）：

```text
tables=19
rls_enabled_forced=17
policies=17
non_admin_table_owners=0
```

种子（`server/db/seed.ts`）：

```text
  code   |        name         | status
---------+---------------------+--------
 GAC_P02 | P0-2 Acceptance Org | ACTIVE

 username | role_code | must_change_password | status
----------+-----------+----------------------+--------
 admin    | BIZ_ADMIN | t                    | ACTIVE

 containers | parts | ocean_rules | org_rule_configs | thresholds
------------+-------+-------------+------------------+------------
          4 |     7 |           4 |                1 |          1

    rolname     | rolsuper | rolbypassrls | rolcreatedb | rolcreaterole | rolcanlogin | rolinherit
----------------+----------+--------------+-------------+---------------+-------------+------------
 sp_admin_synth | t        | t            | t           | t             | t           | t
 sp_app_synth   | f        | f            | f           | f             | t           | f
```

**结果：PASS**。迁移 `0001_init.sql` 已应用；种子成功且与 `src/smartpack/seedData.ts` 计数一致（4/7/4/1/1）；应用角色非超级用户、无 `BYPASSRLS`、非表属主；17 张业务表 RLS 全部启用并强制。

### 3.3 b. 健康探针（不跳过证书校验）

| 检查 | 结果 |
| --- | --- |
| `docker compose ps` | `postgres` / `api` / `web` 均 `healthy` |
| 容器健康状态（`docker inspect`） | `status=running health=healthy exit=0 restarts=0`；最后一次健康探针 `ExitCode=0`（`postgres`: `accepting connections`；`api`: 空输出成功；`web`: `ok`）；`failing_streak=0` |
| `deploy.sh` HTTPS 探针 | 探针 URL `https://127.0.0.1:8443/api/v1/health`（证书覆盖 `127.0.0.1`，`PROBE_HOST=127.0.0.1`），输出 `SmartPack KD is live and healthy (TLS certificate verified without skipping validation)`，退出码 `0` |
| `curl --cacert deploy/certs/tls.crt`（无 `-k`） | `health: http=200 ssl_verify=0 ver=2 remote_ip=127.0.0.1`；`https://localhost:8443/api/v1/health` → `http=200 ssl_verify=0`；响应 `{"status":"ok","db":"connected","timestamp":"2026-12-19T01:39:00.895Z"}` |
| 探针代码不跳过校验 | `grep -nE -- '--insecure\|(^\|[[:space:]])-k([[:space:]]\|$)' deploy/deploy.sh` → 无匹配；只出现 `--cacert "${CA_BUNDLE_PATH}"`（`deploy/deploy.sh:586,588`） |
| 负向：不带信任锚 | 无 `--cacert` 请求 `https://localhost:8443/healthz` → `curl: (60) SSL certificate problem: self signed certificate`，`no_cacert_exit=60` |
| 负向：SAN 不覆盖目标主机 | `curl --cacert deploy/certs/tls.crt --connect-to evil.example.com:8443:127.0.0.1:8443 https://evil.example.com:8443/healthz` → `curl: (60) SSL: no alternative certificate subject name matches target host name 'evil.example.com'`，`badhost_exit=60` |
| 负向：`deploy.sh` 在启动前拦截 SAN 不匹配 | `PUBLIC_HOST=wrong.example.com bash deploy/deploy.sh` → **exit 1**，输出 `Error: .../deploy/certs/tls.crt subjectAltName does not cover the access host 'wrong.example.com' ... 当前 SAN: DNS:localhost, IP Address:127.0.0.1`，未调用 Compose，已在运行的 3 容器保持 `healthy` |
| TLS 协议 | `openssl s_client -CAfile deploy/certs/tls.crt -verify_return_error`：TLSv1.3（`TLS_AES_256_GCM_SHA384`，`Verify return code: 0 (ok)`）；TLSv1.2（`ECDHE-RSA-AES256-GCM-SHA384`，`Verify return code: 0 (ok)`）；`nginx.conf` 仅启用 `TLSv1.2 TLSv1.3` |
| 证书链验证 | `openssl verify -CAfile deploy/certs/tls.crt -verify_hostname localhost deploy/certs/tls.crt` → `OK`；`-verify_ip 127.0.0.1` → `OK` |

> 说明：本轮使用 `deploy.sh` 默认自签证书生成路径（`TLS_CERT_DIR=./certs`），信任锚为部署出的 `tls.crt`（`cert_is_self_signed` 为真时自动采用）。所有请求均带 `--cacert` 且无 `-k/--insecure`。探针失败语义（web 不可用时 `deploy.sh` 非零退出）在 `73d8ba8` 已由桩测试覆盖，本轮未通过人为破坏 web 证书去复测该路径；本轮实测的负向路径为 SAN 预检 `exit 1` 与主机名不匹配 `curl exit 60`。

**结果：PASS**。

### 3.4 c. 可信 HTTPS 登录与刷新（curl，无 `-k`）

所有请求：`curl -sS --cacert deploy/certs/tls.crt ... https://localhost:8443/...`，均返回 `ssl_verify=0`、HTTP/2。

```text
1) login (initial admin, mustChangePassword=true):
   login: http=200 ssl_verify=0 ver=2 remote_ip=127.0.0.1
   login user=admin role=BIZ_ADMIN mustChangePassword=true pageSessionToken_len=379

2) GET /api/v1/auth/me:
   me: http=200 ssl_verify=0
   me user=admin role=BIZ_ADMIN mustChangePassword=true

3) pre-change forced-password-change gate:
   orders_prechange: http=403
   {"error":{"code":"PASSWORD_CHANGE_REQUIRED","message":"首次登录或密码重置后必须先修改密码"}}

4) refresh after 2s (iat change):
   refresh: http=200 ssl_verify=0 ver=2
   refresh user=admin pageSessionToken_len=379
   sp_access_token: old_len=296 new_len=296 changed=true
   sp_refresh_token: old_len=80 new_len=80 changed=true

5) old refresh token replay:
   old_refresh_replay: http=401
   {"error":{"code":"REFRESH_CONFLICT","message":"登录会话正在续期，请稍后重试"}}
   replay_set_cookie_count=0

6) change-password:
   change_password: http=200 ssl_verify=0
   change_password ok=true mustChangePassword=false pageSessionToken_len=379

7) fresh login with new password:
   login_newpw: http=200 ssl_verify=0
   login_new user=admin mustChangePassword=false pageSessionToken_len=379

8) refresh with final jars after 2s:
   refresh_final: http=200 ssl_verify=0
   sp_access_token: old_len=296 new_len=296 changed=true
   sp_refresh_token: old_len=80 new_len=80 changed=true
   refresh_final user=admin pageSessionToken_len=379
```

- 登录、刷新、`/auth/me`、改密均经 `--cacert`（无 `-k`）验证通过；首次登录强制改密关闭；旧刷新令牌重放返回 `REFRESH_CONFLICT` 且不误清 Cookie；两次刷新均同时轮换 access 与 refresh 令牌。

**结果：PASS**。

### 3.5 d. 两类 Cookie 属性（`Secure` / `HttpOnly`）

对登录、刷新、改密、改密后重新登录、最终刷新五处响应的 `Set-Cookie` 逐条解析（脚本仅输出属性与值长度，不输出值）：

```text
login.hdr:
COOKIE sp_access_token: value_len=296 Secure=ok HttpOnly=ok SameSite=Lax=ok Path=/api=ok HasMaxAge=ok attrs_ordered=[Max-Age=900; Path=/api; HttpOnly; Secure; SameSite=Lax]
COOKIE sp_refresh_token: value_len=80 Secure=ok HttpOnly=ok SameSite=Lax=ok Path=/api=ok HasMaxAge=ok attrs_ordered=[Max-Age=604800; Path=/api; HttpOnly; Secure; SameSite=Lax]
COOKIE_ATTRS_RESULT=PASS

refresh.hdr / changepw.hdr / login_new.hdr / refresh_final.hdr:
COOKIE sp_access_token: value_len=296 Secure=ok HttpOnly=ok SameSite=Lax=ok Path=/api=ok HasMaxAge=ok attrs_ordered=[Max-Age=900; Path=/api; HttpOnly; Secure; SameSite=Lax]
COOKIE sp_refresh_token: value_len=80 Secure=ok HttpOnly=ok SameSite=Lax=ok Path=/api=ok HasMaxAge=ok attrs_ordered=[Max-Age=604800; Path=/api; HttpOnly; Secure; SameSite=Lax]
COOKIE_ATTRS_RESULT=PASS
```

对应实现：`server/auth/jwt.ts:66-89`（`buildCookieBaseOpts` 生产强制 `secure: true`、`httpOnly: true`、`sameSite: 'lax'`、`path: '/api'`；Access `Max-Age=900`，Refresh `Max-Age=604800`）；Compose 传入 `NODE_ENV=production`、`COOKIE_SECURE=true`。

**结果：PASS**（两类 Cookie 均具备 `Secure`、`HttpOnly`、`SameSite=Lax`、`Path=/api` 与预期 `Max-Age`）。

### 3.6 e. 明文 HTTP 的 API 请求被拒绝

| 请求 | 结果 |
| --- | --- |
| `GET http://127.0.0.1:8080/api/v1/health` | `HTTP/1.1 426`，`{"error":{"code":"HTTPS_REQUIRED","message":"Production API requires HTTPS"}}` |
| `POST http://127.0.0.1:8080/api/v1/auth/login`（带**有效**管理员的合成凭据） | `HTTP/1.1 426`，同上；`set-cookie count on plain login: 0`（未签发 Cookie） |
| `GET http://127.0.0.1:8080/api/v1/orders` | `http=426` |
| `GET http://localhost:8080/` | `HTTP/1.1 301 Moved Permanently`；`curl -L --cacert ...` 跟随 1 次跳转后 `http=200 url=https://localhost:8443/ ssl_verify=0` |
| `GET http://127.0.0.1:8080/healthz` | `http=200`（内部健康探针端点，预期） |
| 明文打到 HTTPS 端口：`GET http://127.0.0.1:8443/healthz` | `http=400`，`400 The plain HTTP request was sent to HTTPS port`（nginx/1.27.5） |
| 宿主机直连 API `http://127.0.0.1:3001/api/v1/health` | 连接被拒绝（`exit=7`），Compose 未发布 API 端口（`api: 3001/tcp`） |
| 宿主机直连 PostgreSQL `127.0.0.1:5432` | 连接被拒绝（`exit=7`），Compose 未发布 DB 端口（`postgres: 5432/tcp`） |

容器内渲染后的 nginx 配置（`/etc/nginx/conf.d/default.conf`）关键行：

```text
2:    listen 80;
13:        return 426 '{"error":{"code":"HTTPS_REQUIRED","message":"Production API requires HTTPS"}}\n';
20:        return 301 https://$host:8443$request_uri;
25:    listen 443 ssl;
31:    ssl_protocols TLSv1.2 TLSv1.3;
```

对应 `deploy/nginx.conf:11-21` 与 `deploy/Dockerfile.web` 的 `WEB_HTTPS_PORT` 模板渲染。

**结果：PASS**。

### 3.7 f. 业务读写（真实写 + 真实读）

使用改密后的新 Cookie 与 `x-sp-page-session` 请求头，经 `--cacert` HTTPS：

```text
1) GET /api/v1/master-data:
   master_data: http=200 ssl_verify=0
   containers=4 parts=7 oceanRules=4 hasLoadingRule=true hasRepackConfig=true hasThresholds=true

2) GET /api/v1/orders (before write):
   orders_before: http=200
   orders=0 units=0 items=0

3) cookie-only business request without page-session header:
   orders_no_pagesession: http=401
   {"error":{"code":"PAGE_SESSION_REQUIRED","message":"页面会话标识缺失，请重新登录"}}

4) POST /api/v1/orders (real write over HTTPS):
   create_order: http=201 ssl_verify=0
   created order id=<org-uuid>:ord-<8hex> orderNo=P02-COLDSTART-001 brand=GAC_AION version=1 units=1 items=1

5) GET /api/v1/orders (read back):
   orders_after: http=200 ssl_verify=0
   orders count=1 orderNos=["P02-COLDSTART-001"] units=1 items=1
```

数据库交叉核对（管理员角色）：

```text
     order_no      | brand_code | kd_mode | dest_country | plan_status | version
-------------------+------------+---------+--------------+-------------+---------
 P02-COLDSTART-001 | GAC_AION   | DKD     | AE           | UNPLANNED   |       1
(1 row)

 unit_code | gross_weight_kg | current_plan_id
-----------+-----------------+-----------------
 U-P02-001 |           420.5 |
(1 row)

     action      | resource_type | count
-----------------+---------------+-------
 CHANGE_PASSWORD | USER          |     1
 CREATE_ORDER    | KD_ORDER      |     1
 LOGIN           | AUTH          |     2
(3 rows)

 refresh_tokens | live
----------------+------
              5 |    2
(1 row)
```

应用角色直连（容器内真实 TCP + 含保留字符的合成口令，值取自容器环境变量，未打印）：

```text
 current_user | current_database | inet_server_port
--------------+------------------+------------------
 sp_app_synth | smartpack_p02    |             5432
(1 row)

   rolname    | rolsuper | rolbypassrls | rolcreatedb | rolcreaterole | rolcanlogin | rolinherit
--------------+----------+--------------+-------------+---------------+-------------+------------
 sp_app_synth | f        | f            | f           | f             | t           | f
(1 row)

 app_role_rows_without_tenant_setting
--------------------------------------
                                    0
(1 row)
```

**结果：PASS**。真实写（201，落库 `kd_orders`/`loading_units`/`kd_order_items` 与 `audit_logs`）与真实读（200，读回 1 单 1 托 1 明细）均通过；页面会话头缺失被 `PAGE_SESSION_REQUIRED` 拦截；应用角色无超级权限且未设置租户上下文时读不到任何行。

### 3.8 g. 重启后数据留存

执行 `docker compose down`（**不带 `-v`**）后 `docker compose up -d --wait`（复用既有卷）：

```text
=== docker compose down (no -v) ===
 Container ...-web-1 Stopped / Removed
 Container ...-api-1 Stopped / Removed
 Container ...-postgres-1 Stopped / Removed
 Network smartpack-p02-acceptance_smartpack-net Removed
 down elapsed=0s
 containers after down: smartpack-pg16-p0
 volume after down: smartpack-p02-acceptance_pg_data

=== docker compose up -d --wait (existing volume) ===
 ... Container smartpack-p02-acceptance-postgres-1 Healthy
 ... Container smartpack-p02-acceptance-api-1 Healthy
 ... Container smartpack-p02-acceptance-web-1 Healthy
 up exit=0 elapsed=16s
 changed ids: yes
```

容器 ID 前后对比（证明是重建的新容器，数据来自持久卷）：

| 服务 | 重启前 ID（前 12 位） | 重启后 ID（前 12 位） |
| --- | --- | --- |
| postgres | `6c3b9776368e` | `49b9ea40f0ac` |
| api | `11ee810b4217` | `a9282a1d6660` |
| web | `9528552f8016` | `dae8ffee35fa` |

重启前后数据库快照完全一致：

```text
# 重启前
orders=1
units=1
users=1
audit=4
migrations=1
migration_applied_at=2026-12-19 01:36:42.148258+00
order_row=P02-COLDSTART-001|GAC_AION|UNPLANNED|v1
unit_row=U-P02-001|420.5

# 重启后
orders=1
units=1
users=1
audit=4
migrations=1
migration_applied_at=2026-12-19 01:36:42.148258+00
order_row=P02-COLDSTART-001|GAC_AION|UNPLANNED|v1
unit_row=U-P02-001|420.5
users=admin|must_change=false|ACTIVE
seed_counts containers=4 parts=7 ocean_rules=4 orgs=1
```

重启后接口复核（HTTPS + `--cacert`）：

```text
https health after restart: http=200 (polls=1)
health: http=200 ssl_verify=0
me_with_pre_restart_cookie: http=200 ssl_verify=0        # 重启前签发的 Access Cookie 仍可认证
me user=admin mustChangePassword=false
refresh_with_pre_restart_cookie: http=200 ssl_verify=0   # 重启前签发的 Refresh Cookie 仍可轮换
refresh_after_restart user=admin
orders_after_restart: http=200 ssl_verify=0
orders count=1 orderNos=["P02-COLDSTART-001"] units=1 items=1
login_after_restart: http=200 ssl_verify=0               # 改密后的新口令可重新登录
login_after_restart user=admin mustChangePassword=false
masterdata_after_restart: http=200
```

重启时 `api` 再次执行 `AUTO_MIGRATE_ON_BOOT` 的迁移与幂等种子：`schema_migrations.applied_at` 未变、`users=1`、种子计数不变，无错误日志。

**结果：PASS**。

### 3.9 h. 证书 SAN 覆盖 `PUBLIC_HOST`

`openssl x509 -in deploy/certs/tls.crt -noout -text` 关键输出：

```text
subject=CN=smartpack.local
issuer=CN=smartpack.local
notBefore=Dec 19 01:36:33 2026 GMT
notAfter=Dec 19 01:36:33 2027 GMT
        X509v3 Subject Alternative Name:
            DNS:localhost, IP Address:127.0.0.1
```

```text
openssl x509 -in deploy/certs/tls.crt -noout -ext subjectAltName
X509v3 Subject Alternative Name:
    DNS:localhost, IP Address:127.0.0.1

openssl verify -CAfile deploy/certs/tls.crt -verify_hostname localhost deploy/certs/tls.crt
deploy/certs/tls.crt: OK    (verify_hostname_exit=0)
openssl verify -CAfile deploy/certs/tls.crt -verify_ip 127.0.0.1 deploy/certs/tls.crt
deploy/certs/tls.crt: OK    (verify_ip_exit=0)
```

- `PUBLIC_HOST=localhost`（`deploy/.env`）；默认自签证书由 `deploy/deploy.sh:397-409` 生成，SAN `DNS:localhost,IP:127.0.0.1` 覆盖 `localhost` 与 `127.0.0.1`。
- `deploy.sh` 预检输出 `TLS certificate SAN check passed for 'localhost'`；`PUBLIC_HOST=wrong.example.com` 时预检失败退出 `1`（见 §3.3）。
- 自动生成的 `tls.key` 权限 `600`、`tls.crt` 权限 `644`（`deploy/` 目录内，验收后已删除）。
- 未测其他 host：如需以非 loopback 主机名/地址访问，必须把该 `PUBLIC_HOST` 纳入证书 SAN（或使用覆盖它的 CA 签发证书并配置 `TLS_CA_BUNDLE`）。

**结果：PASS**。

---

## 4. 安全响应头与 HSTS（`73d8ba8` 修复复核）

| 路径（HTTPS + `--cacert`） | 状态 | `strict-transport-security` |
| --- | --- | --- |
| `/` | `HTTP/2 200` | `max-age=31536000; includeSubDomains` |
| `/index.html` | `HTTP/2 200` | `max-age=31536000; includeSubDomains` |
| `/api/v1/health` | `HTTP/2 200` | `max-age=31536000; includeSubDomains` |
| `/assets/index-CApfTSEt.js` | `HTTP/2 200` | `max-age=31536000; includeSubDomains` |
| `/healthz` | `HTTP/2 200` | 无（有意设计：探针端点） |

`/healthz` 仍返回两个 `content-type` 头（`application/octet-stream` 与 `text/plain`，来自 `deploy/nginx.conf:50-53`），属既有观感项（review-13 P3），非阻断。

---

## 5. 发现、观察与建议

### 5.1 已在本轮确认修复的旧问题（对应旧版验收记录）

- **旧版 §4.1 `deploy.sh` 探针失败仍 exit 0**：`73d8ba8` 已改为等待 `up --wait` 失败即 `exit 1`，探针失败 `READY=0` 时打印 HTTP/HTTPS 失败原因并 `exit 1`（`deploy/deploy.sh:504-647`）。本轮正常路径 `exit 0`，SAN 不匹配预检 `exit 1`（§3.3）。探针失败路径本轮未人为破坏复测，写操作仍以桩测试与代码路径为准。
- **旧版 §4.2 HSTS 未覆盖 HTML/静态资源**：`deploy/nginx.conf:71,79,86` 已在 `/assets/`、`= /index.html`、`/` 显式补回 HSTS；本轮实测见 §4，全部覆盖。
- **旧版 §4.4 `deploy/.env.example` 缺 `PUBLIC_HOST`**：当前 `.env.example` 已包含 `PUBLIC_HOST` 与 `TLS_CA_BUNDLE` 说明（与 `73d8ba8`/`3200e22` 一致）。

### 5.2 本轮观察（非阻断，未影响 a–h）

1. **`/healthz` 重复 `Content-Type` 头**：`deploy/nginx.conf:50-53` 的 `add_header Content-Type text/plain;` 叠加默认类型，返回 `application/octet-stream` 与 `text/plain` 两个头；`/healthz` 无 HSTS 为有意设计（同 review-13 P3）。建议后续切片去掉 `add_header Content-Type`（`default_type text/plain;` 即可）。
2. **API 日志弃用告警**：`GET /api/v1/orders` 触发 `pg` 告警 `Calling client.query() when the client is already executing a query is deprecated ...`。根因：`server/routes/orders.ts:428-449` 在 `withTenantTx` 的**同一个** `client` 上 `Promise.all` 并发发三条查询。建议改为串行 `await`（或使用独立连接/只读池并发），属于 P3 清理，不在 P0-2 门禁范围。
3. **loopback 验收模式提示**：`PUBLIC_HOST=localhost` 使 `deploy.sh` 打印 `loopback-only acceptance mode` 警告；这是脚本的预期行为（`deploy/deploy.sh:412-422,657-663`）。生产远程访问需设置 `PUBLIC_HOST` 为实际域名/IP 并提供匹配 SAN 的证书。
4. **Colima 启动状态**：开工时 Colima 为 `Stopped`（任务描述称 Running），已执行 `colima start` 恢复，未影响验收。`TLS_CERT_DIR=./certs` 相对挂载在 Colima 下可用；`/tmp` 等宿主目录不共享的注意事项仍适用于 macOS（生产 Linux 主机不受影响）。
5. **buildx 插件缺失告警**：`docker compose` 回退 classic builder（环境既有），构建成功；如需 BuildKit 特性需另装插件。
6. **并行工作区改动**：验收期间工作区出现非本任务的改动（`src/smartpack/components/SmartPackViewport.tsx`、`src/smartpack/viewportReadOnly.test.ts`，应由并行 worker 产生）；本任务未修改、未暂存、未回滚这些文件。

### 5.3 阻断项汇总

无。a–h 八项全部通过；`deploy/deploy.sh` 在 `73d8ba8` 上正常路径 `exit 0`。

---

## 6. 清理与收尾确认

```text
=== docker compose down -v ===
 Container smartpack-p02-acceptance-web-1 Stopped / Removed
 Container smartpack-p02-acceptance-api-1 Stopped / Removed
 Container smartpack-p02-acceptance-postgres-1 Stopped / Removed
 Volume smartpack-p02-acceptance_pg_data Removing / Removed
 Network smartpack-p02-acceptance_smartpack-net Removing / Removed
down_exit=0

containers (docker ps -a): smartpack-pg16-p0  Up 13 minutes   # 既有 P0-1 容器，未触碰
volumes matching p02: (none)
networks matching p02: (none)
port 8443/8080 listeners: (none)

deploy/.env exists? NO
deploy/certs exists? NO
temp workdir (cookies/tokens/passwords/logs) exists? NO
```

- 已确认 `deploy/.env` 在写入前即被 `.gitignore:9:.env` 忽略；验收后已删除。
- 临时自签证书目录 `deploy/certs/`（含 `tls.key`）已删除；验收工作目录（Cookie jar、令牌、临时口令、日志）已删除。
- 未执行 `git add` / `git commit` / `git push`。
- 最终 `git status --porcelain`（本任务交付物 `compose-tls-acceptance.md` 的修改将在写入后出现；其余两项为既有/并行任务产物）：

```text
 M docs/changes/20261207-smartpack-saas-backend/compose-tls-acceptance.md   # 本任务证据文件
 M src/smartpack/components/SmartPackViewport.tsx                            # 并行 worker，非本任务
 M src/smartpack/viewportReadOnly.test.ts                                   # 并行 worker，非本任务
?? docs/changes/20261207-smartpack-saas-backend/review-13.md                # 开工前已存在的未跟踪文件
```

（注：上表最后三行在验收清理时 `git status --porcelain` 实测出现；本任务未触碰 `deploy/` 之后任何源码，`deploy/` 目录下无残留文件或改动。）
