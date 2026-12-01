# SmartPack KD 智能包装与装柜规划系统 — 设计规划总览

> **基座仓库**：`cargo-load-planner`（LoadPlanner 3D）  
> **适用业务**：广汽传祺 / 埃安汽车出口 KD 业务（DKD / SKD / CKD 模式，单批次 30 / 60 台车及多批次发运）  
> **文档状态**：方案评审与蓝图设计基线（2026-11-28）

---

## 1. 项目背景与定位

KD（Knock Down）出口业务涵盖 **DKD、SKD、CKD** 三种模式，当前捆包中心（埃安/传祺）在装柜环节依赖人工采集托盘尺寸后导入外部工具（装箱大师）测算，存在以下核心痛点：

1. **缺少海运与汽车 KD 专属物理约束**：未考虑货物承重分级（A/B/C/D）、不可压覆与悬挑支承率校验、同件相邻聚簇防晃动、危险品靠门隔离、CTU Code 轴向分段配重与重心偏移。
2. **人工调柜成本高、实绩无法闭环**：输出方案后需手工调整并导出作业指导；现场装柜扫描实绩无法与规划方案按同一口径重算复盘，无法持续调优装载策略。
3. **未来演进割裂**：后续需纳入 **P2 车架/车身内外槽位排布** 与 **智能零件包装方案（SOP/审批/包材成本）**，需统一底座与核心算法引擎。

**SmartPack** 定位为企业级全栈智能计算与方案输出系统：只负责 **智能包装设计 / 智能装柜计算 / 3D 预演精调 / 作业指导输出 / 实绩满载率重算**，与上游 **KDMS**（订单、打托实绩、现场扫描回传）、**研发系统（KD-BOM）**、**采购系统（包材单价）** 及 **集团用户中心（SSO）** 通过 **ESB + 中间表 + XXL-JOB** 解耦集成。

---

## 2. 已拍板的核心架构与业务决策（10 项基线）

| 编号 | 决策主题 | 已确认基线结论 |
| :--- | :--- | :--- |
| **D1** | **交付定位** | 基于 `cargo-load-planner` 做**全栈规划**（复用演进 3D 视口、拖拽校验与 TS 算法核，补齐 Java 后端、MySQL 数据库、权限中心与 KDMS/ESB 集成）。 |
| **D2** | **规划范围** | **全量顶层蓝图 + 聚焦 P1 落地详设**。整体架构与数据模型预留 P2（车架槽位）与智能零件包装方案扩展口；P1（底座、集成、基础数据、KD 订单与方案流转、10 步算法/3 方案、3D 方案修改、作业指导、实绩重算）达到模块/表/接口/任务可开发粒度。 |
| **D3** | **技术栈与算法架构** | **Java (`Spring Boot` + `MyBatis-Plus` + `XXL-JOB`) 业务后端 + `Node.js/TS` 独立计算服务 (`services/engine`) + `MySQL 8.0`**。前后端与算法服务通过 Monorepo 共享 `@smartpack/core` TS 核心包，确保前端 3D 拖拽校验、后台批量算柜、XXL-JOB 实绩重算 **100% 同源无偏差**。整单 3 方案走异步任务（轮询/SSE 进度），单柜重算走同步快算（目标 `< 3s`）。 |
| **D4** | **前端工程改造** | 重构为统一 React 19 + TS + Tailwind + R3F 企业中后台 Monorepo（`packages/core` + `apps/web` + `services/engine` + `services/api`）。**彻底剔除非 KD 功能**（油罐车/自卸车散货、冷链多温区、油耗与碳排、多站点配送路线、非集装箱预设），3D 工作台重构为「方案预演」与「3D 方案修改」双场景。 |
| **D5** | **P1 计算单元与属性归属** | 以 **装柜单元 `LoadingUnit`（托盘/箱）** 为 P1 唯一装箱实体，并维护 **托 ↔ 零件明细（1:N）** 映射。外廓尺寸与毛重来自打托采集；承重等级（A/B/C/D）与危险品支持“由托内零件最严属性自动推导 + 打托/订单级手工覆写”，天然兼容 P2 车架与后续包装方案。 |
| **D6** | **批次与齐套校验** | 数据模型保留 `order_batch_no` / `prod_batch_no` / `ship_batch_no`（默认按订单批次，支持策略切换）。双模式齐套校验（`已打托 + 随车架 = 订单零件明细`）：开启【齐套校验=Y】强阻断并弹异常清单；关闭【齐套校验=N】（或明细页勾选部分释放托盘重算）允许对已打托单元算柜并给提示。 |
| **D7** | **3 候选方案生成与评价** | **三策略并行求解**：A「装载率极致优先」 / B「最少柜当量与尾柜降型优先」 / C「均衡易作业优先」（同件相邻 + 重心裕度）。若同解则自动切柜型组合补齐 3 套差异方案；统一经第 10 步评分（主排序加权平均装载率 → 次排序最低柜装载率 → 否决条款：柜当量多 ≥2 且优势 `< 3pp` 不推荐）标出 1 条推荐方案与规则命中日志。 |
| **D8** | **物理、危规与海运约束** | 几何三判据（支承率 ≥80%、对中度 ≤20%、大不压小/悬挑）+ 4 级承重 A/B/C/D + 跨托承托。重点落地**海运场景约束**：CTU Code 半柜 ≤60% 与轴向分段配重（≤45% 通过 / 45–50% 容忍 / >50% 不通过）、纵/横重心偏移（≤5%/7%、≤3%/5%）、地板集中载荷、VGM 含加固总重校核、角件与门框包络扣除、IMDG 危规兼容矩阵（默认不同类禁混装、靠门不压覆不紧贴普货）、残余空隙防晃动加固预警、目的国/船司限重规则表、标准 ISO 骨架车公路轴重（默认预警，可切硬约束）。 |
| **D9** | **P1 3D 编辑与作业输出** | P1 完整保留并适配现有 `DragController` / `DropController` / `validateMove` 能力，实现 3D 拖入/拖出/移位/旋转、实时红框约束提示、底部 3 Tab 联动与单柜/订单重算；作业指导输出 **Excel 装箱步骤表（含备货清单、目标坐标、朝向、进门顺序） + 前端 3D 装载顺序回放 + 浏览器在线打印/PDF 视图**。 |
| **D10** | **认证权限与集成机制** | **SSO 统一认证 + 本地 RBAC 细粒度授权**（对接集团用户中心鉴权，本地维护角色/菜单/车型与模式与目的国数据隔离）；KDMS 采用「**ESB 异步接入 → 报文日志表 → 业务中间表 → XXL-JOB 定时解析**」，方案中选与实绩重算结果经 ESB 回推，并内置标准 REST Mock 入口供联调前独立测试。 |

