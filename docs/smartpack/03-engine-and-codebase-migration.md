# 03 · 核心算法引擎、海运约束体系与现有代码改造映射

---

## 1. 10 步智能装柜排布流水线

在现有 `cargo-load-planner` 极端点启发式 + 模拟退火引擎基础上，演进为严格贴合广汽 KD 需求的 **10 步可回溯排布流水线**（步骤 2、7 预留 P2 车架槽位接口钩子）：

```mermaid
flowchart TD
    S1["1. 数据预校验 (齐套/尺寸>0/过门/托号查重)"] -->|通过| S2["2. 车架内槽预装 [P1直通/P2激活]"]
    S1 -->|阻断| ERR["输出异常清单并终止"]
    S2 --> S3["3. 柜数与柜型预估 (初始N + 尾柜降型组合)"]
    S3 --> S4["4. 预分柜容量试分配 (单柜容积/载重/危规分柜)"]
    S4 -->|装不下/增减柜| S3
    S4 --> S5["5. 层内平铺 2D装箱 (底面积排序/90度择优/同件相邻)"]
    S5 -->|放不下| S4
    S5 --> S6["6. 层叠与码垛 高度方向 (A-D承重/柱式或交错/跨托/三判据)"]
    S6 -->|超净高/压坏退回| S5
    S6 --> S7["7. 车架外槽顶侧填充 [P1直通/P2激活]"]
    S7 --> S8["8. 柜内整体约束校验 (重心/轴向配重/海运VGM/危规位置/公路轴重)"]
    S8 -->|重排触发1..18| RE["重排路由器 (单柜回退S5-6 / 触发面>1/3整批回S4 / 达上限回S3+1柜)"]
    RE --> S4
    S8 -->|全柜收敛| S9["9. 生成装载顺序 (由内到外/由下到上/重不压轻/后装先卸)"]
    S9 --> S10["10. 3方案评分与否决条款筛选 (标出1条系统推荐)"]
```

### 各步骤核心逻辑与输出

1. **步骤 1 · 数据预校验**：
   - 齐套校验（当 `kitCheck = true` 时校验选定批次明细是否均已关联 `palletNo` 或 `withRackFlag`，缺失则抛出异常清单终止；`kitCheck = false` 时仅记录告警并过滤未打托明细）；
   - 合法性校验：`L, W, H, weightKg > 0`、托号去重；单单元所有允许旋转姿态均无法通过候选柜型门框（`doorW, doorH`）或超过内净空间（扣除角件包络）时，标记「不可装」并阻断或进入异常清单。
2. **步骤 2 · 车架内槽（P2 钩子）**：P1 无车架对象时直通；P2 将随车架内槽件装配进 `RackTemplate.INNER_SLOT`，锁为一体单元。
3. **步骤 3 · 柜数与柜型预估**：
   - 计算理论下界 $N_0 = \max(\lceil \sum V / (V_{\text{柜}} \cdot \eta_{\text{max}}) \rceil,\; \lceil \sum W / W_{\text{有效载重}} \rceil)$；
   - 按 `allowOrderMerge` 决定按订单独立池化或跨单合并计算池；若 `allowTailDowngrade = true` 生成含尾柜降型（如 `40HQ -> 20GP`）的柜型组合序列。
4. **步骤 4 · 预分柜（容量试分配）**：
   - 保证一托不可拆、单柜总体积不超有效容积、总重（含预估加固重量）不超额定载重及目的国 VGM 上限；
   - **危规分柜**：按 `FORBID`（独立成柜）/ `CONDITIONAL_DOOR`（优先独立，尾数按 `hazmatMatrix` 合规才合装）/ `ALLOW` 分池；不同类危险品默认不可同柜（除非矩阵显式为 `ok` 或 `separate`）。
5. **步骤 5 · 层内平铺（二维装箱）**：
   - 在每柜当前高度层执行底面 2D 装箱：保留柜头余位与门区余位，按 `floorArea` 与 `loadPriority` 排序，在允许姿态中择优（含 90° 水平旋转）；
   - 软约束路由：按 `samePartGrouping`（`VERTICAL` / `FLAT`）优先紧邻同件、`flatFirst` 优先占满底面、`stepStack` 控制阶梯收口。
