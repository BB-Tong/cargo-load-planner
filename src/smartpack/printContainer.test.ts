import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ConstructionPrintSheet,
  SMARTPACK_PRINT_HOST_CLASS,
  SMARTPACK_PRINT_HOST_ID,
  ensureSmartPackPrintHost,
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
      }),
    );

    expect(html).toContain('草稿预览');
    expect(html).toContain('SmartPack 现场装箱作业指导书');
    expect(html).toContain('smartpack-print-sheet-heading');
    expect(html).toContain('smartpack-print-sheet');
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
