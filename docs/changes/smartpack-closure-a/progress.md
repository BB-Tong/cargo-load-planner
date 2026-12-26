# A 交接

第二轮第 2/2 轮（N-01 至 N-04）修正已完成并通过本机双全新实例验证，尚未独立复核/G3/Owner 验收。基线 d4ebe8cd5c4778c7188eb4cda91b38949469e167，分支 BB-Tong/closure-a，本地提交 SHA 见 worker_done。

- N-01：测试管理员名改为由 isolated.adminUrl 动态解析并在正则转义，消除硬编码 smartpack_admin；随机管理员实例红 22/23 失败于 owner 断言，修复后 23/23 转绿，全文件无硬编码。
- N-02：`row.name in TABLE_PERMISSIONS` 改为 `Object.hasOwn`；实库负例 `public."constructor"` 与 `public."__proto__"` 由 TypeError 转为结构化 `[dangerous] unrelated-object` 报告，原授权保留。
- N-04：旧 smartpack_app 列权限仅 SELECT/INSERT/UPDATE 且非 grantable 保留为 retained，其余（含 REFERENCES）统一 dangerous；实库负例与 SELECT 列保留双断言通过。
- N-03：仅在诊断/差异展示格式化层过滤 pg_catalog/information_schema/pg_toast 的 owned 展示项；ROLE_DIAGNOSTICS_SQL/checkRuntimeRole/漂移判定未改，保存点精确比较显式使用未过滤快照。单文件日志 1,752,386→415,357 字节、最大行 253,256→13,226 字符、系统模式命中 7/6→0。
- 最终门禁（Node 直跑等价 package 脚本；npm 不可用）：typecheck 两项 0、普通测试 654 通过/58 跳过退出 0、双构建与 node --check 0、两套全新私有 PG16（smartpack_admin 与随机管理员 hrev_adm_c7ac13a9）REQUIRE_LIVE_PG=1 各 63 文件 712/712 通过 0 跳过/失败、原八文件校验均 0、rolePermissions 24/24 独立通过、git diff --check 0。
- 新证据目录 `/private/tmp/closure-a-final2.8RK9rA`（pg-admin、pg-random）、红证目录 `/private/tmp/closure-a-red-rnd.g55co4` 保留日志；自建实例均已停止、明文凭据移除、日志口令扫描零命中；原 `/private/tmp/closure-a-pg16.Vg4ZXa/` 与上一轮证据保留。
- 0001 字节未改，未改 livePgTestFiles.json、verify-live-pg-report.mjs、CI、依赖，仅本地提交，无 push/合并/联网/远程库；限制见 evidence.md。
