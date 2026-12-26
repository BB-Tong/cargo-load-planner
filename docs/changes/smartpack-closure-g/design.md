# G: read-only trace presentation

Approved parent design: smartpack-postmerge-closure, C05/C07/G. Baseline d4ebe8cd5c4778c7188eb4cda91b38949469e167.

Keep mandatory `ruleName/action` unchanged. Add optional `traceCode: string` and `params: RuleTraceParams`. Read-only rendering prefers complete recognized structured fields, then recognizes legacy action templates; unknown Chinese legacy rules show rule/step number and event sequence with an English retained-record notice. Chinese displays original text. No locale writes, engine, filtering, recommendation, signature or persistence changes.

Scalar codes/fields: PRECHECK(count), FRAME_SKIP(), ESTIMATE(containerCode,count), HAZMAT_SPLIT(count), TAIL_FALLBACK(containerCode), TAIL_DOWNGRADE(volumeM3,weightKg), BALANCE(sharePct), HAZMAT_DOOR(), SEQUENCE(count), VETO(totalTeu,minTeu), RECOMMENDED(weightedLoadPct,minCtnLoadPct,totalTeu). BRACE(text) recognizes existing system brace templates. HARD_FAILURE/NO_FEASIBLE accept diagnostics and unplacedCount. Diagnostics are `{containerSeq,containerCode,failures}`; failures retain full check items, including code, actualText/thresholdText and optional actualValue/thresholdValue. Values use existing engine units; no conversion.

Example: `{...oldEvent, traceCode:'TAIL_DOWNGRADE', params:{volumeM3:12.5,weightKg:900}}`. Hard failures: `{...oldEvent, traceCode:'NO_FEASIBLE', params:{unplacedCount:9,diagnostics:[{containerSeq:4,containerCode:'20GP',failures:[checkItem]}]}}`.

H must continue emitting the original fields and must not include display metadata in algorithm signatures. Old readers ignore additive properties; JSON round trips preserve them unless a consumer explicitly reconstructs a whitelist (not changed here). Future/unknown codes fall back to legacy recognition. Unknown legacy rules are not translated or rewritten. Unrecognized Chinese fragments in old compound diagnostics receive an explicit unavailable-detail marker with record location; recognized diagnostic text, ASCII codes, numbers and units remain visible. This slice does not migrate stored JSON.

Rollback: revert G commit; old fields remain readable. No database changes.
