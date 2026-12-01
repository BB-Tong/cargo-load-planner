# 02 · P1 详细设计：功能规格、数据库 DDL 与 API 契约

---

## 1. P1 功能菜单与页面交互规格

P1 覆盖 **系统配置、接口集成、基础数据、智能装柜业务流、3D 方案修改、作业指导导出与实绩重算** 全部能力：

### 1.1 系统配置与接口集成菜单

| 一级模块 | 二级菜单 | 核心功能点 |
| :--- | :--- | :--- |
| **系统配置** | 用户管理 / 角色管理 / 菜单管理 / 数据字典 | 对接集团 SSO 同步用户；本地分配角色/按钮权限与 `brand_code / kd_mode / dest_country` 数据范围；维护 KD 模式、承重等级(A/B/C/D)、危规类别、柜型等字典。 |
| **接口集成** | 接收报文日志 (`int_inbound_log`) | 查询 ESB/REST Mock 推送的原始 JSON 报文、来源系统、处理状态、异常栈，支持单条重试解析。 |
| **接口集成** | 业务数据中间表 (`int_kd_order_stg`) | 展示解析后的订单头/明细/托盘中间表状态，排查主数据缺失或字段异常。 |
| **接口集成** | 推 ESB 记录 (`int_esb_outbound_log`) | 记录方案中选结果、虚拟柜分配及实绩重算结果回推日志，支持失败重推。 |
| **接口集成** | XXL-JOB 定时任务监控 | 集成/外链 XXL-JOB 执行器管理：中间表定时入库任务、实绩满载率定时重算任务、超时任务清理。 |

### 1.2 基础数据菜单

1. **柜型主数据管理**：维护 `20GP / 40GP / 40HQ / 45HQ` 等柜型内净尺寸（`L×W×H`）、门框尺寸（`doorW×doorH`）、容积、额定载重、柜自重（Tare）、角件与顶部鹅颈槽不可用包络尺寸、目标装载率下限 $L$ 与上限、单位长度载荷上限（如 `4.5 t/m`）、配重分段数（默认 `3`）、两端最大占比（默认 `0.45`）、默认标准 ISO 骨架车底盘参数（供公路轴重预警使用）。
2. **零件装柜基础数据**：以 KD-BOM 下发尺寸/净重为唯一只读来源，维护装柜专属扩展属性：允许摆放方式（立放/侧放/躺放、水平旋转）、承重等级（`A只能放底 / B可放底 / C可叠放 / D必须顶层`）、是否禁压、最大承压 kg（可选增强）、默认装箱优先级（数值）、特殊间隙要求。支持 Excel 导入/导出。
3. **装载规则**：
   - 空间充分利用时优先平铺 (`Y/N`)、是否允许阶梯摆放 (`Y/N`)、货物默认摆放空隙（mm）、重心偏移容差（横/纵/高百分比）；
   - 上下货物悬空比例阈值与「大不压小」开关 (`Y/N`)、堆叠兼容模式（自由组合 / 仅相同长宽互叠）；
   - 海运规则开关：残余空隙加固报警阈值（如 `150 mm`）、公路轴重校验级别（预警 `WARN` / 硬阻断 `HARD`）、IMDG 危险品大类兼容矩阵编辑。
4. **重排参数配置**：配置 18 条重排触发阈值——支承率下限（默认 `0.80`）、对中度上限（默认 `0.20`）、单柜装载率下限 $L$、两端配重占比通过/容忍上限（`0.45 / 0.50`）、重心纵向偏移（`0.05 / 0.07`）、重心横向偏移（`0.03 / 0.05`）、触发面阈值（`1/3`）、单柜/全局最大重排轮次上限。
5. **海运目的国与船司规则（P1 新增轻量表）**：维护 `dest_country + shipping_line` 维度的最大 VGM 限重覆盖（如部分内陆/目的港限重 26t/28t）、是否允许拼柜、危险品附加要求、木包装熏蒸提示（同时预留 P2 字段 `allow_above_rack` 是否允许车架上方放货）。

### 1.3 业务数据与核心页面交互

1. **KD 订单列表 & 零件明细列表（双菜单）**：
   - **订单列表**：展示订单号、订单批次/生产批次/发运批次、品牌、KD 模式、目的国、台套数（30/60台）、打托进度（已打托数/总明细数）、订单级装柜方案状态；支持批量勾选多单点击【创建装柜方案】或【取消装柜方案】。
   - **零件明细列表**：展示明细级托盘号、零件号/名、托外廓与毛重、承重等级（支持由零件最严推导并允许人工覆写）、危险品标志与类别、计划装柜状态（`N未计划 / Y已计划`）；支持勾选未生成方案的明细（或部分废止释放的单元）单独点击【创建装柜方案】。
2. **创建装柜方案弹窗**：
   - 必填/可配置策略参数：
     - 柜型策略：`单柜型 / 混合柜型 / 不限 / 指定柜型集合`
     - 目标最高装载率、尾柜允许降柜型 (`Y/N`，如 40HQ/40GP 降 20GP)
     - 同批次相同零件优先放一起：`N / Y1优先竖放相邻 / Y2优先平铺相邻`
     - 是否允许拼柜 (`Y/N`，多订单时必填；单订单默认独立，尾柜可按策略决定是否与他单尾数拼柜)
     - 危险品混装策略：`允许 / 条件允许(优先单柜+尾数靠门不紧贴) / 禁止`
     - 是否齐套校验 (`Y/N`) 与 齐套批次口径（订单批次 / 生产批次 / 发运批次）
     - 跨托承托开关 (`Y/N`)、是否允许异形叠装 (`Y/N`)
   - 点击确认后提交异步任务，前端展示实时计算进度条（步骤 1~10 进度）。
