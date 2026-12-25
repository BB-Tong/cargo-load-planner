# A 交接

第二轮整改已完成并通过本机验证，尚未独立复核/G3/Owner 验收。基线 d4ebe8cd5c4778c7188eb4cda91b38949469e167，分支 BB-Tong/closure-a，本地提交 SHA 见 worker_done。

- 核心变化：放弃目录锁与跨会话差集 REVOKE；按批准的 SAVEPOINT 方向在字节核实的原版 `0001_init.sql` 唯一尾块上执行原文、记录脱敏差异、`ROLLBACK TO`/`RELEASE` 并证明精确恢复；写入前只读漂移拒绝危险权限、保留旧角色历史宽权、按 C10 精确认证与复核有效权限；`initializeRole` 核对实际管理连接/同库、分阶段报告并记录脱敏差异；共享 psql 路径补真实 `-f` 首次建角/拒绝存量验证；更新规范与经验库并修正夸大表述。
- 0001 字节未改（SHA256 `bfbc1f95cca0362e39ac2fc5d1426d3a44f252df7aed3d8568fa51f3c7c57b45`）。未改 `server/db/livePgTestFiles.json` 与报告校验脚本，不降级 CI 门禁。
- 最终门禁（Node 直接执行等价 package 脚本；node 分发 npm CLI 缺失）：typecheck 0、普通测试 654 通过/57 跳过（0 退出）、双构建与 `node --check` 0、`REQUIRE_LIVE_PG=1` 全套 JSON 63 文件 711/711 通过（0 跳过/失败）、原八文件校验退出 0、新增 `rolePermissions.test.ts` 23/23 独立断言通过、`git diff --check` 0。
- 新私有实例 `closure-a-final.W1giUU`：正式 CLI 新非默认角色零手工补权，角色属性/无默认 ACL/46 权限项、空残留重入、共享 psql 真实路径、`AUTO_MIGRATE_ON_BOOT=false` 健康 200/错误配置拒绝及真实验证均已记录；证据与日志保留于该目录（凭据/口令文件已移除）。
- 原证据 `/private/tmp/closure-a-pg16.Vg4ZXa/`、锁探针与 SAVEPOINT 红证保留；自建实例均已停止，明文凭据清理，密文扫描通过。
- 限制：无真实 Docker/Compose/CI/G3/Owner 操作；未做存量宽 ACL 专项维护；并发未穷举全部外部 DDL 竞争；详见 evidence.md。仅本地提交，无 push/PR/远程库/网络操作。
