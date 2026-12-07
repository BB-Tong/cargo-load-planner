import { OrbitControls } from '@react-three/drei';
import { Canvas } from '@react-three/fiber';
import { CheckCircle2, Layers, Package } from 'lucide-react';
import { useMemo, useState } from 'react';
import { createVehicle } from '../../domain/presets';
import { Lighting } from '../../scene/Lighting';
import { VehicleModel } from '../../scene/VehicleModel';
import { toThree } from '../../scene/coords';
import { MATERIALS, glass, solid } from '../../scene/materials';
import { CBox, CLines, boxEdgePoints } from '../../scene/prims';
import { Card } from '../../ui/common/Card';
import { SegmentedControl } from '../../ui/common/fields';
import { useSmartPackStore } from '../store';

const MAT_BODY = glass('#64748b', 0.35);
const MAT_INNER_A = solid('#1e40af', 0.65);
const MAT_INNER_B = solid('#0284c7', 0.65);
const MAT_OUTER_A = solid('#15803d', 0.65);
const MAT_OUTER_B = solid('#f59e0b', 0.65);
const MAT_OUTER_C = solid('#0d9488', 0.65);

function RackSlots3DScene({ showOuter }: { showOuter: boolean }) {
  const vehicle = useMemo(() => {
    const v = createVehicle('container-40hc', 'p2-rack');
    v.name = '40HQ · SKD/CKD 车架槽位排布';
    return v;
  }, []);
  const centre = useMemo(() => toThree(vehicle.cargo.l / 2, vehicle.cargo.w / 2, vehicle.cargo.h / 2), [vehicle]);

  return (
    <div className="h-[380px] w-full overflow-hidden rounded-card border border-line bg-[#f2f1ed]">
      <Canvas shadows="percentage" dpr={[1, 2]} camera={{ position: [14, 5.2, 7.2], fov: 38 }}>
        <color attach="background" args={['#f2f1ed']} />
        <Lighting centre={centre} radius={16} />
        <OrbitControls makeDefault target={centre} enableDamping dampingFactor={0.08} />
        <VehicleModel vehicle={vehicle} />
        {[0.35, 5.95].map((rx) => {
          const framePts = boxEdgePoints([rx, 0.16, 0.02], [rx + 4.9, 2.18, 1.55]);
          return (
            <group key={rx}>
              <CLines points={framePts} />
              <CBox min={[rx + 0.3, 0.3, 0.25]} max={[rx + 4.55, 2.04, 1.32]} material={MAT_BODY} />
              <CBox min={[rx + 0.9, 0.55, 0.28]} max={[rx + 2.0, 1.78, 0.92]} material={MAT_INNER_A} />
              <CBox min={[rx + 2.3, 0.55, 0.28]} max={[rx + 3.4, 1.78, 0.92]} material={MAT_INNER_B} />
              {showOuter && (
                <>
                  <CBox min={[rx + 0.2, 0.22, 1.58]} max={[rx + 2.2, 1.14, 2.22]} material={MAT_OUTER_A} />
                  <CBox min={[rx + 2.4, 0.22, 1.58]} max={[rx + 4.4, 1.14, 2.22]} material={MAT_OUTER_B} />
                  <CBox min={[rx + 0.5, 1.22, 1.58]} max={[rx + 4.1, 2.12, 2.16]} material={MAT_OUTER_C} />
                </>
              )}
            </group>
          );
        })}
        <mesh position={[6, -vehicle.deckHeight - 0.01, -1.17]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
          <planeGeometry args={[40, 24]} />
          <meshStandardMaterial color={MATERIALS.ground.color} roughness={1} />
        </mesh>
      </Canvas>
    </div>
  );
}

export function MasterDataPage() {
  const {
    containers,
    parts,
    loadingRule,
    repackConfig,
    oceanRules,
    activeRole,
    updateContainerSpec,
    updateLoadingRule,
    updateRepackConfig,
  } = useSmartPackStore();

  const canEditMaster = activeRole === 'BIZ_ADMIN' || activeRole === 'PACK_ENG';
  const [tab, setTab] = useState<'containers' | 'parts' | 'rules' | 'repack' | 'ocean' | 'p2-rack' | 'packaging'>('containers');
  const [allowAboveRack, setAllowAboveRack] = useState(true);

  return (
    <div className="space-y-3">
      {!canEditMaster && (
        <Card className="border-info/30 bg-info-soft/40 px-4 py-2 text-xs text-ink">
          当前角色为只读权限，仅业务管理员（BIZ_ADMIN）与包装工程师（PACK_ENG）可修改主数据与规则配置。
        </Card>
      )}
      <Card className="flex flex-wrap items-center justify-between gap-2 p-3.5">
        <SegmentedControl<'containers' | 'parts' | 'rules' | 'repack' | 'ocean' | 'p2-rack' | 'packaging'>
          size="md"
          label="规则与主数据切换"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'containers', label: '柜型主数据' },
            { value: 'parts', label: '零件装柜属性' },
            { value: 'rules', label: '装载规则与危规' },
            { value: 'repack', label: '重排阈值' },
            { value: 'ocean', label: '目的国与船司' },
            { value: 'p2-rack', label: 'P2 车架槽位 3D [预留]' },
            { value: 'packaging', label: '智能包装 & SOP [预留]' },
          ]}
        />
      </Card>

      {tab === 'containers' && (
        <Card className="overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-line bg-canvas/70 text-muted">
              <tr>
                <th className="px-4 py-3 font-medium">柜型编码</th>
                <th className="px-3 py-3 font-medium">内尺寸 (L×W×H mm)</th>
                <th className="px-3 py-3 font-medium">门框 (W×H mm)</th>
                <th className="px-3 py-3 font-medium">容积(m³) / 自重 / 最大VGM</th>
                <th className="px-3 py-3 font-medium">目标装载率下限 (%)</th>
                <th className="px-3 py-3 font-medium">两端最大占比 (%)</th>
                <th className="px-3 py-3 font-medium">单位载荷 (kg/m)</th>
              </tr>
            </thead>
            <tbody>
              {containers.map((c) => (
                <tr key={c.code} className="border-b border-line/60">
                  <td className="px-4 py-3 font-mono font-semibold text-ink">
                    {c.code} <div className="font-sans text-[10.5px] font-normal text-muted">{c.name}</div>
                  </td>
                  <td className="num px-3 py-3 font-mono">
                    {c.innerLengthMm}×{c.innerWidthMm}×{c.innerHeightMm}
                  </td>
                  <td className="num px-3 py-3 font-mono">
                    {c.doorWidthMm}×{c.doorHeightMm}
                  </td>
                  <td className="num px-3 py-3 font-mono">
                    {c.volumeM3}m³ / {c.tareWeightKg}kg / {c.maxGrossVgmKg}kg
                  </td>
                  <td className="px-3 py-3">
                    <input
                      type="number"
                      disabled={!canEditMaster}
                      key={`${c.code}-min-${c.targetLoadMinPct}`}
                      defaultValue={c.targetLoadMinPct}
                      onBlur={(e) => {
                        const next = Number(e.target.value);
                        if (Number.isFinite(next) && next !== c.targetLoadMinPct) {
                          void updateContainerSpec(c.code, { targetLoadMinPct: next });
                        }
                      }}
                      className="num h-8 w-20 rounded-lg border border-line bg-card px-2 font-mono disabled:opacity-60"
                    />
                  </td>
                  <td className="px-3 py-3">
                    <input
                      type="number"
                      disabled={!canEditMaster}
                      key={`${c.code}-end-${c.endMaxSharePct}`}
                      defaultValue={c.endMaxSharePct}
                      onBlur={(e) => {
                        const next = Number(e.target.value);
                        if (Number.isFinite(next) && next !== c.endMaxSharePct) {
                          void updateContainerSpec(c.code, { endMaxSharePct: next });
                        }
                      }}
                      className="num h-8 w-20 rounded-lg border border-line bg-card px-2 font-mono disabled:opacity-60"
                    />
                  </td>
                  <td className="num px-3 py-3 font-mono">{c.unitLengthLoadKgPerM}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {tab === 'parts' && (
        <Card className="overflow-hidden">
          <div className="border-b border-line bg-accent-soft/50 px-4 py-2 text-[11px] text-accent-strong">
            注：长/宽/高与净重唯一来源于研发 KD-BOM（只读引用），本菜单维护承重等级 A-D、允许姿态、优先级与危规扩展属性。
          </div>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-line bg-canvas/70 text-muted">
              <tr>
                <th className="px-4 py-3 font-medium">零件号</th>
                <th className="px-3 py-3 font-medium">零件名称</th>
                <th className="px-3 py-3 font-medium">品牌 / 模式</th>
                <th className="px-3 py-3 font-medium">KD-BOM 尺寸(mm) / 净重</th>
                <th className="px-3 py-3 font-medium">承重等级</th>
                <th className="px-3 py-3 font-medium">最大承压 (kg)</th>
                <th className="px-3 py-3 font-medium">危规属性</th>
              </tr>
            </thead>
            <tbody>
              {parts.map((pt) => (
                <tr key={pt.partNo} className="border-b border-line/60">
                  <td className="num px-4 py-2.5 font-mono font-semibold text-ink">{pt.partNo}</td>
                  <td className="px-3 py-2.5 text-ink">{pt.partName}</td>
                  <td className="px-3 py-2.5 text-ink-soft">
                    {pt.brandCode === 'GAC_AION' ? '埃安' : '传祺'} · {pt.kdMode}
                  </td>
                  <td className="num px-3 py-2.5 font-mono text-ink-soft">
                    {pt.lengthMm}×{pt.widthMm}×{pt.heightMm} / {pt.netWeightKg}kg
                  </td>
                  <td className="px-3 py-2.5 font-mono font-semibold">{pt.bearingLevel}</td>
                  <td className="num px-3 py-2.5 font-mono">{pt.maxLoadOnTopKg ?? '--'}</td>
                  <td className="px-3 py-2.5">
                    {pt.isHazmat ? (
                      <span className="rounded bg-bad-soft px-2 py-0.5 font-semibold text-bad">
                        {pt.hazmatClass}类 ({pt.unNumber})
                      </span>
                    ) : (
                      <span className="text-muted">普货</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {tab === 'rules' && (
        <Card className="grid grid-cols-1 gap-4 p-5 text-xs sm:grid-cols-2">
          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-ink">通用与海运装载规则</h3>
            <label className="flex items-center justify-between rounded-lg border border-line bg-canvas/40 p-3">
              <span>空间富余时优先平铺 (flatFirst)</span>
              <input
                type="checkbox"
                disabled={!canEditMaster}
                checked={loadingRule.flatFirst}
                onChange={(e) => void updateLoadingRule({ flatFirst: e.target.checked })}
                className="accent-accent disabled:opacity-60"
              />
            </label>
            <label className="flex items-center justify-between rounded-lg border border-line bg-canvas/40 p-3">
              <span>大不压小限制 (noBigOnSmall)</span>
              <input
                type="checkbox"
                disabled={!canEditMaster}
                checked={loadingRule.noBigOnSmall}
                onChange={(e) => void updateLoadingRule({ noBigOnSmall: e.target.checked })}
                className="accent-accent disabled:opacity-60"
              />
            </label>
            <div className="flex items-center justify-between rounded-lg border border-line bg-canvas/40 p-3">
              <span>货物默认摆放空隙 (mm)</span>
              <input
                type="number"
                disabled={!canEditMaster}
                key={`gap-${loadingRule.defaultGapMm}`}
                defaultValue={loadingRule.defaultGapMm}
                onBlur={(e) => {
                  const next = Number(e.target.value);
                  if (Number.isFinite(next) && next !== loadingRule.defaultGapMm) {
                    void updateLoadingRule({ defaultGapMm: next });
                  }
                }}
                className="num h-8 w-24 rounded-lg border border-line bg-card px-2 font-mono disabled:opacity-60"
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-line bg-canvas/40 p-3">
              <span>海运防晃动空隙预警阈值 (mm)</span>
              <input
                type="number"
                disabled={!canEditMaster}
                key={`brace-${loadingRule.voidBraceWarnMm}`}
                defaultValue={loadingRule.voidBraceWarnMm}
                onBlur={(e) => {
                  const next = Number(e.target.value);
                  if (Number.isFinite(next) && next !== loadingRule.voidBraceWarnMm) {
                    void updateLoadingRule({ voidBraceWarnMm: next });
                  }
                }}
                className="num h-8 w-24 rounded-lg border border-line bg-card px-2 font-mono disabled:opacity-60"
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-line bg-canvas/40 p-3">
              <span>标准骨架车公路轴重校验级别</span>
              <select
                disabled={!canEditMaster}
                value={loadingRule.highwayAxleMode}
                onChange={(e) => void updateLoadingRule({ highwayAxleMode: e.target.value as 'WARN' | 'HARD' })}
                className="h-8 rounded-lg border border-line bg-card px-2 disabled:opacity-60"
              >
                <option value="WARN">WARN · 预警展示</option>
                <option value="HARD">HARD · 硬约束阻断</option>
              </select>
            </div>
          </div>

          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-ink">IMDG 海运危规兼容矩阵（示例）</h3>
            <div className="rounded-lg border border-line bg-canvas p-3 font-mono text-[11px] leading-6 text-ink-soft">
              <div>· 9类 (锂电池 UN3480) ↔ 3类 (易燃液体)：<b className="text-bad">NEVER (禁止同柜)</b></div>
              <div>· 9类 (锂电池) ↔ 2.1类 (易燃气体)：<b className="text-bad">NEVER (禁止同柜)</b></div>
              <div>· 9类 (锂电池) ↔ 8类 (腐蚀品)：<b className="text-warn">SEPARATE (保持间距隔离)</b></div>
              <div>· 靠门区强制约束：<b className="text-info">靠柜门侧且严禁被普货压覆</b></div>
            </div>
          </div>
        </Card>
      )}

      {tab === 'repack' && (
        <Card className="grid grid-cols-1 gap-3 p-5 text-xs sm:grid-cols-3">
          {[
            { key: 'minSupportRatioPct', label: '支承率下限 (%)' },
            { key: 'maxCenterOffsetPct', label: '支承对中度上限 (%)' },
            { key: 'endWeightPassPct', label: '轴向配重通过上限 (%)' },
            { key: 'endWeightTolPct', label: '轴向配重容忍上限 (%)' },
            { key: 'cogXPassPct', label: '重心纵向偏移通过 (%)' },
            { key: 'cogXTolPct', label: '重心纵向偏移容忍 (%)' },
            { key: 'cogYPassPct', label: '重心横向偏移通过 (%)' },
            { key: 'cogYTolPct', label: '重心横向偏移容忍 (%)' },
            { key: 'maxRepackRounds', label: '单柜最大重排上限' },
          ].map((f) => (
            <div key={f.key} className="rounded-lg border border-line bg-canvas/40 p-3">
              <div className="font-semibold text-ink-soft">{f.label}</div>
              <input
                type="number"
                disabled={!canEditMaster}
                key={`${f.key}-${repackConfig[f.key as keyof typeof repackConfig]}`}
                defaultValue={repackConfig[f.key as keyof typeof repackConfig]}
                onBlur={(e) => {
                  const next = Number(e.target.value);
                  if (Number.isFinite(next) && next !== repackConfig[f.key as keyof typeof repackConfig]) {
                    void updateRepackConfig({ [f.key]: next });
                  }
                }}
                className="num mt-1.5 h-8 w-full rounded-lg border border-line bg-card px-2.5 font-mono disabled:opacity-60"
              />
            </div>
          ))}
        </Card>
      )}

      {tab === 'ocean' && (
        <Card className="overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-line bg-canvas/70 text-muted">
              <tr>
                <th className="px-4 py-3 font-medium">目的国</th>
                <th className="px-3 py-3 font-medium">船司</th>
                <th className="px-3 py-3 font-medium">VGM 限重覆盖 (kg)</th>
                <th className="px-3 py-3 font-medium">允许拼柜</th>
                <th className="px-3 py-3 font-medium">[P2] 车身平架上方叠放</th>
                <th className="px-4 py-3 font-medium">熏蒸与海运提示</th>
              </tr>
            </thead>
            <tbody>
              {oceanRules.map((r) => (
                <tr key={r.id} className="border-b border-line/60">
                  <td className="px-4 py-3 font-semibold text-ink">
                    {r.destCountryName} ({r.destCountry})
                  </td>
                  <td className="px-3 py-3 font-mono text-ink-soft">{r.shippingLine}</td>
                  <td className="num px-3 py-3 font-mono font-semibold text-accent-strong">
                    {r.maxVgmOverrideKg?.toLocaleString() ?? '按柜型默认'}
                  </td>
                  <td className="px-3 py-3">{r.allowCoLoad ? '允许' : '禁止'}</td>
                  <td className="px-3 py-3">{r.allowAboveRack ? '允许' : '禁止'}</td>
                  <td className="px-4 py-3 text-ink-soft">{r.ippcWoodNotice}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {tab === 'p2-rack' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <Card className="p-4 lg:col-span-2">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                <Layers className="h-4 w-4 text-accent-strong" />
                SKD/CKD 工装铁架内外槽 3D 预演 (复用原生 40HQ 骨架集装箱模型)
              </div>
              <label className="flex items-center gap-2 text-xs font-medium text-ink-soft">
                <input
                  type="checkbox"
                  checked={allowAboveRack}
                  onChange={(e) => setAllowAboveRack(e.target.checked)}
                  className="accent-accent"
                />
                目的国允许车架平架上方叠货 (步骤 7)
              </label>
            </div>
            <RackSlots3DScene showOuter={allowAboveRack} />
          </Card>

          <Card className="space-y-3 p-4 text-xs">
            <h3 className="text-sm font-semibold text-ink">四层解耦引擎结构（P2 预留）</h3>
            <div className="rounded-lg border border-line bg-canvas p-2.5 text-ink-soft">
              <b className="text-ink">1. 局部坐标几何：</b> 工装架外廓 4900×2020×1530mm，内槽(蓝) + 外槽(绿/琥珀)
            </div>
            <div className="rounded-lg border border-line bg-canvas p-2.5 text-ink-soft">
              <b className="text-ink">2. 姿态矩阵：</b> 支持正向/反向/倾斜，仅变换刚体矩阵，槽位集共用
            </div>
            <div className="rounded-lg border border-line bg-canvas p-2.5 text-ink-soft">
              <b className="text-ink">3. 柜级槽位校验：</b> 12032 - 150(头) - 200(门) - 100(间隙) = 11582mm ≥ 2×4900mm (通过)
            </div>
            <div className="rounded-lg border border-line bg-canvas p-2.5 text-ink-soft">
              <b className="text-ink">4. 柜型与目的国裁剪：</b> 意大利/柬埔寨允许顶架放货，20GP/40GP 按净高实时裁剪外槽高度
            </div>
          </Card>
        </div>
      )}

      {tab === 'packaging' && (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          {[
            { name: '方案 1 · 成本最优', box: '800×600×520mm 瓦楞箱', pcs: '12 件/箱', rate: '81.2%', cost: '¥ 14.8 / 件', rec: false },
            { name: '方案 2 · 不良率最低', box: '820×620×540mm 围板箱+EPE内衬', pcs: '10 件/箱', rate: '79.5%', cost: '¥ 18.2 / 件', rec: true },
            { name: '方案 3 · 装载率最高', box: '1100×750×600mm 模数托箱', pcs: '18 件/箱', rate: '88.6%', cost: '¥ 16.5 / 件', rec: false },
          ].map((s) => (
            <Card key={s.name} className={`p-4 text-xs ${s.rec ? '!border-ok ring-2 ring-ok/15' : ''}`}>
              <div className="flex items-center justify-between font-semibold text-ink">
                <span className="flex items-center gap-1.5">
                  <Package className="h-4 w-4 text-accent-strong" /> {s.name}
                </span>
                {s.rec && (
                  <span className="inline-flex items-center gap-1 rounded bg-ok-soft px-2 py-0.5 text-[10px] font-semibold text-ok">
                    <CheckCircle2 className="h-3 w-3" /> 推荐
                  </span>
                )}
              </div>
              <div className="mt-2.5 space-y-1 text-ink-soft">
                <div>箱型：{s.box}</div>
                <div className="num">收容数：{s.pcs} · 适配装载率：{s.rate}</div>
                <div className="num">
                  单件包装成本：<b className="text-ink">{s.cost}</b>
                </div>
              </div>
              <div className="mt-3 rounded-lg border border-line bg-canvas p-2.5 text-[11px] text-muted">
                审批流：工程师提交 → 主管审核 → 包装/物流会签锁定 → 生成 PDA 扫码 SOP 指导书
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