6. **步骤 6 · 层叠与码垛（高度方向）**：
   - 自底向上逐层构建，`柱式`（默认，装填率最高）或 `交错式`（按规则切换）；
   - 校验 **承重等级转移矩阵 (A/B/C/D)** + 可选 `maxLoadOnTopKg` + **几何三判据** + 物理层高上限；支持 `crossPalletSupport`（跨托承托开启时允许跨多下层单元并记录需配垫板标注）。
7. **步骤 7 · 车架外槽（P2 钩子）**：P1 直通；P2 在已落位车架顶部及前后左右空隙槽位填充小体积箱。
8. **步骤 8 · 柜内整体约束校验**：逐柜校验纵向/横向重心偏移、轴向分段配重、地板集中载荷、海运 VGM 与残余空隙防晃动告警、危险品靠门不压顶不紧贴普货、标准 ISO 骨架车公路轴重；输出每柜三态状态（`PASS / TOLERATE / FAIL`）。
9. **步骤 9 · 生成装载顺序**：按 **由内到外（`min.x` 升序）→ 由下到上（`min.z` 升序）→ 从左到右（`min.y` 升序）→ 重不压轻** 生成单柜独立序号 `1..N`，同时生成人类可读位置（如 `前左·第1层`）及所需加固/垫板标注。
10. **步骤 10 · 方案评价与输出**：汇总 3 条候选方案指标，执行主次排序与否决条款，确定唯一 `isRecommended = true` 方案（候选阶段不生成虚拟柜号）。

---

## 2. 三策略并行候选方案生成器与评分规则

为了使输出给计划员的 3 套方案具有明确业务取舍，Engine 通过 Node Worker Threads 并发运行 **3 套差异化求解策略**：

| 策略编码 | 方案定位 | 参数偏置与启发式特征 |
| :--- | :--- | :--- |
| **`MAX_UTIL`** | 方案 1 · **装载率极致优先** | 优先采用大高柜（如 40HQ）、激进开启旋转与自由混叠（在用户允许边界内）、允许必要时拆散同件聚簇以填满尾隙，目标是 **加权平均装载率最高**。 |
| **`MIN_TEU`** | 方案 2 · **最少柜当量与尾柜降型优先** | 强化 `totalTeu` 最小化惩罚权重，强制开启尾柜降型探测（如将装不满的末台 40HQ/40GP 拆降为 20GP 或压缩进前序高柜），目标是 **柜型当量最少且尾柜装载率最健康**。 |
| **`BALANCED`** | 方案 3 · **均衡易作业优先** | 强化 `samePartGrouping`（同零件成簇不散）、加大重心偏移与两端配重居中奖励、倾向保守堆码减少跨托垫板与悬挑，目标是 **现场备货最省力、运输稳性裕度最大**。 |

- **同解兜底机制**：若因批量较小导致两套策略收敛为完全一致的柜型与排布，自动切换备选柜型组合（如强制全 `40GP` 或全 `40HQ` 对比方案）补齐 3 套有效差异候选。
- **第 10 步评价与否决条款**：
  1. **过滤不通过方案**：存在 `unplaced > 0` 或任一硬约束为 `FAIL` 的解直接降级到不可推荐末尾；
  2. **主排序**：**加权平均装载率** $\bar{\eta} = \frac{\sum V_{\text{货}}}{\sum V_{\text{柜}}}$ 高者优先（混合柜型必须按柜容积加权，不可简单算术平均）；
  3. **次排序**：**最低单柜装载率** $\min_k \eta_k$ 高者优先（防止高均值掩盖极空尾柜）；
  4. **否决条款**：记全部可行方案中最小总当量为 $\text{TEU}_{\min}$，若某方案满足
     $$\text{TEU} - \text{TEU}_{\min} \ge 2 \quad \text{且} \quad \bar{\eta} - \bar{\eta}_{\text{min\_teu}} < 3\%$$
     则触发否决（标记 `vetoFlag = true`，“多加柜换来的虚荣指标”），**不得设为系统推荐**。

