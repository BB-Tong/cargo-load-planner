import { OrbitControls } from '@react-three/drei';
import { Canvas } from '@react-three/fiber';
import { CheckCircle2, Layers, Package } from 'lucide-react';
import { useMemo, useState } from 'react';
import { createVehicle } from '../../domain/presets';
import { useI18n, type MessageKey } from '../../i18n';
import { Lighting } from '../../scene/Lighting';
import { VehicleModel } from '../../scene/VehicleModel';
import { toThree } from '../../scene/coords';
import { MATERIALS, glass, solid } from '../../scene/materials';
import { CBox, CLines, boxEdgePoints } from '../../scene/prims';
import { Card } from '../../ui/common/Card';
import { SegmentedControl } from '../../ui/common/fields';
import { useSmartPackStore } from '../store';
import type { RepackConfig } from '../types';

const MAT_BODY = glass('#64748b', 0.35);
const MAT_INNER_A = solid('#1e40af', 0.65);
const MAT_INNER_B = solid('#0284c7', 0.65);
const MAT_OUTER_A = solid('#15803d', 0.65);
const MAT_OUTER_B = solid('#f59e0b', 0.65);
const MAT_OUTER_C = solid('#0d9488', 0.65);

const REPACK_FIELDS: Array<{ key: keyof RepackConfig; labelKey: MessageKey }> = [
  { key: 'minSupportRatioPct', labelKey: 'sp.master.repackLabel.minSupportRatioPct' },
  { key: 'maxCenterOffsetPct', labelKey: 'sp.master.repackLabel.maxCenterOffsetPct' },
  { key: 'endWeightPassPct', labelKey: 'sp.master.repackLabel.endWeightPassPct' },
  { key: 'endWeightTolPct', labelKey: 'sp.master.repackLabel.endWeightTolPct' },
  { key: 'cogXPassPct', labelKey: 'sp.master.repackLabel.cogXPassPct' },
  { key: 'cogXTolPct', labelKey: 'sp.master.repackLabel.cogXTolPct' },
  { key: 'cogYPassPct', labelKey: 'sp.master.repackLabel.cogYPassPct' },
  { key: 'cogYTolPct', labelKey: 'sp.master.repackLabel.cogYTolPct' },
  { key: 'maxRepackRounds', labelKey: 'sp.master.repackLabel.maxRepackRounds' },
];

