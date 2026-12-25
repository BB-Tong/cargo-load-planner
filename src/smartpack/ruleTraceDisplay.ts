import { getLocale, t, type Locale, type MessageKey } from '../i18n';
import { localizeBraceSuggestion, localizeCheckLabel, localizeCheckActualText, localizeCheckThresholdText } from '../i18n/smartpack';
import type { RuleTraceEvent, RuleTraceParams, RuleTraceDiagnostic } from './types';

const cjk = /\p{Script=Han}/u;
const templates = [
  { code: "PRECHECK", pattern: /^校验 (\d+) 个装柜单元齐套与门框通过性$/, fields: ["count"] },
  { code: "FRAME_SKIP", pattern: /^P1 阶段无车架对象，直通跳过$/, fields: [] },
  { code: "ESTIMATE", pattern: /^主选柜型 (.+)，理论预估柜数 N0 = (\d+)$/, fields: ["containerCode", "count"] },
  { code: "HAZMAT_SPLIT", pattern: /^危险品 (\d+) 托与普货隔离独立算柜$/, fields: ["count"] },
  { code: "TAIL_FALLBACK", pattern: /^20GP 试装触发硬约束失败，回退主选柜型 (.+)$/, fields: ["containerCode"] },
  { code: "TAIL_DOWNGRADE", pattern: /^剩余货物 ([\d.]+)m³ \/ (\d+)kg 降型为 20GP$/, fields: ["volumeM3", "weightKg"] },
  { code: "BALANCE", pattern: /^两端配重 ([\d.]+)%，触发重货居中调整$/, fields: ["sharePct"] },
  { code: "HAZMAT_DOOR", pattern: /^危险品已布置在靠门优先查验区且上方无压货$/, fields: [] },
  { code: "SEQUENCE", pattern: /^已生成 (\d+) 柜由内到外\/由下到上作业步骤$/, fields: ["count"] },
  { code: "VETO", pattern: /^柜当量多出 ≥2 TEU \(([\d.]+) vs ([\d.]+)\) 且装载率提升不足 3pp，触发第10步否决条款$/, fields: ["totalTeu", "minTeu"] },
  { code: "RECOMMENDED", pattern: /^加权装载率 ([\d.]+)% · 最低柜 ([\d.]+)% · 当量 ([\d.]+) TEU，设为系统推荐$/, fields: ["weightedLoadPct", "minCtnLoadPct", "totalTeu"] },
 ] as const;

function scalarParams(params: RuleTraceParams): Record<string, string | number> {
  return Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string | number] =>
    typeof entry[1] === 'string' || typeof entry[1] === 'number'));
}

export function isNoFeasibleTrace(event: RuleTraceEvent): boolean {
  return event.stepNo === 10 && (event.traceCode === 'NO_FEASIBLE' || event.action.startsWith('无可行方案：'));
}

function isWellFormedDiagnostic(d: unknown): d is RuleTraceDiagnostic {
  if (!d || typeof d !== 'object') return false;
  const entry = d as Partial<RuleTraceDiagnostic>;
  return (
    typeof entry.containerSeq === 'number' &&
    typeof entry.containerCode === 'string' &&
    Array.isArray(entry.failures) &&
    entry.failures.length > 0 &&
    entry.failures.every(
      (f) =>
        f !== null &&
        typeof f === 'object' &&
        typeof f.code === 'string' &&
        typeof f.label === 'string' &&
        typeof f.actualText === 'string' &&
        typeof f.thresholdText === 'string',
    )
  );
}

function diagnosticText(diagnostics: RuleTraceDiagnostic[], locale: Locale): string {
  // Empty or malformed metadata falls back to the legacy reason instead of rendering partial data.
  if (!diagnostics.every(isWellFormedDiagnostic)) return '';
  return diagnostics.map(d => t('sp.trace.DIAGNOSTIC', {
    containerSeq: d.containerSeq, containerCode: d.containerCode,
    details: d.failures.map(f => `${f.code} ${localizeCheckLabel(f, locale)}(${localizeCheckActualText(f, locale)}, ${localizeCheckThresholdText(f, locale)})`).join('; '),
  }, locale)).join('; ');
}

/** Engine separators apply only outside nested check labels and values. */
function splitDiagnostics(text: string): string[] {
  const segments: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "(" || char === "（") depth++;
    else if (char === ")" || char === "）") depth = Math.max(0, depth - 1);
    else if (depth === 0 && (char === "、" || char === "；")) {
      segments.push(text.slice(start, i));
      start = i + 1;
    }
  }
  segments.push(text.slice(start));
  return segments;
}