---

## 3. 18 条重排回退状态机与规则命中日志

引擎内置重排路由表（严格对应需求 18 条规则），按 **作用域最小化原则** 回退并记录 `RuleTraceEvent`：

| 序号 | 阶段 | 触发条件 | 影响范围 | 回退目标与动作 |
| :---: | :---: | :--- | :--- | :--- |
| 1 | S1 数据准备 | 单托超门框或内净限值 | 单元级 | 不回退，标「不可装」进异常清单 |
| 2 | S4 预分柜 | 柜载重/VGM 超限 | 多柜 | 回 **S4**：部分单元挪至他柜 |
| 3 | S4 预分柜 | 危规类别不可同柜 | 多柜 | 回 **S4**：冲突两类拆入不同柜 |
| 4 | S4 预分柜 | 特殊单元独占要求 | 单元级 | 回 **S4**：从混装池摘出独立成柜 |
| 5 | S5 层内平铺 | 铺到柜尾仍放不下 | 多柜 | 回 **S4** 重分；无可分则回 **S3** 增柜 |
| 6 | S5 层内平铺 | 姿态非最优 | 柜级 | 回 **S5**：重选 90° 朝向重摆本层 |
| 7 | S5 层内平铺 | 需拆散同零件相邻软约束 | 柜级 | 回 **S5**：解除相邻软约束重摆本柜 |
| 8 | S5 层内平铺 | 单层存在可塞空洞 | 柜级 | 回 **S5**：紧缩空隙重排本层 |
| 9 | S6 层叠码垛 | 承重/几何判据违规（压坏/悬挑） | 柜级 | 本柜 **S6** 换位；仍违规回 **S5** 重铺 |
| 10 | S6 层叠码垛 | 危险品与普货紧邻或被压 | 柜级 | 回 **S6** 换位隔离，保证不被普货压覆 |
| 11 | S6 层叠码垛 | 叠层超柜内净高 | 柜级 | 本列停止加层，转下一落位列 |
| 12 | S8 整体校验 | 危险品未靠门（开柜不可见） | 柜级 | 回 **S5** 改从门端区起铺危险品 |
| 13 | S8 整体校验 | 重心偏移或两端配重超容差 | 柜级 | 回 **S5** 重排平面位置，重货向柜中收拢 |
| 14 | S8 整体校验 | 单柜装载率低于下限 $L$ | 柜级 | 平面有空回 **S5**；顶部有余高回 **S6**；均无标结构性低载 |
| 15 | S8 整体校验 | 顶层余高够叠放一层 | 柜级 | 回 **S6** 继续向顶层补叠 |
| 16 | S8 整体校验 | 含加固材料后 VGM 超限 | 多柜 | 回 **S4** 退回单元池重分（单柜换位总重不变） |
| 17 | S8 整体校验 | 达单柜最大重排上限仍不达标 | 全局 | 回 **S3** 柜数 `+1` 并重估柜型重跑 S4→S8 |
| 18 | S8 整体校验 | 触发重排柜数占比 `> 1/3` | 全局 | 中断逐柜微调，直接回 **S4** 整批重分 |

- **防死循环与收敛保护**：每个触发点维护 `(containerId, ruleNo, retryCount)` 计数器，单柜重排累计上限由 `md_repack_config.max_repack_rounds` 控制，超过即升级至规则 17（加柜）或标记容忍/异常；`RuleTraceEvent` 完整记录 `{ stepNo, ruleNo, ruleName, containerSeq, action, result }` 存入 `biz_loading_plan.rule_hit_log_json`。

---

## 4. 三态判定标准与海运/物理约束公式手册

### 4.1 三态判定总表

