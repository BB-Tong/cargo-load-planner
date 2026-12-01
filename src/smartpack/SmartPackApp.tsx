import { ClipboardList, Database, Network, Plus, Box } from 'lucide-react';
import { useEffect } from 'react';
import { Button } from '../ui/common/Button';
import { ShellDialogs } from '../ui/shell/ShellDialogs';
import { IntegrationAndSystemPage } from './pages/IntegrationAndSystemPage';
import { MasterDataPage } from './pages/MasterDataPage';
import { OrdersPage } from './pages/OrdersPage';
import { Workbench3DPage } from './pages/Workbench3DPage';
import { useSmartPackStore } from './store';
import type { BrandCode, NavPageId, RoleCode } from './types';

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

const DOMAIN_TABS: Array<{ id: NavPageId; label: string; icon: typeof Box }> = [
  { id: 'orders', label: '① 订单与打托', icon: ClipboardList },
  { id: 'workbench', label: '② 3D 装柜工作台', icon: Box },
  { id: 'master', label: '③ 规则与主数据', icon: Database },
  { id: 'integration', label: '④ 集成与复盘', icon: Network },
];

export function SmartPackApp() {
  const { activePage, activeRole, brandFilter, toast, setPage, setRole, setBrandFilter, clearToast } =
    useSmartPackStore();

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => clearToast(), 3600);
    return () => clearTimeout(t);
  }, [toast, clearToast]);

  return (
    <div className="flex h-full flex-col bg-canvas text-ink">
      {/* Unified Single-Header LoadPlanner Shell */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-line bg-card px-4 print:hidden">
        <div className="flex items-center gap-2.5">
          <LogoMark />
          <div className="leading-tight">
            <div className="flex items-center gap-1.5">
              <span className="text-[15px] font-semibold tracking-tight text-ink">SmartPack KD</span>
              <span className="hidden rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-semibold text-accent-strong sm:inline">
                汽车出海智能配载
              </span>
            </div>
            <p className="hidden text-[11px] text-muted xl:block">DKD / SKD / CKD · 10步智能装柜与 3D 仿真工作台</p>
          </div>
        </div>

        {/* 4-Domain Primary Navigation */}
        <nav aria-label="主工作流导航" className="flex items-center gap-1 rounded-xl border border-line bg-canvas p-1">
          {DOMAIN_TABS.map((tab) => {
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
          <select
            aria-label="品牌隔离"
            value={brandFilter}
            onChange={(e) => setBrandFilter(e.target.value as BrandCode)}
            className="hidden h-8 rounded-lg border border-line bg-card px-2 text-xs font-medium text-ink focus:border-accent focus:outline-none md:block"
          >
            <option value="ALL">全部品牌</option>
            <option value="GAC_AION">广汽埃安</option>
            <option value="GAC_TRUMPCHI">广汽传祺</option>
          </select>

          <select
            aria-label="角色权限"
            value={activeRole}
            onChange={(e) => setRole(e.target.value as RoleCode)}
            className="hidden h-8 rounded-lg border border-line bg-card px-2 text-xs font-medium text-ink focus:border-accent focus:outline-none lg:block"
          >
            <option value="LOAD_PLANNER">装货计划员</option>
            <option value="BIZ_ADMIN">业务管理员</option>
            <option value="PACK_ENG">包装工程师</option>
            <option value="OPERATOR">现场作业(只读)</option>
          </select>

          <Button size="sm" variant="primary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setPage('orders')}>
            新建算柜
          </Button>
        </div>
      </header>

      {/* Main Content */}
      <main className="min-h-0 flex-1 overflow-y-auto p-3">
        {activePage === 'workbench' && <Workbench3DPage />}
        {activePage === 'orders' && <OrdersPage />}
        {activePage === 'master' && <MasterDataPage />}
        {activePage === 'integration' && <IntegrationAndSystemPage />}
      </main>

      <ShellDialogs />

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
