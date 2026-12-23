import { describe, expect, it } from 'vitest';
import page from './pages/Workbench3DPage.tsx?raw';

describe('rule trace presentation boundary', () => {
  it('does not directly render locale-independent producer text', () => {
    expect(page).not.toContain('ruleName: r.ruleName');
    expect(page).not.toContain('{r.action}');
    expect(page).not.toContain('{p.vetoReason}</div>');
  });
});

import { displayRuleTrace, isNoFeasibleTrace } from './ruleTraceDisplay';
import type { RuleTraceEvent } from './types';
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
