import { describe, expect, it } from 'vitest';
import { exportContainerStepsCsv } from './csvDownload';
import { DEFAULT_STRATEGY, SEED_CONTAINERS, SEED_LOADING_RULE, SEED_REPACK_CONFIG } from './seedData';
import { evaluateContainer } from './engine';
import type { BearingLevel, Placement3D, SolvedContainer } from './types';

const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!;
const cjkPattern = /[\u4e00-\u9fff]/;

function makeContainer(status: SolvedContainer['status'] = 'WAIT_OP'): SolvedContainer {
  const placements: Placement3D[] = [
    {
      unitId: 'u-en',
      unitCode: 'PLT-EN-01',
      unitName: 'Pallet EN',
      partSummary: 'Part EN',
      orderId: 'ord-en',
      orderNo: 'ORD-EN',
      loadStepNo: 1,
      posXMm: 100,
      posYMm: 0,
      posZMm: 0,
      sizeXMm: 1000,
      sizeYMm: 1000,
      sizeZMm: 900,
      rotated90: true,
      layerNo: 1,
      grossWeightKg: 300,
      bearingLevel: 'A' as BearingLevel,
      isHazmat: false,
    },
  ];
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
    id: 'ctn-en',
    planId: 'plan-en',
    orderId: 'ord-en',
    orderNo: 'ORD-EN',
    virtualCtnNo: 'VCTN-EN-01',
    containerSeq: 1,
    containerCode: '20GP',
    status,
    hasHazmat: false,
    unitCount: placements.length,
    cargoWeightKg: 300,
    volumeLoadPct: 42,
    usedVolumeM3: 12,
    placements,
    checks: {
      ...evaluation.checks,
      braceSuggestions: ['Lateral gap 120mm: fill with dunnage bags or foam panels'],
    },
  };
}

interface CapturedDownload {
  filename: string;
  href: string;
  content: string;
  contentType: string;
  clicked: boolean;
}

async function captureDownload(run: () => boolean): Promise<CapturedDownload[]> {
  const downloads: CapturedDownload[] = [];
  const blobs: Blob[] = [];
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');

  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: (blob: Blob) => {
      blobs.push(blob);
      return 'blob:mock-download';
    },
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: () => undefined,
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement: () => {
        const anchor = {
          href: '',
          download: '',
          clicked: false,
          click() {
            anchor.clicked = true;
            const blob = blobs[blobs.length - 1];
            downloads.push({
              filename: anchor.download,
              href: anchor.href,
              content: '',
              contentType: blob?.type ?? '',
              clicked: anchor.clicked,
            });
          },
        };
        return anchor;
      },
    },
  });

  try {
    const ok = run();
    expect(ok).toBe(true);
    const populated: CapturedDownload[] = [];
    for (let i = 0; i < downloads.length; i += 1) {
      populated.push({
        ...downloads[i],
        contentType: blobs[i]?.type ?? '',
        content: await blobs[i].text(),
      });
    }
    return populated;
  } finally {
    if (originalDocument) {
      Object.defineProperty(globalThis, 'document', originalDocument);
    } else {
      delete (globalThis as { document?: unknown }).document;
    }
    if (originalCreateObjectURL) {
      Object.defineProperty(URL, 'createObjectURL', originalCreateObjectURL);
    }
    if (originalRevokeObjectURL) {
      Object.defineProperty(URL, 'revokeObjectURL', originalRevokeObjectURL);
    }
  }
}

describe('local steps CSV download language threading (R11-P1-4)', () => {
  it('exports an English steps CSV with English filename and no Chinese text', async () => {
    const [download] = await captureDownload(() =>
      exportContainerStepsCsv(makeContainer(), ['ORD-EN'], 'en'),
    );
    expect(download.clicked).toBe(true);
    expect(download.href).toBe('blob:mock-download');
    expect(download.filename).toBe('SmartPack_Loading_Steps_VCTN-EN-01_20GP.csv');
    expect(download.content).toContain('SmartPack Container Loading Guide');
    expect(download.content).toContain('Pallet Code');
    expect(download.content).toContain('Upright + Yaw 90 deg');
    expect(download.content).toContain(
      'Lateral gap 120mm: fill with dunnage bags or foam panels',
    );
    expect(download.content).not.toMatch(cjkPattern);
    expect(download.filename).not.toMatch(cjkPattern);
  });

  it('marks an English unsaved draft export with the Draft Preview marker', async () => {
    const [download] = await captureDownload(() =>
      exportContainerStepsCsv(makeContainer(), ['ORD-EN'], 'en', { draftPreview: true }),
    );
    expect(download.filename).toBe('SmartPack_Draft_Preview_Loading_Steps_VCTN-EN-01_20GP.csv');
    expect(download.content).toContain(
      'SmartPack Container Loading Guide (DRAFT PREVIEW - NOT A CONSTRUCTION INSTRUCTION)',
    );
    expect(download.content).toContain('Draft preview: unsaved local 3D draft');
    expect(download.content).not.toMatch(cjkPattern);
  });

  it('keeps the Chinese steps CSV unchanged when locale zh is requested', async () => {
    const [download] = await captureDownload(() =>
      exportContainerStepsCsv(makeContainer(), ['ORD-EN'], 'zh'),
    );
    expect(download.filename).toContain('装柜步骤');
    expect(download.content).toContain('SmartPack 装柜作业指导书');
    expect(download.content).toContain('托盘号');
    expect(download.content).not.toContain('SmartPack Container Loading Guide');
  });

  it('does not trigger a download for a voided container', () => {
    // The voided branch returns false before touching DOM/URL APIs.
    expect(exportContainerStepsCsv(makeContainer('VOIDED'), ['ORD-EN'], 'en')).toBe(false);
    expect(
      exportContainerStepsCsv(makeContainer('VOIDED'), ['ORD-EN'], 'en', { draftPreview: true }),
    ).toBe(false);
  });
});
