# G local evidence

Baseline d4ebe8cd5c4778c7188eb4cda91b38949469e167, branch BB-Tong/closure-g; initial workspace clean. Node 24.24.0, isolated environment (`env -i`), offline npm ci completed without dependency/lock changes.

Red: `npx vitest run src/smartpack/ruleTraceDisplay.test.ts` before adapter implementation: 1 failed / 1, assertion detected direct producer ruleName/action rendering. The initial wrapper tailed output and did not retain the runner exit status separately; failure count and assertion are retained in red log.

Green: `npm run typecheck && npm test && npm run build && npm run build:server && git diff --check`, exit 0. Full ordinary suite: 57 passed files, 6 skipped files; 661 passed tests, 41 skipped tests (702 total). No database URLs were provided. REQUIRE_LIVE_PG was not run; this is not live-PG zero-skip evidence. Targeted adapter inventory: 17 tests included in full suite; initial expanded run passed 16 before adding compound-unknown preservation case.

Browser: playwright-core 1.58.2 installed outside repository using official registry, fixed version, ignore-scripts, no browser download. Existing Google Chrome launched headless with exclusive new private temporary profile. A loopback-only synthetic fixture bundles the actual Workbench3DPage and local synthetic seed; API routes aborted. Exit 0, no page errors. Assertions: English no-feasible banner and rule modal contain zero CJK (no whitelist needed within these two regions); structured trace shows 12.5 m³ / 900 kg; unknown old trace locates rule 17/event 99 and retained-record notice; EN→ZH→EN leaves complete plan JSON identical. Screenshot and fixture retained locally at `/private/tmp/closure-g-tools.OV8lvX/` (private mode 0700), including ui.png, ui.txt, browser.mjs, fixture.tsx and copied logs. No user browser data read.

Limits: no backend/live-PG/API round trip, GPU performance, plan history modal, print, or unrelated CSV/API-error/J scenarios claimed. Old-reader compatibility means old required fields remain unchanged and JSON additive fields survive ordinary serialization, not that arbitrary whitelist serializers preserve unknown fields. Full engine/signature regression suite passes; no engine/signature code changed. Unknown legacy fragments retain original storage; English displays explicit unavailable-detail markers while preserving recognizable tokens.

Rollback: revert this local G commit; no migration or stored-data rewrite.