| 约束项 | 度量口径 | 通过 (`PASS`) | 容忍 (`TOLERATE`) | 不通过 (`FAIL`) |
| :--- | :--- | :--- | :--- | :--- |
| 未装柜件数 | 件 | `0` | — | `> 0`（零容差） |
| 柜载重 / VGM 限重 | 占上限 % | `≤ 100%` | — | `> 100%`（零容差） |
| 危规同柜/靠门/门框通过性/大不压小/承重A-D | 布尔 | 合规 | — | 违规（零容差） |
| 支承率 & 对中度 | 面积比 / 偏心比 | `支承率 ≥ 80%` 且 `对中度 ≤ 20%` | 跨托承托开启+配垫板 | 低于下限（零容差） |
| 纵向重心偏移 | `\|COG_x - L/2\| / L` | `≤ 5%` | `5% ~ 7%` | `> 7%` |
| 横向重心偏移 | `\|COG_y - W/2\| / W` | `≤ 3%` | `3% ~ 5%` | `> 5%` |
| 轴向分段配重 | `max(首段重, 尾段重) / 总货重`（默认3段） | `≤ 45%` | `45% ~ 50%` | `> 50%` |
| 地板集中载荷 | 1m 滑窗最大 kg/m | `≤ 柜型限值(如 4500)` | — | `> 限值` |
| 残余空隙防晃动 | 同层净空隙 / 门端空隙 | `≤ 150 mm` | `> 150 mm`（触发加固提示） | — |
| 公路骨架车轴重 | 标准 ISO 骨架车各轴 | `≤ 90% 轴限` | `90% ~ 100%` 或预警模式超限 | 硬模式 `> 100%` |
| 单柜装载率 | 货体积 / 柜容积 | `≥ 目标下限 L` | `L - 15pp ~ L` | `< L - 15pp` |
| 尾柜装载率 | 与其余柜加权均值差 | `≥ 均值 - 10pp` | `-10pp ~ -20pp` | `< -20pp` |

### 4.2 核心几何与物理公式

1. **几何三判据（步骤 6）**：设上层底面 $U(L_u \times W_u, S_u)$，下层承载面 $L(L_l \times W_l)$，重叠矩形面积 $A_{\text{over}}$：
   - **支承率**：$\text{SupportRatio} = \frac{\sum A_{\text{over}}}{S_u} \ge 0.80$（跨托承托关闭时仅允许 1 个下层单元且必须完全覆盖）。
   - **支承对中度**：$\text{CenterOffset} = \frac{\sqrt{(c_{u,x} - c_{l,x})^2 + (c_{u,y} - c_{l,y})^2}}{\min(L_l, W_l)} \le 0.20$。
   - **大不压小**：$L_u \le L_l \cdot (1 + \text{overhang})$ 且 $W_u \le W_l \cdot (1 + \text{overhang})$。
2. **承重等级转移矩阵（步骤 6）**：
   - `A（只能放底）`：只可落于集装箱地板（`layer === 1`），**禁止**置于任何货物上方；上方是否允许放货受 `allowTopLoad` 控制（若允许，上方可放 B/C/D）。
   - `B（可放底）`：可放地板或落于 A/B 上方；上方可放 C/D（不可压 A）。
   - `C（可叠放）`：可置于 A/B/C 上方；上方可放 C/D。
   - `D（必须顶层）`：可置于任意允许承重的货物上方（或地板），**上方严禁放置任何货物**（等价 `maxStackLayersFromHere = top`）。
