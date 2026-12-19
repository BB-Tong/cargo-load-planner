import { ClipboardList } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/common/Button';
import { Modal } from '../../ui/common/Modal';
import { useAuthStore } from '../authStore';
import { useSmartPackStore } from '../store';
import type { ConcreteBrandCode, KdMode, KdOrder } from '../types';

export function OrderFormModal({
  open,
  initialOrder,
  onClose,
}: {
  open: boolean;
  initialOrder: KdOrder | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { user } = useAuthStore();
  const { createOrder, updateOrder } = useSmartPackStore();

  const allowedBrands: ConcreteBrandCode[] =
    user?.role === 'BIZ_ADMIN'
      ? ['GAC_AION', 'GAC_TRUMPCHI']
      : user?.allowedBrands?.length
        ? user.allowedBrands
        : ['GAC_AION'];

  const [orderNo, setOrderNo] = useState('');
  const [brandCode, setBrandCode] = useState<ConcreteBrandCode>(allowedBrands[0]);
  const [kdMode, setKdMode] = useState<KdMode>('SKD');
  const [destCountry, setDestCountry] = useState('TH');
  const [destCountryName, setDestCountryName] = useState(() => t('sp.orders.defaultDestCountryName'));
  const [shippingLine, setShippingLine] = useState(() => t('sp.orders.defaultShippingLine'));
  const [vehicleModel, setVehicleModel] = useState('AION Y Plus');
  const [setQty, setSetQty] = useState(30);
  const [etdDate, setEtdDate] = useState('2026-12-30');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (initialOrder) {
      setOrderNo(initialOrder.orderNo);
      setBrandCode(initialOrder.brandCode);
      setKdMode(initialOrder.kdMode);
      setDestCountry(initialOrder.destCountry);
      setDestCountryName(initialOrder.destCountryName);
      setShippingLine(initialOrder.shippingLine);
      setVehicleModel(initialOrder.vehicleModel);
      setSetQty(initialOrder.setQty);
      setEtdDate(initialOrder.etdDate);
    } else {
      setOrderNo(`KD-${new Date().toISOString().slice(2, 7).replace('-', '')}-${Math.floor(100 + Math.random() * 899)}`);
      setBrandCode(allowedBrands[0]);
      setKdMode('SKD');
      setDestCountry('TH');
      setDestCountryName(t('sp.orders.defaultDestCountryName'));
      setShippingLine(t('sp.orders.defaultShippingLine'));
      setVehicleModel('AION Y Plus');
      setSetQty(30);
      setEtdDate('2026-12-30');
    }
  }, [open, initialOrder]);

  const handleSubmit = async () => {
    if (!orderNo.trim() || !destCountry.trim() || !vehicleModel.trim()) return;
    setSubmitting(true);
    try {
      let ok = false;
      if (initialOrder) {
        ok = await updateOrder(initialOrder.id, {
          brandCode,
          kdMode,
          destCountry: destCountry.trim().toUpperCase(),
          destCountryName: destCountryName.trim() || destCountry.trim().toUpperCase(),
          shippingLine: shippingLine.trim() || t('sp.orders.defaultShippingLineFallback'),
          vehicleModel: vehicleModel.trim(),
          setQty: Number(setQty),
          etdDate: etdDate.trim(),
          expectedVersion: initialOrder.version ?? 1,
        });
      } else {
        ok = await createOrder({
          orderNo: orderNo.trim(),
          brandCode,
          kdMode,
          destCountry: destCountry.trim().toUpperCase(),
          destCountryName: destCountryName.trim() || destCountry.trim().toUpperCase(),
          shippingLine: shippingLine.trim() || t('sp.orders.defaultShippingLineFallback'),
          vehicleModel: vehicleModel.trim(),
          setQty: Number(setQty),
          etdDate: etdDate.trim(),
        });
      }
      if (ok) onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      icon={<ClipboardList />}
      title={
        initialOrder
          ? t('sp.orders.orderModalTitleEdit', { orderNo: initialOrder.orderNo })
          : t('sp.orders.orderModalTitleCreate')
      }
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" size="sm" disabled={submitting} onClick={() => void handleSubmit()}>
            {submitting
              ? t('sp.orders.saving')
              : initialOrder
                ? t('sp.orders.btnSaveEdit')
                : t('sp.orders.btnConfirmCreate')}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
        <label className="space-y-1 sm:col-span-2">
          <span className="font-medium text-ink">{t('sp.orders.fieldOrderNo')}</span>
          <input
            type="text"
            disabled={Boolean(initialOrder)}
            value={orderNo}
            onChange={(e) => setOrderNo(e.target.value)}
            className="h-9 w-full rounded-lg border border-line bg-card px-3 font-mono text-sm text-ink focus:border-accent focus:outline-none disabled:opacity-60"
          />
        </label>
        <label className="space-y-1">
          <span className="font-medium text-ink">{t('sp.orders.fieldBrand')}</span>
          <select
            value={brandCode}
            onChange={(e) => setBrandCode(e.target.value as ConcreteBrandCode)}
            className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
          >
            {allowedBrands.map((b) => (
              <option key={b} value={b}>
                {t(`sp.brand.${b}`)} ({b})
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="font-medium text-ink">{t('sp.orders.fieldKdMode')}</span>
          <select
            value={kdMode}
            onChange={(e) => setKdMode(e.target.value as KdMode)}
            className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
          >
            <option value="DKD">DKD</option>
            <option value="SKD">SKD</option>
            <option value="CKD">CKD</option>
          </select>
        </label>
        <label className="space-y-1">
          <span className="font-medium text-ink">{t('sp.orders.fieldDestCountry')}</span>
          <input
            type="text"
            value={destCountry}
            onChange={(e) => setDestCountry(e.target.value)}
            placeholder="TH / SA / MY"
            className="h-9 w-full rounded-lg border border-line bg-card px-3 font-mono text-sm text-ink focus:border-accent focus:outline-none"
          />
        </label>
        <label className="space-y-1">
          <span className="font-medium text-ink">{t('sp.orders.fieldDestCountryName')}</span>
          <input
            type="text"
            value={destCountryName}
            onChange={(e) => setDestCountryName(e.target.value)}
            className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
          />
        </label>
        <label className="space-y-1">
          <span className="font-medium text-ink">{t('sp.orders.fieldShippingLine')}</span>
          <input
            type="text"
            value={shippingLine}
            onChange={(e) => setShippingLine(e.target.value)}
            className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
          />
        </label>
        <label className="space-y-1">
          <span className="font-medium text-ink">{t('sp.orders.fieldVehicleModel')}</span>
          <input
            type="text"
            value={vehicleModel}
            onChange={(e) => setVehicleModel(e.target.value)}
            className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
          />
        </label>
        <label className="space-y-1">
          <span className="font-medium text-ink">{t('sp.orders.fieldSetQty')}</span>
          <input
            type="number"
            min={1}
            max={10000}
            value={setQty}
            onChange={(e) => setSetQty(Number(e.target.value))}
            className="num h-9 w-full rounded-lg border border-line bg-card px-3 font-mono text-sm text-ink focus:border-accent focus:outline-none"
          />
        </label>
        <label className="space-y-1">
          <span className="font-medium text-ink">{t('sp.orders.fieldEtd')}</span>
          <input
            type="date"
            value={etdDate}
            onChange={(e) => setEtdDate(e.target.value)}
            className="num h-9 w-full rounded-lg border border-line bg-card px-3 font-mono text-sm text-ink focus:border-accent focus:outline-none"
          />
        </label>
      </div>
    </Modal>
  );
}