---

## 3. 文档导航索引

| 文档 | 核心内容 | 建议阅读角色 |
| :--- | :--- | :--- |
| [01-architecture-blueprint.md](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/docs/smartpack/01-architecture-blueprint.md) | 总体技术架构、端到端业务流、Monorepo 规划、SSO+RBAC 数据隔离、P2 车架槽位与智能零件包装预留架构 | 架构师、技术负责人、全体研发、业务评审 |
| [02-p1-detailed-design.md](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/docs/smartpack/02-p1-detailed-design.md) | P1 菜单与页面交互规格、订单/方案/柜/任务四大状态机、完整 MySQL 8.0 DDL、Web/Engine/ESB API 契约 | 后端开发、前端开发、接口开发、DBA、测试 |
| [03-engine-and-codebase-migration.md](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/docs/smartpack/03-engine-and-codebase-migration.md) | 10 步排布算法、3 策略生成器、18 条重排回退状态机、三态判定与海运约束公式、现有 `src/` 文件级改造映射 | 算法/核心引擎开发、3D 前端开发 |
| [04-roadmap-and-team-plan.md](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/docs/smartpack/04-roadmap-and-team-plan.md) | 项目里程碑（2026-11 至 2027-06）、3 人 47 工作日 Sprint 并行分工、风险预案、业务评审待签字确认清单 | 项目经理、业务方、研发三人组（龚楚豪/胡日璇/姚海峰） |

---

## 4. Draw.io 架构与业务流程图源文件

- **总体技术架构图**：[01-system-architecture.drawio](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/docs/smartpack/diagrams/01-system-architecture.drawio) · [高清预览图](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/docs/smartpack/diagrams/01-system-architecture.png)
- **端到端业务流程图（五泳道）**：[02-business-flowchart.drawio](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/docs/smartpack/diagrams/02-business-flowchart.drawio) · [高清预览图](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/docs/smartpack/diagrams/02-business-flowchart.png)