/** Recognize the old hard-failure grammar without consulting mutable/current checks. */
function legacyDiagnostics(text: string, locale: Locale): string {
  return splitDiagnostics(text).map(segment => segment.replace(/第 (\d+) 柜（([^）]+)）：/g, (_, seq: string, code: string) => `Container ${seq} (${code}): `)
    .replace(/([A-Z][A-Z_]+) ((?:[^()]|\([^()]*\))+)\((.*?)，要求 (.*?)\)$/g,
      (_, code: string, label: string, actualText: string, thresholdText: string) => {
        const item = { code, label, actualText, thresholdText };
        const translatedLabel = localizeCheckLabel(item, locale);
        // Numeric text is retained verbatim; only exact system tokens are translated.
        const tokens: Record<string, string> = {
          "通过": t('sp.trace.token.0', undefined, locale),
          "容忍": t('sp.trace.token.1', undefined, locale),
          "硬约束": t('sp.trace.token.2', undefined, locale),
          "预警": t('sp.trace.token.3', undefined, locale),
          "无危险品": t('sp.trace.token.4', undefined, locale),
          "危险品与普货混装": t('sp.trace.token.5', undefined, locale),
          "存在普货压顶": t('sp.trace.token.6', undefined, locale),
          "未靠门区": t('sp.trace.token.7', undefined, locale),
          "合规靠门不压顶": t('sp.trace.token.8', undefined, locale),
          "危险品独立装柜，严禁与普货混装、靠门且严禁被压": t('sp.trace.token.9', undefined, locale),
          "靠门可见且严禁被压": t('sp.trace.token.10', undefined, locale),
          "危规矩阵禁止同柜：": t('sp.trace.token.11', undefined, locale),
          "危规矩阵隔离间距不足：": t('sp.trace.token.12', undefined, locale),
          "未标注": t('sp.trace.token.13', undefined, locale),
          "要求": t('sp.trace.token.14', undefined, locale),
          "实测": t('sp.trace.token.15', undefined, locale),
          "方案策略禁止跨订单拼柜 (≤ 1 单/柜)": t('sp.trace.token.16', undefined, locale),
          "禁止跨订单拼柜 (≤ 1 单/柜)": t('sp.trace.token.17', undefined, locale),
          "单订单独立装柜": t('sp.trace.token.18', undefined, locale),
        };
        const translate = (value: string) => {
          for (const [raw, translated] of Object.entries(tokens).sort((a,b) => b[0].length-a[0].length)) value = value.split(raw).join(translated);
          return value.replace(/混装 (\d+) 笔订单/g, 'Mixed $1 orders').replace(/[（]/g, '(').replace(/[）]/g, ')').replace(/[、；，]/g, '; ');
        };
        return `${code} ${translatedLabel}(${translate(actualText)}, ${translate(thresholdText)})`;
      })).join("; ");
}

/** Read-only presentation. No producer text, JSON, or plan signature is rewritten. */
export function displayRuleTrace(event: RuleTraceEvent, locale: Locale = getLocale()): { name: string; action: string } {
  let code = event.traceCode;
  let params = event.params ?? {};
  let template = templates.find(row => row.code === code);
  if (!template || !template.fields.every(field => typeof params[field] === 'string' || typeof params[field] === 'number')) {
    template = undefined;
    for (const row of templates) {
      const match = event.action.match(row.pattern);
      if (!match) continue;
      template = row;
      code = row.code;
      params = Object.fromEntries(row.fields.map((field, i) => [field, match[i + 1]]));
      break;
    }
  }
  if (template) {
    const values = scalarParams(params);
    const name = t(`sp.trace.${template.code}.name` as MessageKey, values, locale);
    const action = t(`sp.trace.${template.code}.action` as MessageKey, values, locale);
    if (locale === 'zh' || !cjk.test(action)) return { name: locale === 'zh' ? event.ruleName : name, action: locale === 'zh' ? event.action : action };
  }
  const unknown = { name: t('sp.trace.UNKNOWN', { ruleNo: event.ruleNo ?? event.stepNo, seq: event.seq }, locale), action: t('sp.trace.UNAVAILABLE', undefined, locale) };
  if (locale === 'zh') return { name: event.ruleName, action: event.action };
  const noFeasible = isNoFeasibleTrace(event);
  const hard = code === 'HARD_FAILURE' || event.action.startsWith('硬约束失败，不参与推荐与作业输出：');
  if (noFeasible || hard) {
    const raw = event.action.replace(/^(无可行方案：|硬约束失败，不参与推荐与作业输出：)/, '');
    const structured = Array.isArray(params.diagnostics) ? diagnosticText(params.diagnostics, locale) : "";
    let details = structured || legacyDiagnostics(raw, locale);
    details = details.replace(/存在 (\d+) 个未装托盘/g, (_, count: string) => t('sp.trace.UNPLACED', { count }, locale))
      .replace('没有满足全部约束的候选方案', t('sp.workbench.noFeasiblePlanDetail', undefined, locale));
    if (structured && typeof params.unplacedCount === 'number' && params.unplacedCount > 0) details = `${t('sp.trace.UNPLACED', {count: params.unplacedCount}, locale)}; ${details}`;
    if (cjk.test(details)) {
      details = `${unknown.name}: ${details.replace(/\p{Script=Han}+/gu, `[${unknown.action}]`)}`;
    }
    details = details
      .replace(/[；、，]/g, '; ')
      .replace(/：/g, ': ')
      .replace(/（/g, '(')
      .replace(/）/g, ')')
      .replace(/。/g, '. ')
      .replace(/！/g, '! ')
      .replace(/？/g, '? ')
      .replace(/\u3000/g, ' ');
    if (!cjk.test(details)) return { name: t(noFeasible ? 'sp.trace.NO_FEASIBLE' : 'sp.trace.HARD_FAILURE', undefined, locale), action: t(noFeasible ? 'sp.trace.NO_PREFIX' : 'sp.trace.HARD_PREFIX', { details }, locale) };
  }
  if (event.ruleName === '海运防晃加固预警' || code === 'BRACE') {
    const action = localizeBraceSuggestion(typeof params.text === 'string' ? params.text : event.action, locale);
    if (!cjk.test(action)) return { name: t('sp.trace.BRACE', undefined, locale), action };
  }
  if (!cjk.test(event.ruleName + event.action)) return { name: event.ruleName, action: event.action };
  return unknown;
}

export function displayVetoReason(action: string, locale: Locale = getLocale()): string {
  return displayRuleTrace({ seq: 0, stepNo: 10, ruleNo: null, ruleName: '第10步否决条款', action, result: 'TRIGGERED' }, locale).action;
}