function RackSlots3DScene({ showOuter }: { showOuter: boolean }) {
  const { t } = useI18n();
  const vehicle = useMemo(() => {
    const v = createVehicle('container-40hc', 'p2-rack');
    v.name = t('sp.master.rackSceneName');
    return v;
  }, [t]);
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
  const { t } = useI18n();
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

  const packagingOptions = [
    {
      name: t('sp.master.pkgPlan1Name'),
      box: t('sp.master.pkgPlan1Box'),
      pcs: t('sp.master.pkgPlan1Pcs'),
      rate: '81.2%',
      cost: t('sp.master.pkgPlan1Cost'),
      rec: false,
    },
    {
      name: t('sp.master.pkgPlan2Name'),
      box: t('sp.master.pkgPlan2Box'),
      pcs: t('sp.master.pkgPlan2Pcs'),
      rate: '79.5%',
      cost: t('sp.master.pkgPlan2Cost'),
      rec: true,
    },
    {
      name: t('sp.master.pkgPlan3Name'),
      box: t('sp.master.pkgPlan3Box'),
      pcs: t('sp.master.pkgPlan3Pcs'),
      rate: '88.6%',
      cost: t('sp.master.pkgPlan3Cost'),
      rec: false,
    },
  ];

  return (
    <div className="space-y-3">
      {!canEditMaster && (
        <Card className="border-info/30 bg-info-soft/40 px-4 py-2 text-xs text-ink">
          {t('sp.master.readOnlyBanner')}
        </Card>
      )}
      <Card className="flex flex-wrap items-center justify-between gap-2 p-3.5">
        <SegmentedControl<'containers' | 'parts' | 'rules' | 'repack' | 'ocean' | 'p2-rack' | 'packaging'>
          size="md"
          label={t('sp.master.tabsLabel')}
          value={tab}
          onChange={setTab}
          options={[
            { value: 'containers', label: t('sp.master.tabContainers') },
            { value: 'parts', label: t('sp.master.tabParts') },
            { value: 'rules', label: t('sp.master.tabRules') },
            { value: 'repack', label: t('sp.master.tabRepack') },
            { value: 'ocean', label: t('sp.master.tabOcean') },
            { value: 'p2-rack', label: t('sp.master.tabP2Rack') },
            { value: 'packaging', label: t('sp.master.tabPackaging') },
          ]}
        />
      </Card>

      {tab === 'containers' && (
        <Card className="overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-line bg-canvas/70 text-muted">
              <tr>
                <th className="px-4 py-3 font-medium">{t('sp.master.colContainerCode')}</th>
                <th className="px-3 py-3 font-medium">{t('sp.master.colInnerDims')}</th>
                <th className="px-3 py-3 font-medium">{t('sp.master.colDoorDims')}</th>
                <th className="px-3 py-3 font-medium">{t('sp.master.colVolumeTareVgm')}</th>
                <th className="px-3 py-3 font-medium">{t('sp.master.colTargetLoadMin')}</th>
                <th className="px-3 py-3 font-medium">{t('sp.master.colEndMaxShare')}</th>
                <th className="px-3 py-3 font-medium">{t('sp.master.colUnitLengthLoad')}</th>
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
            {t('sp.master.partsNote')}
          </div>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-line bg-canvas/70 text-muted">
              <tr>
                <th className="px-4 py-3 font-medium">{t('sp.master.colPartNo')}</th>
                <th className="px-3 py-3 font-medium">{t('sp.master.colPartName')}</th>
                <th className="px-3 py-3 font-medium">{t('sp.master.colBrandMode')}</th>
                <th className="px-3 py-3 font-medium">{t('sp.master.colBomDimsWeight')}</th>
                <th className="px-3 py-3 font-medium">{t('sp.master.colBearingLevel')}</th>
                <th className="px-3 py-3 font-medium">{t('sp.master.colMaxLoadOnTop')}</th>
                <th className="px-3 py-3 font-medium">{t('sp.master.colHazmatAttr')}</th>
              </tr>
            </thead>
            <tbody>
              {parts.map((pt) => (
                <tr key={pt.partNo} className="border-b border-line/60">
                  <td className="num px-4 py-2.5 font-mono font-semibold text-ink">{pt.partNo}</td>
                  <td className="px-3 py-2.5 text-ink">{pt.partName}</td>
                  <td className="px-3 py-2.5 text-ink-soft">
                    {t(`sp.brandShort.${pt.brandCode}`)} · {pt.kdMode}
                  </td>
                  <td className="num px-3 py-2.5 font-mono text-ink-soft">
                    {pt.lengthMm}×{pt.widthMm}×{pt.heightMm} / {pt.netWeightKg}kg
                  </td>
                  <td className="px-3 py-2.5 font-mono font-semibold">{pt.bearingLevel}</td>
                  <td className="num px-3 py-2.5 font-mono">{pt.maxLoadOnTopKg ?? '--'}</td>
                  <td className="px-3 py-2.5">
                    {pt.isHazmat ? (
                      <span className="rounded bg-bad-soft px-2 py-0.5 font-semibold text-bad">
                        {t('sp.master.hazmatClassTag', {
                          cls: pt.hazmatClass ?? '',
                          un: pt.unNumber ?? '',
                        })}
                      </span>
                    ) : (
                      <span className="text-muted">{t('sp.master.generalCargo')}</span>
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
            <h3 className="text-sm font-semibold text-ink">{t('sp.master.rulesTitle')}</h3>
            <label className="flex items-center justify-between rounded-lg border border-line bg-canvas/40 p-3">
              <span>{t('sp.master.ruleFlatFirst')}</span>
              <input
                type="checkbox"
                disabled={!canEditMaster}
                checked={loadingRule.flatFirst}
                onChange={(e) => void updateLoadingRule({ flatFirst: e.target.checked })}
                className="accent-accent disabled:opacity-60"
              />
            </label>
            <label className="flex items-center justify-between rounded-lg border border-line bg-canvas/40 p-3">
              <span>{t('sp.master.ruleNoBigOnSmall')}</span>
              <input
                type="checkbox"
                disabled={!canEditMaster}
                checked={loadingRule.noBigOnSmall}
                onChange={(e) => void updateLoadingRule({ noBigOnSmall: e.target.checked })}
                className="accent-accent disabled:opacity-60"
              />
            </label>
            <div className="flex items-center justify-between rounded-lg border border-line bg-canvas/40 p-3">
              <span>{t('sp.master.ruleDefaultGap')}</span>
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
              <span>{t('sp.master.ruleVoidBraceWarn')}</span>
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
              <span>{t('sp.master.ruleHighwayAxleMode')}</span>
              <select
                disabled={!canEditMaster}
                value={loadingRule.highwayAxleMode}
                onChange={(e) => void updateLoadingRule({ highwayAxleMode: e.target.value as 'WARN' | 'HARD' })}
                className="h-8 rounded-lg border border-line bg-card px-2 disabled:opacity-60"
              >
                <option value="WARN">{t('sp.master.highwayAxleWarn')}</option>
                <option value="HARD">{t('sp.master.highwayAxleHard')}</option>
              </select>
            </div>
          </div>

          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-ink">{t('sp.master.hazmatMatrixTitle')}</h3>
            <div className="rounded-lg border border-line bg-canvas p-3 font-mono text-[11px] leading-6 text-ink-soft">
              <div>{t('sp.master.matrixRule1')}<b className="text-bad">{t('sp.master.matrixNever')}</b></div>
              <div>{t('sp.master.matrixRule2')}<b className="text-bad">{t('sp.master.matrixNever')}</b></div>
              <div>{t('sp.master.matrixRule3')}<b className="text-warn">{t('sp.master.matrixSeparate')}</b></div>
              <div>{t('sp.master.matrixDoorRule')}<b className="text-info">{t('sp.master.matrixDoorValue')}</b></div>
            </div>
          </div>
        </Card>
      )}

      {tab === 'repack' && (
        <Card className="grid grid-cols-1 gap-3 p-5 text-xs sm:grid-cols-3">
          {REPACK_FIELDS.map((f) => (
            <div key={f.key} className="rounded-lg border border-line bg-canvas/40 p-3">
              <div className="font-semibold text-ink-soft">{t(f.labelKey)}</div>
              <input
                type="number"
                disabled={!canEditMaster}
                key={`${f.key}-${repackConfig[f.key]}`}
                defaultValue={repackConfig[f.key]}
                onBlur={(e) => {
                  const next = Number(e.target.value);
                  if (Number.isFinite(next) && next !== repackConfig[f.key]) {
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
                <th className="px-4 py-3 font-medium">{t('sp.master.colDestination')}</th>
                <th className="px-3 py-3 font-medium">{t('sp.master.colShippingLine')}</th>
                <th className="px-3 py-3 font-medium">{t('sp.master.colVgmOverride')}</th>
                <th className="px-3 py-3 font-medium">{t('sp.master.colAllowCoLoad')}</th>
                <th className="px-3 py-3 font-medium">{t('sp.master.colAllowAboveRack')}</th>
                <th className="px-4 py-3 font-medium">{t('sp.master.colWoodNotice')}</th>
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
                    {r.maxVgmOverrideKg?.toLocaleString() ?? t('sp.master.oceanDefaultVgm')}
                  </td>
                  <td className="px-3 py-3">
                    {r.allowCoLoad ? t('sp.master.allowed') : t('sp.master.forbidden')}
                  </td>
                  <td className="px-3 py-3">
                    {r.allowAboveRack ? t('sp.master.allowed') : t('sp.master.forbidden')}
                  </td>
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
                {t('sp.master.p2RackTitle')}
              </div>
              <label className="flex items-center gap-2 text-xs font-medium text-ink-soft">
                <input
                  type="checkbox"
                  checked={allowAboveRack}
                  onChange={(e) => setAllowAboveRack(e.target.checked)}
                  className="accent-accent"
                />
                {t('sp.master.p2RackAllowAbove')}
              </label>
            </div>
            <RackSlots3DScene showOuter={allowAboveRack} />
          </Card>

          <Card className="space-y-3 p-4 text-xs">
            <h3 className="text-sm font-semibold text-ink">{t('sp.master.p2RackEngineTitle')}</h3>
            <div className="rounded-lg border border-line bg-canvas p-2.5 text-ink-soft">
              <b className="text-ink">{t('sp.master.p2Engine1Label')}</b> {t('sp.master.p2Engine1Text')}
            </div>
            <div className="rounded-lg border border-line bg-canvas p-2.5 text-ink-soft">
              <b className="text-ink">{t('sp.master.p2Engine2Label')}</b> {t('sp.master.p2Engine2Text')}
            </div>
            <div className="rounded-lg border border-line bg-canvas p-2.5 text-ink-soft">
              <b className="text-ink">{t('sp.master.p2Engine3Label')}</b> {t('sp.master.p2Engine3Text')}
            </div>
            <div className="rounded-lg border border-line bg-canvas p-2.5 text-ink-soft">
              <b className="text-ink">{t('sp.master.p2Engine4Label')}</b> {t('sp.master.p2Engine4Text')}
            </div>
          </Card>
        </div>
      )}

      {tab === 'packaging' && (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          {packagingOptions.map((s) => (
            <Card key={s.name} className={`p-4 text-xs ${s.rec ? '!border-ok ring-2 ring-ok/15' : ''}`}>
              <div className="flex items-center justify-between font-semibold text-ink">
                <span className="flex items-center gap-1.5">
                  <Package className="h-4 w-4 text-accent-strong" /> {s.name}
                </span>
                {s.rec && (
                  <span className="inline-flex items-center gap-1 rounded bg-ok-soft px-2 py-0.5 text-[10px] font-semibold text-ok">
                    <CheckCircle2 className="h-3 w-3" /> {t('sp.master.pkgRecommended')}
                  </span>
                )}
              </div>
              <div className="mt-2.5 space-y-1 text-ink-soft">
                <div>{t('sp.master.pkgBoxType', { box: s.box })}</div>
                <div className="num">{t('sp.master.pkgPackCount', { pcs: s.pcs, rate: s.rate })}</div>
                <div className="num">
                  {t('sp.master.pkgUnitCost')}
                  <b className="text-ink">{s.cost}</b>
                </div>
              </div>
              <div className="mt-3 rounded-lg border border-line bg-canvas p-2.5 text-[11px] text-muted">
                {t('sp.master.pkgApprovalFlow')}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
