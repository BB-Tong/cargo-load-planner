# A 交接

实现和本机G1已完成，尚未独立复核。基线d4ebe8cd5c4778c7188eb4cda91b38949469e167，分支BB-Tong/closure-a，本地提交SHA见worker_done。四门禁退出0；普通648通过43跳过；REQUIRE_LIVE_PG=1全套691通过0跳过，八文件验证退出0。

正式CLI及Compose共享SQL路径均实际执行，非默认新角色无手工补权。首轮690/1/0失败报告另存，经批准只把历史损坏夹具切管理连接，保留业务断言和运行角色DELETE拒绝。0001、依赖、锁文件未改。

私有工具和证据目录/private/tmp/closure-a-pg16.Vg4ZXa；PG16.11二进制install/bin依赖同目录openssl私有共享库，均保留供后续隔离验收。本人创建的PG均已停止，明文凭据已移除；不应复用旧data目录，后续用新实例新库新角色。

仅本机提交，无push、PR、GitHub操作、远程库或真实配置。限制与回退见evidence.md；重点请独立复核C08精确补偿边界及绕过锁的外部并发ACL修改。