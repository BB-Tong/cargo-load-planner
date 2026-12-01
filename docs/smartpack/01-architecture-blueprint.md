# 01 · SmartPack 全量顶层蓝图与技术架构设计

## 1. 系统定位与总体架构

SmartPack 采用 **“Java 企业业务底座 + Node.js/TS 共享计算内核 + React/R3F 3D 工作台”** 的前后端分离兼计算同源架构：

- **`apps/web`（前端中后台与 3D 工作台）**：由现有 `cargo-load-planner` 的 UI 与 Three.js/R3F 场景重构而来，引入 `@smartpack/core` 实现**浏览器端 3D 拖拽实时硬约束校验、轴重/重心实时预览与装载顺序 3D 回放**。
- **`services/api`（Java 企业业务后端）**：基于 `Spring Boot 3 + MyBatis-Plus + XXL-JOB + MySQL 8.0`，承接系统管理（RBAC/字典）、ESB 报文收发与中间表调度、KD 订单与打托管理、异步算柜任务编排、方案状态流转、Excel 步骤导出与实绩重算调度。
- **`services/engine`（Node.js/TS 无状态计算微服务）**：基于 `Fastify + Worker Threads Pool`，直接引用 `@smartpack/core`，承接 10 步排布算法、3 策略并行候选方案生成、18 条重排回退、单柜快算及实绩满载率重算，保证与前端交互校验 **100% 同源数学口径**。
- **`packages/core`（`@smartpack/core` 共享纯 TS 核心包）**：抽离并演进现有 `src/domain`、`src/physics`、`src/rules`、`src/packing`、`src/sim`，零 DOM / React 依赖，可同时运行在浏览器 Web Worker 与服务端 Node Worker。

```mermaid
flowchart TB
    subgraph External["外部企业系统与用户终端"]
        User["计划员 / 包装工程师 / 主管 / 现场作业(PC/PDA)"]
        SSO["集团用户中心 (SSO / OAuth2 / OIDC)"]
        ESB["企业服务总线 (ESB)"]
        KDMS["KDMS (订单 / 打托 / 现场扫码实绩)"]
        RND["研发系统 (KD-BOM / 零件主数据)"]
        PUR["采购系统 (包材单价)"]
    end

    subgraph Frontend["前端应用层 (apps/web)"]
        AdminUI["企业中后台菜单 (订单 / 方案 / 基础数据 / 集成监控)"]
        View3D["3D 工作台 (R3F 预演 / 拖拽编辑 / 顺序回放 / 打印)"]
        WebWorker["浏览器 Web Worker (@smartpack/core 实时校验)"]
    end

    subgraph Backend["业务服务层 (services/api - Spring Boot)"]
        Gateway["认证鉴权与数据隔离拦截器 (SSO + RBAC)"]
        BizSvc["KD 订单 / 方案流转 / 导出 / 基础数据服务"]
        TaskCoord["算柜任务调度器 (同步快算 / 异步队列)"]
        IntSvc["接口集成服务 (接收日志 -> 中间表 -> 推ESB)"]
        XxlJob["XXL-JOB 执行器 (定时解析中间表 / 实绩重算)"]
    end

    subgraph Engine["核心算力层 (services/engine - Node.js/TS)"]
        EngineApi["Engine HTTP API (Fastify)"]
        WorkerPool["Worker Threads 并发池 (3策略并行)"]
        CorePkg["@smartpack/core (10步引擎 + 海运/物理/危规核)"]
    end

    subgraph Storage["数据持久化层"]
        MySQL[("MySQL 8.0 (业务表 / 中间表 / JSON快照)")]
        Redis[("Redis (任务进度 / 会话 / 字典缓存)")]
    end

    User --> AdminUI
    User --> View3D
    View3D <--> WebWorker
    AdminUI --> Gateway
    View3D --> Gateway
    Gateway <--> SSO
    Gateway --> BizSvc
    Gateway --> TaskCoord
    BizSvc --> MySQL
    TaskCoord --> Redis
    TaskCoord --> MySQL
    TaskCoord <--> EngineApi
    EngineApi --> WorkerPool
    WorkerPool --> CorePkg
    WebWorker -. "共享同一份 TS 核心包" .-> CorePkg
    IntSvc --> MySQL
    XxlJob --> IntSvc
    XxlJob --> TaskCoord
    KDMS <--> ESB
    RND --> ESB
    PUR --> ESB
    ESB <--> IntSvc
```