3. **装柜方案列表（3 方案并排对比 + 3D 预演）**：
   - 每次计算写入 3 条状态为 `CANDIDATE(候选)` 的方案，其中 1 条带 `系统推荐` 徽标；
   - 支持 **3 方案并排对比视图**（核心指标：加权平均装载率、最低柜装载率、柜型与数量、当量数、总货重/VGM、规则命中记录摘要、三态警告数）；
   - 点击任意方案同步在右侧渲染 **3D 装柜预演效果**（只读查阅，悬停/点击托盘展示货物名、托号、尺寸、重量），旁置【修改方案】按钮跳转「3D 装柜效果图」页面；
   - 点击【选定方案】后：选中方案更新为 `SELECTED(已中选)`，其余两条自动变为 `UNSELECTED(未选中)`，正式生成虚拟柜号并将结果推入 ESB 队列。
4. **装柜方案详情**：
   - 按「1 柜 1 行」展示：KD 订单号、方案编号、虚拟柜号、柜型、载重上限/实际货重/VGM、满载率、已使用体积、是否含危险品、三态校验状态、柜级状态（待作业/已作业/废止）；
   - 行内操作：【3D 装柜图】（进入修改页）、【明细】（弹窗看托与零件清单）、【装箱作业步骤下载】（Excel）、【在线预览/打印】（复用平面+侧视施工图与步骤表）、【取消方案】（仅待作业状态可勾选多柜取消）。
5. **3D 装柜效果图（方案修改页）**：
   - **左侧栏**：所属 KD 订单所需的柜清单（1 柜 1 行，含柜型、托数、重量、零件数、满载率），顶部按钮【订单装柜方案重算】（走异步任务）。
   - **右上区域**：单柜 3D 交互画布（支持视角切换：柜门视角/侧视/俯视/框架、分层剖面、装载顺序回放；托盘上标注零件名；支持 **3D 拖入/拖出/移位/R键旋转与实时红框规则提示**）；左上角浮动卡展示当前选中托的货物名、尺寸、重量与 `(X,Y,Z)` 坐标；右上角工具条提供【修改柜型】、【单柜方案重算】（同步快算 `< 3s`）、【保存方案】。
   - **右下区域（3 Tab 联动表）**：`柜内货物明细`（可勾选移除） ↔ `移除明细` ↔ `订单未装柜明细`（当前订单批次未关联方案的托盘，可直接点添加或拖入 3D 柜中）。
6. **Excel 装箱作业步骤表字段定义**：
   - Sheet 1（备货清单）：虚拟柜号、柜型、托盘号、零件号、零件名称、数量、尺寸(`L×W×H mm`)、毛重(`kg`)、是否危险品、承重等级。
   - Sheet 2（装箱作业步骤）：步骤序号(`1..N`)、进门顺序、托盘号、零件摘要、目标位置描述（如`前左·第1层`）、精确坐标(`X, Y, Z mm`)、摆放姿态（立/侧/躺 + 是否水平旋转 90°）、重心与单柜实时配重提示、加固/防晃动建议（如气囊/垫木提示）。

---

## 2. 核心业务状态机

```mermaid
stateDiagram-v2
    state "异步计算任务 (CalcTask)" as Task {
        [*] --> PENDING: "提交计算请求"
        PENDING --> RUNNING: "Engine Worker 领单"
        RUNNING --> SUCCEEDED: "产出3套方案(或1套单柜结果)"
        RUNNING --> FAILED: "数据预校验阻断 / 系统异常"
        RUNNING --> CANCELLED: "用户取消任务"
    }

    state "装柜方案 (LoadingPlan)" as Plan {
        [*] --> CANDIDATE: "步骤10写入3条候选"
        CANDIDATE --> SELECTED: "用户选定方案(生成虚拟柜号)"
        CANDIDATE --> UNSELECTED: "同批其他方案被选中"
        SELECTED --> PARTIAL_VOID: "部分柜被柜级取消"
        SELECTED --> VOIDED: "整单取消装柜方案"
        PARTIAL_VOID --> VOIDED: "全部柜取消"
    }

    state "方案柜级状态 (PlanContainer)" as Ctn {
        [*] --> WAIT_OP: "方案选定待作业"
        WAIT_OP --> OPERATED: "KDMS扫码开始/完成作业"
        WAIT_OP --> CTN_VOIDED: "柜级取消(释放托盘回未计划池)"
        Note right of OPERATED: "已作业状态禁止废止"
    }
```

### 状态联动规则
- **订单级装柜状态**（`biz_kd_order.plan_status`）：`UNPLANNED(待计划)` → `CANDIDATE(候选)` → `SELECTED(已中选)` → `PARTIAL_VOID(部分废止)` / `VOIDED(废止)`。
- **取消/废止数据联动**：
  - 订单级【取消装柜方案】：校验关联所有柜均非 `OPERATED(已作业)` → 方案置为 `VOIDED`、所有柜置为 `CTN_VOIDED`、所有关联托盘与订单明细 `plan_status` 释放回 `UNPLANNED`（允许重跑创建方案）。
  - 柜级【取消方案】：仅允许 `WAIT_OP(待作业)` 状态的柜操作 → 被取消柜置为 `CTN_VOIDED`、释放该柜下关联的托盘/明细回未计划状态、所属方案与订单状态更新为 `PARTIAL_VOID`（若全部柜均废止则更新为 `VOIDED`）。

---

## 3. MySQL 8.0 核心数据库表结构（DDL）

> 统一规范：所有表均含 `id` (`BIGINT` 雪花/自增)、`create_by`、`create_time`、`update_by`、`update_time`、`del_flag` (`TINYINT DEFAULT 0`)；核心主数据与业务表带 `brand_code`、`kd_mode`、`dest_country` 以支持 MyBatis-Plus 多维数据隔离。

