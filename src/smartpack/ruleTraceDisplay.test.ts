import { describe, expect, it } from 'vitest';
import page from './pages/Workbench3DPage.tsx?raw';

describe('rule trace presentation boundary', () => {
  it('does not directly render locale-independent producer text', () => {
    expect(page).not.toContain('ruleName: r.ruleName');
    expect(page).not.toContain('{r.action}');
    expect(page).not.toContain('{p.vetoReason}</div>');
  });
});

import { displayRuleTrace, displayVetoReason, findVetoReasonEvent, isNoFeasibleTrace } from './ruleTraceDisplay';
import {
  OPERATIONAL_SNAPSHOT_KEY,
  formatPlanBlockerReasons,
  resolveFrozenIppcTraceContext,
  strategyLabelForDisplay,
} from './pages/Workbench3DPage';
import {
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_OCEAN_RULES,
  SEED_REPACK_CONFIG,
  createInitialSeedState,
} from './seedData';
import type { LoadingPlanCandidate, RuleTraceEvent } from './types';
const legacy: RuleTraceEvent = { seq: 7, stepNo: 10, ruleNo: null, ruleName: '第10步综合评价', action: '无可行方案：存在 12 个未装托盘；第 2 柜（40HQ）：FLOOR_LOAD 地板集中载荷(3200 kg/m，要求 ≤ 3000 kg/m)', result: 'TRIGGERED' };
describe('compatible display metadata', () => {
  it('preserves legacy subcode, container, actual and limit without CJK', () => {
    const text = displayRuleTrace(legacy, 'en').action;
    for (const token of ['12', '2', '40HQ', 'FLOOR_LOAD', '3200 kg/m', '3000 kg/m']) expect(text).toContain(token);
    expect(text).not.toMatch(/[\u3400-\u9fff]/);
    expect(isNoFeasibleTrace(legacy)).toBe(true);
  });
  it('reads additive JSON and leaves old fields and language-independent input intact', () => {
    const event = { ...legacy, traceCode: 'TAIL_DOWNGRADE', params: {volumeM3: 12.5, weightKg: 900} };
    const before = JSON.stringify(event);
    expect(displayRuleTrace(JSON.parse(before), 'en').action).toContain('12.5 m³ / 900 kg');
    expect(displayRuleTrace(event, 'zh').action).toBe(legacy.action);
    displayRuleTrace(event, 'en');
    expect(JSON.stringify(event)).toBe(before);
  });
  it('locates unknown legacy records without pretending to translate', () => {
    const event = { ...legacy, seq: 89, ruleNo: 17, action: '未知历史规则' };
    const view = displayRuleTrace(event, 'en');
    expect(view.name).toContain('17'); expect(view.name).toContain('89');
    expect(view.action).toContain('original record');
    expect(view.name + view.action).not.toMatch(/[\u3400-\u9fff]/);
    expect(event.action).toBe('未知历史规则');
  });
});