3. **海运专项约束（步骤 8）**：
   - **重心加权公式**：$X_{\text{cog}} = \frac{\sum W_i X_i}{\sum W_i}$，$Y_{\text{cog}} = \frac{\sum W_i Y_i}{\sum W_i}$（按实际重量加权，非托数平均）。
   - **CTU Code 与分段配重**：将柜内长 $L$ 等分为 $K$ 段（默认 $K=3$），每托按其 $X$ 区间交集比例分摊重量至各段，校验 $\frac{\max(W_{\text{seg},1}, W_{\text{seg},K})}{W_{\text{total}}} \le 45\%$（同时隐含满足 CTU Code 任意半柜 $\le 60\%$ 要求）。
   - **VGM 与不可用包络**：$\text{VGM} = W_{\text{货}} + W_{\text{柜自重}} + W_{\text{加固估算}} \le \min(W_{\text{CSC}}, W_{\text{目的国/船司覆盖}})$；扣除集装箱四角角件与 40HQ 前端鹅颈槽包络后作为硬碰撞边界。
   - **IMDG 海运危规**：复用 `hazmatMatrix` 校验同柜/间距；`CONDITIONAL_DOOR` 模式下要求危险品单元 $X_{\text{min}} \ge L_{\text{内}} - D_{\text{门区}}$（开柜门优先可见可查验），**严禁任何普货压在危险品上方**，且不与普货紧贴（保留隔离间隙或置于靠门独立区），同时允许重型 9 类电池放置于门区地板而非强制抬高至顶层。
   - **防晃动残余空隙预警**：计算每段横向及门端纵向未被填满的自由滑移间隙，超过 `void_brace_warn_mm`（150mm）即生成「充气袋 / 十字垫木 / 绑扎固定」建议输出至详情页与 Excel 步骤卡。

---

## 5. 现有 `cargo-load-planner` 文件与符号级改造映射表

本表基于现有仓库真实文件结构梳理，明确哪些模块可直接抽入 `@smartpack/core`、哪些需深度改造、哪些直接裁剪：

