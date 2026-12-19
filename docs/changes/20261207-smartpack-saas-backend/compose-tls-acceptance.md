# P0-2 容器冷启动与 TLS 验收记录（生产 Compose）

- **执行日期**：2026-12-19（Asia/Shanghai）
- **执行主机**：owner MacBook（Orca 配对服务器 `10.10.20.121`）
- **仓库 / 分支**：`cargo-load-planner` / `feat/smartpack-kd`（基线 HEAD `228a200`，含并行完成的 P0-1 实库门禁提交；`deploy/` 业务代码未改动）
- **任务**：P0-2 容器冷启动与 TLS 验收（放行硬门槛之二，对应 `tasks.md:157`）
- **结论**：
  - 清单 8 项（数据库迁移、种子、健康探针、可信 HTTPS 登录与刷新、两类 `Secure`/`HttpOnly` Cookie、明文 API 被拒绝、业务读写、重启后数据留存）在正确挂载证书后**全部通过**。
  - 另发现 1 项失败/需修复：**`deploy/deploy.sh` 在 HTTPS 健康探针失败（web 容器崩溃重启）时仍以退出码 `0` 返回**（见 §4.1，含精确行号与建议改法）。
  - 非阻断观察：HSTS 头未覆盖 HTML/静态资源（§4.2）、macOS Colima 文件共享注意点（§4.3）、镜像构建期 npm audit 告警等（§4.4）。

> **脱敏声明**：本文所有凭据均以占位符表示，不包含任何真实密钥或可复用口令。测试使用现场生成的合成凭据：合成 DB 管理员/应用口令 `<SYNTH_DB_ADMIN_PW>` / `<SYNTH_DB_APP_PW>`（31 字符，含 URI 保留字符集合 `: @ / ? # % + & = $ * ( ) , ; ! ~`）、合成 `JWT_SECRET` `<SYNTH_JWT_SECRET>`（48 位十六进制）、初始管理员口令 `<SYNTH_ADMIN_PW>` 与改密后口令 `<SYNTH_ADMIN_NEW_PW>`；临时 `deploy/.env`（权限 `600`，被 `.gitignore` 忽略）在验收后已删除。TLS 使用仓库外临时目录下现场生成的自签合成 CA 与叶证书（`CN=localhost`，SAN `DNS:localhost, IP Address:127.0.0.1`），验收后已随临时目录删除；登录 Cookie/刷新令牌仅记录长度与属性，不记录取值。

---

## 1. 前置检查

| 检查项 | 方法 / 命令 | 实测结果 |
| --- | --- | --- |
| Docker CLI / daemon | `docker --version`、`docker info --format '{{.ServerVersion}}'` | `Docker version 29.10.1, build c48360f51c`；daemon Server `29.5.2`（context `colima`） |
| Docker Compose | `docker compose version` | `Docker Compose version v5.8.0` |
| 端口空闲 | `lsof -nP -iTCP:<port> -sTCP:LISTEN`（8443 / 8080 / 5432 / 3001） | 8443 `FREE`、8080 `FREE`、5432 `FREE`、3001 `FREE` |
| 既有容器 | `docker ps` | 存在并行 P0-1 的 `smartpack-pg16-p0`（`55432->5432`），本验收不触碰 |
| 镜像可拉取 / 构建 | `docker pull nginx:1.27-alpine`；`deploy.sh` 内 `docker compose ... up -d --build` | `node:24-alpine`、`nginx:1.27-alpine` 拉取成功；`postgres:16-alpine` 本地已有；`api` / `web` 镜像构建成功（见 §3.1） |
| colima 事件 | `colima status` / `colima list` | 验收过程中 daemon 于约 08:36 停止（`colima list`：`default Stopped`）；08:37 执行 `colima start` 退出码 `0` 恢复；已声明 `restart: unless-stopped` 的容器自动重启且数据卷保留（见 §3.9、§4.3） |

> 说明：在本机 Colima（Lima）上，宿主机 `/tmp`（`/private/tmp`）目录不会共享进容器；首次运行将证书目录放在 `/tmp/...` 时容器内 `/etc/nginx/certs` 为空（见 §4.1）。真实 Linux 生产主机不受此限制；本次验收改用 `$HOME` 下仓库外目录后冷启动通过。

---

## 2. 隔离环境与合成凭据

使用独立 Compose 项目名与全新命名数据卷，避免与既有 `smartpack-pg16-p0` 或其他部署冲突：

