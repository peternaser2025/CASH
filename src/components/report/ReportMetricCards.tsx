import React from 'react';
import { 
  Wallet, 
  TrendingUp, 
  TrendingDown, 
  Info, 
  CheckCircle2 
} from 'lucide-react';
import { formatKWD } from '../../utils/format';

interface ReportMetricCardsProps {
  openingBalance: number;
  priorRowCount?: number;
  filteredIn: number;
  operatingReceipts?: number;
  transfersIn?: number;
  filteredCashOut: number;
  operatingCashPayments?: number;
  transfersOut?: number;
  settlements?: number;
  filteredUnpaidAccruals: number;
  cashEndingBalance: number;
  liveEmployeeBalance?: number | null;
  isLoading?: boolean;
  scopeLabel?: string;
  startDateLabel?: string;
}

export default function ReportMetricCards({
  openingBalance,
  priorRowCount = 0,
  filteredIn,
  operatingReceipts,
  transfersIn = 0,
  filteredCashOut,
  operatingCashPayments,
  transfersOut = 0,
  settlements = 0,
  filteredUnpaidAccruals,
  cashEndingBalance,
  liveEmployeeBalance,
  isLoading = false,
  scopeLabel,
  startDateLabel
}: ReportMetricCardsProps) {
  const isReconciled =
    liveEmployeeBalance !== null &&
    liveEmployeeBalance !== undefined &&
    Math.abs(cashEndingBalance - liveEmployeeBalance) < 0.001;

  const openingSub = startDateLabel
    ? priorRowCount > 0
      ? `مرحل من ${priorRowCount} حركة قبل ${startDateLabel}`
      : `لا توجد حركات قبل ${startDateLabel}`
    : 'بداية السجل التاريخي';

  const receiptsSubParts: string[] = [];
  if (operatingReceipts !== undefined) receiptsSubParts.push(`تشغيلي: ${formatKWD(operatingReceipts)}`);
  if (transfersIn > 0) receiptsSubParts.push(`تحويل وارد: ${formatKWD(transfersIn)}`);

  const paymentsSubParts: string[] = [];
  if (operatingCashPayments !== undefined) paymentsSubParts.push(`تشغيلي: ${formatKWD(operatingCashPayments)}`);
  if (transfersOut > 0) paymentsSubParts.push(`تحويل صادر: ${formatKWD(transfersOut)}`);
  if (settlements > 0) paymentsSubParts.push(`تسويات: ${formatKWD(settlements)}`);

  const cards = [
    {
      label: 'الرصيد الافتتاحي',
      value: openingBalance,
      icon: Wallet,
      color: 'slate',
      sub: openingSub
    },
    {
      label: 'المقبوضات (+)',
      value: filteredIn,
      icon: TrendingUp,
      color: 'emerald',
      sub: receiptsSubParts.length > 0 ? receiptsSubParts.join(' • ') : 'توريدات نقدية وتحويلات واردة'
    },
    {
      label: 'المدفوعات النقدية (-)',
      value: filteredCashOut,
      icon: TrendingDown,
      color: 'rose',
      sub: paymentsSubParts.length > 0 ? paymentsSubParts.join(' • ') : 'صرف نقدي مثبت'
    },
    {
      label: 'مشتريات وآجل مستحق',
      value: filteredUnpaidAccruals,
      icon: Info,
      color: 'amber',
      sub: 'آجل غير مخصوم من السيولة'
    },
    {
      label: 'رصيد السيولة بالصندوق',
      value: cashEndingBalance,
      icon: CheckCircle2,
      color: cashEndingBalance >= 0 ? 'emerald' : 'rose',
      highlight: true,
      sub:
        liveEmployeeBalance !== null && liveEmployeeBalance !== undefined
          ? isReconciled
            ? '✓ مطابق 100% للرصيد الحي'
            : `الرصيد الحي: ${formatKWD(liveEmployeeBalance)} د.ك`
          : 'افتتاحي + مقبوضات - مدفوعات'
    }
  ];

  return (
    <div className="border-b border-slate-200 bg-slate-50/50 no-print">
      {scopeLabel && (
        <div className="px-4 sm:px-5 py-2 bg-slate-100/90 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-slate-700">
          <span>{scopeLabel}</span>
          <span className="font-mono text-slate-500 bidi-ltr">
            الافتتاحي + المقبوضات − المدفوعات النقدية = رصيد نهاية الفترة
          </span>
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x sm:divide-x-reverse divide-slate-200">
        {cards.map((card, idx) => (
          <div
            key={idx}
            className={`p-4 sm:p-5 flex flex-col justify-between relative min-w-0 ${
              card.highlight ? 'bg-slate-900 text-white sm:col-span-2 lg:col-span-1' : 'bg-white'
            }`}
          >
            <div className="space-y-2 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <p className={`text-xs font-bold ${card.highlight ? 'text-emerald-400' : 'text-slate-500'}`}>
                  {card.label}
                </p>
                <card.icon
                  size={16}
                  className={`shrink-0 ${
                    card.highlight ? 'text-emerald-400' : card.color === 'amber' ? 'text-amber-500' : 'text-slate-400'
                  }`}
                />
              </div>
              <div className="flex items-baseline gap-1.5">
                {isLoading ? (
                  <span className={`inline-block h-7 w-28 rounded-lg animate-pulse ${card.highlight ? 'bg-white/20' : 'bg-slate-200'}`} />
                ) : (
                  <>
                    <span
                      className={`fluid-kpi font-extrabold font-mono tracking-tight bidi-ltr ${
                        card.highlight
                          ? 'text-white'
                          : card.color === 'emerald'
                            ? 'text-emerald-600'
                            : card.color === 'rose'
                              ? 'text-rose-600'
                              : card.color === 'amber'
                                ? 'text-amber-600'
                                : 'text-slate-900'
                      }`}
                    >
                      {formatKWD(card.value)}
                    </span>
                    <span className={`text-xs font-bold ${card.highlight ? 'text-white/60' : 'text-slate-400'}`}>د.ك</span>
                  </>
                )}
              </div>
              {card.sub && (
                <p className={`text-[10px] font-semibold leading-snug ${card.highlight ? 'text-emerald-300/80' : 'text-slate-500'}`}>
                  {isLoading ? 'جاري التحميل...' : card.sub}
                </p>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