| 现有源码路径 | 核心符号 / 现状能力 | 改造策略 | 演进去向与具体改造点 |
| :--- | :--- | :--- | :--- |
| [src/domain/types.ts](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/domain/types.ts) | `Dims`, `ItemSpec`, `CargoUnit`, `Placement`, `Vehicle`, `PlanSettings`, `Violation` | **重点改造** | 迁入 `packages/core/src/domain/`。删除 `Tanker/Tipper/TempZone/FuelProfile/BulkSpec` 等字段；新增 `BearingLevel('A'\|'B'\|'C'\|'D')`、`ContainerSpec`（角件/门框/VGM/分段数）、`OceanDestRule`、`TriStateStatus` 及 P2 `RackTemplateRef` 预留字段。 |
| [src/domain/presets.ts](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/domain/presets.ts) | `isoChassis`, `VEHICLE_PRESETS` | **裁剪 + 复用** | 剔除印尼/欧美卡车、油罐车、自卸车、冷链车预设；仅保留 `20GP/40GP/40HQ/45HQ` 集装箱与 `isoChassis` 标准骨架车底盘模型供公路轴重预警使用。 |
| [src/domain/settings.ts](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/domain/settings.ts) | `HAZMAT_CLASSES`, `buildHazmatMatrix`, `hazmatRule` | **直接复用 + 扩展** | 迁入 `@smartpack/core`。保留并扩充 15 类 IMDG 兼容矩阵，删除冷链温度与油耗默认配置，新增海运/重排阈值默认配置。 |
| [src/physics/index.ts](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/physics/index.ts) | `computeAxleState`, `loadShares`, `peakRunningMetreLoad`, `lateralImbalance` | **直接复用 + 扩展** | 迁入 `@smartpack/core`。直接复用重量加权 COG、地板 `kg/m` 滑窗与骨架车静力学；新增 `segmentWeightDistribution`（3 段配重）、`vgmCheck` 与 `voidGapAnalysis`。 |
| [src/physics/fuel.ts](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/physics/fuel.ts) | 柴油消耗与碳排放估算 | **裁剪删除** | 与 KD 集装箱海运无关，整体移除。 |
| [src/rules/arrangement.ts](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/rules/arrangement.ts) | `Arrangement`, `makeSolid`, `overloaded` | **直接复用 + 扩展** | 迁入 `@smartpack/core`。支撑图（`supports`/`dependents`/`load`/`layer`）和 x-bucket 空间索引非常扎实，新增 `bearingLevel` 转移合法性与 `crossPalletSupport` 标记。 |
| [src/rules/geometry.ts](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/rules/geometry.ts) | `localCheck`, `fitsDoor`, `evaluateSupport`, `hazmatIssue`, `boxDistance` | **重点改造** | 移除 `TempZone` 温区检查；强化 `evaluateSupport` 支持对中度 `≤ 20%`、悬空比例与大不压小判据；扩展角件包络碰撞与危险品靠门区/不被普货压覆校验。 |
| [src/rules/checkPlan.ts](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/rules/checkPlan.ts) | `checkPlan`, `hardViolations` | **重点改造** | 移除 `bulkHardViolations`、`surgeViolations`、`lifoPairs`（KD 为整柜到港非多站卸货）；新增三态评估输出 `TriStateReport`（通过/容忍/不通过）。 |
| [src/rules/validateMove.ts](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/rules/validateMove.ts) | `validateMove` | **直接复用** | 删去 `validateFill`（散货逻辑），保留完整的单件拖拽硬约束即时校验，供前端 3D 拖拽与后端保存终验双端复用。 |
| [src/packing/optimise.ts](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/packing/optimise.ts) / [construct.ts](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/packing/construct.ts) / [score.ts](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/packing/score.ts) / [propose.ts](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/packing/propose.ts) | `optimise`, `buildProblem`, `decode`, `scoreLayout`, `proposeVehicles` | **深度重构** | 在保留极端点与局部搜索/退火内核的基础上，重构为 **10 步流水线 + 18 条重排回退状态机 + 3 策略并行调度 + 第 10 步评分否决条款 + RuleTrace 日志输出**；移除散货分配 `assignBulk` 与冷链隔板长度基因。 |
| [src/sim/sequence.ts](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/sim/sequence.ts) | `loadingSequence`, `describePosition` | **重点改造** | 对齐步骤 9 规则（由内到外、由下到上、重不压轻），输出 `loadStepNo`、精确 `(X,Y,Z)`、摆放姿态文本与加固标注，直接驱动 Excel 导出与 3D 回放。 |
| [src/scene/Viewport.tsx](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/scene/Viewport.tsx) / [DragController.tsx](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/scene/DragController.tsx) / [DropController.tsx](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/scene/DropController.tsx) / [CargoLayer.tsx](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/scene/CargoLayer.tsx) | R3F 3D 画布、拖入/拖出/移位、`InstancedMesh` 渲染 | **直接复用 + 适配** | 保留全部 3D 交互、高亮、`R` 旋转、`Esc` 取消及红框理由提示；改造 `DropController` 对接右侧「订单未装柜明细」HTML5 拖入，新增「柜外拖出移除」区；增加顶部零件名标签与多视角（门/侧/俯/框架/分层剖面）。 |
| [src/scene/VehicleModel.tsx](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/scene/VehicleModel.tsx) / `TankModel.tsx` / `TipperLayer.tsx` | 车辆几何模型 | **精简改造** | 删除 `TankModel`、`TipperLayer`、`TankerGantry`、`DumpSite`；聚焦标准海运集装箱外观、角件、门框与半透明框架剖面线。 |
| [src/scene/Simulation.tsx](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/scene/Simulation.tsx) | `LoadSimulation`, `simulationLayout` | **轻度改造** | 保留叉车逐托进柜动画与步骤联动，去除多站卸货（Unload）动画，改为单柜 `1..N` 步骤定位与回放控制条。 |
| [src/ui/shell/PlanView.tsx](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/ui/shell/PlanView.tsx) / [ReportView.tsx](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/ui/shell/ReportView.tsx) | 2D 尺寸平面图与打印报表 | **复用改造** | 去除油耗报表与站点图例，改造为 **装柜步骤在线预览与打印/PDF 视图**（带三态校验摘要与加固提示）。 |
| [src/state/store.ts](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/state/store.ts) & `src/ui/` | 单页状态树与面板 | **架构升级** | 拆分为中后台页面路由 + API 数据管理；仅在「方案预演」与「3D 方案修改」两个工作台视图挂载精简后的 Zustand 3D 暂存 Store。 |
| [src/i18n/zh.ts](file:///Users/tongbucke/OnlyAntigravity/GA-package-planner/cargo-load-planner/src/i18n/zh.ts) | 完整中文词条基础设施 | **复用扩展** | 保留 `useI18n` 与中英双语切换机制，补充 KD 汽车出海与海运专属中文术语。 |