---

## 2. 端到端业务流（贯通 P1 / P2 / 包装全链）

```mermaid
flowchart LR
    S1["1. 订单与主数据接入\n(KDMS订单 / 托盘采集 / KD-BOM)"] --> S2["2. 包装方案设计 [预留]\n(3候选 / 审批 / SOP / 成本)"]
    S2 -. "回写托/箱包装标准" .-> S1
    S1 --> S3["3. 创建装柜方案\n(选订单或明细 / 策略 / 齐套校验)"]
    S3 --> S4["4. 10步引擎计算\n(3策略并行 -> 18条重排 -> 评分推荐)"]
    S4 --> S5["5. 方案比选与3D精调\n(并排指标 / 3D拖拽 / 单柜重算 / 换柜)"]
    S5 --> S6["6. 选定确认与作业输出\n(生成虚拟柜 / 步骤Excel / 在线打印 / 推ESB)"]
    S6 --> S7["7. 现场扫码装柜与复盘\n(KDMS回传实绩 -> XXL-JOB重算实绩满载率)"]
```

### 阶段边界说明

- **SmartPack 职责边界**：不接管现场 PDA 打托录入与扫码装箱执行动作（由 KDMS 负责），只承接 **输入数据校验、包装/装柜方案智能计算、3D 可视化交互修改、作业指导书输出、实绩装载率口径对齐重算**。
- **P1 与 P2/包装的衔接点**：
  - P1 计算最小单元为 `LoadingUnit`（打托/装箱实体），长宽高毛重来自 KDMS 实测打托或订单明细；
  - 当 **智能零件包装模块** 上线后，可直接将已发布包装方案的 `外箱/托盘尺寸、毛重、允许堆码层数` 回写至 `LoadingUnit`；
  - 当 **P2 车架/车身槽位排布** 上线后，车架作为特殊的 `LoadingUnit(unitType='RACK')`，在 10 步引擎的 **步骤 2（车架内槽填充）** 与 **步骤 7（车架外槽顶部/侧面填充）** 中激活，共用同一套方案表与 3D 渲染管线。

---

## 3. Monorepo 工程目录规划

基于当前 `cargo-load-planner` 仓库演进为 `pnpm` / `npm workspaces` Monorepo（P1 阶段优先拆出 `packages/core` 与 `apps/web`，并与 `services/engine`、`services/api` 协同）：