### 3.1 系统管理与接口集成表

```sql
CREATE TABLE sys_user (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  sso_user_id     VARCHAR(64) NOT NULL COMMENT '集团用户中心唯一ID',
  username        VARCHAR(64) NOT NULL COMMENT '登录账号/工号',
  real_name       VARCHAR(64) NOT NULL COMMENT '姓名',
  dept_name       VARCHAR(128) NULL COMMENT '部门',
  status          TINYINT NOT NULL DEFAULT 1 COMMENT '1启用 0停用',
  create_time     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  update_time     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  del_flag        TINYINT NOT NULL DEFAULT 0,
  UNIQUE KEY uk_sso_user (sso_user_id),
  UNIQUE KEY uk_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户表(SSO同步)';

CREATE TABLE sys_role (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  role_code       VARCHAR(64) NOT NULL COMMENT '角色编码: ADMIN/BIZ_ADMIN/PACK_ENG/LOAD_PLANNER/APPROVER/OPERATOR',
  role_name       VARCHAR(64) NOT NULL COMMENT '角色名称',
  data_scope_json JSON NOT NULL COMMENT '数据隔离范围 {"brands":[],"kdModes":[],"countries":[]}',
  status          TINYINT NOT NULL DEFAULT 1,
  create_time     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  update_time     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  del_flag        TINYINT NOT NULL DEFAULT 0,
  UNIQUE KEY uk_role_code (role_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='角色与数据隔离配置表';

CREATE TABLE sys_menu (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  parent_id       BIGINT NOT NULL DEFAULT 0,
  menu_name       VARCHAR(64) NOT NULL,
  menu_type       CHAR(1) NOT NULL COMMENT 'M目录 C菜单 F按钮',
  route_path      VARCHAR(128) NULL,
  perms           VARCHAR(128) NULL COMMENT '权限标识如 loading:plan:create',
  sort_no         INT NOT NULL DEFAULT 0,
  del_flag        TINYINT NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='菜单与按钮权限表';

CREATE TABLE sys_user_role (
  user_id         BIGINT NOT NULL,
  role_id         BIGINT NOT NULL,
  PRIMARY KEY (user_id, role_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE sys_role_menu (
  role_id         BIGINT NOT NULL,
  menu_id         BIGINT NOT NULL,
  PRIMARY KEY (role_id, menu_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE sys_dict_data (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  dict_type       VARCHAR(64) NOT NULL COMMENT '字典类型如 kd_mode/load_bearing_level/hazmat_class',
  dict_label      VARCHAR(64) NOT NULL,
  dict_value      VARCHAR(64) NOT NULL,
  ext_json        JSON NULL,
  sort_no         INT NOT NULL DEFAULT 0,
  status          TINYINT NOT NULL DEFAULT 1,
  KEY idx_dict_type (dict_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='数据字典明细表';

CREATE TABLE int_inbound_log (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  trace_id        VARCHAR(64) NOT NULL COMMENT 'ESB流水号/幂等键',
  source_sys      VARCHAR(32) NOT NULL COMMENT 'KDMS/RND_KDBOM/PURCHASE/MOCK',
  biz_type        VARCHAR(32) NOT NULL COMMENT 'KD_ORDER/PALLET_INFO/ACTUAL_SCAN/PART_MASTER',
  payload_json    LONGTEXT NOT NULL COMMENT '原始报文体',
  process_status  VARCHAR(16) NOT NULL DEFAULT 'RECEIVED' COMMENT 'RECEIVED/PARSED/FAILED',
  error_msg       VARCHAR(1024) NULL,
  retry_count     INT NOT NULL DEFAULT 0,
  received_time   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_trace_id (trace_id),
  KEY idx_status_time (process_status, received_time)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='接口接收报文日志表(入)';

CREATE TABLE int_kd_order_stg (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  inbound_log_id  BIGINT NOT NULL,
  order_no        VARCHAR(64) NOT NULL,
  batch_no        VARCHAR(64) NULL,
  brand_code      VARCHAR(32) NOT NULL,
  kd_mode         VARCHAR(16) NOT NULL,
  dest_country    VARCHAR(16) NOT NULL,
  parsed_json     LONGTEXT NOT NULL COMMENT '标准化待入业务表JSON',
  sync_status     VARCHAR(16) NOT NULL DEFAULT 'PENDING' COMMENT 'PENDING/SYNCED/ERROR',
  error_msg       VARCHAR(1024) NULL,
  create_time     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_sync_status (sync_status),
  KEY idx_order_no (order_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='业务数据接口中间表(XXL-JOB定时消费)';

CREATE TABLE int_esb_outbound_log (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  trace_id        VARCHAR(64) NOT NULL,
  target_sys      VARCHAR(32) NOT NULL DEFAULT 'KDMS',
  biz_type        VARCHAR(32) NOT NULL COMMENT 'PLAN_SELECTED/PLAN_VOIDED/ACTUAL_RECALC',
  biz_ref_no      VARCHAR(64) NOT NULL COMMENT '方案号/订单号',
  payload_json    LONGTEXT NOT NULL,
  send_status     VARCHAR(16) NOT NULL DEFAULT 'PENDING' COMMENT 'PENDING/SUCCESS/FAILED',
  response_msg    VARCHAR(1024) NULL,
  retry_count     INT NOT NULL DEFAULT 0,
  create_time     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_send_status (send_status, create_time)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='推ESB记录表';
```

### 3.2 基础数据表

