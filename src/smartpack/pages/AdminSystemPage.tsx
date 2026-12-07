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
  const { t } = useI18n();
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
      showToast(err instanceof ApiError ? err.message : '加载管理后台数据失败', 'err');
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
      showToast(`已创建账号 ${newUsername.trim()}`, 'ok');
      setCreateOpen(false);
      setNewUsername('');
      setNewDisplayName('');
      setNewPassword('');
      await loadAll();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : '创建账号失败', 'err');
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
      showToast(`已更新账号 ${editTarget.username}`, 'ok');
      setEditTarget(null);
      await loadAll();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : '更新账号失败', 'err');
      if (err instanceof ApiError && err.status === 409) {
        await loadAll();
      }
    }
  };

  const handleResetPassword = async () => {
    if (!resetTarget) return;
    try {
      await adminApi.resetPassword(resetTarget.id, resetPassword);
      showToast(`已重置 ${resetTarget.username} 密码（下次登录需修改）`, 'ok');
      setResetTarget(null);
      setResetPassword('');
      await loadAll();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : '重置密码失败', 'err');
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
      showToast('系统运行阈值已保存并即时生效', 'ok');
      await loadAll();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : '保存系统阈值失败', 'err');
      if (err instanceof ApiError && err.status === 409) {
        await loadAll();
      }
    }
  };

  const handleSeedDemo = async () => {
    try {
      const res = await adminApi.seedDemo();
      showToast(
        `演示数据加载完成：新增订单 ${res.summary.insertedOrders}、托盘 ${res.summary.insertedUnits}、方案 ${res.summary.insertedPlans}`,
        'ok',
      );
      await loadAll();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : '加载演示数据失败', 'err');
    }
  };

  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-2.5">
          <Shield className="h-5 w-5 text-accent-strong" />
          <div>
            <h2 className="text-sm font-semibold text-ink">系统管理、账号权限与运行阈值</h2>
            <p className="text-xs text-muted">
              当前组织级隔离已启用（PostgreSQL RLS + 品牌行级隔离），仅业务管理员可操作。
            </p>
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
            刷新
          </Button>
        </div>
      </Card>

      {tab === 'users' && (
        <Card className="p-4">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-ink">
              <Users className="h-4 w-4 text-accent-strong" />
              <span>账号与授权品牌列表（{users.length}）</span>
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
                  <th className="px-3 py-2 font-medium">账号</th>
                  <th className="px-3 py-2 font-medium">显示名称</th>
                  <th className="px-3 py-2 font-medium">角色</th>
                  <th className="px-3 py-2 font-medium">授权品牌</th>
                  <th className="px-3 py-2 font-medium">状态</th>
                  <th className="px-3 py-2 font-medium">版本</th>
                  <th className="px-3 py-2 font-medium text-right">操作</th>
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
                      {u.allowedBrands.map((b) => t(`sp.brand.${b}`)).join('、')}
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          u.status === 'ACTIVE' ? 'bg-ok-soft text-ok' : 'bg-bad-soft text-bad'
                        }`}
                      >
                        {u.status === 'ACTIVE' ? '启用' : '已禁用'}
                      </span>
                    </td>
                    <td className="num px-3 py-2 font-mono text-muted">v{u.version}</td>
                    <td className="px-3 py-2 text-right">
                      <div className="inline-flex gap-1.5">
                        <Button size="sm" variant="secondary" onClick={() => openEditUser(u)}>
                          编辑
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
                          重置密码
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
                <span>后台自定义运行阈值（服务端动态生效）</span>
              </div>
              {thresholds && (
                <span className="num font-mono text-[11px] text-muted">
                  当前乐观锁版本：v{thresholds.version}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="font-medium text-ink">
                  单批算柜最大托盘数（范围 {bounds?.maxPalletsPerSolve.min ?? 10} ~{' '}
                  {bounds?.maxPalletsPerSolve.max ?? 1000}）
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
                  单次算柜超时秒数（范围 {bounds?.solveTimeoutSec.min ?? 5} ~{' '}
                  {bounds?.solveTimeoutSec.max ?? 120} s）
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
                  CSV 单文件大小上限（范围 {bounds?.maxCsvFileMb.min ?? 1} ~{' '}
                  {bounds?.maxCsvFileMb.max ?? 20} MB）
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
                  CSV 单次最大导入行数（范围 {bounds?.maxCsvRows.min ?? 10} ~{' '}
                  {bounds?.maxCsvRows.max ?? 5000} 行）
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
                  单方案历史版本保留上限（范围 {bounds?.maxPlanVersions.min ?? 1} ~{' '}
                  {bounds?.maxPlanVersions.max ?? 100} 版）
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
                <span>空库演示数据初始化</span>
              </div>
              <p className="text-xs leading-relaxed text-muted">
                全新部署后数据库订单默认为空。点击下方按钮可幂等灌入 4 笔脱敏 KD 演示订单、3D 候选方案与复盘样例（不会重复覆盖已有订单）。
              </p>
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
            <span>关键操作审计日志（最近 {auditLogs.length} 条）</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-line bg-canvas/70 text-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">时间</th>
                  <th className="px-3 py-2 font-medium">操作人</th>
                  <th className="px-3 py-2 font-medium">动作</th>
                  <th className="px-3 py-2 font-medium">资源</th>
                  <th className="px-3 py-2 font-medium">摘要</th>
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
              取消
            </Button>
            <Button variant="primary" size="sm" onClick={() => void handleCreateUser()}>
              确认创建
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <label className="block space-y-1">
            <span className="font-medium text-ink">账号（唯一）</span>
            <input
              type="text"
              value={newUsername}
              onChange={(e) => setNewUsername(e.target.value)}
              placeholder="planner_aion"
              className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">显示名称</span>
            <input
              type="text"
              value={newDisplayName}
              onChange={(e) => setNewDisplayName(e.target.value)}
              placeholder="埃安计划员"
              className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">初始密码（至少 8 位）</span>
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="••••••••"
              className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">角色</span>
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
            <span className="font-medium text-ink">授权可访问品牌</span>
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
        title={`编辑账号：${editTarget?.username ?? ''}`}
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setEditTarget(null)}>
              取消
            </Button>
            <Button variant="primary" size="sm" onClick={() => void handleSaveEditUser()}>
              保存变更
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <label className="block space-y-1">
            <span className="font-medium text-ink">显示名称</span>
            <input
              type="text"
              value={editDisplayName}
              onChange={(e) => setEditDisplayName(e.target.value)}
              className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">角色</span>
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
            <span className="font-medium text-ink">账号状态</span>
            <select
              value={editStatus}
              disabled={editTarget?.id === currentUser?.userId}
              onChange={(e) => setEditStatus(e.target.value as 'ACTIVE' | 'DISABLED')}
              className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none disabled:opacity-60"
            >
              <option value="ACTIVE">启用（ACTIVE）</option>
              <option value="DISABLED">禁用（DISABLED）</option>
            </select>
          </label>
          <div className="space-y-1">
            <span className="font-medium text-ink">授权可访问品牌</span>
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
        title={`重置密码：${resetTarget?.username ?? ''}`}
        icon={<KeyRound />}
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setResetTarget(null)}>
              取消
            </Button>
            <Button variant="primary" size="sm" onClick={() => void handleResetPassword()}>
              确认重置
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <p className="text-muted">重置后该账号将被立即强制下线，且下次登录必须修改密码。</p>
          <label className="block space-y-1">
            <span className="font-medium text-ink">新临时密码（至少 8 位）</span>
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
