import React from 'react';
import { CompanyPrintProfile } from '../../utils/printConfig';
import PrintSignatures from '../print/PrintSignatures';
import { formatKWD, isTransferType, parseReportRow, getEffectiveDueMonth } from '../../utils/format';
import { toFils, toKWD } from '../../utils/money';
import { ComputedReportRow } from './ReportTable';

interface ReportPrintFooterProps {
  rows?: any[][];
  computedRows?: ComputedReportRow[];
  openingBalance?: number;
  finalBalance: number;
  totalIncome?: number;
  operatingReceipts?: number;
  transfersIn?: number;
  totalExpense?: number;
  totalCashExpense?: number;
  operatingCashPayments?: number;
  transfersOut?: number;
  settlements?: number;
  unpaidAccruals?: number;
  subsequentNet?: number;
  subsequentRowCount?: number;
  otherBranchScopeNet?: number;
  sheetVsHistoryDiff?: number | null;
  liveBalance?: number | null;
  companyProfile: CompanyPrintProfile;
  showSignatures: boolean;
  showStamp: boolean;
  employeeName?: string;
}

export default function ReportPrintFooter({
  rows = [],
  computedRows,
  openingBalance = 0,
  finalBalance,
  totalIncome,
  operatingReceipts,
  transfersIn = 0,
  totalExpense,
  totalCashExpense,
  operatingCashPayments,
  transfersOut = 0,
  settlements = 0,
  unpaidAccruals,
  subsequentNet = 0,
  subsequentRowCount = 0,
  otherBranchScopeNet = 0,
  sheetVsHistoryDiff = null,
  liveBalance = null,
  companyProfile,
  showSignatures,
  showStamp,
  employeeName
}: ReportPrintFooterProps) {
  // Use computedRows if provided, otherwise parse raw rows
  const activeRows = computedRows || rows.map(parseReportRow);

  const totalIn = totalIncome !== undefined
    ? totalIncome
    : toKWD(activeRows.reduce((acc, row) => acc + toFils(row.income || 0), 0));

  const totalCashOut = totalCashExpense !== undefined
    ? totalCashExpense
    : totalExpense !== undefined
      ? totalExpense
      : toKWD(activeRows.reduce((acc, row) => acc + toFils(row.expense || 0), 0));

  const totalTransfersDisplay = toKWD(
    transfersIn > 0 || transfersOut > 0
      ? toFils(transfersIn) + toFils(transfersOut)
      : activeRows.reduce((acc, row) => {
          if (isTransferType(row.type, row.category)) {
            return acc + toFils((row.income > 0 ? row.income : row.expense) || 0);
          }
          return acc;
        }, 0)
  );

  const branchSummary = Object.entries(
    activeRows.reduce((acc: Record<string, number>, row) => {
      const branch = String(row.branch || 'عام');
      const expFils = toFils(row.expense || 0);
      if (expFils > 0) acc[branch] = (acc[branch] || 0) + expFils;
      return acc;
    }, {} as Record<string, number>)
  ).map(([b, fils]) => [b, toKWD(fils)]) as [string, number][];

  const targetMonthSummary = (Object.entries(
    activeRows.reduce((acc: Record<string, number>, row) => {
      const expFils = toFils(row.expense || 0);
      if (expFils > 0) {
        const effectiveMonth = getEffectiveDueMonth(row);
        acc[effectiveMonth] = (acc[effectiveMonth] || 0) + expFils;
      }
      return acc;
    }, {} as Record<string, number>)
  ).map(([m, fils]) => [m, toKWD(fils)]) as [string, number][]).sort((a, b) => b[0].localeCompare(a[0]));

  const totalDueMonthExpenses = toKWD(
    targetMonthSummary.reduce((acc, [, val]) => acc + toFils(val), 0)
  );

  return (
    <div className="p-4 print:p-3 hidden print:block border-t-2 border-slate-900 bg-white break-inside-avoid">
      <div className="space-y-4 mb-4">
        {/* Compact 3-column summary for official accounting records */}
        <div className="grid grid-cols-3 gap-3 border border-slate-300 rounded-xl p-3 bg-slate-50/50 break-inside-avoid">
          {/* Column 1: Financial Balance Totals */}
          <div className="space-y-2 border-l border-slate-200 pl-3">
            <h3 className="text-[11px] font-black border-b border-slate-900 pb-1 text-slate-900">
              ملخص السيولة النقدية بالصندوق
            </h3>
            <div className="space-y-1">
              <div className="flex justify-between text-[9px] font-bold">
                <span className="text-slate-600">الرصيد الافتتاحي:</span>
                <span className="font-mono text-slate-900 bidi-ltr">{formatKWD(openingBalance)}</span>
              </div>
              <div className="flex justify-between text-[9px] font-bold">
                <span className="text-slate-600">إجمالي المقبوضات (+):</span>
                <span className="font-mono text-emerald-700 bidi-ltr">+{formatKWD(totalIn)}</span>
              </div>
              {operatingReceipts !== undefined && transfersIn > 0 && (
                <div className="flex justify-between text-[8px] font-semibold text-slate-500">
                  <span>تشغيلي: {formatKWD(operatingReceipts)}</span>
                  <span>تحويل وارد: {formatKWD(transfersIn)}</span>
                </div>
              )}
              <div className="flex justify-between text-[9px] font-bold">
                <span className="text-slate-600">إجمالي المدفوعات النقدية (-):</span>
                <span className="font-mono text-rose-700 bidi-ltr">-{formatKWD(totalCashOut)}</span>
              </div>
              {operatingCashPayments !== undefined && (transfersOut > 0 || settlements > 0) && (
                <div className="text-[8px] font-semibold text-slate-500 leading-tight">
                  تشغيلي: {formatKWD(operatingCashPayments)}
                  {transfersOut > 0 ? ` | تحويل صادر: ${formatKWD(transfersOut)}` : ''}
                  {settlements > 0 ? ` | تسويات: ${formatKWD(settlements)}` : ''}
                </div>
              )}
              {totalTransfersDisplay > 0 && (
                <div className="flex justify-between text-[9px] font-bold text-blue-700">
                  <span>إجمالي التحويلات:</span>
                  <span className="font-mono bidi-ltr">{formatKWD(totalTransfersDisplay)}</span>
                </div>
              )}
              {unpaidAccruals !== undefined && unpaidAccruals > 0 && (
                <div className="flex justify-between text-[8.5px] font-bold text-amber-700">
                  <span>آجل غير مسدد (غير مخصوم):</span>
                  <span className="font-mono bidi-ltr">{formatKWD(unpaidAccruals)}</span>
                </div>
              )}
              <div className="pt-1.5 border-t border-slate-900 flex justify-between text-[11px] font-black text-slate-950">
                <span>رصيد نهاية الفترة:</span>
                <span className="font-mono bidi-ltr">{formatKWD(finalBalance)} د.ك</span>
              </div>
              {liveBalance !== null && Math.abs(finalBalance - liveBalance) >= 0.001 && (
                <div className="pt-1 border-t border-dashed border-slate-300 space-y-0.5 text-[8px] font-bold text-slate-700">
                  {subsequentRowCount > 0 && (
                    <div className="flex justify-between">
                      <span>حركات بعد الفترة ({subsequentRowCount}):</span>
                      <span className="font-mono bidi-ltr">{subsequentNet >= 0 ? '+' : ''}{formatKWD(subsequentNet)}</span>
                    </div>
                  )}
                  {Math.abs(otherBranchScopeNet) >= 0.001 && (
                    <div className="flex justify-between">
                      <span>فروع/أقسام أخرى:</span>
                      <span className="font-mono bidi-ltr">{otherBranchScopeNet >= 0 ? '+' : ''}{formatKWD(otherBranchScopeNet)}</span>
                    </div>
                  )}
                  {sheetVsHistoryDiff !== null && Math.abs(sheetVsHistoryDiff) >= 0.001 && (
                    <div className="flex justify-between text-amber-800">
                      <span>فرق جدول الموظفين عن السجل:</span>
                      <span className="font-mono bidi-ltr">{sheetVsHistoryDiff >= 0 ? '+' : ''}{formatKWD(sheetVsHistoryDiff)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-slate-950 font-black">
                    <span>الرصيد الحي المعتمد:</span>
                    <span className="font-mono bidi-ltr">{formatKWD(liveBalance)} د.ك</span>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Column 2: Branches */}
          <div className="space-y-2 border-l border-slate-200 pl-3">
            <h3 className="text-[11px] font-black border-b border-slate-900 pb-1 text-slate-900">المصروفات حسب الفرع</h3>
            <div className="space-y-1">
              {branchSummary.map(([branch, total]) => (
                <div key={branch} className="flex justify-between text-[9px] border-b border-slate-200/50 py-0.5">
                  <span className="font-bold text-slate-700">{branch}:</span>
                  <span className="font-mono font-black">{formatKWD(total)}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Column 3: Target Months - Complete without omission or truncation */}
          <div className="space-y-2">
            <div className="flex justify-between items-center border-b border-slate-900 pb-1">
              <h3 className="text-[11px] font-black text-slate-900">المصاريف حسب شهور الاستحقاق</h3>
              <span className="text-[8px] font-bold px-1.5 py-0.2 bg-slate-200 text-slate-800 rounded">
                شامل 100%
              </span>
            </div>
            <div className="space-y-1">
              {targetMonthSummary.map(([month, total]) => (
                <div key={month} className="flex justify-between text-[9px] border-b border-slate-200/50 py-0.5">
                  <span className="font-bold text-slate-700">{month}:</span>
                  <span className="font-mono font-black">{formatKWD(total)}</span>
                </div>
              ))}
              {targetMonthSummary.length === 0 && (
                <span className="text-[9px] text-slate-400">لا توجد مصروفات</span>
              )}
              {targetMonthSummary.length > 0 && (
                <div className="pt-1 border-t border-slate-900 flex justify-between text-[9px] font-black text-slate-900">
                  <span>إجمالي الشهور:</span>
                  <span className="font-mono">{formatKWD(totalDueMonthExpenses)} د.ك</span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Official Multi-Box Signatures & Corporate Seal */}
        {showSignatures && (
          <div className="pt-2 break-inside-avoid">
            <PrintSignatures
              profile={companyProfile}
              showStamp={showStamp}
              preparedBy="المحاسب المسؤول / مدخل البيانات"
              auditedBy="رئيس الحسابات والتدقيق الداخلي"
              approvedBy="اعتماد المدير المالي العام"
              receivedBy={`أمين ومستلم العهدة (${employeeName || 'المسؤول'})`}
            />
          </div>
        )}
      </div>
      
      <div className="flex justify-between items-end pt-3 border-t border-slate-200">
        <div className="space-y-0.5">
          <p className="text-[8px] font-black text-slate-500 uppercase tracking-widest">{companyProfile.companyNameEn} | SECURE REPORTING ENGINE</p>
          <p className="text-[6px] font-bold text-slate-400 italic">هذا المستند تم استخراجه وتدقيقه إلكترونياً ويخضع لمعايير الرقابة والمطابقة المحاسبية الرسمية.</p>
        </div>
        <div className="text-left">
          <p className="text-[8px] font-black text-slate-700">صفحة 1 من 1</p>
        </div>
      </div>
    </div>
  );
}
