import {
  DatabaseZap,
  History,
  KeyRound,
  RefreshCw,
  Shield,
  Sliders,
  UserPlus,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/common/Button';
import { Card } from '../../ui/common/Card';
import { Modal } from '../../ui/common/Modal';
import { SegmentedControl } from '../../ui/common/fields';
import { ApiError, adminApi } from '../api/client';
import { useAuthStore } from '../authStore';
import { useSmartPackStore } from '../store';
import type {
  AdminUserItem,
  AppRoleCode,
  AuditLogEntry,
  ConcreteBrandCode,
  SystemThresholds,
  ThresholdBounds,
} from '../types';

const ROLE_OPTIONS: AppRoleCode[] = ['BIZ_ADMIN', 'LOAD_PLANNER', 'PACK_ENG', 'OPERATOR'];
const BRAND_OPTIONS: ConcreteBrandCode[] = ['GAC_AION', 'GAC_TRUMPCHI'];

export function AdminSystemPage() {
  const { t, locale } = useI18n();
  const brandSeparator = locale === 'zh' ? '、' : ', ';
  const { user: currentUser } = useAuthStore();
  const { showToast } = useSmartPackStore();

  const [tab, setTab] = useState<'users' | 'thresholds' | 'audit'>('users');
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [thresholds, setThresholds] = useState<SystemThresholds | null>(null);
  const [bounds, setBounds] = useState<ThresholdBounds | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(false);

  // Create user modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<AppRoleCode>('LOAD_PLANNER');
  const [newBrands, setNewBrands] = useState<ConcreteBrandCode[]>(['GAC_AION']);

  // Edit user modal
  const [editTarget, setEditTarget] = useState<AdminUserItem | null>(null);
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editRole, setEditRole] = useState<AppRoleCode>('LOAD_PLANNER');
  const [editBrands, setEditBrands] = useState<ConcreteBrandCode[]>(['GAC_AION']);
  const [editStatus, setEditStatus] = useState<'ACTIVE' | 'DISABLED'>('ACTIVE');

  // Reset password modal
  const [resetTarget, setResetTarget] = useState<AdminUserItem | null>(null);
  const [resetPassword, setResetPassword] = useState('');

  // Threshold form state
  const [thForm, setThForm] = useState({
    maxPalletsPerSolve: 300,
    solveTimeoutSec: 30,
    maxCsvFileMb: 5,
    maxCsvRows: 1000,
    maxPlanVersions: 20,
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [uRes, thRes, logRes] = await Promise.all([
        adminApi.listUsers(),
        adminApi.getThresholds(),
        adminApi.listAuditLogs(80),
      ]);
      setUsers(uRes.users);
      setThresholds(thRes.thresholds);
      setBounds(thRes.bounds);
      setThForm({
        maxPalletsPerSolve: thRes.thresholds.maxPalletsPerSolve,
        solveTimeoutSec: thRes.thresholds.solveTimeoutSec,
        maxCsvFileMb: thRes.thresholds.maxCsvFileMb,
        maxCsvRows: thRes.thresholds.maxCsvRows,
        maxPlanVersions: thRes.thresholds.maxPlanVersions,
      });
      setAuditLogs(logRes.logs);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : t('sp.toast.adminLoadFailed'), 'err');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const toggleBrand = (
    list: ConcreteBrandCode[],
    setter: (next: ConcreteBrandCode[]) => void,
    code: ConcreteBrandCode,
  ) => {
    if (list.includes(code)) {
      if (list.length <= 1) return;
      setter(list.filter((b) => b !== code));
    } else {
      setter([...list, code]);
    }
  };

  const handleCreateUser = async () => {
    try {
      await adminApi.createUser({
        username: newUsername.trim(),
        displayName: newDisplayName.trim(),
        password: newPassword,
        role: newRole,
        allowedBrands: newBrands,
      });
      showToast(t('sp.toast.adminCreateUserOk', { username: newUsername.trim() }), 'ok');
      setCreateOpen(false);
      setNewUsername('');
      setNewDisplayName('');
      setNewPassword('');
      await loadAll();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : t('sp.toast.adminCreateUserFailed'), 'err');
    }
  };

  const openEditUser = (u: AdminUserItem) => {
    setEditTarget(u);
    setEditDisplayName(u.displayName);
    setEditRole(u.role);
    setEditBrands(u.allowedBrands.length > 0 ? u.allowedBrands : ['GAC_AION']);
    setEditStatus(u.status);
  };

  const handleSaveEditUser = async () => {
    if (!editTarget) return;
    try {
      await adminApi.updateUser(editTarget.id, {
        displayName: editDisplayName.trim(),
        role: editRole,
        allowedBrands: editBrands,
        status: editStatus,
        expectedVersion: editTarget.version,
      });
      showToast(t('sp.toast.adminUpdateUserOk', { username: editTarget.username }), 'ok');
      setEditTarget(null);
      await loadAll();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : t('sp.toast.adminUpdateUserFailed'), 'err');
      if (err instanceof ApiError && err.status === 409) {
        await loadAll();
      }
    }
  };

  const handleResetPassword = async () => {
    if (!resetTarget) return;
    try {
      await adminApi.resetPassword(resetTarget.id, resetPassword);
      showToast(t('sp.toast.adminResetPasswordOk', { username: resetTarget.username }), 'ok');
      setResetTarget(null);
      setResetPassword('');
      await loadAll();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : t('sp.toast.adminResetPasswordFailed'), 'err');
    }
  };

  const handleSaveThresholds = async () => {
    if (!thresholds) return;
    try {
      const res = await adminApi.updateThresholds({
        ...thForm,
        expectedVersion: thresholds.version,
      });
      setThresholds(res.thresholds);
      setBounds(res.bounds);
      showToast(t('sp.toast.adminSaveThresholdsOk'), 'ok');
      await loadAll();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : t('sp.toast.adminSaveThresholdsFailed'), 'err');
      if (err instanceof ApiError && err.status === 409) {
        await loadAll();
      }
    }
  };

  const handleSeedDemo = async () => {
    try {
      const res = await adminApi.seedDemo();
      showToast(
        t('sp.toast.adminSeedDemoOk', {
          orders: res.summary.insertedOrders,
          units: res.summary.insertedUnits,
          plans: res.summary.insertedPlans,
        }),
        'ok',
      );
      await loadAll();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : t('sp.toast.adminSeedDemoFailed'), 'err');
    }
  };

  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-2.5">
          <Shield className="h-5 w-5 text-accent-strong" />
          <div>
            <h2 className="text-sm font-semibold text-ink">{t('sp.admin.title')}</h2>
            <p className="text-xs text-muted">{t('sp.admin.subtitle')}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            value={tab}
            onChange={setTab}
            options={[
              { value: 'users', label: t('sp.admin.tabUsers') },
              { value: 'thresholds', label: t('sp.admin.tabThresholds') },
              { value: 'audit', label: t('sp.admin.tabAudit') },
            ]}
          />
          <Button
            size="sm"
            variant="secondary"
            icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
            onClick={() => void loadAll()}
          >
            {t('sp.admin.refresh')}
          </Button>
        </div>
      </Card>

      {tab === 'users' && (
        <Card className="p-4">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-ink">
              <Users className="h-4 w-4 text-accent-strong" />
              <span>{t('sp.admin.usersTitle', { count: users.length })}</span>
            </div>
            <Button
              size="sm"
              variant="primary"
              icon={<UserPlus className="h-3.5 w-3.5" />}
              onClick={() => setCreateOpen(true)}
            >
              {t('sp.admin.createUser')}
            </Button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-line bg-canvas/70 text-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">{t('sp.admin.colUsername')}</th>
                  <th className="px-3 py-2 font-medium">{t('sp.admin.colDisplayName')}</th>
                  <th className="px-3 py-2 font-medium">{t('sp.admin.colRole')}</th>
                  <th className="px-3 py-2 font-medium">{t('sp.admin.colBrands')}</th>
                  <th className="px-3 py-2 font-medium">{t('sp.admin.colStatus')}</th>
                  <th className="px-3 py-2 font-medium">{t('sp.admin.colVersion')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('sp.admin.colActions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {users.map((u) => (
                  <tr key={u.id} className="hover:bg-canvas/40">
                    <td className="px-3 py-2 font-mono font-semibold text-ink">{u.username}</td>
                    <td className="px-3 py-2 text-ink">{u.displayName}</td>
                    <td className="px-3 py-2">
                      <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent-strong">
                        {t(`sp.role.${u.role}`)}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-ink-soft">
                      {u.allowedBrands.map((b) => t(`sp.brand.${b}`)).join(brandSeparator)}
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          u.status === 'ACTIVE' ? 'bg-ok-soft text-ok' : 'bg-bad-soft text-bad'
                        }`}
                      >
                        {u.status === 'ACTIVE'
                          ? t('sp.admin.userStatusActive')
                          : t('sp.admin.userStatusDisabled')}
                      </span>
                    </td>
                    <td className="num px-3 py-2 font-mono text-muted">v{u.version}</td>
                    <td className="px-3 py-2 text-right">
                      <div className="inline-flex gap-1.5">
                        <Button size="sm" variant="secondary" onClick={() => openEditUser(u)}>
                          {t('sp.admin.edit')}
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<KeyRound className="h-3 w-3" />}
                          onClick={() => {
                            setResetTarget(u);
                            setResetPassword('');
                          }}
                        >
                          {t('sp.admin.resetPassword')}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'thresholds' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <Card className="p-4 lg:col-span-2">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                <Sliders className="h-4 w-4 text-accent-strong" />
                <span>{t('sp.admin.thresholdsTitle')}</span>
              </div>
              {thresholds && (
                <span className="num font-mono text-[11px] text-muted">
                  {t('sp.admin.thresholdsVersion', { version: thresholds.version })}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="font-medium text-ink">
                  {t('sp.admin.thresholdMaxPallets', {
                    min: bounds?.maxPalletsPerSolve.min ?? 10,
                    max: bounds?.maxPalletsPerSolve.max ?? 1000,
                  })}
                </span>
                <input
                  type="number"
                  value={thForm.maxPalletsPerSolve}
                  onChange={(e) =>
                    setThForm((f) => ({ ...f, maxPalletsPerSolve: Number(e.target.value) }))
                  }
                  className="num h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
                />
              </label>

              <label className="space-y-1 text-xs">
                <span className="font-medium text-ink">
                  {t('sp.admin.thresholdSolveTimeout', {
                    min: bounds?.solveTimeoutSec.min ?? 5,
                    max: bounds?.solveTimeoutSec.max ?? 120,
                  })}
                </span>
                <input
                  type="number"
                  value={thForm.solveTimeoutSec}
                  onChange={(e) =>
                    setThForm((f) => ({ ...f, solveTimeoutSec: Number(e.target.value) }))
                  }
                  className="num h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
                />
              </label>

              <label className="space-y-1 text-xs">
                <span className="font-medium text-ink">
                  {t('sp.admin.thresholdMaxCsvFileMb', {
                    min: bounds?.maxCsvFileMb.min ?? 1,
                    max: bounds?.maxCsvFileMb.max ?? 20,
                  })}
                </span>
                <input
                  type="number"
                  value={thForm.maxCsvFileMb}
                  onChange={(e) =>
                    setThForm((f) => ({ ...f, maxCsvFileMb: Number(e.target.value) }))
                  }
                  className="num h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
                />
              </label>

              <label className="space-y-1 text-xs">
                <span className="font-medium text-ink">
                  {t('sp.admin.thresholdMaxCsvRows', {
                    min: bounds?.maxCsvRows.min ?? 10,
                    max: bounds?.maxCsvRows.max ?? 5000,
                  })}
                </span>
                <input
                  type="number"
                  value={thForm.maxCsvRows}
                  onChange={(e) =>
                    setThForm((f) => ({ ...f, maxCsvRows: Number(e.target.value) }))
                  }
                  className="num h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
                />
              </label>

              <label className="space-y-1 text-xs">
                <span className="font-medium text-ink">
                  {t('sp.admin.thresholdMaxPlanVersions', {
                    min: bounds?.maxPlanVersions.min ?? 1,
                    max: bounds?.maxPlanVersions.max ?? 100,
                  })}
                </span>
                <input
                  type="number"
                  value={thForm.maxPlanVersions}
                  onChange={(e) =>
                    setThForm((f) => ({ ...f, maxPlanVersions: Number(e.target.value) }))
                  }
                  className="num h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
                />
              </label>
            </div>

            <div className="mt-4 flex justify-end">
              <Button variant="primary" size="sm" onClick={() => void handleSaveThresholds()}>
                {t('sp.admin.saveThresholds')}
              </Button>
            </div>
          </Card>

          <Card className="flex flex-col justify-between p-4">
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                <DatabaseZap className="h-4 w-4 text-accent-strong" />
                <span>{t('sp.admin.seedDemoTitle')}</span>
              </div>
              <p className="text-xs leading-relaxed text-muted">{t('sp.admin.seedDemoDesc')}</p>
            </div>
            <Button
              className="mt-4 w-full justify-center"
              variant="secondary"
              size="sm"
              icon={<DatabaseZap className="h-4 w-4" />}
              onClick={() => void handleSeedDemo()}
            >
              {t('sp.admin.seedDemo')}
            </Button>
          </Card>
        </div>
      )}

      {tab === 'audit' && (
        <Card className="p-4">
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-ink">
            <History className="h-4 w-4 text-accent-strong" />
            <span>{t('sp.admin.auditTitle', { count: auditLogs.length })}</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-line bg-canvas/70 text-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">{t('sp.admin.colTime')}</th>
                  <th className="px-3 py-2 font-medium">{t('sp.admin.colActor')}</th>
                  <th className="px-3 py-2 font-medium">{t('sp.admin.colAction')}</th>
                  <th className="px-3 py-2 font-medium">{t('sp.admin.colResource')}</th>
                  <th className="px-3 py-2 font-medium">{t('sp.admin.colSummary')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {auditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-canvas/40">
                    <td className="num px-3 py-2 font-mono text-[11px] text-muted">
                      {new Date(log.createdAt).toLocaleString()}
                    </td>
                    <td className="px-3 py-2 font-mono font-semibold text-ink">
                      {log.actorUsername}
                    </td>
                    <td className="px-3 py-2 font-mono text-accent-strong">{log.action}</td>
                    <td className="px-3 py-2 text-muted">{log.resourceType}</td>
                    <td className="px-3 py-2 text-ink-soft">{log.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Create User Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title={t('sp.admin.createUser')}
        icon={<UserPlus />}
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setCreateOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" size="sm" onClick={() => void handleCreateUser()}>
              {t('sp.admin.confirmCreate')}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <label className="block space-y-1">
            <span className="font-medium text-ink">{t('sp.admin.fieldUsername')}</span>
            <input
              type="text"
              value={newUsername}
              onChange={(e) => setNewUsername(e.target.value)}
              placeholder="planner_aion"
              className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">{t('sp.admin.fieldDisplayName')}</span>
            <input
              type="text"
              value={newDisplayName}
              onChange={(e) => setNewDisplayName(e.target.value)}
              placeholder={t('sp.admin.placeholderDisplayName')}
              className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">{t('sp.admin.fieldInitialPassword')}</span>
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="••••••••"
              className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">{t('sp.admin.fieldRole')}</span>
            <select
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as AppRoleCode)}
              className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
            >
              {ROLE_OPTIONS.map((r) => (
                <option key={r} value={r}>
                  {t(`sp.role.${r}`)}
                </option>
              ))}
            </select>
          </label>
          <div className="space-y-1">
            <span className="font-medium text-ink">{t('sp.admin.fieldAllowedBrands')}</span>
            <div className="flex gap-3 pt-1">
              {BRAND_OPTIONS.map((b) => (
                <label key={b} className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={newBrands.includes(b)}
                    onChange={() => toggleBrand(newBrands, setNewBrands, b)}
                  />
                  <span>{t(`sp.brand.${b}`)}</span>
                </label>
              ))}
            </div>
          </div>
        </div>
      </Modal>

      {/* Edit User Modal */}
      <Modal
        open={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        title={t('sp.admin.editUserTitle', { username: editTarget?.username ?? '' })}
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setEditTarget(null)}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" size="sm" onClick={() => void handleSaveEditUser()}>
              {t('sp.admin.saveChanges')}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <label className="block space-y-1">
            <span className="font-medium text-ink">{t('sp.admin.fieldDisplayName')}</span>
            <input
              type="text"
              value={editDisplayName}
              onChange={(e) => setEditDisplayName(e.target.value)}
              className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">{t('sp.admin.fieldRole')}</span>
            <select
              value={editRole}
              disabled={editTarget?.id === currentUser?.userId}
              onChange={(e) => setEditRole(e.target.value as AppRoleCode)}
              className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none disabled:opacity-60"
            >
              {ROLE_OPTIONS.map((r) => (
                <option key={r} value={r}>
                  {t(`sp.role.${r}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">{t('sp.admin.fieldAccountStatus')}</span>
            <select
              value={editStatus}
              disabled={editTarget?.id === currentUser?.userId}
              onChange={(e) => setEditStatus(e.target.value as 'ACTIVE' | 'DISABLED')}
              className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none disabled:opacity-60"
            >
              <option value="ACTIVE">{t('sp.admin.statusActiveOption')}</option>
              <option value="DISABLED">{t('sp.admin.statusDisabledOption')}</option>
            </select>
          </label>
          <div className="space-y-1">
            <span className="font-medium text-ink">{t('sp.admin.fieldAllowedBrands')}</span>
            <div className="flex gap-3 pt-1">
              {BRAND_OPTIONS.map((b) => (
                <label key={b} className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={editBrands.includes(b)}
                    onChange={() => toggleBrand(editBrands, setEditBrands, b)}
                  />
                  <span>{t(`sp.brand.${b}`)}</span>
                </label>
              ))}
            </div>
          </div>
        </div>
      </Modal>

      {/* Reset Password Modal */}
      <Modal
        open={Boolean(resetTarget)}
        onClose={() => setResetTarget(null)}
        title={t('sp.admin.resetPasswordTitle', { username: resetTarget?.username ?? '' })}
        icon={<KeyRound />}
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setResetTarget(null)}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" size="sm" onClick={() => void handleResetPassword()}>
              {t('sp.admin.confirmReset')}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <p className="text-muted">{t('sp.admin.resetPasswordHint')}</p>
          <label className="block space-y-1">
            <span className="font-medium text-ink">{t('sp.admin.fieldTempPassword')}</span>
            <input
              type="password"
              value={resetPassword}
              onChange={(e) => setResetPassword(e.target.value)}
              className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
            />
          </label>
        </div>
      </Modal>
    </div>
  );
}
