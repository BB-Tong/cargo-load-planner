import { describe, expect, it } from 'vitest';
import mainSource from '../main.tsx?raw';
import appSource from '../App.tsx?raw';
import smartPackAppSource from './SmartPackApp.tsx?raw';
import toastsSource from '../ui/common/Toasts.tsx?raw';

describe('native store toast mounting in the SmartPack shell (D-5)', () => {
  it('mounts the native Toasts stack once in SmartPackApp, the only shell rendered by the entry', () => {
    expect(smartPackAppSource).toContain("import { Toasts } from '../ui/common/Toasts';");
    expect(smartPackAppSource.match(/<Toasts\s*\/>/g)).toHaveLength(1);

    // src/main.tsx mounts SmartPackApp only; the legacy App shell that also renders <Toasts />
    // is not mounted by the active entry, so there is no duplicate toast stack.
    expect(mainSource).toContain('<SmartPackApp />');
    expect(mainSource).not.toMatch(/<App\b/);
    expect(mainSource).not.toContain('../App');
    expect(mainSource).not.toContain("from './App'");

    // The legacy standalone App keeps its own single Toasts mount.
    expect(appSource.match(/<Toasts\s*\/>/g)).toHaveLength(1);

    // Toasts renders the native store notifications (drag rejection reasons come from store.toast).
    expect(toastsSource).toContain('useStore((s) => s.ui.toasts)');
    expect(toastsSource).toContain('dismissToast');
  });
});
