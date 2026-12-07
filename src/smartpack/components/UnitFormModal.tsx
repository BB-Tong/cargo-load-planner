import { Box } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '../../ui/common/Button';
import { Modal } from '../../ui/common/Modal';
import { useSmartPackStore } from '../store';
import type { BearingLevel, KdOrder } from '../types';

export function UnitFormModal({
  open,
  orders,
  defaultOrderId,
  onClose,
}: {
  open: boolean;
  orders: KdOrder[];
  defaultOrderId?: string;
  onClose: () => void;
}) {
  const { createUnit } = useSmartPackStore();

  const [orderId, setOrderId] = useState('');
  const [unitCode, setUnitCode] = useState('');
  const [unitName, setUnitName] = useState('');
  const [partSummary, setPartSummary] = useState('');
  const [lengthMm, setLengthMm] = useState(1200);
  const [widthMm, setWidthMm] = useState(1000);
  const [heightMm, setHeightMm] = useState(900);
  const [grossWeightKg, setGrossWeightKg] = useState(720);
  const [bearingLevel, setBearingLevel] = useState<BearingLevel>('B');
  const [allowYaw90, setAllowYaw90] = useState(true);
  const [allowSideLying, setAllowSideLying] = useState(false);
  const [isHazmat, setIsHazmat] = useState(false);
  const [hazmatClass, setHazmatClass] = useState('9');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setOrderId(defaultOrderId || orders[0]?.id || '');
    setUnitCode(`PLT-${Math.floor(100 + Math.random() * 899)}`);
    setUnitName('KD 总成托盘');
    setPartSummary('标准总成件 × 10');
    setLengthMm(1200);
    setWidthMm(1000);
    setHeightMm(900);
    setGrossWeightKg(720);
    setBearingLevel('B');
    setAllowYaw90(true);
    setAllowSideLying(false);
    setIsHazmat(false);
    setHazmatClass('9');
  }, [open, defaultOrderId, orders]);

  const handleSubmit = async () => {
    if (!orderId || !unitCode.trim() || !unitName.trim()) return;
    setSubmitting(true);
    try {
      const ok = await createUnit(orderId, {
        unitCode: unitCode.trim(),
        unitName: unitName.trim(),
        partSummary: partSummary.trim() || unitName.trim(),
        lengthMm: Number(lengthMm),
        widthMm: Number(widthMm),
        heightMm: Number(heightMm),
        grossWeightKg: Number(grossWeightKg),
        bearingLevel,
        bearingSource: 'MANUAL',
        allowYaw90,
        allowSideLying,
        loadPriority: 1,
        isHazmat,
        hazmatClass: isHazmat ? hazmatClass.trim() || '9' : undefined,
        isIrregular: false,
      });
      if (ok) onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      icon={<Box />}
      title="手工新增装柜单元（托盘/木箱）"
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose}>
            取消
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={submitting || !orderId}
            onClick={() => void handleSubmit()}
          >
            {submitting ? '保存中...' : '确认新增'}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
        <label className="space-y-1 sm:col-span-2">
          <span className="font-medium text-ink">所属 KD 订单</span>
          <select
            value={orderId}
            onChange={(e) => setOrderId(e.target.value)}
            className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
          >
            {orders.map((o) => (
              <option key={o.id} value={o.id}>
                {o.orderNo} ({o.brandCode === 'GAC_AION' ? '埃安' : '传祺'} · {o.vehicleModel})
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="font-medium text-ink">托盘编号</span>
          <input
            type="text"
            value={unitCode}
            onChange={(e) => setUnitCode(e.target.value)}
            className="h-9 w-full rounded-lg border border-line bg-card px-3 font-mono text-sm text-ink focus:border-accent focus:outline-none"
          />
        </label>
        <label className="space-y-1">
          <span className="font-medium text-ink">托盘 / 货物名称</span>
          <input
            type="text"
            value={unitName}
            onChange={(e) => setUnitName(e.target.value)}
            className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
          />
        </label>
        <label className="space-y-1 sm:col-span-2">
          <span className="font-medium text-ink">零件摘要说明</span>
          <input
            type="text"
            value={partSummary}
            onChange={(e) => setPartSummary(e.target.value)}
            className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink focus:border-accent focus:outline-none"
          />
        </label>
        <label className="space-y-1">
          <span className="font-medium text-ink">长 (mm)</span>
          <input
            type="number"
            value={lengthMm}
            onChange={(e) => setLengthMm(Number(e.target.value))}
            className="num h-9 w-full rounded-lg border border-line bg-card px-3 font-mono text-sm text-ink"
          />
        </label>
        <label className="space-y-1">
          <span className="font-medium text-ink">宽 (mm)</span>
          <input
            type="number"
            value={widthMm}
            onChange={(e) => setWidthMm(Number(e.target.value))}
            className="num h-9 w-full rounded-lg border border-line bg-card px-3 font-mono text-sm text-ink"
          />
        </label>
        <label className="space-y-1">
          <span className="font-medium text-ink">高 (mm)</span>
          <input
            type="number"
            value={heightMm}
            onChange={(e) => setHeightMm(Number(e.target.value))}
            className="num h-9 w-full rounded-lg border border-line bg-card px-3 font-mono text-sm text-ink"
          />
        </label>
        <label className="space-y-1">
          <span className="font-medium text-ink">毛重 (kg)</span>
          <input
            type="number"
            value={grossWeightKg}
            onChange={(e) => setGrossWeightKg(Number(e.target.value))}
            className="num h-9 w-full rounded-lg border border-line bg-card px-3 font-mono text-sm text-ink"
          />
        </label>
        <label className="space-y-1">
          <span className="font-medium text-ink">承重等级</span>
          <select
            value={bearingLevel}
            onChange={(e) => setBearingLevel(e.target.value as BearingLevel)}
            className="h-9 w-full rounded-lg border border-line bg-card px-3 text-sm text-ink"
          >
            <option value="A">A · 只能放底</option>
            <option value="B">B · 可放底</option>
            <option value="C">C · 可叠放</option>
            <option value="D">D · 必须顶层</option>
          </select>
        </label>
        <div className="flex flex-col justify-center gap-2">
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={allowYaw90} onChange={(e) => setAllowYaw90(e.target.checked)} />
            <span>允许水平旋转 90°</span>
          </label>
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              checked={allowSideLying}
              onChange={(e) => setAllowSideLying(e.target.checked)}
            />
            <span>允许侧卧摆放</span>
          </label>
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={isHazmat} onChange={(e) => setIsHazmat(e.target.checked)} />
            <span>IMDG 危险品</span>
          </label>
        </div>
        {isHazmat && (
          <label className="space-y-1 sm:col-span-2">
            <span className="font-medium text-ink">危险品类别（如 9 / 3 / 2.1）</span>
            <input
              type="text"
              value={hazmatClass}
              onChange={(e) => setHazmatClass(e.target.value)}
              className="h-9 w-full rounded-lg border border-line bg-card px-3 font-mono text-sm text-ink"
            />
          </label>
        )}
      </div>
    </Modal>
  );
}
