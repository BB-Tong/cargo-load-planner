**不允许进入合并与上线检查**

# 第 12 轮只读对抗性审查报告

审查基线为 `d3629e0...c6ec34a`。本轮读取了指定规则与变更文档，运行了 `git diff d3629e0...HEAD`、`git status`，并对第 11 轮遗留项及部分实现路径进行了核查。

**本报告有审查范围限制，不能视为完整代码审计或安全放行证明。** 指定 diff 共约 38,341 行；本轮未逐行核完全部差异，也未运行测试、实库、Compose、TLS 或浏览器验收。任务清单明确要求全新 PostgreSQL 实库和生产 Compose 验证通过后才能进入发布自检，而这两项仍未勾选。[tasks.md:156](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/docs/changes/20261207-smartpack-saas-backend/tasks.md:156)

## P0：阻断上线

已抽查的代码路径中**未确认新的 P0**。由于未完成全量差异、安全边界和动态验证，不能据此认定 P0 已全部清零。

## P1：强烈建议上线前修复

### 1. 工作台关键操作提示仍为硬编码中文

[Workbench3DPage.tsx:1598](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:1598) 的版本冲突提示及刷新按钮、[Workbench3DPage.tsx:1617](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:1617) 的草稿恢复提示仍直接使用中文；[Workbench3DPage.tsx:1965](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:1965) 及 [Workbench3DPage.tsx:2107](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:2107) 也存在中文标签。

英文用户在处理版本冲突或恢复草稿时仍会看到中文，涉及可能影响未保存工作的关键操作。因此，第 11 轮 P1 #4 不能完整核销。建议将这些文案迁入中英词典，并覆盖英文状态下的冲突和草稿恢复界面。

## P2：可延后优化

1. **重复逐柜作废仍可能生成无效版本。** [plans.ts:3328](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:3328) 对已作废柜仍构造作废结果，随后 [plans.ts:3351](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:3351) 增加版本号。重复请求可能消耗版本保留配额。建议仅在柜状态实际变化时创建版本。

2. **版本摘要查询仍读取完整布局。** [plans.ts:2521](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:2521) 查询 `containers_json`，但返回的摘要没有使用该字段。大方案历史列表会产生不必要的数据库读取和传输开销。建议将查询收窄到摘要字段。

## 第 11 轮 P1 核对

| 项目 | 本轮代码核对结果 |
|---|---|
| 拖拽帧内 Zustand 写入 | [DragController.tsx:302](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/scene/DragController.tsx:302) 已将瞬态预览交给 `publishDragPreview`，仅在其返回提交值时写 Store；尚未实测连续拖拽性能和交互。 |
| 光照坐标转换 | 已检查相关改动；尚未完成场景运行验证，不能视为全部坐标路径已核销。 |
| 计算层展示依赖 | [sequence.ts:1](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/sim/sequence.ts:1) 已移除 i18n 运行时导入并输出结构化位置；抽查未见 `engine.ts` 保留 `toLocaleString()`。尚未运行跨 locale 回归。 |
| 工作台双语 | **未清零**，见本轮 P1。 |
| 推荐方案资格 | [Workbench3DPage.tsx:584](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:584) 已基于当前资格选择推荐项和默认项；尚未运行相关回归。 |
| 自动暂存范围 | [long-run.py:535](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/scripts/long-run.py:535) 已支持指定路径并排除执行前已有的未跟踪文件；本轮未动态验证所有调用路径，暂不完整核销。 |

## 其余审查维度与验证边界

- **坐标与单位：**未完成全部场景变换和数值计算路径审查；没有足够证据确认新增坐标或单位错误。
- **纯计算与持久化：**提案明确排除旧纯前端 JSON、LocalStorage 历史方案和 `#plan=` 链接兼容，本轮不将该范围决策列为缺陷。未完成现有持久化路径的全量回归。
- **Three.js 与部署：**未实测 WebGL、显存释放、生产镜像或静态资源路径。
- **物理与测试：**未运行手算标定、Worker、路由或完整测试，不能确认全部物理结果及测试门禁通过。
- **安全与范围：**未完成全部接口的鉴权、品牌隔离、RLS、迁移和敏感数据审计；不能将未发现越权等同于不存在越权。

`git diff --check d3629e0...HEAD` 返回成功。`git status` 显示分支领先远端 207 个提交，且存在未跟踪的空文件 `docs/changes/20261207-smartpack-saas-backend/review-12.md`；已跟踪文件无未提交改动。Git 在只读环境中提示无法创建临时缓存，但上述命令返回了结果。本轮没有修改任何文件。