```sql
CREATE TABLE md_container_type (
  id                  BIGINT PRIMARY KEY AUTO_INCREMENT,
  code                VARCHAR(32) NOT NULL COMMENT '20GP/40GP/40HQ/45HQ',
  name                VARCHAR(64) NOT NULL,
  teu_factor          DECIMAL(4,2) NOT NULL DEFAULT 1.00 COMMENT '当量系数(20GP=1, 40GP/40HQ=2)用于第10步否决条款',
  inner_length_mm     INT NOT NULL COMMENT '内长mm',
  inner_width_mm      INT NOT NULL COMMENT '内宽mm',
  inner_height_mm     INT NOT NULL COMMENT '内高mm',
  door_width_mm       INT NOT NULL COMMENT '门宽mm',
  door_height_mm      INT NOT NULL COMMENT '门高mm',
  volume_m3           DECIMAL(10,4) NOT NULL COMMENT '标准容积m3',
  tare_weight_kg      DECIMAL(10,2) NOT NULL COMMENT '柜自重kg',
  max_payload_kg      DECIMAL(10,2) NOT NULL COMMENT '额定载重kg(CSC)',
  max_gross_vgm_kg    DECIMAL(10,2) NOT NULL COMMENT '最大允许VGM总重kg',
  unit_length_load_kg DECIMAL(10,2) NOT NULL DEFAULT 4500.00 COMMENT '单位长度载荷上限 kg/m',
  target_load_min_pct DECIMAL(5,2) NOT NULL DEFAULT 75.00 COMMENT '目标装载率下限L(%)',
  target_load_max_pct DECIMAL(5,2) NOT NULL DEFAULT 95.00 COMMENT '目标装载率上限(%)',
  weight_segments     INT NOT NULL DEFAULT 3 COMMENT '配重分段数(默认3)',
  end_max_share_pct   DECIMAL(5,2) NOT NULL DEFAULT 45.00 COMMENT '两端最大占比(%)',
  corner_castings_json JSON NULL COMMENT '柜角件/鹅颈槽不可用包络空间',
  chassis_preset_json  JSON NULL COMMENT '默认标准ISO骨架车参数(axle/kingpin/fifthWheel/limits)',
  status              TINYINT NOT NULL DEFAULT 1,
  create_time         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  update_time         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  del_flag            TINYINT NOT NULL DEFAULT 0,
  UNIQUE KEY uk_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='柜型主数据表';

CREATE TABLE md_part_loading_attr (
  id                  BIGINT PRIMARY KEY AUTO_INCREMENT,
  part_no             VARCHAR(64) NOT NULL COMMENT '零件号(关联KD-BOM)',
  part_name           VARCHAR(128) NOT NULL,
  brand_code          VARCHAR(32) NOT NULL,
  kd_mode             VARCHAR(16) NOT NULL,
  length_mm           INT NOT NULL COMMENT 'KD-BOM只读引用',
  width_mm            INT NOT NULL COMMENT 'KD-BOM只读引用',
  height_mm           INT NOT NULL COMMENT 'KD-BOM只读引用',
  net_weight_kg       DECIMAL(10,3) NOT NULL COMMENT 'KD-BOM只读引用',
  allow_orient_json   JSON NOT NULL COMMENT '允许姿态: upright/side/lying + allowYaw90',
  bearing_level       CHAR(1) NOT NULL DEFAULT 'C' COMMENT 'A只能放底 B可放底 C可叠放 D必须顶层',
  allow_top_load      TINYINT NOT NULL DEFAULT 1 COMMENT '上方是否允许放货',
  max_load_on_top_kg  DECIMAL(10,2) NULL COMMENT '最大承压kg(可选增强)',
  max_stack_layers    INT NULL,
  max_overhang_pct    DECIMAL(5,2) NULL COMMENT '最大悬空比例(%)',
  load_priority       INT NOT NULL DEFAULT 100 COMMENT '装箱顺序权重(越小越优先)',
  special_gap_mm      INT NULL COMMENT '例外零件特殊间隙mm',
  is_hazmat           TINYINT NOT NULL DEFAULT 0,
  hazmat_class        VARCHAR(16) NULL COMMENT 'IMDG类别如 9/3/2.1',
  un_number           VARCHAR(16) NULL,
  pack_scheme_id      BIGINT NULL COMMENT '[预留]关联已发布智能包装方案ID',
  update_time         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  del_flag            TINYINT NOT NULL DEFAULT 0,
  UNIQUE KEY uk_part_brand_mode (part_no, brand_code, kd_mode)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='零件装柜基础数据表';

CREATE TABLE md_loading_rule (
  id                    BIGINT PRIMARY KEY AUTO_INCREMENT,
  rule_code             VARCHAR(64) NOT NULL,
  rule_name             VARCHAR(128) NOT NULL,
  is_default            TINYINT NOT NULL DEFAULT 0,
  flat_first            TINYINT NOT NULL DEFAULT 1 COMMENT '空间富余时优先平铺',
  step_stack            TINYINT NOT NULL DEFAULT 0 COMMENT '是否阶梯摆放',
  default_gap_mm        INT NOT NULL DEFAULT 20 COMMENT '货物默认间隙mm',
  cog_offset_x_max_pct  DECIMAL(5,2) NOT NULL DEFAULT 7.00 COMMENT '纵向重心偏移硬限(%)',
  cog_offset_y_max_pct  DECIMAL(5,2) NOT NULL DEFAULT 5.00 COMMENT '横向重心偏移硬限(%)',
  cog_offset_z_warn_pct DECIMAL(5,2) NOT NULL DEFAULT 50.00 COMMENT '重心高占比参考(%)',
  max_overhang_pct      DECIMAL(5,2) NOT NULL DEFAULT 10.00 COMMENT '允许悬空比例(%)',
  no_big_on_small       TINYINT NOT NULL DEFAULT 1 COMMENT '大不压小开关',
  stack_compat_mode     VARCHAR(16) NOT NULL DEFAULT 'FREE' COMMENT 'FREE自由组合 / SAME_FOOTPRINT仅同长宽互叠',
  void_brace_warn_mm    INT NOT NULL DEFAULT 150 COMMENT '海运防晃动残余空隙加固预警阈值mm',
  highway_axle_mode     VARCHAR(16) NOT NULL DEFAULT 'WARN' COMMENT '公路轴重模式: WARN预警 / HARD硬约束',
  hazmat_matrix_json    JSON NOT NULL COMMENT 'IMDG类别兼容矩阵 ok/separate/never',
  update_time           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  del_flag              TINYINT NOT NULL DEFAULT 0,
  UNIQUE KEY uk_rule_code (rule_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='装载规则配置表';

CREATE TABLE md_repack_config (
  id                    BIGINT PRIMARY KEY AUTO_INCREMENT,
  config_code           VARCHAR(64) NOT NULL,
  min_support_ratio     DECIMAL(5,2) NOT NULL DEFAULT 80.00 COMMENT '支承率下限(%)',
  max_center_offset_pct DECIMAL(5,2) NOT NULL DEFAULT 20.00 COMMENT '支承对中度上限(%)',
  min_ctn_load_pct      DECIMAL(5,2) NOT NULL DEFAULT 75.00 COMMENT '单柜装载率下限(%)',
  max_unplaced_count    INT NOT NULL DEFAULT 0 COMMENT '允许未装柜件数(默认0)',
  trigger_face_ratio    DECIMAL(5,4) NOT NULL DEFAULT 0.3333 COMMENT '触发面阈值(>1/3整批重分)',
  end_weight_pass_pct   DECIMAL(5,2) NOT NULL DEFAULT 45.00,
  end_weight_tol_pct    DECIMAL(5,2) NOT NULL DEFAULT 50.00,
  cog_x_pass_pct        DECIMAL(5,2) NOT NULL DEFAULT 5.00,
  cog_x_tol_pct         DECIMAL(5,2) NOT NULL DEFAULT 7.00,
  cog_y_pass_pct        DECIMAL(5,2) NOT NULL DEFAULT 3.00,
  cog_y_tol_pct         DECIMAL(5,2) NOT NULL DEFAULT 5.00,
  max_repack_rounds     INT NOT NULL DEFAULT 8 COMMENT '单柜/全局最大重排上限',
  is_default            TINYINT NOT NULL DEFAULT 1
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='重排参数配置表';

CREATE TABLE md_ocean_dest_rule (
  id                    BIGINT PRIMARY KEY AUTO_INCREMENT,
  dest_country          VARCHAR(16) NOT NULL COMMENT '目的国代码',
  shipping_line         VARCHAR(64) NOT NULL DEFAULT '*' COMMENT '船司代码(*表示国家通用)',
  container_code        VARCHAR(32) NOT NULL DEFAULT '*',
  max_vgm_override_kg   DECIMAL(10,2) NULL COMMENT '目的国/船司VGM限重覆盖kg',
  max_cog_eccentric_mm  INT NULL COMMENT '船司允许最大重心偏心距mm',
  allow_co_load         TINYINT NOT NULL DEFAULT 0 COMMENT '是否允许跨单拼柜',
  allow_above_rack      TINYINT NOT NULL DEFAULT 0 COMMENT '[P2预留]是否允许CKD/SKD车身平架上方放货',
  ippc_wood_notice      VARCHAR(256) NULL COMMENT '木托熏蒸/合规提示',
  status                TINYINT NOT NULL DEFAULT 1,
  KEY idx_country_line (dest_country, shipping_line)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='海运目的国与船司规则表';
```

