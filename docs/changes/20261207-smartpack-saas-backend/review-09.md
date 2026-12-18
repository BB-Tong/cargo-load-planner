**不允许进入合并与上线检查**

# SmartPack KD 第 9 轮只读对抗性审查

审查基线为 `d3629e0...8c490cd`。已运行指定的 `git diff d3629e0...HEAD`、`git status`，并检查第八轮修复及相关调用路径。工作区有一个原已存在的未跟踪空文件 `docs/changes/20261207-smartpack-saas-backend/review-09.md`；本轮没有修改任何文件。

本轮发现 **2 项 P0**。第八轮六项修复中，正式打印仍有绕过二次校验的入口；其他指定场景已有相应代码和测试，但实际打印、全新 PostgreSQL、生产 Compose 和浏览器 WebGL 验收尚未完成。

## P0 · 阻断上线

### 1. 浏览器直接打印可绕过正式施工单的二次资格校验

打开正式预览后，施工单立即通过 portal 挂载到独立打印容器；打印媒体样式会显示该容器。只有点击页面内“打印 / 导出 PDF”按钮才会再次请求服务端资格。用户在预览打开后使用浏览器菜单或 `Ctrl/Cmd+P`，可以直接打印已经挂载的正式施工单。

例如，预览打开后，另一会话作废该柜或修改候选托盘安全属性；当前页面未同步时，浏览器直接打印仍会输出旧施工单，而页面按钮上的二次校验本应拒绝。

证据：[Workbench3DPage.tsx:1044](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:1044)、[Workbench3DPage.tsx:1185](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:1185)、[Workbench3DPage.tsx:2119](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:2119)、[index.css:59](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/index.css:59)。

**最小修复：**正式预览期间不要向打印媒体暴露正式施工单；仅在按钮触发并完成同版本、同柜服务端复核后短暂挂载可打印内容。补浏览器测试：打开预览后并发作废或改托，再分别使用浏览器打印和页面按钮打印。

### 2. 跨托上压和地板载荷按接触面积分摊，未保证力矩平衡

跨托时，代码把上层重量按各支撑接触面积比例分配，再以该结果判断下托上压限值，并用于计算地板集中载荷。新加的支撑凸包检查只能判断重心投影是否存在于支撑范围内，不能证明面积比例分摊符合力矩平衡，也不能保证各支撑实际受力不超过限值。

例如，上托沿 X 方向为 `0–2,000 mm`，两个等宽接触区分别为 `0–1,000 mm` 和 `1,800–2,000 mm`。代码分配比例为 `5:1`；若按接触区中心作用，这组力的合力作用点约为 `733 mm`，与上托中心 `1,000 mm` 不符。实际反力取决于接触压力分布；面积比例不能作为安全的承载上限证明，可能低估某个支撑的上压或局部地板载荷。

证据：[engine.ts:942](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:942)、[engine.ts:976](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:976)、[engine.ts:1165](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:1165)、[engine.ts:477](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:477)。

**最小修复：**明确并实现满足力与力矩平衡的保守支撑载荷模型；对无法可靠确定反力的跨托布局拒绝放行，或采用经业务确认的保守上限。补不对称双支撑、多层传载和临界承载的手算测试，并覆盖保存、选定及正式输出。

## P1 · 强烈建议上线前修复

| 发现 | 风险与最小修复 |
|---|---|
| **整单重排未保持参与范围或应用实时托盘上限** | 重排读取订单全部托盘，可扩大显式选托集合；启动任务前也未见应用当前托盘上限。按原参与模式确定集合，并同步更新范围与布局，在启动 Worker 前检查上限。[plans.ts:2262](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:2262) |
| **草稿保存和版本回滚缺少主数据提交锁** | 两条路径持订单锁后读取柜型和规则，但未像选定路径一样持共享主数据提交锁；并发改规则可能使旧参数下复验的结果成功保存。统一锁顺序并补双连接实库测试。[plans.ts:1825](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:1825) · [plans.ts:2478](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:2478) |
| **整单作废可能更新未持锁的关联订单** | 先依据方案集合取订单锁，锁后重新查询方案时，实际关联订单集合可扩大，随后直接协调扩大的集合。发现集合扩大时应回滚，并按完整集合有序重取锁。[plans.ts:3021](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:3021) · [plans.ts:3037](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:3037) |
| **危险品 `separate` 未落实间距** | 矩阵只将 `never` 判为冲突，`separate` 与 `ok` 在该判断中等效。应明确业务要求的隔离距离并接入共享校验，补贴靠和有效隔离对照。[engine.ts:80](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:80) · [engine.ts:105](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:105) |
| **3D 拖拽反馈与服务端复验存在两套判定** | 原生拖拽使用 `validateMove`，服务端走 SmartPack 复验，可能出现浏览器允许、保存被拒的结果。统一共享约束，并覆盖浏览器指针投放和失败解锁。[DragController.tsx:175](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/scene/DragController.tsx:175) · [plans.ts:1836](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:1836) |
| **帧内状态写入与坐标转换边界仍未收口** | 拖拽帧回调触发 Zustand 写入；光照中心直接对货舱 Y 取负，虽然方向正确，仍绕过唯一转换边界。将瞬态预览移至渲染引用，光照位置使用 `coords.ts`。[DragController.tsx:178](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/scene/DragController.tsx:178) · [DragController.tsx:316](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/scene/DragController.tsx:316) · [Viewport.tsx:275](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/scene/Viewport.tsx:275) |
| **纯计算层引入显示运行时** | `sim/sequence.ts` 引入包含 React、Zustand 和浏览器本地存储访问的 i18n 入口；引擎还生成地区相关的格式化字符串。把文案和格式化移至展示层，计算及新鲜度比较使用原始值。[sequence.ts:3](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/sim/sequence.ts:3) · [i18n/index.ts:1](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/i18n/index.ts:1) · [engine.ts:1337](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:1337) |
| **工作台与施工输出的双语未贯通** | 本地步骤 CSV 固定使用中文，正式下载未传当前语言，打印界面仍有硬编码中文。将当前语言贯通下载与打印，结构化返回服务端错误。[Workbench3DPage.tsx:1091](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:1091) · [Workbench3DPage.tsx:2090](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:2090) |
| **多标签并发续期可能清除成功续期的 Cookie** | 续期失败响应清除 Cookie，成功响应设置新 Cookie；若失败响应后到，可覆盖成功结果。区分轮换竞争与真实过期，并测试共享 Cookie 的两种响应顺序。[auth.ts:206](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/auth.ts:206) · [auth.ts:222](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/auth.ts:222) |
| **页面会话值出现在下载 URL** | 模板和步骤表链接把签名页面会话值放入查询参数，可能进入访问日志；服务端仍要求有效 Access Token。改用请求头下载并对日志字段脱敏。[client.ts:882](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/api/client.ts:882) · [client.ts:942](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/api/client.ts:942) |
| **推荐标识可能与当前资格不一致** | 批次默认项和标识直接读取持久化 `isRecommended`，而当前资格另行计算。使用同一份当前资格决定默认项和推荐标识。[Workbench3DPage.tsx:873](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:873) · [Workbench3DPage.tsx:995](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/pages/Workbench3DPage.tsx:995) |
| **生产 Compose 默认跳转和构建上下文有缺口** | Nginx 跳到默认 HTTPS 端口，Compose 默认映射 `8443`；Web 构建从仓库根目录执行 `COPY . .`，可能把本地凭据或交付数据带入构建上下文和缓存。对齐外部地址并限制上下文。[nginx.conf:16](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/deploy/nginx.conf:16) · [docker-compose.yml:68](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/deploy/docker-compose.yml:68) · [Dockerfile.web:7](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/deploy/Dockerfile.web:7) |
| **长任务自动提交可能纳入切片外文件** | 预检只警告切片外未跟踪文件，自动提交随后执行 `git add -A`。应按批准范围暂存，并核对最终暂存清单。[preflight.sh:120](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/scripts/preflight.sh:120) · [long-run.py:527](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/scripts/long-run.py:527) |