```text
cargo-load-planner/
├── docs/
│   └── smartpack/                  # 本次规划文档集
├── packages/
│   └── core/                       # @smartpack/core (纯 TS，零 React/DOM 依赖)
│       ├── src/
│       │   ├── domain/             # 领域模型: 柜型、LoadingUnit、海运规则、P2 槽位接口、包装预留接口
│       │   ├── physics/            # 物理计算: 轴重静力学、重心偏移、分段配重、VGM、地板集中载荷
│       │   ├── rules/              # 约束引擎: 支承率/对中度/大不压小、承重A-D、IMDG危规、海运/目的国规则
│       │   ├── packing/            # 10步流水线、3策略并行、18条重排回退、规则命中日志、第10步评分否决
│       │   ├── sim/                # 物理装箱顺序生成（由内到外/由下到上/重不压轻/车架整体入柜）
│       │   └── index.ts
│       └── package.json
├── apps/
│   └── web/                        # React 19 + Vite + Tailwind + R3F 前端中后台
│       ├── src/
│       │   ├── api/                # Axios/OpenAPI 请求封装、SSO Token 刷新、任务进度轮询/SSE
│       │   ├── router/             # 菜单动态路由与按钮级权限守卫
│       │   ├── pages/
│       │   │   ├── system/         # 用户、角色、菜单、数据字典
│       │   │   ├── integration/    # 接收报文日志、中间表管理、推ESB记录、任务监控
│       │   │   ├── master/         # 柜型主数据、零件装柜基础数据、装载规则、重排参数、海运目的国规则
│       │   │   ├── loading/        # KD订单列表/明细、创建方案、方案列表(3方案比选)、方案详情、3D修改页
│       │   │   ├── rack/           # [P2 预留] 车架槽位配置与四视图编辑器
│       │   │   └── packaging/      # [预留] 包材/托盘/零件包装主数据、方案设计与评审、SOP预览
│       │   ├── scene/              # 精简与重构后的 R3F 3D 视口（集装箱、拖拽、剖面分层、步骤回放、打印平面图）
│       │   └── store/              # Zustand 状态（中后台会话 + 3D 编辑器局部暂存态）
│       └── package.json
├── services/
│   ├── engine/                     # Node.js 24 + Fastify + Worker Threads 计算服务
│   │   ├── src/
│   │   │   ├── routes/             # /engine/v1/solve-batch, solve-single, recalc-actual, validate-move
│   │   │   ├── workers/            # 计算线程池（隔离CPU密集退火与并发3策略）
│   │   │   └── server.ts
│   │   └── package.json
│   └── api/                        # Java 17/21 + Spring Boot 3 + MyBatis-Plus + XXL-JOB
│       ├── smartpack-common/       # 统一响应、SSO JWT、RBAC 注解、多维数据隔离拦截器
│       ├── smartpack-system/       # 系统配置与字典
│       ├── smartpack-integration/  # ESB 收发、报文日志、中间表、XXL-JOB Handler
│       ├── smartpack-master/       # 基础数据 CRUD 与版本快照
│       └── smartpack-loading/      # KD订单、算柜任务编排、方案状态机、Excel导出、实绩重算
└── package.json                    # workspaces 配置
```

---

## 4. 安全架构：SSO 认证 + 本地 RBAC + 多维数据隔离

### 4.1 登录与授权流程

1. 用户访问 `apps/web` 时检测本地会话，未登录跳转集团用户中心（SSO OAuth2/OIDC），回传 `auth_code` 至 `services/api`。
2. `services/api` 向用户中心换取用户信息与工号，在本地 `sys_user` 表自动同步/映射用户档案，加载本系统 `sys_role`、`sys_menu` 与 **数据权限范围**，签发本地业务 JWT（含 `userId`、`roleCodes`、`dataScope`）。
3. 前端动态挂载有权限的菜单路由与操作按钮（可见 / 可编辑 / 可删除 / 可审批）。

### 4.2 五类角色权限矩阵

| 角色 | 系统配置/接口监控 | 基础数据（柜型/规则/主数据） | KD 订单与方案计算/调整/废止 | 包装方案设计与审批 [预留] | 作业指导查阅/下载 |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **系统管理员** | 全权 | 查询/维护 | 查询 | 查询 | 只读 |
| **业务管理员** | 字典/接口重推 | 全权维护与导入导出 | 全权 | 查询/配置 | 下载/打印 |
| **装货计划员** | 无 | 只读引用 | **全权**（建单/算柜/选型/3D调柜/废止） | 只读引用 | 下载/打印 |
| **包装工程师** | 无 | 包装/包材/托盘全权 | 只读（可查看装柜效果联动调包装） | **设计/提交评审/SOP** | 下载/打印 |
| **审批主管** | 无 | 只读 | 只读/查看报表 | **审批/会签/发布** | 只读 |
| **现场作业人员** | 无 | 无 | 无（不可修改/废止方案） | 无 | **只读扫码调阅/打印** |

### 4.3 数据隔离设计（MyBatis-Plus 拦截器）

针对多车型品牌（传祺/埃安）、多 KD 模式（DKD/SKD/CKD）、多目的国的数据隔离诉求：
- 所有核心业务表统一冗余 **`brand_code`（品牌/基地，如 `GAC_TRUMPCHI` / `GAC_AION`）、`kd_mode`（`DKD`/`SKD`/`CKD`）、`dest_country`（目的国 ISO 二字码）**；
- `sys_role` 配置 `data_scope_json`（如 `{"brands":["GAC_AION"],"kdModes":["SKD","CKD"],"countries":["*"]}`）；
- 后端自定义 MyBatis-Plus `DataPermissionHandler` 拦截查询与更新 SQL，自动拼接租户/数据范围过滤条件（系统管理员豁免），彻底防止跨品牌或未授权目的国订单越权访问与误操作。