| 项 | 取值 |
| --- | --- |
| Compose 项目 | `COMPOSE_PROJECT_NAME=smartpack-p02-acceptance`（网络 `smartpack-p02-acceptance_smartpack-net`） |
| 数据卷 | 首次 `up` 新建 `smartpack-p02-acceptance_pg_data`（空卷）；验收结束 `down -v` 删除 |
| 数据库 | `POSTGRES_DB=smartpack_p02` |
| 非默认 DB 角色 | 管理员 `sp_admin_synth`、应用 `sp_app_synth`（均非模板默认 `smartpack_admin` / `smartpack_app`） |
| 合成口令 | `<SYNTH_DB_ADMIN_PW>` / `<SYNTH_DB_APP_PW>`：31 字符，含 URI 保留/子分隔字符（`:` `@` `/` `?` `#` `%` `+` `&` `=` `$` `*` `(` `)` `,` `;` `!` `~`）；在临时 `.env` 中以单引号包裹 |
| TLS | 合成 CA + 由该 CA 签发的叶证书（`CN=localhost`，SAN `DNS:localhost, IP Address:127.0.0.1`）；`TLS_CERT_DIR` 指向仓库外目录，`TLS_CA_BUNDLE` 指向合成 CA |
| 入口 | `WEB_HTTPS_PORT=8443`、`WEB_HTTP_PORT=8080`（仅绑定 `127.0.0.1`）、`PUBLIC_HOST=localhost`、`COOKIE_SECURE=true`、`CORS_ORIGIN=https://localhost:8443` |

`sanitized docker compose config` 摘要（`deploy/.env` 由临时文件生成，权限 `600`，`git check-ignore -v deploy/.env` → `.gitignore:9:.env`）：

```text
project: smartpack-p02-acceptance
service postgres: restart=unless-stopped
  POSTGRES_DB= smartpack_p02 POSTGRES_USER= sp_admin_synth POSTGRES_APP_USER= sp_app_synth
  POSTGRES_PASSWORD len= 31 has_uri_reserved_chars= True
  init-script mount read_only= [True]
service api: restart=unless-stopped
  APP_PW len= 31 has_uri_reserved_chars= True
  ADMIN_PW len= 31 has_uri_reserved_chars= True
  NODE_ENV= production AUTO_MIGRATE_ON_BOOT= true COOKIE_SECURE= true HOST= 0.0.0.0 PORT= 3001 CORS_ORIGIN= https://localhost:8443
  published ports= None
service web: restart=unless-stopped
  ports= [('0.0.0.0', '8443', 443), ('127.0.0.1', '8080', 80)]
  cert mount= [('<REPO_EXTERNAL_TLS_DIR>', '/etc/nginx/certs', True)]
  WEB_HTTPS_PORT= 8443
volumes: ['pg_data']
```

对应 `deploy/docker-compose.yml`：postgres 卷与初始化脚本挂载 `:12-13`；api 生产环境与自动迁移 `:30-48`；web TLS 挂载与端口映射 `:66-72`。

---

## 3. 逐项验收结果

### 3.1 镜像构建与冷启动

`COMPOSE_PROJECT_NAME=smartpack-p02-acceptance bash deploy/deploy.sh`（第二次运行，复用构建缓存）：

```text
TLS certificate SAN check passed for 'localhost' (PUBLIC_HOST (environment or .../deploy/.env)).
Building and starting SmartPack KD full-stack containers...
...
Successfully built 923230df417a / Successfully tagged smartpack-p02-acceptance-api:latest
Successfully built 99375be9260e / Successfully tagged smartpack-p02-acceptance-web:latest
Container smartpack-p02-acceptance-postgres-1 Healthy
Container smartpack-p02-acceptance-api-1 Healthy
Waiting for HTTPS web & api health checks on https://127.0.0.1:8443...

NAME                                  IMAGE                          STATUS
smartpack-p02-acceptance-api-1        smartpack-p02-acceptance-api   Up (healthy)   3001/tcp
smartpack-p02-acceptance-postgres-1   postgres:16-alpine             Up (healthy)   5432/tcp
smartpack-p02-acceptance-web-1        smartpack-p02-acceptance-web   Up (healthy)   127.0.0.1:8080->80/tcp, 0.0.0.0:8443->443/tcp, [::]:8443->443/tcp

SmartPack KD is live and healthy (TLS certificate verified without skipping validation):
```