### 3.3 业务数据与计算快照表

```sql
CREATE TABLE biz_kd_order (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  order_no        VARCHAR(64) NOT NULL COMMENT 'KD订单号',
  order_batch_no  VARCHAR(64) NOT NULL COMMENT '订单批次号',
  prod_batch_no   VARCHAR(64) NULL COMMENT '生产批次号',
  ship_batch_no   VARCHAR(64) NULL COMMENT '发运批次号',
  brand_code      VARCHAR(32) NOT NULL COMMENT '品牌: GAC_TRUMPCHI / GAC_AION',
  kd_mode         VARCHAR(16) NOT NULL COMMENT 'DKD / SKD / CKD',
  dest_country    VARCHAR(16) NOT NULL COMMENT '目的国',
  shipping_line   VARCHAR(64) NULL COMMENT '船司',
  vehicle_model   VARCHAR(64) NULL COMMENT '车型',
  set_qty         INT NOT NULL COMMENT '台套数(如30/60)',
  etd_date        DATE NULL COMMENT '船期(拼柜前置校验)',
  plan_status     VARCHAR(24) NOT NULL DEFAULT 'UNPLANNED' COMMENT 'UNPLANNED/CANDIDATE/SELECTED/PARTIAL_VOID/VOIDED',
  source_sys      VARCHAR(32) NOT NULL DEFAULT 'KDMS',
  create_time     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  update_time     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  del_flag        TINYINT NOT NULL DEFAULT 0,
  UNIQUE KEY uk_order_no (order_no),
  KEY idx_batch_filter (brand_code, kd_mode, dest_country, plan_status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='KD订单主表';

CREATE TABLE biz_kd_order_item (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  order_id        BIGINT NOT NULL,
  line_no         VARCHAR(32) NOT NULL,
  part_no         VARCHAR(64) NOT NULL,
  part_name       VARCHAR(128) NOT NULL,
  req_qty         INT NOT NULL COMMENT '需求件数',
  packed_qty      INT NOT NULL DEFAULT 0 COMMENT '已打托/随车架数量',
  pallet_no       VARCHAR(64) NULL COMMENT '主关联托号(未齐套校验用)',
  loading_unit_id BIGINT NULL COMMENT '所属装柜单元ID',
  with_rack_flag  TINYINT NOT NULL DEFAULT 0 COMMENT '是否随车架(不走散件打托)',
  plan_status     VARCHAR(16) NOT NULL DEFAULT 'UNPLANNED' COMMENT 'UNPLANNED/PLANNED',
  KEY idx_order_part (order_id, part_no),
  KEY idx_unit (loading_unit_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='KD订单零件明细表';

CREATE TABLE biz_loading_unit (
  id                BIGINT PRIMARY KEY AUTO_INCREMENT,
  order_id          BIGINT NOT NULL,
  unit_code         VARCHAR(64) NOT NULL COMMENT '托盘号/箱号(唯一)',
  unit_kind         VARCHAR(16) NOT NULL DEFAULT 'PALLET' COMMENT 'PALLET/CRATE/RACK(P2)',
  unit_name         VARCHAR(128) NOT NULL COMMENT '展示名称(如主零件名/混托摘要)',
  length_mm         INT NOT NULL COMMENT '打托实测外廓长mm',
  width_mm          INT NOT NULL COMMENT '打托实测外廓宽mm',
  height_mm         INT NOT NULL COMMENT '打托实测外廓高mm',
  gross_weight_kg   DECIMAL(10,3) NOT NULL COMMENT '打托毛重kg',
  bearing_level     CHAR(1) NOT NULL DEFAULT 'C' COMMENT '最终生效承重等级 A/B/C/D(推导+手工覆写)',
  bearing_source    VARCHAR(16) NOT NULL DEFAULT 'DERIVED' COMMENT 'DERIVED推导 / MANUAL手工覆写',
  max_load_on_top_kg DECIMAL(10,2) NULL,
  allow_orient_json JSON NOT NULL COMMENT '允许朝向',
  is_hazmat         TINYINT NOT NULL DEFAULT 0,
  hazmat_class      VARCHAR(16) NULL,
  un_number         VARCHAR(16) NULL,
  is_irregular      TINYINT NOT NULL DEFAULT 0 COMMENT '是否异形托(长宽不齐/需特判)',
  rack_template_id  BIGINT NULL COMMENT '[P2预留]关联车架槽位模板',
  plan_status       VARCHAR(16) NOT NULL DEFAULT 'UNPLANNED' COMMENT 'UNPLANNED/PLANNED',
  current_plan_id   BIGINT NULL,
  current_ctn_id    BIGINT NULL,
  create_time       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  update_time       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_order_unit (order_id, unit_code),
  KEY idx_order_status (order_id, plan_status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='装柜计算单元表(P1核心装箱实体)';

CREATE TABLE biz_loading_unit_item (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  loading_unit_id BIGINT NOT NULL,
  order_item_id   BIGINT NOT NULL,
  part_no         VARCHAR(64) NOT NULL,
  part_name       VARCHAR(128) NOT NULL,
  qty             INT NOT NULL,
  bearing_level   CHAR(1) NOT NULL,
  is_hazmat       TINYINT NOT NULL DEFAULT 0,
  hazmat_class    VARCHAR(16) NULL,
  KEY idx_unit_id (loading_unit_id),
  KEY idx_order_item (order_item_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='托与零件明细映射表(1:N)';

CREATE TABLE biz_calc_task (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  task_no         VARCHAR(64) NOT NULL,
  task_type       VARCHAR(24) NOT NULL COMMENT 'BATCH_SOLVE/ORDER_RESEED/SINGLE_CTN/ACTUAL_RECALC',
  order_ids_json  JSON NOT NULL,
  strategy_req_json JSON NOT NULL COMMENT '弹窗装载策略参数快照',
  task_status     VARCHAR(16) NOT NULL DEFAULT 'PENDING' COMMENT 'PENDING/RUNNING/SUCCEEDED/FAILED/CANCELLED',
  progress_pct    INT NOT NULL DEFAULT 0,
  current_step    VARCHAR(64) NULL,
  error_msg       TEXT NULL,
  precheck_err_json JSON NULL COMMENT '步骤1预校验异常清单',
  cost_ms         INT NULL,
  create_by       VARCHAR(64) NOT NULL,
  create_time     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finish_time     DATETIME NULL,
  UNIQUE KEY uk_task_no (task_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='算柜异步任务表';

CREATE TABLE biz_loading_plan (
  id                BIGINT PRIMARY KEY AUTO_INCREMENT,
  plan_no           VARCHAR(64) NOT NULL COMMENT '装柜方案编号',
  calc_task_id      BIGINT NOT NULL,
  candidate_idx     TINYINT NOT NULL COMMENT '1/2/3',
  strategy_code     VARCHAR(32) NOT NULL COMMENT 'MAX_UTIL / MIN_TEU / BALANCED',
  is_recommended    TINYINT NOT NULL DEFAULT 0 COMMENT '系统推荐标识',
  veto_flag         TINYINT NOT NULL DEFAULT 0 COMMENT '第10步否决条款命中标识',
  veto_reason       VARCHAR(256) NULL,
  plan_status       VARCHAR(24) NOT NULL DEFAULT 'CANDIDATE' COMMENT 'CANDIDATE/SELECTED/UNSELECTED/PARTIAL_VOID/VOIDED',
  brand_code        VARCHAR(32) NOT NULL,
  kd_mode           VARCHAR(16) NOT NULL,
  dest_country      VARCHAR(16) NOT NULL,
  total_containers  INT NOT NULL,
  total_teu         DECIMAL(8,2) NOT NULL,
  weighted_load_pct DECIMAL(6,2) NOT NULL COMMENT '加权平均装载率(%)',
  min_ctn_load_pct  DECIMAL(6,2) NOT NULL COMMENT '最低柜装载率(%)',
  total_cargo_kg    DECIMAL(12,2) NOT NULL,
  metrics_json      JSON NOT NULL COMMENT '柜型汇总/体积/未装数/警告统计',
  rule_hit_log_json JSON NOT NULL COMMENT '规则命中记录与重排轨迹',
  strategy_snap_json JSON NOT NULL,
  create_by         VARCHAR(64) NOT NULL,
  create_time       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_plan_no (plan_no),
  KEY idx_task (calc_task_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='装柜方案主表';

CREATE TABLE biz_plan_container (
  id                BIGINT PRIMARY KEY AUTO_INCREMENT,
  plan_id           BIGINT NOT NULL,
  order_id          BIGINT NULL COMMENT '主关联订单(拼柜可为空)',
  virtual_ctn_no    VARCHAR(64) NULL COMMENT '虚拟柜号(选定方案时生成)',
  container_seq     INT NOT NULL,
  container_code    VARCHAR(32) NOT NULL COMMENT '20GP/40GP/40HQ',
  ctn_status        VARCHAR(16) NOT NULL DEFAULT 'WAIT_OP' COMMENT 'WAIT_OP/OPERATED/VOIDED',
  has_hazmat        TINYINT NOT NULL DEFAULT 0,
  unit_count        INT NOT NULL,
  cargo_weight_kg   DECIMAL(10,2) NOT NULL,
  dunnage_est_kg    DECIMAL(10,2) NOT NULL DEFAULT 0.00 COMMENT '加固材料估算重kg',
  vgm_weight_kg     DECIMAL(10,2) NOT NULL COMMENT 'VGM核实总重(货+自重+加固)',
  volume_load_pct   DECIMAL(6,2) NOT NULL COMMENT '满载率(%)',
  cog_x_mm          DECIMAL(10,2) NOT NULL,
  cog_y_mm          DECIMAL(10,2) NOT NULL,
  cog_z_mm          DECIMAL(10,2) NOT NULL,
  tri_state_status  VARCHAR(16) NOT NULL COMMENT 'PASS/TOLERATE/FAIL',
  checks_json       JSON NOT NULL COMMENT '轴向分段配重/重心偏移/地板载荷/公路轴重/海运加固提示明细',
  KEY idx_plan_id (plan_id),
  KEY idx_virtual_ctn (virtual_ctn_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='装柜方案柜级详情表';

CREATE TABLE biz_plan_placement (
  id                BIGINT PRIMARY KEY AUTO_INCREMENT,
  plan_id           BIGINT NOT NULL,
  container_id      BIGINT NOT NULL,
  loading_unit_id   BIGINT NOT NULL,
  load_step_no      INT NOT NULL COMMENT '装柜物理步骤序号 1..N',
  pos_x_mm          INT NOT NULL COMMENT '最小角X(从前壁向柜门)',
  pos_y_mm          INT NOT NULL COMMENT '最小角Y(从左壁向右壁)',
  pos_z_mm          INT NOT NULL COMMENT '最小角Z(从地板向上)',
  orient_code       TINYINT NOT NULL COMMENT '0..5轴对齐姿态编码',
  layer_no          INT NOT NULL DEFAULT 1,
  pinned            TINYINT NOT NULL DEFAULT 0,
  removed_flag      TINYINT NOT NULL DEFAULT 0 COMMENT '3D修改页移出标记(用于右下Tab联动)',
  slot_id           BIGINT NULL COMMENT '[P2预留]若放置于车架槽位内记录槽位ID',
  KEY idx_ctn_step (container_id, load_step_no),
  KEY idx_unit (loading_unit_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='装柜方案三维坐标与步骤明细表';

CREATE TABLE biz_actual_loading_record (
  id                BIGINT PRIMARY KEY AUTO_INCREMENT,
  virtual_ctn_no    VARCHAR(64) NOT NULL,
  real_ctn_no       VARCHAR(64) NULL COMMENT '船司实际箱号',
  plan_container_id BIGINT NOT NULL,
  scanned_units_json JSON NOT NULL COMMENT 'KDMS扫码实际装柜托号与序列',
  planned_load_pct  DECIMAL(6,2) NOT NULL,
  actual_load_pct   DECIMAL(6,2) NOT NULL COMMENT '同口径重算实绩满载率(%)',
  diff_reason_code  VARCHAR(32) NULL COMMENT 'WRONG_LOAD错装/SHORT_LOAD少装/SWAP换位',
  diff_detail_json  JSON NULL,
  recalc_time       DATETIME NOT NULL,
  KEY idx_vctn (virtual_ctn_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='装柜实绩回传与满载率复盘表';
```

