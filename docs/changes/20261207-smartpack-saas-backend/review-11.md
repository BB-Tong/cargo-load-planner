**不允许进入合并与上线检查**

# SmartPack KD 第 11 轮只读对抗性审查报告

审查基线为 `d3629e0...2c13955`。已运行 `git diff d3629e0...HEAD`、`git status`、`git diff --check d3629e0...HEAD`，并查看了相关代码、测试和第 10 轮报告。差异较大，本轮核查有范围限制，不能视为对全部改动或安全性的完整证明。

本轮在已核查路径中**未确认新的 P0**。第 10 轮地板载荷问题的均布假设已被替换，但本轮没有运行实库、Compose、浏览器和完整测试，不能据此完成放行核销。项目任务清单明确要求 P0 清零且实库、Compose 验证通过后才能进入发布自检；这两项门禁目前仍未完成。[tasks.md:143](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/docs/changes/20261207-smartpack-saas-backend/tasks.md:143)

工作区没有已跟踪文件的未提交改动；存在原有未跟踪的空文件 `docs/changes/20261207-smartpack-saas-backend/review-11.md`。本轮未修改任何文件。Git 命令返回结果，但只读环境中出现无法创建临时缓存的警告。

## P0：阻断上线

已核查路径中未确认新的 P0；这一结论不代表全部 P0 风险已经排除。

第 10 轮地板集中载荷问题的原始均布实现已替换：[engine.ts:530](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:530) 根据载荷作用区间和静力平衡计算滑窗内可能的最大载荷份额，[engine.ts:633](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:633) 将支撑传载及作用区间纳入地板托盘计算。代码层面消除了此前按托盘全长直接均摊的路径；本轮没有执行手算回归或保存、选定、正式输出的端到端验证，因此暂不将该项标记为完整验收通过。

## P1：强烈建议上线前修复

1. **拖拽帧内仍写入 Zustand。** [DragController.tsx:316](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/scene/DragController.tsx:316) 在 `useFrame` 中调用 `update`；指针位置变化时，[DragController.tsx:178](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/scene/DragController.tsx:178) 写入拖拽状态。连续拖拽可能引发高频订阅更新，违反工程红线。建议将瞬态预览移至渲染引用，并用实际拖拽性能验证。

2. **场景仍绕过坐标转换边界。** [Viewport.tsx:275](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/scene/Viewport.tsx:275) 为光照中心直接对货舱横向坐标取负号。当前未确认因此造成可见坐标错误，但它绕过唯一转换边界，后续坐标约定变化时容易漂移。建议通过 `src/scene/coords.ts` 完成转换。

3. **纯计算层混入展示逻辑。** [sequence.ts:3](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/sim/sequence.ts:3) 引入 i18n 运行时；[engine.ts:1775](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:1775) 等处使用地区相关的 `toLocaleString()` 生成检查文本。计算结果与展示环境耦合，也增加前后端文本一致性的不确定性。建议计算层返回原始值和稳定代码，由展示层格式化。

4. **工作台与施工输出仍有硬编码中文。** [Workbench3DPage.tsx:149](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:149) 的打印标题和草稿警告，以及 [Workbench3DPage.tsx:1166](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:1166) 的提示直接使用中文。英文用户仍会看到中文作业信息。建议迁入中英词典，并验证打印、下载和错误提示的语言链路。

5. **推荐方案展示可能使用过期推荐标记。** [Workbench3DPage.tsx:904](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:904) 按持久化的 `isRecommended` 选择默认方案，[Workbench3DPage.tsx:1379](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:1379) 也直接展示该标记。主数据或资格变化后，推荐标识可能与当前资格不一致。建议基于当前资格统一决定默认项与推荐标识。

6. **长任务自动提交可能带入范围外的未跟踪文件。** [preflight.sh:120](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/scripts/preflight.sh:120) 对变更目录外的未跟踪文件只警告；[long-run.py:527](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/scripts/long-run.py:527) 随后执行 `git add -A`，只排除匹配敏感路径规则的文件。这可能把其他工作或未匹配规则的文件纳入提交。建议按批准的切片范围暂存，并在提交前校验完整暂存清单。

## P2：可延后优化

- **重复逐柜作废可能产生无效版本。** [plans.ts:3327](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:3327) 对已作废柜仍继续执行后续流程，[plans.ts:3350](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:3350) 递增版本号。建议仅在状态实际变化时创建版本，避免消耗版本保留配额。
- **版本摘要查询读取完整布局。** [plans.ts:2521](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:2521) 查询 `containers_json`，但摘要映射不返回该字段。建议只读取摘要需要的字段，降低大方案历史列表的数据库和传输开销。

## 第 10 轮高优先级问题核对

以下为**代码路径核对结果，不等同于运行时验收通过**：

| 项目 | 本轮看到的变化 |
|---|---|
| 地板集中载荷 P0 | 已改为考虑作用区间和静力平衡的保守滑窗计算；仍需运行回归和端到端验证。 |
| 整单重排范围与上限 | 路径已按参与范围选托并检查实时上限。[plans.ts:2306](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:2306) |
| 保存、回滚与主数据锁 | 本轮未完成双连接并发实证，不能仅凭任务勾选核销。 |
| 整单作废锁范围 | 代码包含关联订单集合扩大后的重试路径；实库交错结果未验证。[plans.ts:3130](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:3130) |
| 危险品 `separate` | 共享校验已计算最短箱体间距；本轮未运行边界及路由测试。[engine.ts:157](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:157) |
| 并发刷新 Cookie | 代码区分轮换竞争失败，并在该分支不改认证 Cookie；共享 Cookie 的两种响应顺序未实测。[auth.ts:157](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/auth.ts:157) |
| 下载 URL 页面会话 | 已看到请求头传递页面会话的实现；本轮未完成下载及日志脱敏的运行时验证。[client.ts:656](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/api/client.ts:656) |
| Compose 端口与构建上下文 | 配置已加入外部 HTTPS 端口模板和 `.dockerignore`；生产空卷、可信 TLS 和实际镜像构建仍待验证。[docker-compose.yml:63](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/deploy/docker-compose.yml:63) |

## 六项维度与验证边界

- **坐标与单位：**发现上述坐标转换边界问题；本轮核查未确认新增英制混算。
- **纯计算与持久化：**发现展示逻辑耦合。提案明确排除旧版纯前端 JSON、LocalStorage 历史方案和 `#plan=` 链接兼容，不将该产品决策列为缺陷。
- **双语：**发现工作台硬编码中文；本轮未运行词典一致性测试。
- **Three.js 与部署：**发现帧内状态写入；未实测 WebGL、显存释放或生产容器。
- **物理与测试：**地板载荷实现已有针对性变更和测试代码；本轮未运行测试，也未完成全部物理路径的独立数学验证。
- **安全与范围：**本轮核查未确认跨租户越权或生产密钥泄露；未完成全接口安全审计。实库 RLS、迁移及权限边界仍需按项目门禁验证。

`git diff --check d3629e0...HEAD` 返回成功。本轮没有运行 `npm test`、构建、PostgreSQL、Compose 或浏览器验收；这些结果不能由已有测试代码或历史报告替代。尤其是全新 PostgreSQL 16 实库门禁与生产 Compose/TLS 冷启动仍是进入下一阶段的明确前置条件。