## P2 · 可延后优化

- **重复逐柜作废仍会递增版本。** 已作废柜再次进入请求时仍生成新版本，可能消耗历史版本配额。仅在状态实际变化时创建版本，并保护需要保留的选定快照。[plans.ts:3174](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:3174)
- **版本摘要读取完整布局。** 摘要查询读取历史 `containers_json` 等大字段，增加不必要的数据读取。摘要接口只选取响应所需字段。[plans.ts:2466](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:2466)

## 第八轮 P0 核销

| 编号 | 本轮代码核对结果 |
|---|---|
| R8-P0-1 | **修复路径已实现，实际打印待验收。** 施工单已挂载到 `#root` 外并有打印媒体样式；浏览器直接打印的资格绕过另见本轮 P0-1。 |
| R8-P0-2 | **按钮路径已增加二次请求与迟到响应核对，未完全核销。** 浏览器直接打印仍可绕过，见本轮 P0-1。[路由回归:4130](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.test.ts:4130) |
| R8-P0-3 | **指定恢复路径已有实现和实库测试代码。** 缺少范围时尝试恢复，无法恢复时要求重算；本轮未执行实库测试。[plans.ts:472](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:472) · [实库测试:1666](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.solve.integration.test.ts:1666) |
| R8-P0-4 | **指定旧快照路径已有当前算法复核和测试代码。** 跨托传载模型仍有本轮 P0-2。[plans.ts:1063](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.ts:1063) · [测试:4922](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.test.ts:4922) |
| R8-P0-5 | **指定重心凸包检查已接入。** 它不解决支撑反力分配问题，见本轮 P0-2。[engine.ts:1124](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:1124) |
| R8-P0-6 | **指定朝向检查和方形、非方形对照测试代码已存在。** 本轮未重新执行这些测试。[engine.ts:155](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/smartpack/engine.ts:155) · [测试:4289](/Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/server/routes/plans.test.ts:4289) |

## 六项审查维度与验证范围

- **坐标与单位：**未发现本次核对路径新增英制混用；光照中心存在绕过转换边界的问题，见 P1。
- **纯计算与持久化：**`sim` 的显示运行时依赖见 P1。提案明确将旧纯前端 JSON、LocalStorage 历史方案与 `#plan=` 分享链接移出兼容范围；既有 PostgreSQL 方案仍需按上述路径验证。
- **双语：**`npm run typecheck` 通过，但工作台和施工输出仍有硬编码及语言传递缺口。**本轮未运行词典测试**。
- **Three.js 与部署：**帧内写入、坐标边界和 Compose 问题见 P1；本轮未做 WebGL、显存或生产容器实测。
- **物理与测试：**SmartPack 修改有对应测试代码；本轮 P0-2 指出跨托受力模型尚缺的物理保证。本轮未重跑完整测试。
- **安全与范围：**本轮核对的路径中未确认跨租户越权、生产密钥或真实客户数据；这不是完整渗透测试。`release/` 仍被忽略且未见受 Git 跟踪文件。指定差异未新增依赖或 SQL 迁移文件。

本轮直接通过 **`npm run typecheck`** 和 **`git diff --check d3629e0...HEAD`**。未运行会生成构建产物或可能写入数据库的完整测试、构建、Compose 和实库验收；实际浏览器打印也未执行。Git 在只读环境中报告无法创建 `/tmp/xcrun_db-*` 缓存，但上述 Git 命令仍返回了结果。