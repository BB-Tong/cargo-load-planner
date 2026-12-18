**不允许进入合并与上线检查**

# SmartPack KD 第 10 轮只读对抗性审查报告

审查基线为 `d3629e0...7efb0a9`。已运行指定的 `git diff d3629e0...HEAD`、`git status`，并查看 `origin/feat/smartpack-kd...HEAD` 的差异统计、最近提交及相关代码。工作区存在一份原有的未跟踪空文件 [review-10.md](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/docs/changes/20261207-smartpack-saas-backend/review-10.md)，没有已暂存或已跟踪的未提交改动。本轮未修改文件。

本轮发现 **1 项 P0**。第九轮的打印绕过路径已增加代码保护；跨托反力改用了保守上界，但落地后的地板载荷分布仍依赖未经验证的均布假设，不能据此证明局部地板载荷安全。此前的多项 P1、P2 仍未关闭。

## P0：阻断上线

### 地板载荷把全部传载均摊到落地托盘全长，可能低估局部峰值

[engine.ts:478](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:478) 将落地托盘自重和上层传来的反力合计，作为该托盘全长上的载荷；[engine.ts:459](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:459) 再按窗口与托盘长度的重叠比例均匀分摊。该结果被用于柜级地板载荷判定：[engine.ts:1486](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:1486)。

例如，一个长 `2 m` 的落地托盘承受 `2,000 kg` 总载荷，代码得到的 1 m 峰值为 `1,000 kg/m`。但如果其底部实际通过集中在一端的支脚或垫木传力，1 m 范围内的载荷可以高于该值。当前输入没有约束托盘与地板的接触分布，也没有证明托盘能够将上层偏心载荷均匀分散到全长。因此，上层支撑反力即使取保守上界，随后均布仍可能把局部峰值低估，导致地板超限布局被放行。

**最小修复：**明确并由业务确认地板承载的计算模型。若无法取得足以证明均布的托盘底部支撑参数，应使用覆盖可能接触分布的保守滑窗上界，或拒绝无法认证的布局；补充长托盘偏心上载、集中底部支撑及临界限值的手算测试，并覆盖保存、选定和正式输出。

## P1：强烈建议上线前修复

以下问题在当前代码中仍可见；此前任务清单也未将对应项全部关闭。

| 发现与证据 | 风险和最小修复建议 |
|---|---|
| **整单重排未保持原参与范围或应用实时托盘上限。** [plans.ts:1524](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:1524)、[plans.ts:2262](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:2262) | 初次算柜检查动态上限；整单重排路径仍需按原参与模式确定托盘集合并检查当前上限，否则可能扩大显式选托范围或绕过管理员调低的限制。补部分选托、新增托盘和下调阈值的回归。 |
| **草稿保存与版本回滚未与主数据提交使用同一锁。** [plans.ts:1825](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:1825)、[plans.ts:2478](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:2478)、[plans.ts:2588](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:2588) | 与选定路径相比，保存和回滚存在并发主数据变更时使用旧规则完成复验的窗口。统一锁协议和顺序，补双连接实库回归。 |
| **整单作废可能协调未持锁的关联订单。** [plans.ts:3021](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:3021)、[plans.ts:3037](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:3037) | 锁后查询得到的实际关联订单集合可能扩大。发现集合变化时应回滚并按完整集合有序重取锁，验证并发算柜和选定后的状态一致性。 |
| **危险品矩阵的 `separate` 未体现间距。** [engine.ts:82](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:82)、[engine.ts:119](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:119) | 当前只将 `never` 判为同柜冲突，`separate` 在该判断中与 `ok` 等效。应先明确业务要求的隔离距离，再接入共享校验和边界测试。 |
| **浏览器拖拽与服务端使用不同判定路径。** [DragController.tsx:176](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/scene/DragController.tsx:176)、[plans.ts:1836](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:1836) | 浏览器可能允许投放，保存时才被服务端拒绝。应统一共享硬约束，并用实际指针投放与拒绝路径验证。 |
| **帧内状态写入及坐标转换边界未收口。** [DragController.tsx:178](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/scene/DragController.tsx:178)、[DragController.tsx:316](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/scene/DragController.tsx:316)、[Viewport.tsx:275](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/scene/Viewport.tsx:275) | 拖拽帧触发 Zustand 写入；光照中心手写 Y 轴负号，绕过唯一转换边界。应将瞬态预览移至渲染引用，并通过 `coords.ts` 转换。 |
| **纯计算层依赖显示运行时。** [sequence.ts:3](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/sim/sequence.ts:3)、[engine.ts:1570](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:1570) | `sim` 引入 i18n 入口，计算结果还包含地区相关格式化。应将显示文案与格式化移到展示层，计算和比较保留原始值。 |
| **工作台和施工输出的双语未贯通。** [Workbench3DPage.tsx:149](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:149)、[Workbench3DPage.tsx:1166](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:1166)、[Workbench3DPage.tsx:2162](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:2162) | 打印、草稿提示等仍有硬编码中文，步骤输出语言链路未完整贯通。应同步双语键，并将当前语言传到打印和导出。 |
| **多标签并发续期可能清除成功续期的 Cookie。** [auth.ts:206](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/auth.ts:206)、[auth.ts:222](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/auth.ts:222) | 失败响应清除 Cookie；如果它晚于成功响应到达，可覆盖成功轮换结果。应区分竞争失败与真实过期，并测试共享 Cookie 的两种响应顺序。 |
| **页面会话值进入下载 URL。** [client.ts:884](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/api/client.ts:884)、[client.ts:944](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/api/client.ts:944) | 签名页面会话值可能进入访问日志等 URL 记录；服务端仍要求有效 Access Token。建议通过请求头下载，并对日志字段脱敏。 |
| **推荐标识可能与当前资格不一致。** [Workbench3DPage.tsx:904](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:904)、[Workbench3DPage.tsx:1993](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:1993) | 默认项和推荐标识使用持久化 `isRecommended`，可能与当前资格不一致。应使用当前资格统一决定默认项和标识。 |
| **生产 Compose 的跳转端口与构建上下文存在缺口。** [nginx.conf:16](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/deploy/nginx.conf:16)、[docker-compose.yml:68](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/deploy/docker-compose.yml:68)、[Dockerfile.web:7](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/deploy/Dockerfile.web:7) | HTTP 重定向未带默认映射的 `8443` 端口；根目录构建上下文和 `COPY . .` 也可能将本地敏感文件送入构建上下文及缓存。应对齐外部访问地址并限制上下文。 |
| **长任务自动提交可能纳入切片外文件。** [preflight.sh:120](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/scripts/preflight.sh:120)、[long-run.py:527](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/scripts/long-run.py:527) | 预检对切片外未跟踪文件只警告，后续却执行 `git add -A`。应按批准范围暂存并核对最终暂存清单。 |

