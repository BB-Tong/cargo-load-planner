import { KeyRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/common/Button';
import { Modal } from '../../ui/common/Modal';
import { useAuthStore } from '../authStore';
import { useSmartPackStore } from '../store';

export function ChangePasswordModal({
  open,
  forced,
  onClose,
}: {
  open: boolean;
  forced: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { changePassword, error, clearError } = useAuthStore();
  const { showToast } = useSmartPackStore();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [localErr, setLocalErr] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLocalErr(null);
    clearError();
    if (newPassword.length < 8) {
      setLocalErr(t('sp.auth.passwordTooShort'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setLocalErr(t('sp.auth.passwordMismatch'));
      return;
    }
    setSubmitting(true);
    try {
      const ok = await changePassword(currentPassword, newPassword);
      if (ok) {
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        showToast(t('sp.auth.passwordUpdated'), 'ok');
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={forced ? () => {} : onClose}
      icon={<KeyRound />}
      title={t('sp.auth.changePassword')}
      footer={
        <>
          {!forced && (
            <Button variant="secondary" size="sm" onClick={onClose}>
              {t('common.cancel')}
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            disabled={submitting}
            onClick={(e) => void handleSubmit(e as unknown as FormEvent)}
          >
            {submitting ? t('sp.auth.submitting') : t('sp.auth.confirmChangePassword')}
          </Button>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-3 text-xs">
        {forced && (
          <div className="rounded-lg border border-warn/40 bg-warn-soft p-2.5 text-ink">
            {t('sp.auth.firstLoginNotice')}
          </div>
        )}
        {(localErr || error) && (
          <div className="rounded-lg border border-bad/40 bg-bad-soft p-2.5 text-bad">
            {localErr ?? error}
          </div>
        )}
        <label className="block space-y-1">
          <span className="font-medium text-ink">{t('sp.auth.currentPassword')}</span>
          <input
            type="password"
            required
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
          />
        </label>
        <label className="block space-y-1">
          <span className="font-medium text-ink">{t('sp.auth.newPassword')}</span>
          <input
            type="password"
            required
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
          />
        </label>
        <label className="block space-y-1">
          <span className="font-medium text-ink">{t('sp.auth.confirmPassword')}</span>
          <input
            type="password"
            required
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
          />
        </label>
      </form>
    </Modal>
  );
}