### 3.4 P2 与智能包装预留表关联说明
- **P2 车架槽位**：新增 `md_rack_template`、`md_rack_slot`，通过 `biz_loading_unit.rack_template_id` 与 `biz_plan_placement.slot_id` 无侵入关联。
- **智能包装方案**：新增 `md_packaging_material`、`md_pallet_spec`、`md_part_pack_attr`、`biz_pack_scheme`（含审批流状态与版本锁）、`biz_pack_sop`，通过 `md_part_loading_attr.pack_scheme_id` 自动同步已发布外箱/托尺寸参数至装柜侧。

---

## 4. 核心 API 契约

### 4.1 Web ↔ Java API (`services/api`)

| 模块 | 方法与路径 | 说明 |
| :--- | :--- | :--- |
| 订单与单元 | `GET /api/v1/kd-orders` / `GET /api/v1/kd-orders/{id}/items` | 订单列表与零件明细/托盘视图，支持批量筛选导出 |
| 单元覆写 | `PUT /api/v1/loading-units/{id}/override` | 订单级手工覆写托盘承重等级(A/B/C/D)与危险品属性 |
| 发起算柜 | `POST /api/v1/loading-plans/solve` | 接收订单ID/单元ID数组与策略弹窗参数，返回 `taskNo`（若预校验不通过同步返回异常清单） |
| 进度查询 | `GET /api/v1/calc-tasks/{taskNo}` | 轮询或 SSE 获取 `progressPct`、`currentStep` 及产出 3 条方案摘要 |
| 方案比选 | `GET /api/v1/loading-plans/compare?taskNo=...` | 返回 3 方案并排指标、`ruleHitLog` 及 3D 坐标快照 |
| 选定/取消 | `POST /api/v1/loading-plans/{planId}/select` / `POST /api/v1/loading-plans/{planId}/void` | 选定方案生成虚拟柜并推 ESB；订单级废止释放明细 |
| 3D 改柜 | `POST /api/v1/plan-containers/{ctnId}/repack-single` | **同步调用** Node 引擎重算单柜（支持增删托盘与修改柜型，`< 3s`） |
| 方案保存 | `PUT /api/v1/plan-containers/{ctnId}/placements` | 保存 3D 拖拽精调后的最终坐标、校验结果并重算步骤号 |
| 柜级取消 | `POST /api/v1/plan-containers/batch-void` | 批量废止待作业柜，释放货物并置订单为部分废止 |
| 步骤导出 | `GET /api/v1/plan-containers/{ctnId}/steps/export` | 导出含备货清单与装箱步骤的 Excel 文件 |

