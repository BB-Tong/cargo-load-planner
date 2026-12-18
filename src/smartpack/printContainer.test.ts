import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ConstructionPrintSheet,
  SMARTPACK_PRINT_HOST_CLASS,
  SMARTPACK_PRINT_HOST_ID,
  buildFormalPrintSession,
  ensureSmartPackPrintHost,
  reconcilePrintResponseForCurrentView,
  resolvePrintableHostSession,
  type FormalPrintSession,
  type PlanOutputPrintData,
  type PlanOutputServerEligibility,
  type SmartPackPrintHostDocument,
  type SmartPackPrintHostElement,
} from './pages/Workbench3DPage';
import {
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_REPACK_CONFIG,
} from './seedData';
import { evaluateContainer } from './engine';
import type { BearingLevel, Placement3D, SolvedContainer } from './types';

const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!;

function makePlacement(
  unitId: string,
  unitCode: string,
  overrides: Partial<Placement3D> = {},
): Placement3D {
  return {
    unitId,
    unitCode,
    unitName: `Pallet ${unitId}`,
    partSummary: 'Part',
    orderId: 'ord-print',
    orderNo: 'ORD-PRINT',
    loadStepNo: 1,
    posXMm: 100,
    posYMm: 0,
    posZMm: 0,
    sizeXMm: 1000,
    sizeYMm: 1000,
    sizeZMm: 900,
    rotated90: false,
    layerNo: 1,
    grossWeightKg: 100,
    bearingLevel: 'A' as BearingLevel,
    isHazmat: false,
    ...overrides,
  };
}

function makeContainer(
  id: string,
  placements: Placement3D[],
  braceSuggestions: string[] = [],
): SolvedContainer {
  const evaluation = evaluateContainer(
    placements,
    c20,
    SEED_LOADING_RULE,
    SEED_REPACK_CONFIG,
    undefined,
    undefined,
    DEFAULT_STRATEGY,
  );
  return {
    id,
    planId: 'plan-print',
    orderId: 'ord-print',
    orderNo: 'ORD-PRINT',
    virtualCtnNo: 'VCTN-PRINT-01',
    containerSeq: 1,
    containerCode: '20GP',
    status: 'WAIT_OP',
    hasHazmat: false,
    unitCount: placements.length,
    cargoWeightKg: placements.reduce((sum, p) => sum + p.grossWeightKg, 0),
    volumeLoadPct: 42,
    usedVolumeM3: 12,
    placements,
    checks: { ...evaluation.checks, braceSuggestions },
  };
}

function eligibleVerdict(
  containerId: string,
  overrides: Partial<PlanOutputServerEligibility> = {},
): PlanOutputServerEligibility {
  return {
    eligible: true,
    planId: 'plan-print',
    containerId,
    planVersion: 3,
    versionMatch: true,
    blockers: [],
    ...overrides,
  };
}

function printDataFor(container: SolvedContainer): PlanOutputPrintData {
  return {
    planId: 'plan-print',
    planNo: 'PLAN-PRINT-01',
    planVersion: 3,
    orderNos: ['ORD-PRINT'],
    containerId: container.id,
    container,
  };
}

function openFormalPreview(container: SolvedContainer): FormalPrintSession {
  const result = buildFormalPrintSession({
    planId: 'plan-print',
    containerId: container.id,
    expectedVersion: 3,
    eligibility: eligibleVerdict(container.id),
    printData: printDataFor(container),
  });
  expect(result.allowed).toBe(true);
  expect(result.session).not.toBeNull();
  return result.session!;
}

interface FakePrintHostElement extends SmartPackPrintHostElement {
  tagName: string;
  attributes: Map<string, string>;
}

