import { AlertCircle, KeyRound, Lock, User } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/common/Button';
import { Card } from '../../ui/common/Card';
import { useAuthStore } from '../authStore';

export function LoginPage() {
  const { t, locale, setLocale } = useI18n();
  const { login, error, sessionExpiredNotice, clearError } = useAuthStore();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [orgCode, setOrgCode] = useState('');
  const [showOrgInput, setShowOrgInput] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) return;
    setSubmitting(true);
    try {
      await login(username.trim(), password, showOrgInput ? orgCode.trim() : undefined);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-canvas p-4 text-ink">
      <div className="mb-6 flex items-center gap-3">
        <svg viewBox="0 0 32 32" className="h-10 w-10 shrink-0" aria-hidden>
          <rect width="32" height="32" rx="9" fill="var(--color-ink)" />
          <path d="M8 19.5 16 15l8 4.5L16 24z" fill="var(--color-accent)" />
          <path d="M8 19.5V12l8-4.5V15z" fill="#fff" fillOpacity="0.9" />
          <path d="M24 19.5V12l-8-4.5V15z" fill="#fff" fillOpacity="0.55" />
        </svg>
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">{t('sp.app.title')}</h1>
          <p className="text-xs text-muted">{t('sp.auth.loginSubtitle')}</p>
        </div>
      </div>

      <Card className="w-full max-w-md p-6">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-ink">{t('sp.auth.loginTitle')}</h2>
          <button
            type="button"
            onClick={() => setLocale(locale === 'zh' ? 'en' : 'zh')}
            className="rounded-lg border border-line bg-canvas px-2.5 py-1 text-xs font-medium text-ink-soft hover:bg-black/5"
          >
            {locale === 'zh' ? t('lang.en') : t('lang.zh')}
          </button>
        </div>

        {sessionExpiredNotice && (
          <div className="mb-4 flex items-start gap-2 rounded-lg border border-warn/40 bg-warn-soft p-3 text-xs text-ink">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
            <span>{sessionExpiredNotice}</span>
          </div>
        )}

        {error && (
          <div className="mb-4 flex items-start gap-2 rounded-lg border border-bad/40 bg-bad-soft p-3 text-xs text-bad">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-ink">{t('sp.auth.username')}</span>
            <div className="relative">
              <User className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted" />
              <input
                type="text"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => {
                  clearError();
                  setUsername(e.target.value);
                }}
                placeholder="admin / planner"
                className="h-9 w-full rounded-lg border border-line bg-card pl-9 pr-3 text-sm text-ink focus:border-accent focus:outline-none"
              />
            </div>
          </label>

          <label className="block space-y-1 text-xs">
            <span className="font-medium text-ink">{t('sp.auth.password')}</span>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted" />
              <input
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => {
                  clearError();
                  setPassword(e.target.value);
                }}
                placeholder="••••••••"
                className="h-9 w-full rounded-lg border border-line bg-card pl-9 pr-3 text-sm text-ink focus:border-accent focus:outline-none"
              />
            </div>
          </label>

          <div>
            <button
              type="button"
              onClick={() => setShowOrgInput((v) => !v)}
              className="text-[11px] font-medium text-accent-strong hover:underline"
            >
              {showOrgInput ? t('sp.auth.hideOrgCode') : t('sp.auth.showOrgCode')}
            </button>
            {showOrgInput && (
              <input
                type="text"
                aria-label={t('sp.auth.orgCode')}
                value={orgCode}
                onChange={(e) => setOrgCode(e.target.value)}
                placeholder="GAC_DEFAULT"
                className="mt-1.5 h-9 w-full rounded-lg border border-line bg-card px-3 text-xs text-ink focus:border-accent focus:outline-none"
              />
            )}
          </div>

          <Button
            type="submit"
            variant="primary"
            className="w-full justify-center"
            disabled={submitting}
            icon={<KeyRound className="h-4 w-4" />}
          >
            {submitting ? t('sp.auth.signingIn') : t('sp.auth.signIn')}
          </Button>
        </form>

        <p className="mt-4 border-t border-line pt-3 text-[11px] leading-relaxed text-muted">
          {t('sp.auth.noSelfSignup')}
        </p>
      </Card>
    </div>
  );
}