- 镜像：`smartpack-p02-acceptance-api:latest` `923230df417a`（549 MB）、`smartpack-p02-acceptance-web:latest` `99375be9260e`（79 MB）。
- 容器健康（`docker inspect`）：`postgres` / `api` / `web` 均 `status=running health=healthy exit=0 restarts=0`。
- 健康检查来源：postgres `pg_isready`（`docker-compose.yml:14-18`）、api `GET http://127.0.0.1:3001/api/v1/health`（`docker-compose.yml:49-54`）、web `wget -qO- http://127.0.0.1/healthz`（`deploy/Dockerfile.web` HEALTHCHECK）。
- 首次冷启动时 postgres 日志：执行 `/docker-entrypoint-initdb.d/01-postgres-init.sql` → `DO`；`PostgreSQL 16.16 ... database system is ready to accept connections`。

### 3.2 数据库迁移

容器内以管理员角色查询 `schema_migrations`：

```text
    version    |          applied_at           
---------------+-------------------------------
 0001_init.sql | 2026-12-19 00:30:12.475691+00
(1 row)
```

- `SELECT COUNT(*) FROM pg_tables WHERE schemaname='public'` → `19`（含 `schema_migrations`）。
- 业务表 RLS 启用且强制：`relrowsecurity AND relforcerowsecurity` → `17`（除 `organizations`、`schema_migrations` 外的全部表）；每表存在 `tenant_isolation_<table>` 策略（`cmd=ALL`）。
- 全部表 owner 为 `sp_admin_synth`（应用角色 `sp_app_synth` 非表所有者）。

### 3.3 种子

首次初始化后（`deploy/postgres-init.sql` 角色 + `server/db/seed.ts` 种子）：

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
```

与 `src/smartpack/seedData.ts` 实算一致：`SEED_CONTAINERS=4`（唯一 code 4）、`SEED_PARTS=7`（唯一 partNo 7）、`SEED_OCEAN_RULES=4`（唯一 id 4）。

### 3.4 健康探针

| 探针 | 结果 |
| --- | --- |
| `docker ps` / `docker inspect` 健康状态 | postgres/api/web 均 `healthy`，`restarts=0` |
| `HTTP 127.0.0.1:8080/healthz` | `HTTP/1.1 200 OK`，body `ok` |
| `HTTPS https://localhost:8443/healthz`（`--cacert`） | `HTTP/2 200`，body `ok` |
| `HTTPS https://127.0.0.1:8443/api/v1/health`（`--cacert`） | `HTTP/2 200`，`{"status":"ok","db":"connected","timestamp":"2026-12-19T00:34:51.220Z"}` |
| `curl http://127.0.0.1:3001/api/v1/health`（宿主机直连 API） | 连接失败（`exit=7`，API 端口未发布） |

### 3.5 可信 HTTPS

- 合成 CA 签发链校验：`openssl verify -CAfile ca.crt -verify_ip 127.0.0.1 tls.crt` → `tls.crt: OK`；`-verify_hostname localhost` → `tls.crt: OK`；叶证书 `subject=CN=localhost`、`issuer=CN=SmartPack P0-2 Synthetic Test CA`、SAN `DNS:localhost, IP Address:127.0.0.1`。
- `deploy.sh` 启动前 SAN 校验通过：`TLS certificate SAN check passed for 'localhost'`。
- 不跳过证书校验的探针与请求（全部 `--cacert <SYNTH_CA>`，无 `-k`/`--insecure`）：
  - 登录：`http=200 ssl_verify=0 http_version=2 remote_ip=127.0.0.1`
  - 刷新：`refresh http=200 ssl_verify=0`
- 负向校验：
  - 不带 `--cacert`：`curl: (60) SSL certificate problem: unable to get local issuer certificate`（`exit=60`）
  - 主机名不匹配（`--connect-to evil.example.com:8443:127.0.0.1:8443 https://evil.example.com:8443/healthz`）：`curl: (60) SSL: no alternative certificate subject name matches target host name 'evil.example.com'`（`exit=60`）