describe('producer template inventory', () => {
  const cases = [
    ['校验 23 个装柜单元齐套与门框通过性', '23'],
    ['P1 阶段无车架对象，直通跳过', 'skipped'],
    ['主选柜型 40HQ，理论预估柜数 N0 = 3', '40HQ'],
    ['危险品 5 托与普货隔离独立算柜', '5'],
    ['20GP 试装触发硬约束失败，回退主选柜型 40HQ', '40HQ'],
    ['剩余货物 12.5m³ / 900kg 降型为 20GP', '12.5'],
    ['两端配重 55.5%，触发重货居中调整', '55.5'],
    ['危险品已布置在靠门优先查验区且上方无压货', 'Hazardous'],
    ['已生成 3 柜由内到外/由下到上作业步骤', '3'],
    ['柜当量多出 ≥2 TEU (8 vs 4) 且装载率提升不足 3pp，触发第10步否决条款', '8 vs 4'],
    ['加权装载率 80% · 最低柜 70% · 当量 4 TEU，设为系统推荐', '80%'],
  ];
  for (const [action, token] of cases) it(action, () => {
    const event = { ...legacy, action };
    const before = JSON.stringify(event);
    const view = displayRuleTrace(event, 'en');
    expect(view.action).toContain(token);
    expect(view.name + view.action).not.toMatch(/[\u3400-\u9fff]/);
    expect(displayRuleTrace(event, 'zh').action).toBe(action);
    expect(JSON.stringify(event)).toBe(before);
  });
  it('prefers structured historical diagnostics to legacy text', () => {
    const view = displayRuleTrace({...legacy,traceCode:'NO_FEASIBLE',params:{unplacedCount:9,diagnostics:[{containerSeq:4,containerCode:'20GP',failures:[{code:'FLOOR_LOAD',label:'地板集中载荷',actualText:'4000 kg/m',thresholdText:'≤ 2000 kg/m',status:'FAIL',actualValue:4000,thresholdValue:2000}]}]}},'en');
    for (const token of ['9','4','20GP','FLOOR_LOAD','4000 kg/m','2000 kg/m']) expect(view.action).toContain(token);
    expect(view.action).not.toMatch(/[\u3400-\u9fff]/);
  });
});

it('keeps recognizable diagnostics when an old compound reason contains an unknown fragment', () => {
  const view = displayRuleTrace({...legacy,action:legacy.action+'；未知检查 XYZ_17 77 mm'},'en');
  for(const token of ['FLOOR_LOAD','3200 kg/m','3000 kg/m','XYZ_17','77 mm','event 7','original record']) expect(view.action).toContain(token);
  expect(view.action).not.toMatch(/[\u3400-\u9fff]/);
});