### 4.2 Java ↔ Node Engine 内部计算 API (`services/engine`)

> 内部服务接口均采用无状态 JSON 输入输出，确保 `services/engine` 可横向多实例扩展。

#### `POST /engine/v1/solve-batch`（整单/多单 3 策略求解）
```ts
interface SolveBatchRequest {
  taskNo: string;
  containers: ContainerTypeSpec[];        // 可选柜型列表(含门框/角件/VGM/底盘参数)
  units: EngineLoadingUnit[];             // 待装箱单元(长宽高mm/毛重kg/承重A-D/危规/优先级/订单组)
  strategy: {
    containerMode: 'SINGLE' | 'MIXED' | 'AUTO' | 'SPECIFIED';
    allowedContainerCodes?: string[];
    allowTailDowngrade: boolean;          // 尾柜允许降柜型
    samePartGrouping: 'NONE' | 'VERTICAL' | 'FLAT';
    allowOrderMerge: boolean;             // 是否允许拼柜
    hazmatMixMode: 'ALLOW' | 'CONDITIONAL_DOOR' | 'FORBID';
    crossPalletSupport: boolean;          // 跨托承托
    allowIrregularStack: boolean;
    targetMaxLoadPct: number;
  };
  loadingRule: LoadingRuleConfig;         // 海运/空隙/悬空/轴重模式/hazmatMatrix
  repackConfig: RepackThresholdConfig;    // 18条重排阈值
  oceanDestRules: OceanDestRule[];        // 目的国/船司限重与特殊约束
  seed: number;
  timeBudgetMs: number;                   // 单策略时间预算(如 8000ms)
}

interface SolveBatchResponse {
  candidates: Array<{
    candidateIdx: 1 | 2 | 3;
    strategyCode: 'MAX_UTIL' | 'MIN_TEU' | 'BALANCED';
    isRecommended: boolean;
    vetoFlag: boolean;
    vetoReason?: string;
    metrics: PlanMetrics;
    containers: SolvedContainer[];        // 含坐标、步骤号、三态校验、加固建议
    unplacedUnits: Array<{ unitId: string; reason: string }>;
    ruleHits: RuleTraceEvent[];
  }>;
  costMs: number;
}
```