---

## 5. P2 车架/车身槽位排布预留架构（四层解耦设计）

P1 仅按常规打托/箱体建模，但架构上必须确保 **P2 无需重构引擎与数据库**。在 `@smartpack/core` 中预留“**局部坐标几何 → 姿态矩阵 → 柜级槽位实例化 → 柜型裁剪**”四层解耦接口：

1. **L1 局部坐标几何（`RackTemplate`）**：定义工装铁架外廓 `outerDims`、内净 `innerDims`、离地高 `groundClearance`、自重、额定承重、车身占位 `bodyBox`（相对底面左前角）及顶梁承载点（`kg/点 × N`），以及槽位集合 `RackSlot[]`（区分 `INNER_SLOT` 车架内槽 / `OUTER_SLOT` 顶部及前后左右外槽、允许层数、承载上限、优先级）。
2. **L2 姿态矩阵（`RackOrientationMatrix`）**：允许正向 / 反向 / 倾斜放置，引擎仅对 `RackTemplate` 与其附属 `RackSlot[]` 施加同一刚体变换矩阵 $T_{rack}$，槽位定义复用不翻倍。
3. **L3 柜级槽位实例化（`ContainerRackSlots`）**：按柜头余位、门端余位、车架间距、门区保留与可装车架数自动校验公式实例化：
   $$\text{可用长度} = L_{\text{内}} - \text{柜头余位} - \text{门端余位} - \text{车架间距} \times (N_{\text{架}} - 1) \ge N_{\text{架}} \times L_{\text{架}}$$
4. **L4 柜型裁剪（`SlotClipper`）**：根据具体柜型（如 40GP vs 40HQ 高度差异、或目的国是否允许车身平架上方叠放货物 `md_ocean_dest_rule.allow_above_rack`）实时裁剪外槽的可用净包络体积与承载，并接入 10 步引擎的 **步骤 2（内槽预装）** 与 **步骤 7（外槽填充）**。

```text
@smartpack/core P2 接口钩子示意：
- LoadingUnit.unitKind = 'PALLET' | 'CRATE' | 'RACK'
- LoadingUnit.rackSpec?: RackTemplateRef   // P1 为空；P2 激活步骤 2 与步骤 7
- 3D 渲染扩展：RackMesh 独立图层支持轴测/侧视/前视/框架四视图点击编辑槽位
```

---

## 6. 智能零件包装方案预留架构

智能包装模块在整体架构中处于装柜上游，与装柜模块共享基础主数据与 3D 引擎能力：

1. **共享主数据层**：
   - `包材主数据 (md_packaging_material)`：维护纸箱、托盘、工装架、周转箱、护角、缠绕膜、VCI 防锈袋、干燥剂、捆扎带台账与单价（预留循环包材折旧分摊字段 `reusable`, `cycle_life`, `amortize_cost`）。
   - `托盘主数据 (md_pallet_spec)`：几何尺寸、自重、额定承重、最大堆码高度、进叉方向、是否可叠放。
   - `零件包装主数据 (md_part_pack_attr)`：零件尺寸/净重（唯一源自 KD-BOM）、脆值等级、易变形/易锈蚀/易划伤、防锈防潮要求、台套用量、目的国特殊要求。
2. **包装计算与装柜衔接**：
   - 包装算法基于 `@smartpack/core` 同一套几何装箱核运行两级打包（零件 → 箱内排列 行×列×层 → 托盘排布 每层箱数×层数），输出 3 套候选方案（成本最优 / 不良率最低 / 装载率最高），其中预估适配柜数仅作成本估算参考（标注“非作业依据”）；
   - 方案经工作流（工程师 → 主管 → 包装/物流会签）**发布锁定版本**后，生成带版本强绑定的 **SOP 作业指导书**（支持 PC / 平板 / 工业 PDA 扫码零件码/箱码/托码调阅）；
   - 当 KDMS 依据已发布包装方案打托后，SmartPack 装柜侧自动继承其外箱尺寸、承重与堆码层数约束，减少手工录入误差。
