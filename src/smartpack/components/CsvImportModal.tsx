import { AlertCircle, Download, FileSpreadsheet, Upload } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/common/Button';
import { Modal } from '../../ui/common/Modal';
import { ApiError, ordersApi } from '../api/client';
import { useSmartPackStore } from '../store';

export function CsvImportModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const { thresholds, importOrdersCsv } = useSmartPackStore();
  const [file, setFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [downloadingTemplate, setDownloadingTemplate] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<string[]>([]);

  const handleDownloadTemplate = async () => {
    setDownloadingTemplate(true);
    setErrMsg(null);
    try {
      await ordersApi.downloadTemplate();
    } catch (err) {
      setErrMsg(err instanceof ApiError ? err.message : t('sp.toast.templateDownloadFailed'));
    } finally {
      setDownloadingTemplate(false);
    }
  };

  const handleUpload = async () => {
    if (!file) return;
    setSubmitting(true);
    setErrMsg(null);
    setRowErrors([]);
    try {
      const res = await importOrdersCsv(file);
      if (res.ok) {
        setFile(null);
        onClose();
      } else {
        setErrMsg(res.error ?? t('sp.toast.csvImportFailed'));
        setRowErrors(res.rowErrors ?? []);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      icon={<FileSpreadsheet />}
      title={t('sp.csv.modalTitle')}
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose}>
            {t('common.close')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!file || submitting}
            icon={<Upload className="h-3.5 w-3.5" />}
            onClick={() => void handleUpload()}
          >
            {submitting ? t('sp.csv.uploading') : t('sp.csv.startImport')}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-canvas p-3">
          <div>
            <div className="font-semibold text-ink">{t('sp.csv.limitsTitle')}</div>
            <div className="mt-0.5 text-muted">
              {t('sp.csv.fileLimitPrefix')}
              <b className="text-ink">{thresholds?.maxCsvFileMb ?? 5}</b>
              {t('sp.csv.fileLimitUnit')}
              {t('sp.csv.rowLimitPrefix')}
              <b className="text-ink">{thresholds?.maxCsvRows ?? 1000}</b>
              {t('sp.csv.rowLimitUnit')}
              {t('sp.csv.brandCheckNote')}
            </div>
          </div>
          <button
            type="button"
            disabled={downloadingTemplate}
            onClick={() => void handleDownloadTemplate()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-card px-3 py-1.5 font-semibold text-accent-strong hover:bg-black/5 disabled:opacity-60"
          >
            <Download className="h-3.5 w-3.5" />
            {t('sp.csv.downloadTemplate')}
          </button>
        </div>

        <label className="block space-y-1.5">
          <span className="font-medium text-ink">{t('sp.csv.chooseFile')}</span>
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => {
              setErrMsg(null);
              setRowErrors([]);
              setFile(e.target.files?.[0] ?? null);
            }}
            className="block w-full rounded-lg border border-line bg-card p-2 text-xs text-ink file:mr-3 file:rounded file:border-0 file:bg-accent-soft file:px-3 file:py-1 file:text-xs file:font-semibold file:text-accent-strong"
          />
        </label>

        {errMsg && (
          <div className="rounded-lg border border-bad/40 bg-bad-soft p-3 text-bad">
            <div className="flex items-start gap-2 font-semibold">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{errMsg}</span>
            </div>
            {rowErrors.length > 0 && (
              <ul className="mt-2 max-h-40 list-disc space-y-1 overflow-y-auto pl-5 text-[11px]">
                {rowErrors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