- `openssl s_client` 握手：`Protocol: TLSv1.3`、`Cipher is TLS_AES_256_GCM_SHA384`、`Verify return code: 0 (ok)`；`-tls1_2` 同样 `Verify return code: 0 (ok)`（`ECDHE-RSA-AES256-GCM-SHA384`）。nginx 仅启用 `TLSv1.2 TLSv1.3`（`deploy/nginx.conf:31`）；本机 OpenSSL 4.1 客户端默认禁用 TLS1.1，未能完成 TLS1.1 负向握手实测（环境限制）。
- HTTP→HTTPS 重定向：`curl -i http://localhost:8080/` → `HTTP/1.1 301 Moved Permanently`、`Location: https://localhost:8443/`；`curl -L --cacert ... http://localhost:8080/` → `status=200 redirects=1 url=https://localhost:8443/`。

### 3.6 登录、刷新与两类 Secure/HttpOnly Cookie

1. **登录**（`POST https://localhost:8443/api/v1/auth/login`，初始管理员）——`http=200 ssl_verify=0`：

```text
Set-Cookie: sp_access_token=<masked len=296>; Max-Age=900; Path=/api; HttpOnly; Secure; SameSite=Lax
Set-Cookie: sp_refresh_token=<masked len=80>; Max-Age=604800; Path=/api; HttpOnly; Secure; SameSite=Lax
login user=admin role=BIZ_ADMIN mustChangePassword=True pageSessionToken_len=379
COOKIE sp_access_token: value_len=296 Secure=ok HttpOnly=ok SameSite=Lax=ok Path=/api=ok max-age=900=ok
COOKIE sp_refresh_token: value_len=80 Secure=ok HttpOnly=ok SameSite=Lax=ok Path=/api=ok max-age=604800=ok
COOKIE_ATTRS_RESULT=PASS
```

2. **刷新**（`POST https://localhost:8443/api/v1/auth/refresh`，携带 Cookie jar）——`http=200 ssl_verify=0`，重新下发两类 Cookie（属性同上，`COOKIE_ATTRS_RESULT=PASS`）：
   - `refresh_token rotated=PASS (old_len=80, new_len=80)`
   - 同秒内 access token JWT 的 claims 与 `iat`（秒级）相同导致字节一致（`access_token rotated=FAIL` 为秒级粒度的预期现象）；等待 2 秒再次刷新：`refresh2 http=200`，`access_token changed after 2s: PASS`、`refresh_token changed: PASS`。
   - 旧 refresh token 重放：`old_refresh http=401`，`{"error":{"code":"REFRESH_CONFLICT","message":"登录会话正在续期，请稍后重试"}}`；响应头无 `Set-Cookie`（未清除并发胜者刚签发的 Cookie）。
   - `GET /api/v1/auth/me`（新 Cookie）→ `http=200`，`user=admin role=BIZ_ADMIN mustChangePassword=True`。
3. **首次登录强制改密**：`GET /api/v1/orders`（改密前）→ `http=403`，`{"error":{"code":"PASSWORD_CHANGE_REQUIRED","message":"首次登录或密码重置后必须先修改密码"}}`。
4. **改密**（`POST /api/v1/auth/change-password`，携带 Cookie + `x-sp-page-session`）→ `http=200 ssl_verify=0`，两类 Cookie 重新下发且属性校验 `COOKIE_ATTRS_RESULT=PASS`，`ok=True user=admin mustChangePassword=False pageSessionToken_len=379`。

### 3.7 明文 API 被拒绝

| 请求 | 结果 |
| --- | --- |
| `GET http://127.0.0.1:8080/api/v1/health` | `HTTP/1.1 426`，`{"error":{"code":"HTTPS_REQUIRED","message":"Production API requires HTTPS"}}` |
| `POST http://127.0.0.1:8080/api/v1/auth/login` | `HTTP/1.1 426`，同上 `HTTPS_REQUIRED`（未签发 Cookie） |
| `GET http://localhost:8080/` | `HTTP/1.1 301`，`Location: https://localhost:8443/` |
| `GET http://127.0.0.1:8443/healthz`（明文打到 HTTPS 端口） | `HTTP/1.1 400 Bad Request`（`The plain HTTP request was sent to HTTPS port`） |
| `curl http://127.0.0.1:3001/api/v1/health` | `exit=7 Failed to connect`（API 容器端口未发布，`docker-compose.yml` 仅暴露内部 `3001/tcp`） |
| postgres 端口 | `docker-compose.yml` 未发布，仅内部 `5432/tcp` |

对应配置：`deploy/nginx.conf:11-14`（80 端口 `/api/` 恒返回 426）、`deploy/nginx.conf:16-21`（80 端口其余路径 301 到 `https://$host:${WEB_HTTPS_PORT}`）。

