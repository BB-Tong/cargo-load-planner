import { Box, ClipboardList, Database, KeyRound, LogOut, Network, Plus, Shield } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import { Button } from '../ui/common/Button';
import { Toasts } from '../ui/common/Toasts';
import { ShellDialogs } from '../ui/shell/ShellDialogs';
import { useAuthStore, type AuthState } from './authStore';
import { ChangePasswordModal } from './components/ChangePasswordModal';
import { AdminSystemPage } from './pages/AdminSystemPage';
import { IntegrationAndSystemPage } from './pages/IntegrationAndSystemPage';
import { LoginPage } from './pages/LoginPage';
import { MasterDataPage } from './pages/MasterDataPage';
import { OrdersPage } from './pages/OrdersPage';
import { Workbench3DPage } from './pages/Workbench3DPage';
import { buildUserScopeKey, useSmartPackStore } from './store';
import type { AuthUser, BrandCode, NavPageId } from './types';

export function shouldHydrateWorkspace(params: {
  status: AuthState['status'];
  user: Pick<AuthUser, 'mustChangePassword'> | null;
  currentScopeKey: string | null;
}): boolean {
  return (
    params.status === 'authenticated' &&
    Boolean(params.user) &&
    !params.user?.mustChangePassword &&
    Boolean(params.currentScopeKey)
  );
}

function LogoMark() {
  return (
    <svg viewBox="0 0 32 32" className="h-8 w-8 shrink-0" aria-hidden>
      <rect width="32" height="32" rx="9" fill="var(--color-ink)" />
      <path d="M8 19.5 16 15l8 4.5L16 24z" fill="var(--color-accent)" />
      <path d="M8 19.5V12l8-4.5V15z" fill="#fff" fillOpacity="0.9" />
      <path d="M24 19.5V12l-8-4.5V15z" fill="#fff" fillOpacity="0.55" />
    </svg>
  );
}

