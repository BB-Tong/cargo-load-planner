# A：正式初始化与迁移协调

基线 d4ebe8cd5c4778c7188eb4cda91b38949469e167。依据 Owner 已批准的 `smartpack-postmerge-closure/design.md` C01–03、C06、C08–10；第二轮整改按批准的 SAVEPOINT 方向实施（放弃系统目录锁与跨会话差集 REVOKE）。入口最小扩展 `server/index.ts` 和七个既有实库 `beforeAll` 已由协调人明确批准。

## 身份与入口边界

- 显式可信配置解析 runtime URL，解码用户名并与管理员同库不同身份；实际管理连接在建角/DDL 前只读核对身份、当前数据库与端口；凭据不出现在日志、错误或脱敏差异中。
- 正式初始化为唯一受限 LOGIN 建角入口：读取 `deploy/postgres-init.sql` 共享 DO 块，仅新建专用受限角色并以数据库 OID 绑定用途注释；既有角色只在事务前只读校验用途、属性、成员/所有权、凭据连通性及漂移，不改密码、不改 owner、不回收权限。
- 直接空库正式入口为源仓 CLI `npm run db:migrate -- --initialize-role` 与 Compose 首次初始化 `postgres-init.sql`；API 运行镜像不包含初始化 CLI（不扩镜像）。`AUTO_MIGRATE_ON_BOOT=false` 仍需显式双 URL/离散双身份、已正式初始化的专用角色（并另行执行迁移）；启动仅做只读身份/角色/连通性核验，不建角、不迁移、无降级旁路。
- 共享 psql 路径仅首次建角；既有角色只接受带当前库 OID 用途注释且受限的角色幂等重跑，无法验证/属于其他库/属性异常者明确拒绝，不自动接管或改密。`initializeRole` 对既有角色的凭据连通性另有真实验证。

## 0001 与 SAVEPOINT 隔离（C08）

- `0001_init.sql` 保持字节不变（SHA256 `bfbc1f95cca0362e39ac2fc5d1426d3a44f252df7aed3d8568fa51f3c7c57b45`），已应用版本不重放。
- 仅对字节校验通过的原版 0001 与完整唯一尾块边界（末尾纯授权 DO 块）按原顺序执行全部原文：先执行 DDL 前缀原文，只读核实管理员对尾块的真实授予能力与模式授权能力；在尾块前建立 `SAVEPOINT legacy_authorization`，执行尾块原文并记录脱敏 ACL/默认 ACL/owner/角色差异；成功后 `ROLLBACK TO SAVEPOINT legacy_authorization` 并 `RELEASE SAVEPOINT legacy_authorization`，仅抵消本事务该块效果；随后比对前后快照完全一致，再按 C10 矩阵授权、核验有效权限并记账。
- 原版 0001 之外的同名文件或无法确认边界/脚本来源时在写入前整步失败；不同 owner 哨兵场景须由真实授予权与精确快照证明，不修改 owner、不放宽来源判断；权限不足、尾块失败、并发或意外漂移不可归因时整步回滚并记录重入状态。无待办时不进入 0001 边界逻辑。

## 漂移检查与授权能力（C06/C09）

- 任何写入前执行只读漂移检查：目标角色属性/成员与继承、所有权、转授权、数据库与模式权限、未列 DML/TRUNCATE/REFERENCES/TRIGGER、无关对象/序列/哨兵、列权限、默认 ACL 与未来转授权、PUBLIC 默认项与显式新授、旧 `smartpack_app` 漂移。危险项（含 DB CREATE、grant option、未列 DML、默认 ACL 预授、迁移表访问、危险角色属性/成员/所有权）拒绝并输出脱敏差异；不自动回收。
- 正常旧库切换新专用角色时，旧 `smartpack_app` 的既有宽表/序列 DML、表/序列默认 ACL、所有权/未验证用途注释仅报告保留（需 Owner 定向批准维护，不自动撤权、不阻断干净新角色）；旧角色转授权/危险属性/成员、`TRUNCATE/REFERENCES/TRIGGER` 等危险升级会阻断。首次 0001 临时产生的宽授权在保存点回滚后不可见，避免误判。
- 先完整核实数据库 CONNECT、模式 USAGE 与 18 表 46 项允许操作的 `WITH GRANT OPTION`，再执行精确矩阵授权并复核有效权限；不授未来对象/序列、不授迁移表访问、不授转授权。PUBLIC 默认 TEMP/CONNECT（数据库）与 public 模式 USAGE 记录为默认基线，显式危险 PUBLIC 授权拒绝但不全局 REVOKE。

## 初始化阶段与差异

- `initializeRole` 区分事务前失败（已核实无修改）、事务回滚（已确认回滚且无提交变更）与 COMMIT 后连通性失败（明确可能已提交及恢复指引）；ROLLBACK 无法确认或 COMMIT 结果不确定时报告不确定状态，禁止宣称未修改。
- 成功与回滚路径记录脱敏 ACL、默认 ACL、数据库/模式/PUBLIC、owner 与角色属性前后差异；迁移失败在入口事务外创建的空 `schema_migrations` 残留会记录并支持安全重入。

## 回退

停止后继，撤回本地提交仅回退代码；已提交角色和 ACL 不能视为自动回退。数据库补偿须核对本次精确差异并另获定向批准，不删业务数据、不重放已执行迁移。