function makeFakeDocument(): SmartPackPrintHostDocument<FakePrintHostElement> & {
  root: FakePrintHostElement;
  bodyChildren: FakePrintHostElement[];
} {
  const root: FakePrintHostElement = {
    tagName: 'div',
    id: 'root',
    className: '',
    attributes: new Map(),
    setAttribute(name, value) {
      root.attributes.set(name, value);
    },
  };
  const bodyChildren: FakePrintHostElement[] = [];
  const doc = {
    root,
    bodyChildren,
    getElementById(id: string): FakePrintHostElement | null {
      if (id === 'root') return root;
      return bodyChildren.find((el) => el.id === id) ?? null;
    },
    createElement(tagName: string): FakePrintHostElement {
      const el: FakePrintHostElement = {
        tagName,
        id: '',
        className: '',
        attributes: new Map(),
        setAttribute(name, value) {
          el.attributes.set(name, value);
        },
      };
      return el;
    },
    body: {
      appendChild(node: FakePrintHostElement) {
        bodyChildren.push(node);
        return node;
      },
    },
  };
  return doc;
}

describe('independent SmartPack print host outside #root (R8-P0-1)', () => {
  it('creates the print-only host as a body sibling of #root and reuses it', () => {
    const doc = makeFakeDocument();
    const host = ensureSmartPackPrintHost(doc);

    expect(host.id).toBe(SMARTPACK_PRINT_HOST_ID);
    expect(host.id).not.toBe('root');
    expect(host.className.split(/\s+/)).toEqual(SMARTPACK_PRINT_HOST_CLASS.split(/\s+/));
    expect(host.className).toContain('print-only');
    expect(host.attributes.get('aria-hidden')).toBe('true');
    expect(doc.bodyChildren).toEqual([host]);
    expect(doc.root).not.toBe(host);
    expect(doc.root.className).toBe('');
    expect(doc.root.attributes.size).toBe(0);

    const reused = ensureSmartPackPrintHost(doc);
    expect(reused).toBe(host);
    expect(doc.bodyChildren).toHaveLength(1);
  });

  it('prints a single-page construction sheet with steps, coordinates, layers and bracing hints', () => {
    const base = makePlacement('u-base', 'PLT-STEP-01', {
      posXMm: 120,
      posYMm: 40,
      posZMm: 0,
      sizeXMm: 1000,
      sizeYMm: 1000,
      sizeZMm: 1000,
      bearingLevel: 'A',
      maxLoadOnTopKg: 1000,
      braceNote: '底座井字垫木固定并绑扎',
    });
    const upper = makePlacement('u-upper', 'PLT-STEP-02', {
      posXMm: 120,
      posYMm: 40,
      posZMm: 1000,
      sizeXMm: 1000,
      sizeYMm: 1000,
      sizeZMm: 800,
      rotated90: true,
      bearingLevel: 'B',
      maxLoadOnTopKg: 0,
      braceNote: '上层绑扎带锁止',
    });
    // Pass the upper pallet first to prove the print sheet keeps the support-aware step order.
    const container = makeContainer('ctn-single', [upper, base], [
      '横向空隙 120mm，建议填充充气袋/防撞泡沫板',
      '柜门尾端留白 80mm，需加装井字垫木与绑扎带锁止',
    ]);

    const html = renderToStaticMarkup(
      createElement(ConstructionPrintSheet, {
        container,
        orderNos: ['ORD-PRINT'],
        locale: 'zh',
      }),
    );

    // Supporting pallet is printed before the pallet it carries; step sequence is 1, 2.
    expect(html).toContain('PLT-STEP-01');
    expect(html).toContain('PLT-STEP-02');
    expect(html.indexOf('PLT-STEP-01')).toBeLessThan(html.indexOf('PLT-STEP-02'));
    expect(html).toMatch(/>1<\/td>[\s\S]*PLT-STEP-01/);
    expect(html).toMatch(/>2<\/td>[\s\S]*PLT-STEP-02/);

    // Coordinates, orientation and layer numbers.
    expect(html).toContain('X:120 Y:40 Z:0');
    expect(html).toContain('X:120 Y:40 Z:1000');
    expect(html).toContain('第1层');
    expect(html).toContain('第2层');
    expect(html).toContain('旋转90°');

    // Per-pallet handling notes and container-level bracing recommendations.
    expect(html).toContain('加固与作业提示');
    expect(html).toContain('底座井字垫木固定并绑扎');
    expect(html).toContain('上层绑扎带锁止');
    expect(html).toContain('海运防晃动与安全加固提示');
    expect(html).toContain('横向空隙 120mm，建议填充充气袋/防撞泡沫板');
    expect(html).toContain('柜门尾端留白 80mm，需加装井字垫木与绑扎带锁止');
  });

  it('renders every pallet row in a multi-page construction sheet without truncation', () => {
    const placements: Placement3D[] = Array.from({ length: 25 }, (_, i) =>
      makePlacement(`u-${i}`, `PLT-PAGE-${String(i + 1).padStart(2, '0')}`, {
        posXMm: (i % 10) * 220,
        posYMm: Math.floor(i / 10) * 1000,
        sizeXMm: 220,
        sizeYMm: 1000,
        sizeZMm: 600,
      }),
    );
    const container = makeContainer('ctn-multi', placements);
    const html = renderToStaticMarkup(
      createElement(ConstructionPrintSheet, {
        container,
        orderNos: ['ORD-PRINT'],
        locale: 'zh',
      }),
    );

    for (const placement of placements) {
      expect(html).toContain(placement.unitCode);
    }
    // 1 header row + 25 pallet rows: the printable host never clips rows behind a scroll box.
    expect((html.match(/<tr/g) ?? []).length).toBe(26);
    expect(html).not.toMatch(/max-height|overflow-y/);
  });

  it('keeps the draft marker and heading in the print sheet markup', () => {
    const container = makeContainer('ctn-draft', [makePlacement('u-draft', 'PLT-DRAFT-01')]);
    const html = renderToStaticMarkup(
      createElement(ConstructionPrintSheet, {
        container,
        orderNos: [],
        draftPreview: true,
        locale: 'zh',
      }),
    );

    expect(html).toContain('草稿预览');
    expect(html).toContain('SmartPack 现场装箱作业指导书');
    expect(html).toContain('smartpack-print-sheet-heading');
    expect(html).toContain('smartpack-print-sheet');
  });

  it('renders the print sheet, draft warning and handling notes fully in English (R11-P1-4)', () => {
    const base = makePlacement('u-en-base', 'PLT-EN-01', {
      posXMm: 120,
      posYMm: 40,
      posZMm: 0,
      sizeXMm: 1000,
      sizeYMm: 1000,
      sizeZMm: 1000,
      bearingLevel: 'A',
      maxLoadOnTopKg: 1000,
      braceNote: undefined,
    });
    const upper = makePlacement('u-en-upper', 'PLT-EN-02', {
      posXMm: 120,
      posYMm: 40,
      posZMm: 1000,
      sizeXMm: 1000,
      sizeYMm: 1000,
      sizeZMm: 800,
      rotated90: true,
      bearingLevel: 'B',
      maxLoadOnTopKg: 0,
      braceNote: undefined,
    });
    const container = makeContainer('ctn-en', [upper, base], [
      'Lateral gap 120mm: fill with dunnage bags or foam panels',
    ]);
    const html = renderToStaticMarkup(
      createElement(ConstructionPrintSheet, {
        container,
        orderNos: ['ORD-PRINT'],
        draftPreview: true,
        locale: 'en',
      }),
    );

    // Heading, preview suffix and explicit draft warning are English.
    expect(html).toContain('SmartPack On-Site Container Loading Work Instruction');
    expect(html).toContain('(Draft Preview)');
    expect(html).toContain(
      'Draft preview: this layout comes from an unsaved local 3D draft and is for review only',
    );
    expect(html).toContain('Virtual Container:');
    expect(html).toContain('Container Type:');
    expect(html).toContain('Volume Load:');
    expect(html).toContain('VGM Total:');
    expect(html).toContain('Related Orders:');

    // Table headers, orientation/layer labels, fallback handling notes and bracing heading.
    expect(html).toContain('>Step</th>');
    expect(html).toContain('>Pallet No.</th>');
    expect(html).toContain('>Part Name</th>');
    expect(html).toContain('>Position (mm)</th>');
    expect(html).toContain('>Orientation &amp; Layer</th>');
    expect(html).toContain('>Securing &amp; Handling Notes</th>');
    expect(html).toContain('>On-Site Check</th>');
    expect(html).toContain('Layer 1');
    expect(html).toContain('Layer 2');
    expect(html).toContain('Rotated 90°');
    expect(html).toContain('Upright');
    expect(html).toContain('Flush tight to front/left wall');
    expect(html).toContain('Verify lower-layer support alignment');
    expect(html).toContain('☐ Loaded');
    expect(html).toContain('Maritime Anti-Shift &amp; Securing Recommendations');

    // No untranslated Chinese leaks into the English print sheet.
    expect(html).not.toMatch(/[\u4e00-\u9fff]/);
    expect(html).not.toContain('草稿预览');
    expect(html).not.toContain('现场装箱作业指导书');
  });

  it('threads the active locale to the print sheet, local CSV and server steps download (R11-P1-4)', () => {
    const workbenchSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/smartpack/pages/Workbench3DPage.tsx'),
      'utf8',
    );
    expect(workbenchSource).not.toContain('SmartPack 现场装箱作业指导书');
    expect(workbenchSource).not.toContain('草稿预览：当前布局来自');
    expect(workbenchSource).not.toContain('当前草稿尚未保存至服务端');
    expect(workbenchSource).toContain("t('sp.print.heading')");
    expect(workbenchSource).toContain("tr('sp.print.draftWarning')");
    expect(workbenchSource).toContain("t('sp.toast.draftCsvExported')");
    expect(workbenchSource).toContain('exportContainerStepsCsv(activeCtn, currentPlan.orderNos, locale');
    expect(workbenchSource).toContain('plansApi.downloadStepsCsv(currentPlan.id, activeCtn.id, locale)');
    expect(workbenchSource).toContain('locale={locale}');
  });

  it('mounts the print host outside #root and keeps print CSS visible for single/multi-page sheets', () => {
    const root = process.cwd();
    const mainSource = fs.readFileSync(path.resolve(root, 'src/main.tsx'), 'utf8');
    const workbenchSource = fs.readFileSync(
      path.resolve(root, 'src/smartpack/pages/Workbench3DPage.tsx'),
      'utf8',
    );
    const css = fs.readFileSync(path.resolve(root, 'src/index.css'), 'utf8');

    // main.tsx creates the independent host before rendering the app into #root.
    expect(mainSource).toContain('ensureSmartPackPrintHost(document)');
    expect(mainSource.indexOf('ensureSmartPackPrintHost(document)')).toBeLessThan(
      mainSource.indexOf('createRoot('),
    );

    // The sheet is portalled to the lazy host; the host itself is appended to document.body.
    expect(workbenchSource).toContain('body.appendChild(host)');
    expect(workbenchSource).toContain('createPortal(');
    expect(workbenchSource).toContain('printHostTarget');
    expect(workbenchSource).not.toMatch(/sequencedPrintPlacements/);

    // @media print hides #root but shows the independent .print-only host.
    const printStart = css.search(/@media print\s*\{/);
    expect(printStart).toBeGreaterThan(0);
    const printBlock = css.slice(printStart);
    expect(printBlock).toMatch(/#root\s*\{\s*display:\s*none\s*!important;/);
    expect(printBlock).toMatch(/\.print-only\s*\{\s*display:\s*block;/);
    expect(printBlock).toMatch(/\.smartpack-print-sheet-heading\s*\{\s*display:\s*block;/);
    expect(printBlock).toMatch(
      /\.smartpack-print-sheet\s*\+\s*\.smartpack-print-sheet\s*\{\s*break-before:\s*page;/,
    );
    expect(printBlock).toMatch(/\.smartpack-print-sheet thead\s*\{\s*display:\s*table-header-group;/);
    expect(printBlock).toMatch(/break-inside:\s*avoid;/);
    // Heading stays hidden on screen only in the modal preview; print reveals it.
    expect(css.slice(0, printStart)).toMatch(
      /\.smartpack-print-sheet-heading\s*\{\s*display:\s*none;/,
    );
  });

  it('re-verifies formal print at trigger time from the server-qualified snapshot (R8-P0-2)', () => {
    const root = process.cwd();
    const workbenchSource = fs.readFileSync(
      path.resolve(root, 'src/smartpack/pages/Workbench3DPage.tsx'),
      'utf8',
    );
    const plansSource = fs.readFileSync(path.resolve(root, 'server/routes/plans.ts'), 'utf8');

    // The modal print button must not call window.print() directly; it re-fetches eligibility
    // and print data for the same plan version and container first.
    expect(workbenchSource).not.toContain('onClick={() => window.print()}');
    expect(workbenchSource).toContain('handlePrintFormalSheet');
    expect(workbenchSource).toContain('fetchPlanOutputPrintPackage');
    expect(workbenchSource).toContain('reconcilePrintResponseForCurrentView');

    // Preview and print host render the server-qualified snapshot instead of looking up
    // the container from the mutable draft by id.
    expect(workbenchSource).toContain('container={activePrintSession.container}');
    expect(workbenchSource).toContain('orderNos={activePrintSession.orderNos}');
    expect(workbenchSource).not.toContain('setPrintCtn');
    expect(workbenchSource).not.toContain('printCtn.id');

    // Server qualification endpoint returns the qualified print payload alongside eligibility.
    expect(plansSource).toContain('ContainerJobOutputPrintData');
    expect(plansSource).toContain('printData: qualification.printData');
  });
});

describe('preview isolation from print media and transient authorized print host (R9-P0-1)', () => {
  it('keeps the print host empty while only the formal preview is open', () => {
    const container = makeContainer('ctn-isolated', [makePlacement('u-iso', 'PLT-ISO-01')]);
    const preview = openFormalPreview(container);

    // Browser menu / Ctrl/Cmd+P while the preview is open: no authorized print session
    // exists and no trigger is active, so the host stays empty (nothing printable).
    expect(
      resolvePrintableHostSession({
        previewSession: preview,
        authorizedSession: null,
        printing: false,
        jobOutputBlocked: false,
      }),
    ).toBeNull();
    expect(
      resolvePrintableHostSession({
        previewSession: preview,
        authorizedSession: null,
        printing: true,
        jobOutputBlocked: false,
      }),
    ).toBeNull();

    // A dangling authorization for a different preview identity must not mount either.
    const otherPreview: FormalPrintSession = { ...preview, containerId: 'ctn-other' };
    expect(
      resolvePrintableHostSession({
        previewSession: otherPreview,
        authorizedSession: preview,
        printing: true,
        jobOutputBlocked: false,
      }),
    ).toBeNull();

    // Blocked job output and a closed preview both prevent mounting.
    expect(
      resolvePrintableHostSession({
        previewSession: preview,
        authorizedSession: preview,
        printing: true,
        jobOutputBlocked: true,
      }),
    ).toBeNull();
    expect(
      resolvePrintableHostSession({
        previewSession: null,
        authorizedSession: preview,
        printing: true,
        jobOutputBlocked: false,
      }),
    ).toBeNull();
  });

  it('blocks browser-direct and button printing when the previewed container is concurrently voided', () => {
    const container = makeContainer('ctn-void', [makePlacement('u-void', 'PLT-VOID-01')]);
    const preview = openFormalPreview(container);
    const request = {
      token: 2,
      planId: 'plan-print',
      containerId: container.id,
      expectedVersion: 3,
    };
    const current = {
      planId: 'plan-print',
      planVersion: 3,
      draftDirty: false,
      containers: [container],
    };

    // Another session voided the container after the preview opened; the print button's
    // same-version/same-container re-check gets an ineligible verdict and no print payload.
    const voided = eligibleVerdict(container.id, {
      eligible: false,
      blockers: [{ code: 'CONTAINER_VOIDED', message: '货柜已作废' }],
    });
    const result = reconcilePrintResponseForCurrentView({
      request,
      latestToken: 2,
      current,
      eligibility: voided,
      printData: null,
    });
    expect(result).toEqual({
      accepted: true,
      allowed: false,
      reasons: '货柜已作废',
      session: null,
    });
    expect(
      resolvePrintableHostSession({
        previewSession: preview,
        authorizedSession: result.session,
        printing: true,
        jobOutputBlocked: false,
      }),
    ).toBeNull();
    // Browser direct print of the already-open preview remains isolated as well.
    expect(
      resolvePrintableHostSession({
        previewSession: preview,
        authorizedSession: null,
        printing: false,
        jobOutputBlocked: false,
      }),
    ).toBeNull();
  });

  it('blocks browser-direct and button printing when a candidate pallet was concurrently modified', () => {
    const container = makeContainer('ctn-edit', [makePlacement('u-edit', 'PLT-EDIT-01')]);
    const preview = openFormalPreview(container);
    const editedContainer = makeContainer('ctn-edit', [
      makePlacement('u-edit', 'PLT-EDIT-01', { maxLoadOnTopKg: 0 }),
    ]);
    const request = {
      token: 3,
      planId: 'plan-print',
      containerId: container.id,
      expectedVersion: 3,
    };

    // Concurrent pallet safety edit makes the current candidate ineligible on the server.
    const edited = eligibleVerdict(container.id, {
      eligible: false,
      blockers: [
        {
          code: 'PHYSICAL_VALIDATION',
          message: '托盘重量 1200 kg 超出上压限值 1000 kg',
        },
      ],
    });
    const result = reconcilePrintResponseForCurrentView({
      request,
      latestToken: 3,
      current: {
        planId: 'plan-print',
        planVersion: 3,
        draftDirty: false,
        containers: [editedContainer],
      },
      eligibility: edited,
      printData: printDataFor(editedContainer),
    });
    expect(result.accepted).toBe(true);
    expect(result.allowed).toBe(false);
    expect(result.session).toBeNull();
    expect(result.reasons).toContain('1200 kg');
    expect(
      resolvePrintableHostSession({
        previewSession: preview,
        authorizedSession: result.session,
        printing: true,
        jobOutputBlocked: false,
      }),
    ).toBeNull();
    // A stale local edit (dirty draft) also rejects the late print response.
    const dirtyResult = reconcilePrintResponseForCurrentView({
      request,
      latestToken: 3,
      current: {
        planId: 'plan-print',
        planVersion: 3,
        draftDirty: true,
        containers: [editedContainer],
      },
      eligibility: eligibleVerdict(container.id),
      printData: printDataFor(container),
    });
    expect(dirtyResult.accepted).toBe(false);
    expect(dirtyResult.session).toBeNull();
    expect(
      resolvePrintableHostSession({
        previewSession: preview,
        authorizedSession: dirtyResult.session,
        printing: true,
        jobOutputBlocked: false,
      }),
    ).toBeNull();
  });

  it('mounts the authorized snapshot only during the print trigger and clears it afterwards', () => {
    const container = makeContainer('ctn-print', [makePlacement('u-print', 'PLT-PRINT-01')]);
    const preview = openFormalPreview(container);
    const request = {
      token: 4,
      planId: 'plan-print',
      containerId: container.id,
      expectedVersion: 3,
    };
    const result = reconcilePrintResponseForCurrentView({
      request,
      latestToken: 4,
      current: {
        planId: 'plan-print',
        planVersion: 3,
        draftDirty: false,
        containers: [container],
      },
      eligibility: eligibleVerdict(container.id),
      printData: printDataFor(container),
    });
    expect(result.accepted).toBe(true);
    expect(result.allowed).toBe(true);
    expect(result.session).not.toBeNull();

    // During the trigger the authorized snapshot is mounted to the print host.
    const mounted = resolvePrintableHostSession({
      previewSession: preview,
      authorizedSession: result.session,
      printing: true,
      jobOutputBlocked: false,
    });
    expect(mounted).toBe(result.session);
    expect(mounted?.container.id).toBe(container.id);
    expect(mounted?.draftPreview).toBe(false);

    // After window.print()/afterprint cleanup clears the host session, nothing remains
    // printable even though the preview dialog is still open.
    expect(
      resolvePrintableHostSession({
        previewSession: preview,
        authorizedSession: null,
        printing: false,
        jobOutputBlocked: false,
      }),
    ).toBeNull();
  });

  it('isolates the preview dialog in print CSS and gates the portal on the authorized host session', () => {
    const root = process.cwd();
    const workbenchSource = fs.readFileSync(
      path.resolve(root, 'src/smartpack/pages/Workbench3DPage.tsx'),
      'utf8',
    );
    const css = fs.readFileSync(path.resolve(root, 'src/index.css'), 'utf8');

    // Preview dialog is marked and hidden from print media; the independent host is
    // created lazily and an empty host prints nothing.
    expect(workbenchSource).toContain('smartpack-print-preview');
    const printStart = css.search(/@media print\s*\{/);
    expect(printStart).toBeGreaterThan(0);
    const printBlock = css.slice(printStart);
    expect(printBlock).toMatch(/\.smartpack-print-preview\s*\{\s*display:\s*none\s*!important;/);
    expect(printBlock).toMatch(/\.smartpack-print-only:empty\s*\{\s*display:\s*none;/);

    // The portal consumes the authorized host session, never the open preview session.
    const portalIndex = workbenchSource.indexOf('createPortal(');
    expect(portalIndex).toBeGreaterThan(0);
    const portalBlock = workbenchSource.slice(portalIndex - 250, portalIndex + 400);
    expect(portalBlock).toContain('printableHostSession');
    expect(portalBlock).not.toContain('activePrintSession.container');
    expect(workbenchSource).not.toContain('activePrintSession && !jobOutputBlocked && printHostTarget');

    // The host is only mounted for an explicit trigger and is cleaned up after printing.
    expect(workbenchSource).toContain("window.addEventListener('afterprint'");
    expect(workbenchSource).toContain("window.removeEventListener('afterprint'");
    expect(workbenchSource).toContain('setPrintHostSession(null)');

    const handlerStart = workbenchSource.indexOf('const handlePrintFormalSheet');
    const handlerEnd = workbenchSource.indexOf('const handleRotateSelected', handlerStart);
    expect(handlerStart).toBeGreaterThan(0);
    expect(handlerEnd).toBeGreaterThan(handlerStart);
    const handler = workbenchSource.slice(handlerStart, handlerEnd);
    expect(handler).not.toContain('window.print()');
    const blockedCheck = handler.indexOf('if (!result.allowed || !result.session)');
    const mountCalls = handler.indexOf('setPrintHostSession(result.session)');
    expect(blockedCheck).toBeGreaterThan(-1);
    expect(mountCalls).toBeGreaterThan(blockedCheck);
    // Draft previews are also mounted transiently instead of printing the preview directly.
    expect(handler).toContain('setPrintHostSession(session)');
    expect(handler).toContain('setPrintTriggerNonce');
  });
});
