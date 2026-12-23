# A 本机证据

基线：d4ebe8cd5c4778c7188eb4cda91b38949469e167；分支 BB-Tong/closure-a。最终本地 SHA 由 worker_done 回报。

## 环境

Node24.24.0、npm11.21.3，清空继承环境，仅本机合成夹具。锁文件离线 npm ci 退出0，依赖与锁文件未改。官方 PostgreSQL16.11 校验后私有构建，OpenSSL3.5.10 SHA256 `809c73022dfbda5dc7c6c6908cb838d59cbbace61c02f4e6b5cbf0b3c456ca03` 对照官方发布信息通过。OpenSSL静态库造成PG libpq退出函数检查失败；未绕过，改同版本共享库，PG及同版本contrib/pgcrypto构建安装退出0。

工具：`/private/tmp/closure-a-pg16.Vg4ZXa/install/bin`。仅随机端口127.0.0.1及私有socket，先确认pgcrypto可发现而未预创建扩展，随后正式初始化创建新非默认受限角色，再执行原始0001。未手工补GRANT，无真实配置、远程库、外部CI或生产操作。

## 红例与修复

原版 `vitest run server/db/rolePermissions.test.ts`：1失败0跳过，退出1，失败于初始化SQL的ALTER ROLE；同时原SQL含所有表及未来默认授权。

首轮实库JSON `vitest-live-first-failed.json`：690通过1失败0跳过，退出1。唯一失败是既有历史损坏夹具用运行角色DELETE solve_tasks，实际42501。经协调人明确批准，仅该夹具改管理连接，同一SQL/组织/候选范围与全部业务断言不变。选择409、CSV409、资格不可用断言在之后实库全套通过；应用角色DELETE负例仍42501。

## 门禁与报告

私有脱敏证据目录：`/private/tmp/closure-a-pg16.Vg4ZXa/`。

- 四门禁：`npm run typecheck && npm test && npm run build && npm run build:server` 退出0；对应gate-typecheck.log、gate-ordinary.log、gate-build.log、gate-build-server.log。普通测试648通过43跳过，不能混称零跳过。
- 正式CLI初始化与重复迁移均退出0：final-initialize.log、final-repeat.log。
- psql运行Compose同一初始化脚本，再走正式CLI迁移均退出0：compose-init-entry.log、compose-followup-migrate.log；未启动Docker。
- 实库全套最终报告：vitest-live-delivery.json；验证输出verify-delivery.log：63文件、691/691通过、0失败、0跳过、0todo，Vitest与八文件验证均退出0。先前完整绿例vitest-live-final.json、vitest-live-final-drift.json各691通过0跳过。
- 真实启动开/关自动迁移均health200、SIGTERM退出0：startup-evidence.json。关闭自动迁移和CLI回退同样不能绕过显式身份验证。
- 迁移后对象owner/ACL、角色属性及default ACL实际快照：acl-after.json。
- 三个本人创建的实例均关闭，六个明文凭据/URL文件已移除；仓内追踪与未追踪文本凭据扫描通过：shutdown-evidence.txt。
- `git diff --check` 退出0。0001 SHA256：`bfbc1f95cca0362e39ac2fc5d1426d3a44f252df7aed3d8568fa51f3c7c57b45`，与基线字节一致。

## 验证范围与限制

72组合包含46允许和26拒绝，查询有效权限后用SQL规划确认，避免以RLS零行冒充缺权。另有schema_migrations拒绝、默认名与非默认名共存、无待办协调、重复ACL无漂移、无关哨兵及未来对象无权限、既有身份错误口令不改密、危险所有权失败、不同owner由有权管理身份协调成功、无授予能力身份拒绝、真实启动与CLI错误配置在DDL前失败。合成后续迁移故意改owner导致协调失败，检查新表、ACL、owner和版本记账回滚。

未操作已有部署库，未执行存量ACL定向维护；旧有宽DML/default ACL仅报告保留，需Owner另批。不能识别的旧SQL新增ACL或非当前grantor增量会安全回滚，不自动切换/接管他人身份。未模拟绕过迁移锁的外部管理员并发ACL改动；该专项仍需独立复核。无真实Docker或GitHub CI运行声明，工作流联动经本机断言检查。此记录不代替G3独立复核或Owner验收。

回退须先停后继。代码可撤回本片提交；已提交身份/ACL不可假定随代码回退，必须核对精确差异并另获维护批准，不删业务数据或重放已执行迁移。