#### 其余 3 个计算端点
- `POST /engine/v1/solve-single`：输入单柜 `ContainerTypeSpec` + 保留/新增 `EngineLoadingUnit[]` + `pinned` 坐标，同步 `< 3s` 返回单柜最优重排、步骤序与三态校验结果。
- `POST /engine/v1/recalc-actual`：输入扫描实绩序列与原策略配置，复用步骤 6/8 校验核输出实际满载率与差异归因。
- `POST /engine/v1/validate-move`：供后端保存 3D 拖拽修改时做二次服务端硬约束终验（与前端 `@smartpack/core` 浏览器实时校验完全同码同逻辑）。

### 4.3 KDMS / ESB 接口与 Mock 规范

| 接口方向 | 编码 | 触发时机 | 集成方式 |
| :--- | :--- | :--- | :--- |
| KDMS → SmartPack | `IF_KD_ORDER_IN` | 订单下发 / 打托完成同步 | ESB 推入 `/api/integration/esb/inbound`（同时提供 `/api/integration/mock/kd-order` 供联调前测试）→ 写 `int_inbound_log` → 解析至 `int_kd_order_stg` → XXL-JOB 入业务表 |
| R&D → SmartPack | `IF_KDBOM_PART_IN` | 零件主数据 / KD-BOM 变更 | ESB + XXL-JOB 定时增量更新 `md_part_loading_attr` |
| SmartPack → KDMS | `IF_PLAN_RESULT_OUT` | 用户【选定方案】或【废止方案】 | 写入 `int_esb_outbound_log`，异步推虚拟柜分配、箱托归属与步骤摘要至 KDMS |
| KDMS → SmartPack | `IF_ACTUAL_SCAN_IN` | KDMS 实物扫码装柜完成 | ESB 落库后由 XXL-JOB 定时调用 `POST /engine/v1/recalc-actual` 重算实绩满载率并回写 |
