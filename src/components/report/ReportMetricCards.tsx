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
  filteredIn: number;
  filteredCashOut: number;
  filteredUnpaidAccruals: number;
  cashEndingBalance: number;
  liveEmployeeBalance?: number | null;
}

export default function ReportMetricCards({
  openingBalance,
  filteredIn,
  filteredCashOut,
  filteredUnpaidAccruals,
  cashEndingBalance,
  liveEmployeeBalance
}: ReportMetricCardsProps) {
  const isReconciled = liveEmployeeBalance !== null && liveEmployeeBalance !== undefined && Math.abs(cashEndingBalance - liveEmployeeBalance) < 0.001;

  const cards = [
    { label: 'الرصيد الافتتاحي', value: openingBalance, icon: Wallet, color: 'slate' },
    { 
      label: 'المقبوضات (+)', 
      value: filteredIn, 
      icon: TrendingUp, 
      color: 'emerald',
      sub: 'توريدات نقدية' 
    },
    { 
      label: 'المدفوعات النقدية (-)', 
      value: filteredCashOut, 
      icon: TrendingDown, 
      color: 'rose',
      sub: 'صرف نقدي مثبت'
    },
    { 
      label: 'مشتريات وآجل مستحق', 
      value: filteredUnpaidAccruals, 
      icon: Info, 
      color: 'amber',
      sub: 'آجل غير مخصوم'
    },
    { 
      label: 'رصيد السيولة بالصندوق', 
      value: cashEndingBalance, 
      icon: CheckCircle2, 
      color: cashEndingBalance >= 0 ? 'emerald' : 'rose', 
      highlight: true,
      sub: liveEmployeeBalance !== null && liveEmployeeBalance !== undefined
        ? (isReconciled ? '✓ مطابق 100% للرصيد الحي' : `الرصيد الحي: ${formatKWD(liveEmployeeBalance)} د.ك`)
        : 'الصافي في الصندوق'
    }
  ];

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x sm:divide-x-reverse divide-slate-200 border-b border-slate-200 bg-slate-50/50 no-print">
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
              <card.icon size={16} className={`shrink-0 ${card.highlight ? 'text-emerald-400' : card.color === 'amber' ? 'text-amber-500' : 'text-slate-400'}`} />
            </div>
            <div className="flex items-baseline gap-1.5">
              <span className={`fluid-kpi font-extrabold font-mono tracking-tight bidi-ltr ${
                card.highlight ? 'text-white' : card.color === 'emerald' ? 'text-emerald-600' : card.color === 'rose' ? 'text-rose-600' : card.color === 'amber' ? 'text-amber-600' : 'text-slate-900'
              }`}>
                {formatKWD(card.value)}
              </span>
              <span className={`text-xs font-bold ${card.highlight ? 'text-white/60' : 'text-slate-400'}`}>د.ك</span>
            </div>
            {card.sub && (
              <p className={`text-[10px] font-semibold ${card.highlight ? 'text-emerald-300/80' : 'text-slate-400'}`}>
                {card.sub}
              </p>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