describe('G review regression: composite boundaries and malformed metadata', () => {
  it('retains container boundaries and each check in order', () => {
    const action = '硬约束失败，不参与推荐与作业输出：第 1 柜（40HQ）：FLOOR_LOAD 地板集中载荷(25000 kg/m，要求 ≤ 4500 kg/m)、PAYLOAD 载重(28000 kg，要求 ≤ 25000 kg)；第 2 柜（40HQ）：FLOOR_LOAD 地板集中载荷(5000 kg/m，要求 ≤ 4500 kg/m)';
    const view = displayRuleTrace({...legacy,action}, 'en').action;
    expect(view).toMatch(/Container 1 \(40HQ\): FLOOR_LOAD[^;]*25000 kg\/m[^;]*4500 kg\/m/);
    expect(view).toMatch(/PAYLOAD[^;]*28000 kg[^;]*25000 kg/);
    expect(view).toMatch(/Container 2 \(40HQ\): FLOOR_LOAD[^;]*5000 kg\/m[^;]*4500 kg\/m/);
  });
  it('uses only English system separators in unplaced composite diagnostics', () => {
    expect(displayRuleTrace(legacy,'en').action).not.toMatch(/[\u3000-\u303f\uff00-\uffef]/u);
  });
  for (const diagnostics of [[null], [{}], [{containerSeq:1,containerCode:'40HQ',failures:[null]}], []]) {
    it(`falls back safely for ${JSON.stringify(diagnostics)}`, () => {
      const event = {...legacy,params:{diagnostics}} as unknown as RuleTraceEvent;
      expect(() => displayRuleTrace(event,'en')).not.toThrow();
      expect(displayRuleTrace(event,'en').action).toContain('3200 kg/m');
    });
  }
  it('falls back to legacy diagnostics when any structured entry is malformed', () => {
    const event = {...legacy,params:{diagnostics:[null,{containerSeq:4,containerCode:'20GP',failures:[{code:'FLOOR_LOAD',label:'地板集中载荷',actualText:'4000 kg/m',thresholdText:'≤ 2000 kg/m'}]}]}} as unknown as RuleTraceEvent;
    const text = displayRuleTrace(event,'en').action;
    expect(text).toContain('Container 2 (40HQ)');
    expect(text).toContain('3200 kg/m');
    expect(text).not.toContain('4000 kg/m');
  });
  it('falls back safely when structured failures lose required metadata', () => {
    const event = {...legacy,params:{diagnostics:[{containerSeq:1,containerCode:'40HQ',failures:[{code:'FLOOR_LOAD',actualText:'4000 kg/m',thresholdText:'≤ 3500 kg/m'}]}]}} as unknown as RuleTraceEvent;
    expect(() => displayRuleTrace(event,'en')).not.toThrow();
    expect(displayRuleTrace(event,'en').action).toContain('3200 kg/m');
  });
  it('retains END_WEIGHT nested label and actual groups across containers', () => {
    const action = '硬约束失败，不参与推荐与作业输出：第 1 柜（40HQ）：END_WEIGHT 轴向两端配重比(3段)(55% (33 / 33 / 34)%，要求 ≤50% 通过 / ≤55% 容忍)、FLOOR_LOAD 地板集中载荷(4500 kg/m，要求 ≤ 3000 kg/m)；第 2 柜（20GP）：PAYLOAD 载重(28000 kg，要求 ≤ 25000 kg)';
    const text = displayRuleTrace({...legacy,action},'en').action;
    expect(text).toContain('Container 1 (40HQ): END_WEIGHT Axial End Weight Ratio (3 Segments)(55% (33 / 33 / 34)%, ≤50% pass / ≤55% tolerate)');
    expect(text).toContain('FLOOR_LOAD Floor Load(4500 kg/m, ≤ 3000 kg/m)');
    expect(text).toContain('Container 2 (20GP): PAYLOAD Max Payload(28000 kg, ≤ 25000 kg)');
    expect(text).not.toMatch(/[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u);
  });
  it('normalizes full-width punctuation while retaining unknown check evidence', () => {
    const action = '无可行方案：第 1 柜（40HQ）：FUTURE_CHK 未知规则(实测：3 kg，要求 ≤ 1 kg)';
    const text = displayRuleTrace({...legacy,action},'en').action;
    for (const token of ['FUTURE_CHK','3 kg','≤ 1 kg']) expect(text).toContain(token);
    expect(text).not.toMatch(/[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u);
  });
});

for (const prefix of ["无可行方案：", "硬约束失败，不参与推荐与作业输出："]) {
  it(`keeps nested labels and unknown check evidence: ${prefix}`, () => {
    const action = prefix + "第 1 柜（40HQ）：END_WEIGHT 两端配重(前、中、后)(55%，要求 ≤ 50%)、FUTURE_CHK 未知规则(3 kg，要求 ≤ 1 kg)；第 2 柜（40HQ）：FLOOR_LOAD 地板集中载荷(5000 kg/m，要求 ≤ 4500 kg/m)";
    const event = {...legacy, action};
    const text = displayRuleTrace(event, "en").action;
    expect(text).toMatch(/END_WEIGHT.*55%.*≤ 50%.*FUTURE_CHK.*3 kg.*≤ 1 kg.*Container 2.*5000 kg\/m.*≤ 4500 kg\/m/);
    expect(text).not.toMatch(/[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u);
    expect(displayRuleTrace(event, "zh").action).toBe(action);
  });
}

describe('G4 BRACE system translation and verified IPPC tenant notice', () => {
  const ippcNotice = '木质托盘须加盖 IPPC 熏蒸标识';
  const braceEvent = (over: Partial<RuleTraceEvent> = {}): RuleTraceEvent => ({
    seq: 41,
    stepNo: 8,
    ruleNo: null,
    ruleName: '海运防晃加固预警',
    containerSeq: 1,
    action: ippcNotice,
    result: 'WARN',
    ...over,
  });
  const verifiedContext = {
    frozenIppcNotices: [{ containerSeq: 1, containerCode: '40HQ', notice: ippcNotice }],
  };
  it('still translates system BRACE templates and preserves only verified frozen IPPC notices', () => {
    const system = displayRuleTrace(
      braceEvent({ action: '横向存在 200mm 空隙，建议填充充气袋/防撞泡沫板' }),
      'en',
    );
    expect(system.name).toBe('Ocean bracing warning');
    expect(system.action).toContain('200');
    expect(system.action).toMatch(/Side gap/);
    expect(system.action).not.toMatch(/[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u);

    const verified = displayRuleTrace(braceEvent(), 'en', verifiedContext);
    expect(verified.name).toBe('Ocean bracing warning');
    expect(verified.action).toBe(ippcNotice);
  });
  it('does not exempt unknown BRACE text or IPPC text lacking same-container frozen evidence', () => {
    const unknown = displayRuleTrace(braceEvent({ action: '任意未知中文加固提示' }), 'en');
    expect(unknown.action).not.toContain('任意未知中文加固提示');
    expect(unknown.action).toContain('original record is retained');
    expect(unknown.name).toContain('event 41');

    for (const context of [
      undefined,
      { frozenIppcNotices: [] },
      { frozenIppcNotices: [{ containerSeq: 2, containerCode: '40HQ', notice: ippcNotice }] },
      { frozenIppcNotices: [{ containerSeq: 1, containerCode: '40HQ', notice: `${ippcNotice}（旧）` }] },
    ]) {
      const view = displayRuleTrace(braceEvent(), 'en', context as any);
      expect(view.action).not.toBe(ippcNotice);
      expect(view.action).not.toContain('IPPC 熏蒸');
      expect(view.action).toContain('original record is retained');
      expect(view.name).toContain('event 41');
    }
  });
  it('keeps zh BRACE original wording unchanged', () => {
    const event = braceEvent();
    expect(displayRuleTrace(event, 'zh')).toEqual({ name: event.ruleName, action: ippcNotice });
  });
});

describe('G6 compare veto reason location and retention', () => {
  const unknownReason = '未知否决原因：柜型超限（旧记录）';
  const vetoEvent: RuleTraceEvent = {
    seq: 77,
    stepNo: 10,
    ruleNo: 23,
    ruleName: '第10步否决条款',
    action: unknownReason,
    result: 'TRIGGERED',
  };
  it('prefers the matched original event for real location and retention notice', () => {
    const text = displayVetoReason(unknownReason, 'en', vetoEvent);
    expect(text).toContain('Rule 23 · event 77');
    expect(text).toContain('original record is retained');
    expect(text).not.toContain('event 0');
    expect(text).not.toMatch(/[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u);
  });
  it('shows only the known step and retention notice when the event is missing, without fabricating seq 0', () => {
    const unknown = displayVetoReason(unknownReason, 'en');
    expect(unknown).toContain('Step 10');
    expect(unknown).toContain('original record is retained');
    expect(unknown).not.toContain('event 0');
    expect(unknown).not.toMatch(/[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u);

    const known = displayVetoReason(
      '柜当量多出 ≥2 TEU (8 vs 4) 且装载率提升不足 3pp，触发第10步否决条款',
      'en',
    );
    expect(known).toContain('8');
    expect(known).toContain('4');
    expect(known).toContain('TEU');
    expect(known).not.toMatch(/\p{Script=Han}/u);
  });
  it('keeps zh veto wording unchanged with or without a matched event', () => {
    expect(displayVetoReason(unknownReason, 'zh', vetoEvent)).toBe(unknownReason);
    expect(displayVetoReason(unknownReason, 'zh')).toBe(unknownReason);
  });
});

describe('G7 English singular for count=1', () => {
  const singularCases = [
    ['校验 1 个装柜单元齐套与门框通过性', '1 loading unit'],
    ['危险品 1 托与普货隔离独立算柜', '1 hazardous pallet'],
    ['已生成 1 柜由内到外/由下到上作业步骤', '1 container'],
    [
      '无可行方案：存在 1 个未装托盘；第 1 柜（40HQ）：FLOOR_LOAD 地板集中载荷(3200 kg/m，要求 ≤ 3000 kg/m)',
      '1 unplaced pallet',
    ],
  ] as const;
  for (const [action, singular] of singularCases) {
    it(`uses singular wording for ${action.slice(0, 14)}`, () => {
      const text = displayRuleTrace({ ...legacy, action }, 'en').action;
      expect(text).toContain(singular);
      expect(text).not.toContain(`${singular}s`);
    });
  }
  it('keeps plural wording for other counts and structured scalar params', () => {
    expect(
      displayRuleTrace({ ...legacy, action: '校验 2 个装柜单元齐套与门框通过性' }, 'en').action,
    ).toContain('2 loading units');
    expect(
      displayRuleTrace({ ...legacy, traceCode: 'PRECHECK', params: { count: 1 } }, 'en').action,
    ).toContain('1 loading unit');
    expect(
      displayRuleTrace({ ...legacy, traceCode: 'SEQUENCE', params: { count: 1 } }, 'en').action,
    ).toContain('1 container');
  });
  it('leaves zh count wording unchanged', () => {
    for (const [action] of singularCases) {
      expect(displayRuleTrace({ ...legacy, action }, 'zh').action).toBe(action);
    }
  });
});

describe('G9 Chinese legacy trace retention', () => {
  it('keeps zh legacy wording verbatim including Han extension and full-width punctuation', () => {
    const action = '无可行方案：第 1 柜（40HQ）：FUTURE_CHK 旧规则𠀀：阈值≤ 1 kg，实测 3 kg！';
    const event: RuleTraceEvent = { ...legacy, ruleName: '第10步综合评价𠀀', action };
    expect(displayRuleTrace(event, 'zh')).toEqual({ name: event.ruleName, action });
    expect(displayRuleTrace(event, 'en').action).not.toMatch(/[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u);
    expect(displayRuleTrace(event, 'en').action).toContain('≤ 1 kg');
  });
  it('keeps banner codes once, Chinese labels and thresholds in zh, and localizes/singularizes en', () => {
    const blockers = [
      {
        containerId: 'c1',
        containerSeq: 1,
        containerCode: '40HQ',
        failures: [
          {
            code: 'FLOOR_LOAD',
            label: '地板集中载荷',
            actualText: '25000 kg/m',
            thresholdText: '≤ 4500 kg/m',
            status: 'FAIL' as const,
          },
          {
            code: 'VGM',
            label: 'VGM 核实总重',
            actualText: '30000 kg',
            thresholdText: '≤ 28000 kg',
            status: 'FAIL' as const,
          },
        ],
      },
    ];
    const zh = formatPlanBlockerReasons({ blockers, unplacedCount: 1, locale: 'zh' });
    expect(zh).toContain('FLOOR_LOAD 地板集中载荷(25000 kg/m / ≤ 4500 kg/m)');
    expect(zh).toContain('VGM 核实总重(30000 kg / ≤ 28000 kg)');
    expect(zh).not.toContain('VGM VGM');
    expect(zh).not.toContain('FLOOR_LOAD FLOOR_LOAD');
    expect(zh).toContain('仍有 1 个参与托盘未装入有效作业柜');

    const en = formatPlanBlockerReasons({ blockers, unplacedCount: 1, locale: 'en' });
    expect(en).toContain('FLOOR_LOAD Floor Load(25000 kg/m / ≤ 4500 kg/m)');
    expect(en).toContain('VGM Weight(30000 kg / ≤ 28000 kg)');
    expect(en).not.toContain('VGM VGM');
    expect(en).toContain('1 participating pallet not loaded');
    expect(en).not.toContain('1 participating pallets');
    expect(en).not.toMatch(/[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u);
  });
  it('localizes the English compare strategy title while keeping zh record wording', () => {
    const plan = { strategyCode: 'MAX_UTIL' as const, strategyLabel: '方案 A · 装载率极致优先' };
    expect(strategyLabelForDisplay(plan, 'en')).toBe('Plan A · Max Load');
    expect(strategyLabelForDisplay(plan, 'zh')).toBe('方案 A · 装载率极致优先');
  });
});

describe('G4 frozen same-plan/same-container IPPC evidence resolver', () => {
  const seed = createInitialSeedState();
  const basePlan = seed.plans[0];
  const operationalSnapshot = {
    schemaVersion: 1,
    containerSpecs: SEED_CONTAINERS,
    loadingRule: SEED_LOADING_RULE,
    repackConfig: SEED_REPACK_CONFIG,
    oceanRules: SEED_OCEAN_RULES,
    orders: [
      { id: 'ord-aion-001', destCountry: 'TH', shippingLine: 'COSCO' },
      { id: 'o-it', destCountry: 'IT', shippingLine: 'MSC' },
    ],
    units: seed.units,
  };
  const buildPlan = (snapshot: Record<string, unknown> | undefined): LoadingPlanCandidate =>
    ({
      ...basePlan,
      containers: basePlan.containers.map((container) =>
        container.containerSeq === 2
          ? {
              ...container,
              placements: container.placements.map((placement) => ({
                ...placement,
                orderId: 'o-it',
              })),
            }
          : container,
      ),
      strategySnapshot: {
        ...basePlan.strategySnapshot,
        ...(snapshot ? { [OPERATIONAL_SNAPSHOT_KEY]: snapshot } : {}),
      },
    }) as unknown as LoadingPlanCandidate;

  it('binds exact frozen notices per container and rejects missing evidence or another container', () => {
    const plan = buildPlan(operationalSnapshot);
    const context = resolveFrozenIppcTraceContext(plan);
    const thNotice = '木质托盘须加盖 IPPC 熏蒸标识';
    const itNotice = '欧盟 ISPM-15 熏蒸木托合规查验';
    expect(context.frozenIppcNotices).toEqual([
      { containerSeq: 1, containerCode: '40HQ', notice: thNotice },
      { containerSeq: 2, containerCode: '20GP', notice: itNotice },
    ]);

    const baseBrace = {
      seq: 41,
      stepNo: 8,
      ruleNo: null,
      ruleName: '海运防晃加固预警',
      action: thNotice,
      result: 'WARN' as const,
    };
    expect(displayRuleTrace({ ...baseBrace, containerSeq: 1 }, 'en', context).action).toBe(thNotice);
    expect(displayRuleTrace({ ...baseBrace, containerSeq: 2 }, 'en', context).action).not.toBe(
      thNotice,
    );
    expect(displayRuleTrace({ ...baseBrace }, 'en', context).action).not.toBe(thNotice);

    expect(resolveFrozenIppcTraceContext(buildPlan(undefined))).toEqual({});
    expect(
      resolveFrozenIppcTraceContext(
        buildPlan({ ...operationalSnapshot, orders: [] }),
      ),
    ).toEqual({});
  });

  it('prefers a step-10 veto event matching the exact reason and returns undefined when missing', () => {
    const reason = '未知否决原因';
    const hits: RuleTraceEvent[] = [
      { seq: 9, stepNo: 8, ruleNo: null, ruleName: 'other', action: reason, result: 'WARN' },
      {
        seq: 77,
        stepNo: 10,
        ruleNo: 23,
        ruleName: '第10步否决条款',
        action: reason,
        result: 'TRIGGERED',
      },
    ];
    expect(findVetoReasonEvent(hits, reason)?.seq).toBe(77);
    expect(findVetoReasonEvent(hits, 'missing')).toBeUndefined();
  });
});