### 3.8 业务读写

改密后使用新 Cookie + 新 `pageSessionToken`（`x-sp-page-session` 请求头）：

```text
master_data http=200
master-data containers=4 parts=7 oceanRules=4 hasLoadingRule=True hasRepackConfig=True hasThresholds=True

--- cookie-only business request without page-session header ---
orders_no_pagesession http=401
{"error":{"code":"PAGE_SESSION_REQUIRED","message":"页面会话标识缺失，请重新登录"}}

--- create order over HTTPS ---
create_order http=201
created order id=<order-uuid>:ord-<8hex> orderNo=P02-COLDSTART-001 brand=GAC_AION units=1 items=1 version=1

--- read orders back over HTTPS ---
orders_list http=200
orders count=1 orderNos=['P02-COLDSTART-001'] units=1 items=1
```

数据库交叉核对：

```text
     order_no      | brand_code | kd_mode | plan_status 
-------------------+------------+---------+-------------
 P02-COLDSTART-001 | GAC_AION   | DKD     | UNPLANNED
 unit_code | gross_weight_kg | current_plan_id 
-----------+-----------------+-----------------
 U-P02-001 |           420.5 | 

     action      | resource_type | count 
-----------------+---------------+-------
 CHANGE_PASSWORD | USER          |     1
 CREATE_ORDER    | KD_ORDER      |     1
 LOGIN           | AUTH          |     1

 refresh_tokens | live | revoked 
----------------+------+---------
              4 |    1 |       3
```

应用角色（真实 TCP + 保留字符口令）直连与 RLS 校验：

```text
 current_user | current_database | inet_server_port 
--------------+------------------+------------------
 sp_app_synth | smartpack_p02    |             5432
(1 row)

    rolname     | rolsuper | rolbypassrls | rolcreatedb | rolcreaterole | rolcanlogin | rolinherit 
----------------+----------+--------------+-------------+---------------+-------------+------------
 sp_admin_synth | t        | t            | t           | t             | t           | t
 sp_app_synth   | f        | f            | f           | f             | t           | f

 rows_without_tenant_setting 
-----------------------------
                           0
```

- API 使用 `server/config/env.ts:46-52 buildPostgresUrl`（`encodeURIComponent` 编码 user/password/database）连接应用角色；含 `: @ / ? # % + & = $ * ( ) , ; ! ~` 的合成口令经 `POSTGRES_APP_PASSWORD` → `DATABASE_URL` → `pg` 往返成功（健康检查与业务读写均通过，另以上 psql 直连复核）。

### 3.9 重启后数据留存

先 `docker compose ... down`（不带 `-v`）再 `docker compose ... up -d`（复用已有数据卷）：

```text
=== docker compose down (no -v) ===
 Container ...-web-1 Stopped / Removed
 Container ...-api-1 Stopped / Removed
 Container ...-postgres-1 Stopped / Removed
 Network smartpack-p02-acceptance_smartpack-net Removed
--- containers remaining ---
(none)
--- volume remaining ---
smartpack-p02-acceptance_pg_data
=== docker compose up -d (existing volume) ===
... postgres Healthy -> api Healthy -> web Started
https health 200 after 1 polls
```

容器 ID 前后对比（证明重建了新容器，数据来自持久卷）：

| 服务 | 重启前 ID | 重启后 ID |
| --- | --- | --- |
| web | `7b235672188f` | `82c6ab2ef09b` |
| api | `abc6d54f207b` | `9eb20ed2cd04` |
| postgres | `e8b8be7a9b97` | `fbb4301b9948` |

重启前后数据库计数与内容完全一致：

```text
# 重启前
orders=1
units=1
users=1
audit=3
migrations=1
applied_at=2026-12-19 00:30:12.475691+00

# 重启后
orders=1
units=1
users=1
audit=3
migrations=1
applied_at=2026-12-19 00:30:12.475691+00
refresh_live=1
order_row=P02-COLDSTART-001|GAC_AION|UNPLANNED|v1
unit_row=U-P02-001|420.5
```

重启后接口复核：