export function SmartPackApp() {
  const { t, locale, setLocale } = useI18n();
  const { status, user, checkSession, logout } = useAuthStore();
  const {
    activePage,
    brandFilter,
    toast,
    hydrated,
    hydratedScopeKey,
    hydrateError,
    setPage,
    setBrandFilter,
    clearToast,
    hydrateAll,
  } = useSmartPackStore();
  const [changePwOpen, setChangePwOpen] = useState(false);
  const currentScopeKey = user ? buildUserScopeKey(user) : null;

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  useEffect(() => {
    if (shouldHydrateWorkspace({ status, user, currentScopeKey })) {
      void hydrateAll();
    }
  }, [status, user?.mustChangePassword, currentScopeKey, brandFilter, hydrateAll]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => clearToast(), 3600);
    return () => clearTimeout(timer);
  }, [toast, clearToast]);

  if (status === 'loading') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas text-sm text-muted">
        {t('sp.auth.checkingSession')}
      </div>
    );
  }

  if (status === 'unauthenticated' || !user) {
    return <LoginPage />;
  }

  const tabs: Array<{ id: NavPageId; label: string; icon: typeof Box }> = [
    { id: 'orders', label: t('sp.nav.orders'), icon: ClipboardList },
    { id: 'workbench', label: t('sp.nav.workbench'), icon: Box },
    { id: 'master', label: t('sp.nav.master'), icon: Database },
    { id: 'integration', label: t('sp.nav.integration'), icon: Network },
    ...(user.role === 'BIZ_ADMIN'
      ? [{ id: 'admin' as const, label: t('sp.nav.admin'), icon: Shield }]
      : []),
  ];

  const authorizedBrands =
    user.role === 'BIZ_ADMIN'
      ? (['GAC_AION', 'GAC_TRUMPCHI'] as const)
      : user.allowedBrands;

  const canCreateSolve = user.role === 'BIZ_ADMIN' || user.role === 'LOAD_PLANNER';

  return (
    <div className="flex h-full flex-col bg-canvas text-ink">
      {/* Unified Single-Header SmartPack Shell */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-line bg-card px-4 print:hidden">
        <div className="flex items-center gap-2.5">
          <LogoMark />
          <div className="leading-tight">
            <div className="flex items-center gap-1.5">
              <span className="text-[15px] font-semibold tracking-tight text-ink">{t('sp.app.title')}</span>
              <span className="hidden rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-semibold text-accent-strong sm:inline">
                {t('sp.app.badge')}
              </span>
            </div>
            <p className="hidden text-[11px] text-muted xl:block">{t('sp.app.subtitle')}</p>
          </div>
        </div>

        <nav aria-label={t('sp.shell.mainNavAria')} className="flex items-center gap-1 rounded-xl border border-line bg-canvas p-1">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activePage === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setPage(tab.id)}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  active ? 'bg-ink text-white shadow-xs' : 'text-ink-soft hover:bg-black/5'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2 text-xs">
          {authorizedBrands.length > 1 ? (
            <select
              aria-label={t('sp.shell.brandFilterAria')}
              value={brandFilter}
              onChange={(e) => setBrandFilter(e.target.value as BrandCode)}
              className="hidden h-8 rounded-lg border border-line bg-card px-2 text-xs font-medium text-ink focus:border-accent focus:outline-none md:block"
            >
              <option value="ALL">{t('sp.brand.ALL')}</option>
              {authorizedBrands.map((b) => (
                <option key={b} value={b}>
                  {t(`sp.brand.${b}`)}
                </option>
              ))}
            </select>
          ) : (
            <span className="hidden rounded-lg border border-line bg-canvas px-2.5 py-1 text-xs font-medium text-ink-soft md:inline-block">
              {authorizedBrands[0] ? t(`sp.brand.${authorizedBrands[0]}`) : '-'}
            </span>
          )}

          <div className="hidden items-center gap-1.5 rounded-lg border border-line bg-canvas px-2.5 py-1 lg:inline-flex">
            <span className="font-semibold text-ink">{user.displayName}</span>
            <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-semibold text-accent-strong">
              {t(`sp.role.${user.role}`)}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setLocale(locale === 'zh' ? 'en' : 'zh')}
            className="hidden h-8 rounded-lg border border-line bg-card px-2 text-xs font-medium text-ink-soft hover:bg-black/5 sm:inline-block"
          >
            {t('sp.shell.switchLocale')}
          </button>

          <button
            type="button"
            title={t('sp.auth.changePassword')}
            onClick={() => setChangePwOpen(true)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-card text-ink-soft hover:bg-black/5"
          >
            <KeyRound className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            title={t('sp.auth.logout')}
            onClick={() => void logout()}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-card text-ink-soft hover:bg-black/5"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>

          {canCreateSolve && (
            <Button size="sm" variant="primary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setPage('orders')}>
              {t('sp.nav.newSolve')}
            </Button>
          )}
        </div>
      </header>

      {/* Main Content */}
      <main className="min-h-0 flex-1 overflow-y-auto p-3">
        {user.mustChangePassword ? (
          <div className="mx-auto mt-12 max-w-md rounded-card border border-line bg-card p-6 text-center shadow-card">
            <div className="text-sm font-semibold text-ink">{t('sp.auth.changePassword')}</div>
            <p className="mt-1 text-xs text-muted">{t('sp.auth.firstLoginNotice')}</p>
          </div>
        ) : !hydrated || !currentScopeKey || hydratedScopeKey !== currentScopeKey ? (
          hydrateError ? (
            <div className="mx-auto mt-12 max-w-md rounded-card border border-bad/30 bg-card p-6 text-center shadow-card">
              <div className="text-sm font-semibold text-bad">{t('sp.shell.accountLoadFailed')}</div>
              <p className="mt-1 text-xs text-muted">{hydrateError}</p>
              <Button className="mt-4" size="sm" variant="primary" onClick={() => void hydrateAll()}>
                {t('sp.shell.reload')}
              </Button>
            </div>
          ) : (
            <div className="flex min-h-[240px] items-center justify-center text-sm text-muted">
              {t('sp.auth.checkingSession')}
            </div>
          )
        ) : (
          <>
            {activePage === 'workbench' && <Workbench3DPage />}
            {activePage === 'orders' && <OrdersPage />}
            {activePage === 'master' && <MasterDataPage />}
            {activePage === 'integration' && <IntegrationAndSystemPage />}
            {activePage === 'admin' && user.role === 'BIZ_ADMIN' && <AdminSystemPage />}
          </>
        )}
      </main>

      <ShellDialogs />

      {/* D-5: native store toasts (e.g. 3D drag rejection reasons from DragController) are only
          rendered here in the real entry (src/main.tsx mounts SmartPackApp; App.tsx is not
          reachable from it), so it is mounted exactly once here without duplicating toast stacks. */}
      <Toasts />

      <ChangePasswordModal
        open={user.mustChangePassword || changePwOpen}
        forced={user.mustChangePassword}
        onClose={() => setChangePwOpen(false)}
      />

      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-card border px-4 py-2.5 text-xs font-medium text-white shadow-card ${
            toast.kind === 'err' ? 'border-bad/30 bg-bad' : 'border-line bg-ink'
          }`}
        >
          <span>{toast.text}</span>
        </div>
      )}
    </div>
  );
}