## P2：可延后优化

- **重复逐柜作废仍会递增版本。** [plans.ts:3175](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:3175) 对已作废柜的重复请求仍可能消耗历史版本配额。仅在状态实际变化时创建版本，并保护应保留的选定快照。
- **版本摘要读取完整布局。** [plans.ts:2418](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:2418) 查询 `containers_json` 等大字段。摘要接口可只读取响应所需字段。

## 第九轮 P0 核销

| 编号 | 本轮结论 |
|---|---|
| **R9-P0-1：浏览器直接打印绕过复核** | **指定代码路径已修复，实际浏览器打印待验收。** 预览本身不再挂载到打印容器；按钮路径复核后短暂挂载，打印后清理。[Workbench3DPage.tsx:944](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:944)、[Workbench3DPage.tsx:1111](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:1111)、[Workbench3DPage.tsx:1272](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:1272) |
| **R9-P0-2：跨托反力按面积分摊** | **原面积比例分摊已替换，但尚不能完整核销。** 当前代码计算支撑反力上界，并有不对称与多层测试代码；落地后仍按托盘全长均布，存在本轮 P0 所述的局部地板载荷问题。[engine.ts:1022](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:1022)、[engine.test.ts:1013](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.test.ts:1013) |

## 六项审查维度与验证范围

- **坐标与单位：**核对路径未发现新增英制混算；光照中心绕过坐标转换边界，见 P1。
- **纯计算与持久化：**`sim` 依赖显示运行时，见 P1。提案明确排除旧纯前端 JSON、LocalStorage 历史方案和 `#plan=` 链接兼容；本轮不将该产品决策作为缺陷。
- **双语：**发现硬编码及输出语言链路缺口，见 P1。本轮未运行词典测试。
- **Three.js 与部署：**帧内写入、坐标边界和 Compose 缺口见 P1；未进行 WebGL、显存或容器实测。
- **物理与测试：**SmartPack 改动有相应测试代码；地板局部载荷仍存在本轮 P0。未重跑完整测试，不能据此确认测试全绿。
- **安全与范围：**核对路径中未确认跨租户越权、生产密钥或真实客户数据；这不构成完整安全审计。`release/` 仍被忽略且未见 Git 跟踪文件；指定基线差异未新增依赖清单或 SQL 迁移文件。

本轮直接通过 **`npm run typecheck`** 和 **`git diff --check d3629e0...HEAD`**。未运行可能写入数据库或生成构建产物的完整测试、构建、Compose、实库和浏览器验收。全新 PostgreSQL 16、生产 Compose 冷启动、可信 TLS、实际打印及 WebGL 证据仍需按 [tasks.md:120](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/docs/changes/20261207-smartpack-saas-backend/tasks.md:120) 完成。Git 在只读环境报告无法创建临时缓存，但上述 Git 命令返回了结果。