```text
me_pre_restart_cookie http=200 ssl_verify=0   # 重启前签发的 Cookie 仍可认证 /auth/me
login_after_restart http=200 ssl_verify=0     # 改密后的新口令重新登录成功
orders_after_restart http=200  orders count=1 orderNos=['P02-COLDSTART-001'] units=1 items=1
master_data_after_restart http=200  containers=4 parts=7 oceanRules=4 hasLoadingRule=True hasThresholds=True
# 种子幂等：users 仍为 admin（must_change_password=f）/1 行；containers=4 parts=7 ocean_rules=4 orgs=1
```

另外，验收期间 Colima daemon 意外停止后 `colima start` 恢复，已运行容器按 `restart: unless-stopped` 自动重启且数据卷内容保留（同上卷 `smartpack-p02-acceptance_pg_data`），可视为一次 daemon 级重启留存的旁证。

---

## 4. 发现的问题与建议

### 4.1 【FAIL · 需修复】`deploy/deploy.sh` 在 HTTPS 健康探针失败时仍以退出码 0 返回

**现象（首次运行实跑）**：证书挂载为空导致 `web` 容器反复崩溃重启，`docker compose ps` 显示 `Restarting (1)`，HTTPS 探针在 60s 内始终失败，`deploy.sh` 仍输出“容器已启动”并以 **exit 0** 结束：

```text
web-1 | 2026/12/19 00:30:24 [emerg] 1#1: cannot load certificate "/etc/nginx/certs/tls.crt":
        BIO_new_file() failed (SSL: error:80000002:system library::No such file or directory ...)
...
smartpack-p02-acceptance-web-1   ...   Restarting (1) 9 seconds ago
SmartPack KD containers started (health check still warming up or curl unavailable):
  Health probe did not complete against https://127.0.0.1:8443 (trust anchor: .../ca.crt; certificate validation was not skipped).
deploy.sh exit=0
```

**定位**：

- `deploy/deploy.sh:441`：`docker compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" up -d --build` 不带 `--wait`，web 健康检查未就绪即继续。
- `deploy/deploy.sh:495-506`：循环 30 次 × 2s 探测 `http://127.0.0.1:${WEB_HTTP_PORT}/healthz` 与 `https_probe`，失败时仅置 `READY=0`。
- `deploy/deploy.sh:512-519`：`if [[ "${READY}" -eq 1 ]] ... else ... fi` 仅打印“health check still warming up”，**没有非零退出**；脚本随后继续打印 URL 并以 0 结束（`deploy.sh:520-535`）。
- `command -v curl` 不存在时 `READY` 保持 0，同样以 0 退出。

**建议改法（最小改动，供协调者另开切片）**：

```bash
# deploy/deploy.sh:441（可选但推荐：让 Compose 等待三个服务 healthcheck 就绪）
docker compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" up -d --build --wait

# deploy/deploy.sh:512-519：探针失败必须非零退出并输出诊断
if [[ "${READY}" -eq 1 ]]; then
  echo "SmartPack KD is live and healthy (TLS certificate verified without skipping validation):"
else
  echo "Error: SmartPack KD failed HTTPS health verification against ${PROBE_URL}." >&2
  if command -v curl >/dev/null 2>&1; then
    echo "  Trust anchor: ${CA_BUNDLE_PATH:-system CA store}; certificate validation was not skipped." >&2
  fi
  docker compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" logs --no-color --tail=50 web api >&2 || true
  exit 1
fi
```

（若保留循环等待，也可以在 `curl` 不可用时直接报错退出，避免“未验证却成功”。）

### 4.2 【非阻断】HSTS 头未覆盖 HTML 与静态资源响应

- `deploy/nginx.conf:35` 在 443 server 级设置 `add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;`。
- nginx 的 `add_header` 不继承到自身定义了 `add_header` 的 location：`/healthz`（`deploy/nginx.conf:51`）、`/assets/`（`deploy/nginx.conf:68`）、`/index.html`（`deploy/nginx.conf:73`）。
- 实测：`GET https://localhost:8443/` 与 `/index.html` 响应仅包含 `cache-control: no-cache`，无 `strict-transport-security`；`GET https://localhost:8443/api/v1/health` 含 `strict-transport-security: max-age=31536000; includeSubDomains`。
- 建议：在这些 location 中显式补回 HSTS 头（或抽公共片段 include），例如在 `location = /index.html`（及 `/assets/`、`/healthz`）内再加一行 `add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;`。

### 4.3 【环境注意】macOS Colima 文件共享不包含 `/tmp`

- 在 Colima/Lima 上把 `TLS_CERT_DIR` 指向 `/tmp/...`（或 `/private/tmp/...`）时，容器内 `/etc/nginx/certs` 为空（`docker run -v /tmp/...:/x:ro alpine:3 ls /x` 为空；`$HOME` 下目录正常可见），导致 nginx 启动失败。
- 这是本机 Docker Desktop/Colima 的共享路径限制，不是 Linux 生产主机缺陷；macOS 验收请将 `TLS_CERT_DIR` 放在 `$HOME` 下或使用仓库内默认 `./certs`（位于 `$HOME` 路径，且已被 `.dockerignore` 排除）。
- 验收期间 Colima daemon 曾停止一次（约 08:36），`colima start` 恢复后已按策略自动拉起容器；并行 P0-1 的 `smartpack-pg16-p0` 容器未被触碰。

### 4.4 【残留 · 非阻断】

- 镜像构建期 `npm ci` 告警：builder 阶段报告 `2 critical severity vulnerabilities`，runner 阶段（`npm ci --omit=dev`）报告 `1 critical severity vulnerability`；按任务约束未升级依赖，留待依赖安全专项处理。
- 构建时提示 `buildx Docker CLI plugin not found: falling back to the classic builder`；镜像仍构建成功（`Successfully built ...`）。
- `deploy/.env.example` 尚未包含 `PUBLIC_HOST`；macOS 上 `hostname -I` 不可用，未设置 `PUBLIC_HOST` 时 `deploy.sh` 进入 loopback 验收模式（输出警告）。本次在临时 `.env` 显式设置 `PUBLIC_HOST=localhost` 并通过证书 SAN 校验。
- `GET /healthz` 返回重复 `Content-Type` 头（`application/octet-stream` 与 `text/plain`，来自 `deploy/nginx.conf:51` 的 `add_header Content-Type`），属观感问题。

---

## 5. 门禁四项（仓库根目录实跑）

| 命令 | 退出码 | 关键输出 |
| --- | --- | --- |
| `npm run typecheck` | **0** | `tsc --noEmit && tsc -p tsconfig.server.json --noEmit`，无报错 |
| `npm test` | **0** | `Test Files 49 passed \| 6 skipped (55)`；`Tests 587 passed \| 41 skipped (628)`；`Duration 10.96s`（6 个实库套件因未设置 `TEST_DATABASE_*` 跳过；实库门禁由 P0-1 单独覆盖） |
| `npm run build` | **0** | `✓ built in 305ms`（仅既有 >500 kB chunk 提示） |
| `npm run build:server` | **0** | `dist-server/index.mjs 399.1kb`、`dist-server/packingWorkerEntry.mjs 71.6kb` |

附加：`bash -n deploy/deploy.sh` 退出码 `0`。

---

## 6. 清理与改动范围

- 隔离栈清理：`COMPOSE_PROJECT_NAME=smartpack-p02-acceptance docker compose --env-file deploy/.env -f deploy/docker-compose.yml down -v` → 删除 3 个容器、网络 `smartpack-p02-acceptance_smartpack-net` 与数据卷 `smartpack-p02-acceptance_pg_data`；既有 `smartpack-pg16-p0` 保持运行。
- 临时 `deploy/.env` 已删除；仓库外合成 TLS 目录（CA 私钥/叶私钥）与验收工作目录在验收后清理。
- 未改动 `deploy/`、`server/`、`src/`、依赖与 CI；仅提交本验收记录及 `state.json` / `progress.md` 状态更新。

---

## 7. 仍然存在的问题（摘要）

1. **`deploy/deploy.sh:495-519`（及 `:441`）**：HTTPS 健康探针失败时脚本仍以退出码 0 结束且不输出容器日志，冷启动失败会被误判成功；修复建议见 §4.1，需协调者另开切片。
2. **`deploy/nginx.conf:35` / `:51` / `:68` / `:73`**：HTML 入口与 `/assets/`、`/healthz` 响应缺少 HSTS 头（非阻断）。
3. **构建期 npm audit**：生产依赖存在 1 项 critical 告警（未升级依赖）。
4. **`deploy/.env.example` 缺 `PUBLIC_HOST` 说明**：macOS/无 `hostname -I` 环境默认进入 loopback 验收模式（运维/文档项）。
5. **macOS Colima 文件共享限制**：`/tmp` 下的 `TLS_CERT_DIR` 不会挂载进容器；需放 `$HOME` 路径或使用默认 `./certs`。
