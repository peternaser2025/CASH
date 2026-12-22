import React, { useState, useEffect, useMemo } from 'react';
import { 
  BookOpen, 
  Download, 
  Printer, 
  RefreshCw, 
  Search, 
  Copy, 
  Check, 
  Layers, 
  CheckCircle2, 
  Building, 
  User, 
  Scale, 
  FileText,
  RotateCcw,
  AlertCircle
} from 'lucide-react';
import { fetchCanonicalLedger, subscribeDataVersion, CanonicalDataMeta } from '../services/canonicalDataService';
import { EmployeeBalance } from '../types';
import {
  parseReportRow,
  safeParseReportRow,
  matchBranch,
  normalizeArabic,
  formatKWD,
  isTransferType,
  isAccrualType,
  isSettlementTransactionType,
  extractTransferParties
} from '../utils/format';
import { toFils, toKWD } from '../utils/money';
import { getKuwaitTodayISO, dedupeStringList } from '../utils/kuwaitTime';
import VoucherModal, { VoucherData } from './VoucherModal';
import { exportElementToPDF } from '../utils/pdfExport';
import { 
  getCompanyProfile, 
  getPrintDisplayOptions, 
  PrintDisplayOptions,
  CompanyPrintProfile
} from '../utils/printConfig';
import PrintHeader from './print/PrintHeader';
import PrintSignatures from './print/PrintSignatures';
import PrintWatermark from './print/PrintWatermark';
import PrintToolbar from './print/PrintToolbar';
import PrintSettingsModal from './PrintSettingsModal';

interface JournalEntriesProps {
  balances?: EmployeeBalance[];
  branches: string[];
  categories: string[];
  employees: string[];
  onRefresh: () => void;
}

interface JournalLine {
  id: string;
  voucherNo: string;
  date: string;
  accountDebit: string;
  accountCredit: string;
  debit: number;
  credit: number;
  statement: string;
  branch: string;
  employee: string;
  category: string;
  refNo?: string;
}

export default function JournalEntries({
  branches,
  categories,
  employees,
  onRefresh
}: JournalEntriesProps) {
  const [loading, setLoading] = useState(true);
  const [reportRows, setReportRows] = useState<any[]>([]);
  const [dataMeta, setDataMeta] = useState<CanonicalDataMeta | null>(null);
  const [selectedBranch, setSelectedBranch] = useState<string>('all');
  const [selectedEmployee, setSelectedEmployee] = useState<string>('all');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [companyProfile, setCompanyProfile] = useState<CompanyPrintProfile>(getCompanyProfile());
  const [printOptions, setPrintOptions] = useState<PrintDisplayOptions>(getPrintDisplayOptions());
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [activeVoucher, setActiveVoucher] = useState<VoucherData | null>(null);
  const [isVoucherModalOpen, setIsVoucherModalOpen] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const uniqueBranches = useMemo(() => dedupeStringList(branches), [branches]);
  const uniqueCategories = useMemo(() => dedupeStringList(categories), [categories]);
  const uniqueEmployees = useMemo(() => dedupeStringList(employees), [employees]);

  const loadData = async (forceRefresh: boolean = false) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetchCanonicalLedger({}, forceRefresh);
      setReportRows(res.rawRows || []);
      setDataMeta(res.meta);
      if (res.meta.error) {
        setErrorMsg(res.meta.error);
      }
    } catch (e: any) {
      console.error('Failed to load transactions for journal:', e);
      setErrorMsg(e?.message || 'تعذر تحميل بيانات دفتر القيود المحاسبية. يرجى المحاولة مرة أخرى.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData(false);
    return subscribeDataVersion(() => {
      loadData(true);
    });
  }, []);

  // Convert raw rows into professional Double-Entry Accounting Journal Entries (Canonical Accounting Rules)
  const journalEntries: JournalLine[] = useMemo(() => {
    const entries: JournalLine[] = [];

    reportRows.forEach((r, idx) => {
      const pRow = safeParseReportRow(r, idx);
      if (!pRow) return;
      const date = pRow.date || '';
      const type = pRow.type || '';
      const cat = pRow.category || 'مصروفات متنوعة';
      const desc = pRow.description || '';
      const inc = pRow.income;
      const exp = pRow.expense;
      const branch = pRow.branch || 'المركز الرئيسي';
      const employee = pRow.employee || 'الخزينة';
      
      const voucherNo = `JV-${date ? date.replace(/-/g, '').slice(2) : '000000'}-${String(idx + 1).padStart(4, '0')}`;

      const isTransfer = isTransferType(type, cat, desc);
      const isSettlement = isSettlementTransactionType(type, cat, desc);
      const isAccrual = isSettlement ? false : isAccrualType(type, cat, desc);
      const amountVal = inc > 0 ? inc : exp;

      if (amountVal <= 0) return;

      if (isTransfer) {
        // Strict custody-to-custody transfer ONLY: never hit P&L expenses or invent bank/main box receipts
        const isIncoming = inc > 0;
        const { fromWhom, toWhom } = extractTransferParties(desc, cat, employee, isIncoming);
        entries.push({
          id: `j-${idx}-1`,
          voucherNo,
          date,
          accountDebit: `حـ/ عهدة نقدية للموظف - ${toWhom}`,
          accountCredit: `حـ/ عهدة نقدية للموظف - ${fromWhom}`,
          debit: amountVal,
          credit: amountVal,
          statement: `تحويل عهدة (من عهدة إلى عهدة): ${desc || 'حركة عهدة داخلية'}`,
          branch,
          employee,
          category: cat
        });
      } else if (isSettlement && exp > 0) {
        // Settlement reduces Payables (حـ/ أرصدة دائنة وموردين), never double-counted into Operating Expenses
        entries.push({
          id: `j-${idx}-1`,
          voucherNo,
          date,
          accountDebit: `حـ/ أرصدة دائنة وموردين (${desc || cat})`,
          accountCredit: `حـ/ عهدة نقدية للموظف - ${employee}`,
          debit: exp,
          credit: exp,
          statement: `سداد التزام ومستحقات سابقة: ${desc || cat}`,
          branch,
          employee,
          category: cat
        });
      } else if (exp > 0) {
        if (isAccrual) {
          // Accrual Entry: Dr. Expense / Cr. Accounts Payable (الموردين والالتزامات)
          entries.push({
            id: `j-${idx}-1`,
            voucherNo,
            date,
            accountDebit: `حـ/ مصروفات ${cat} - فرع ${branch}`,
            accountCredit: `حـ/ أرصدة دائنة وموردين (${desc || cat})`,
            debit: exp,
            credit: exp,
            statement: `إثبات استحقاق آجل: ${desc || cat}`,
            branch,
            employee,
            category: cat
          });
        } else {
          // Cash Expense: Dr. Expense Account / Cr. Employee Custody Account
          entries.push({
            id: `j-${idx}-1`,
            voucherNo,
            date,
            accountDebit: `حـ/ مصروفات ${cat} - فرع ${branch}`,
            accountCredit: `حـ/ عهدة نقدية للموظف - ${employee}`,
            debit: exp,
            credit: exp,
            statement: `صرف نقدي من العهدة: ${desc || cat}`,
            branch,
            employee,
            category: cat
          });
        }
      } else if (inc > 0) {
        // Revenue / Cash Sale
        entries.push({
          id: `j-${idx}-1`,
          voucherNo,
          date,
          accountDebit: `حـ/ عهدة نقدية للموظف - ${employee}`,
          accountCredit: `حـ/ إيرادات ومبيعات نقدية - ${cat}`,
          debit: inc,
          credit: inc,
          statement: `تسجيل إيراد / توريد نقدي: ${desc || cat}`,
          branch,
          employee,
          category: cat
        });
      }
    });

    return entries.reverse(); // Newest first
  }, [reportRows]);

  const hasActiveFilters = selectedBranch !== 'all' || selectedEmployee !== 'all' || selectedCategory !== 'all' || searchTerm.trim() !== '';

  const resetFilters = () => {
    setSelectedBranch('all');
    setSelectedEmployee('all');
    setSelectedCategory('all');
    setSearchTerm('');
  };

  // Filtered Journal Entries
  const filteredEntries = useMemo(() => {
    return journalEntries.filter(entry => {
      if (selectedBranch !== 'all' && !matchBranch(entry.branch, selectedBranch)) return false;
      if (selectedEmployee !== 'all' && entry.employee !== selectedEmployee) return false;
      if (selectedCategory !== 'all' && entry.category !== selectedCategory) return false;
      if (searchTerm) {
        const q = normalizeArabic(searchTerm.toLowerCase().trim());
        const matches = 
          normalizeArabic(entry.voucherNo).includes(q) ||
          normalizeArabic(entry.statement).includes(q) ||
          normalizeArabic(entry.accountDebit).includes(q) ||
          normalizeArabic(entry.accountCredit).includes(q) ||
          normalizeArabic(entry.employee).includes(q);
        if (!matches) return false;
      }
      return true;
    });
  }, [journalEntries, selectedBranch, selectedEmployee, selectedCategory, searchTerm]);

  // Totals in integer Fils for exact KWD precision
  const totals = useMemo(() => {
    let debitFils = 0;
    let creditFils = 0;
    filteredEntries.forEach(e => {
      debitFils += toFils(e.debit);
      creditFils += toFils(e.credit);
    });
    return {
      totalDebit: toKWD(debitFils),
      totalCredit: toKWD(creditFils),
      isBalanced: Math.abs(debitFils - creditFils) === 0,
      count: filteredEntries.length
    };
  }, [filteredEntries]);

  const copyAsText = () => {
    if (loading || filteredEntries.length === 0) return;
    const text = filteredEntries.map(e => 
      `${e.date}\t${e.voucherNo}\t${e.accountDebit}\t${e.debit.toFixed(3)}\t0.000\t${e.statement}\n` +
      `${e.date}\t${e.voucherNo}\t${e.accountCredit}\t0.000\t${e.credit.toFixed(3)}\t${e.statement}`
    ).join('\n');

    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  const exportCSV = () => {
    if (loading || filteredEntries.length === 0) return;
    const headers = ['التاريخ', 'رقم السند', 'الحساب المدين (Dr)', 'الحساب الدائن (Cr)', 'المبلغ المدين (KWD)', 'المبلغ الدائن (KWD)', 'البيان المحاسبي', 'الفرع', 'الموظف'];
    const rows = filteredEntries.map(e => [
      `"${e.date}"`,
      `"${e.voucherNo}"`,
      `"${e.accountDebit}"`,
      `"${e.accountCredit}"`,
      e.debit.toFixed(3),
      e.credit.toFixed(3),
      `"${e.statement.replace(/"/g, '""')}"`,
      `"${e.branch}"`,
      `"${e.employee}"`
    ]);

    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `Journal_Entries_${getKuwaitTodayISO()}.csv`;
    link.click();
  };

  const handlePrint = () => {
    if (loading || filteredEntries.length === 0) return;
    window.print();
  };

  const handleExportPDF = async () => {
    if (loading || filteredEntries.length === 0) return;
    const el = document.getElementById('printable-journal-report');
    if (!el) return;
    setPdfLoading(true);
    setErrorMsg(null);
    try {
      await exportElementToPDF(el, {
        filename: `دفتر_القيود_المحاسبية_${getKuwaitTodayISO()}.pdf`,
        orientation: printOptions.paperSize === 'A4-landscape' ? 'landscape' : 'portrait',
        margins: 'narrow',
        scale: 100
      });
    } catch (e: any) {
      console.error('Failed to export Journal to PDF:', e);
      setErrorMsg(e?.message || 'تعذر تصدير ملف PDF لدفتر القيود المحاسبية.');
    } finally {
      setPdfLoading(false);
    }
  };

  return (
    <div className="space-y-5 sm:space-y-6 min-w-0 max-w-full" dir="rtl">
      {errorMsg && (
        <div className="no-print p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertCircle size={18} className="text-rose-600 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => loadData(true)}
              aria-label="إعادة محاولة تحميل القيود"
              className="min-h-[36px] px-3 py-1 rounded-xl bg-rose-600 text-white font-black cursor-pointer shrink-0 flex items-center gap-1"
            >
              <RotateCcw size={13} />
              <span>إعادة المحاولة</span>
            </button>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              aria-label="إغلاق رسالة الخطأ"
              className="min-h-[36px] px-3 py-1 rounded-xl bg-white border border-rose-200 text-rose-700 font-black cursor-pointer shrink-0"
            >
              إغلاق
            </button>
          </div>
        </div>
      )}

      {/* Universal Print Toolbar */}
      <PrintToolbar
        options={printOptions}
        onChangeOptions={setPrintOptions}
        onPrint={handlePrint}
        onExportPDF={handleExportPDF}
        pdfLoading={pdfLoading}
        disabled={loading || filteredEntries.length === 0}
        onOpenSettings={() => setIsSettingsOpen(true)}
        allowThermal={false}
      />

      {/* Top Banner - Control & Export Bar */}
      <div className="no-print bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 text-white p-4 sm:p-6 lg:p-8 rounded-2xl sm:rounded-3xl border border-slate-700 shadow-xl flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4 sm:gap-6">
        <div className="flex items-start sm:items-center gap-3.5 sm:gap-4 min-w-0">
          <div className="p-3 sm:p-3.5 bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 rounded-2xl shrink-0">
            <BookOpen size={28} />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 rounded-full text-[10px] font-black uppercase tracking-wider">
                النظام المحاسبي المزدوج (Double-Entry Engine)
              </span>
              {dataMeta && (
                <span className="text-[11px] text-slate-300 font-bold bidi-ltr">
                  • {dataMeta.sourceLabelAr} ({dataMeta.rowCount} سجل • {dataMeta.asOf})
                </span>
              )}
            </div>
            <h1 className="fluid-section-title font-black mt-1.5 leading-snug">دفتر القيود المحاسبية اليومية وميزان الحركة</h1>
            <p className="text-xs text-slate-300 font-bold mt-1 leading-relaxed">
              توليد قيود اليومية آلياً (من حـ/ مدين إلى حـ/ دائن) بدقة الفلس الكويتي وجاهزة للترحيل إلى ERP أو Excel
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto shrink-0">
          <button
            onClick={() => {
              loadData(true);
              onRefresh();
            }}
            disabled={loading}
            aria-label="تحديث القيود المحاسبية"
            className="min-h-[40px] flex-1 sm:flex-initial flex items-center justify-center gap-2 px-3.5 py-2 bg-slate-800 hover:bg-slate-700 active:scale-95 text-slate-200 text-xs font-black rounded-xl border border-slate-600 transition-all cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin text-emerald-400' : ''} />
            <span>تحديث القيود</span>
          </button>

          <button
            onClick={copyAsText}
            disabled={loading || filteredEntries.length === 0}
            aria-label="نسخ جدول القيود المحاسبية"
            className="min-h-[40px] flex-1 sm:flex-initial flex items-center justify-center gap-2 px-3.5 py-2 bg-slate-800 hover:bg-slate-700 active:scale-95 text-slate-200 text-xs font-black rounded-xl border border-slate-600 transition-all cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
            title="نسخ جدول القيود المحاسبية لبرنامج المحاسبة أو الإكسيل"
          >
            {copied ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
            <span>{copied ? 'تم النسخ بنجاح' : 'نسخ القيود'}</span>
          </button>

          <button
            onClick={exportCSV}
            disabled={loading || filteredEntries.length === 0}
            aria-label="تصدير القيود بصيغة Excel CSV"
            className="min-h-[40px] flex-1 sm:flex-initial flex items-center justify-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white text-xs font-black rounded-xl shadow-lg shadow-emerald-600/20 transition-all cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Download size={14} />
            <span>تصدير Excel / CSV</span>
          </button>

          <button
            onClick={handlePrint}
            disabled={loading || filteredEntries.length === 0}
            aria-label="طباعة دفتر القيود"
            className="min-w-[40px] min-h-[40px] p-2.5 bg-slate-800 hover:bg-slate-700 active:scale-95 text-slate-200 rounded-xl border border-slate-600 transition-all cursor-pointer flex items-center justify-center shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
            title="طباعة دفتر القيود"
          >
            <Printer size={16} />
          </button>
        </div>
      </div>

      {/* Accounting Totals & Balance Bar */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 no-print">
        {/* Total Debit */}
        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between gap-3 min-w-0">
          <div className="min-w-0">
            <p className="text-[11px] font-black text-slate-400 uppercase">إجمالي الجانب المدين (Dr.)</p>
            {loading ? (
              <div className="h-8 bg-slate-100 rounded-xl w-32 animate-pulse mt-2"></div>
            ) : errorMsg && reportRows.length === 0 ? (
              <>
                <p className="fluid-kpi font-black text-rose-600 mt-1 font-mono">—</p>
                <p className="text-[10px] text-rose-600 font-bold mt-0.5">تعذر تحميل القيود</p>
              </>
            ) : (
              <>
                <p className="fluid-kpi font-black text-slate-900 mt-1 font-mono">
                  <span className="bidi-ltr">{formatKWD(totals.totalDebit)}</span> <span className="text-xs font-normal">د.ك</span>
                </p>
                <p className="text-[10px] text-slate-500 font-bold mt-0.5"><span className="bidi-ltr">{totals.count}</span> قيد محاسبي</p>
              </>
            )}
          </div>
          <div className="p-3 bg-blue-50 text-blue-600 rounded-2xl shrink-0">
            <Scale size={22} />
          </div>
        </div>

        {/* Total Credit */}
        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between gap-3 min-w-0">
          <div className="min-w-0">
            <p className="text-[11px] font-black text-slate-400 uppercase">إجمالي الجانب الدائن (Cr.)</p>
            {loading ? (
              <div className="h-8 bg-slate-100 rounded-xl w-32 animate-pulse mt-2"></div>
            ) : errorMsg && reportRows.length === 0 ? (
              <>
                <p className="fluid-kpi font-black text-rose-600 mt-1 font-mono">—</p>
                <p className="text-[10px] text-rose-600 font-bold mt-0.5">تعذر التحقق</p>
              </>
            ) : (
              <>
                <p className="fluid-kpi font-black text-slate-900 mt-1 font-mono">
                  <span className="bidi-ltr">{formatKWD(totals.totalCredit)}</span> <span className="text-xs font-normal">د.ك</span>
                </p>
                <p className="text-[10px] text-slate-500 font-bold mt-0.5">
                  {filteredEntries.length === 0
                    ? 'لا توجد قيود مطابقة'
                    : totals.isBalanced
                    ? 'مطابق تماماً للمدين'
                    : 'غير مطابق للمدين'}
                </p>
              </>
            )}
          </div>
          <div className="p-3 bg-indigo-50 text-indigo-600 rounded-2xl shrink-0">
            <Scale size={22} />
          </div>
        </div>

        {/* Double-Entry Equilibrium Check */}
        <div className={`sm:col-span-2 lg:col-span-1 p-4 sm:p-5 rounded-2xl border shadow-sm flex items-center justify-between gap-3 min-w-0 ${
          loading
            ? 'bg-slate-50 border-slate-200 text-slate-700'
            : errorMsg && reportRows.length === 0
            ? 'bg-rose-50 border-rose-200 text-rose-950'
            : filteredEntries.length === 0
            ? 'bg-slate-50 border-slate-200 text-slate-800'
            : totals.isBalanced
            ? 'bg-emerald-50/80 border-emerald-200 text-emerald-950'
            : 'bg-rose-50 border-rose-200 text-rose-950'
        }`}>
          <div className="min-w-0">
            <p className="text-[11px] font-black text-slate-600">شرط توازن القيود المحاسبية</p>
            <p className="text-base sm:text-lg font-black mt-1 flex flex-wrap items-center gap-1.5 leading-snug">
              {loading ? (
                <span>جاري تدقيق توازن الدفتر...</span>
              ) : errorMsg && reportRows.length === 0 ? (
                <span>تعذر التحقق من التوازن (فشل التحميل)</span>
              ) : filteredEntries.length === 0 ? (
                <span>لا توجد قيود للتحقق من توازنها</span>
              ) : totals.isBalanced ? (
                <>
                  <CheckCircle2 size={18} className="text-emerald-600 shrink-0" />
                  <span>الدفتر متوازن 100% (المدين = الدائن)</span>
                </>
              ) : (
                <span>⚠️ يوجد عدم توازن بمقدار <span className="bidi-ltr">{formatKWD(Math.abs(totals.totalDebit - totals.totalCredit))}</span> د.ك</span>
              )}
            </p>
            <p className={`text-[10px] font-bold mt-0.5 ${
              loading
                ? 'text-slate-500'
                : errorMsg && reportRows.length === 0
                ? 'text-rose-700'
                : filteredEntries.length === 0
                ? 'text-slate-500'
                : totals.isBalanced
                ? 'text-emerald-700'
                : 'text-rose-700'
            }`}>
              {loading
                ? 'يتم قراءة القيود من المصدر قبل إصدار النتيجة'
                : errorMsg && reportRows.length === 0
                ? 'أصلح الاتصال وأعد المحاولة للتحقق من مطابقة المدين والدائن'
                : filteredEntries.length === 0
                ? 'أضف حركات أو أعد ضبط الفلاتر لعرض حالة التوازن'
                : totals.isBalanced
                ? 'معتمد ومطابق للمعايير المحاسبية الدولية'
                : 'يرجى مراجعة القيود الظاهرة أعلاه'}
            </p>
          </div>
        </div>
      </div>

      {/* Filter Toolbar - Hidden on print */}
      <div className="no-print bg-white p-4 sm:p-5 rounded-2xl sm:rounded-3xl border border-slate-200 shadow-sm space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {/* Search Box */}
          <div className="relative min-w-0">
            <Search className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" size={16} />
            <input
              type="text"
              placeholder="بحث برقم السند، الحساب، البيان..."
              aria-label="بحث في دفتر القيود برقم السند أو الحساب أو البيان"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full min-h-[42px] bg-slate-50 border border-slate-200 rounded-xl pr-10 pl-4 py-2 text-xs text-slate-800 font-bold focus:outline-none focus:border-emerald-500"
            />
          </div>

          {/* Branch Filter */}
          <div className="relative min-w-0">
            <Building className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" size={16} />
            <select
              value={selectedBranch}
              aria-label="تصفية القيود حسب الفرع"
              onChange={(e) => setSelectedBranch(e.target.value)}
              className="w-full min-h-[42px] bg-slate-50 border border-slate-200 rounded-xl pr-10 pl-4 py-2 text-xs text-slate-800 font-bold focus:outline-none focus:border-emerald-500 cursor-pointer"
            >
              <option value="all">كافة الفروع</option>
              {uniqueBranches.map(b => (
                <option key={b} value={b}>{b}</option>
              ))}
            </select>
          </div>

          {/* Employee Filter */}
          <div className="relative min-w-0">
            <User className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" size={16} />
            <select
              value={selectedEmployee}
              aria-label="تصفية القيود حسب أمين العهدة"
              onChange={(e) => setSelectedEmployee(e.target.value)}
              className="w-full min-h-[42px] bg-slate-50 border border-slate-200 rounded-xl pr-10 pl-4 py-2 text-xs text-slate-800 font-bold focus:outline-none focus:border-emerald-500 cursor-pointer"
            >
              <option value="all">كافة أمناء العهد</option>
              {uniqueEmployees.map(e => (
                <option key={e} value={e}>{e}</option>
              ))}
            </select>
          </div>

          {/* Category Filter */}
          <div className="relative min-w-0">
            <Layers className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" size={16} />
            <select
              value={selectedCategory}
              aria-label="تصفية القيود حسب التصنيف"
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="w-full min-h-[42px] bg-slate-50 border border-slate-200 rounded-xl pr-10 pl-4 py-2 text-xs text-slate-800 font-bold focus:outline-none focus:border-emerald-500 cursor-pointer"
            >
              <option value="all">كافة بنود وتصنيفات المصروفات</option>
              {uniqueCategories.map(c => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
        </div>

        {hasActiveFilters && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100 text-xs font-bold">
            <span className="text-amber-800 bg-amber-50 border border-amber-200 px-3 py-1 rounded-xl">
              تصفية نشطة — عرض <span className="bidi-ltr font-mono">{filteredEntries.length}</span> من أصل <span className="bidi-ltr font-mono">{journalEntries.length}</span> قيد
            </span>
            <button
              type="button"
              onClick={resetFilters}
              aria-label="مسح جميع فلاتر دفتر القيود"
              className="min-h-[38px] px-3.5 py-1.5 bg-slate-900 hover:bg-black text-white rounded-xl text-xs font-black flex items-center gap-1.5 cursor-pointer"
            >
              <RotateCcw size={13} />
              <span>مسح الفلاتر</span>
            </button>
          </div>
        )}
      </div>

      {/* Main Journal Report Container for Print & PDF */}
      <div id="printable-journal-report" className="space-y-6 relative bg-white p-2 sm:p-4 rounded-3xl print:p-0 print:border-none">
        {/* Dynamic Watermark */}
        <PrintWatermark type={printOptions.watermark} />

        {/* Printable Official Header */}
        <div className="print-only hidden print:block">
          <PrintHeader
            profile={companyProfile}
            showLetterhead={printOptions.showLetterhead}
            documentTitleAr="دفتر القيود المحاسبية اليومية وميزان المراجعة"
            documentTitleEn="GENERAL JOURNAL ENTRIES & AUDIT TRIAL BALANCE"
            extraMeta={[
              { label: 'الفرع المستهدف', value: selectedBranch === 'all' ? 'كافة الفروع' : selectedBranch },
              { label: 'أمين العهدة / الموظف', value: selectedEmployee === 'all' ? 'كافة الموظفين' : selectedEmployee },
              { label: 'البند / التصنيف', value: selectedCategory === 'all' ? 'كافة البنود' : selectedCategory },
              { label: 'إجمالي الجانبين (Dr = Cr)', value: `${formatKWD(totals.totalDebit)} د.ك` }
            ]}
          />
        </div>

        {/* Main Journal Table */}
        <div className="bg-white rounded-2xl sm:rounded-3xl border border-slate-200 shadow-sm overflow-hidden print:border-none print:shadow-none">
          <div className="p-4 sm:p-6 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3 bg-slate-50/50 no-print">
            <div className="min-w-0">
              <h2 className="text-base font-black text-slate-900">دفتر اليومية العامة وسجل القيود التفصيلي</h2>
              <p className="text-xs text-slate-400 font-bold mt-0.5">
                عرض القيود المحاسبية بصيغة طرف مدين وطرف دائن متطابقة
              </p>
            </div>
            <span className="text-xs font-black text-slate-600 bg-white px-3 py-1.5 rounded-xl border border-slate-200 font-mono whitespace-nowrap shrink-0">
              <span className="bidi-ltr">{filteredEntries.length}</span> قيد مسجل
            </span>
          </div>

        <div className="overflow-x-auto max-w-full">
          <table className="w-full text-right text-xs sticky-table">
            <thead className="bg-slate-100 text-slate-700 font-black border-b border-slate-200">
              <tr>
                <th className="p-3.5 w-24 whitespace-nowrap sticky top-0 right-0 z-20 bg-slate-100 border-l border-slate-200">التاريخ</th>
                <th className="p-3.5 w-28 whitespace-nowrap sticky-th bg-slate-100">رقم السند</th>
                <th className="p-3.5 whitespace-nowrap sticky-th bg-slate-100">طرفي القيد المحاسبي (دليل الحسابات)</th>
                <th className="p-3.5 whitespace-nowrap sticky-th bg-slate-100">البيان والشرح المحاسبي</th>
                <th className="p-3.5 text-left w-28 text-blue-800 whitespace-nowrap sticky-th bg-slate-100">مدين Dr. (د.ك)</th>
                <th className="p-3.5 text-left w-28 text-indigo-800 whitespace-nowrap sticky-th bg-slate-100">دائن Cr. (د.ك)</th>
                <th className="p-3.5 w-24 whitespace-nowrap sticky-th bg-slate-100">الفرع</th>
                <th className="p-3.5 w-24 text-center no-print whitespace-nowrap sticky-th bg-slate-100">طباعة السند</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-bold">
              {loading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i} className="animate-pulse">
                    <td className="p-4"><div className="h-5 bg-slate-100 rounded w-20"></div></td>
                    <td className="p-4"><div className="h-5 bg-slate-100 rounded w-24"></div></td>
                    <td className="p-4"><div className="h-5 bg-slate-100 rounded w-44"></div></td>
                    <td className="p-4"><div className="h-5 bg-slate-100 rounded w-48"></div></td>
                    <td className="p-4"><div className="h-5 bg-slate-100 rounded w-16"></div></td>
                    <td className="p-4"><div className="h-5 bg-slate-100 rounded w-16"></div></td>
                    <td className="p-4"><div className="h-5 bg-slate-100 rounded w-16"></div></td>
                    <td className="p-4"><div className="h-5 bg-slate-100 rounded w-14 mx-auto"></div></td>
                  </tr>
                ))
              ) : filteredEntries.length > 0 ? (
                filteredEntries.map(e => (
                  <React.Fragment key={e.id}>
                    {/* Debit Line */}
                    <tr className="hover:bg-slate-50/50 transition-colors">
                      <td rowSpan={2} className="p-3.5 text-slate-600 font-mono text-[11px] align-top border-l border-slate-100 bg-slate-50 sticky right-0 z-10 whitespace-nowrap">
                        <span className="bidi-ltr">{e.date}</span>
                      </td>
                      <td rowSpan={2} className="p-3.5 font-mono text-[11px] font-black text-slate-700 align-top border-l border-slate-100 bg-slate-50/30 whitespace-nowrap">
                        <span className="bidi-ltr">{e.voucherNo}</span>
                      </td>
                      <td className="p-2.5 font-black text-slate-900">
                        <div className="flex items-center gap-1.5 min-w-[200px]">
                          <span className="px-1.5 py-0.5 bg-blue-100 text-blue-800 rounded text-[9px] font-mono shrink-0">من حـ/</span>
                          <span className="text-blue-950 whitespace-normal break-words">{e.accountDebit}</span>
                        </div>
                      </td>
                      <td rowSpan={2} className="p-3.5 text-slate-600 align-top min-w-[180px] max-w-sm text-[11px] whitespace-normal break-words">
                        {e.statement}
                      </td>
                      <td className="p-2.5 text-left font-mono font-black text-blue-700 whitespace-nowrap">
                        <span className="bidi-ltr">{formatKWD(e.debit)}</span>
                      </td>
                      <td className="p-2.5 text-left font-mono text-slate-300 whitespace-nowrap">
                        —
                      </td>
                      <td rowSpan={2} className="p-3.5 text-slate-500 align-top text-[11px] whitespace-nowrap">
                        {e.branch}
                      </td>
                      <td rowSpan={2} className="p-3.5 align-top text-center no-print border-r border-slate-100">
                        <button
                          onClick={() => {
                            setActiveVoucher({
                              voucherNo: e.voucherNo,
                              voucherType: 'Journal',
                              date: e.date,
                              amount: e.debit,
                              employee: e.employee,
                              branch: e.branch,
                              category: e.category,
                              description: e.statement,
                              accountDebit: e.accountDebit,
                              accountCredit: e.accountCredit,
                              paymentMethod: 'Cash'
                            });
                            setIsVoucherModalOpen(true);
                          }}
                          aria-label={`معاينة وطباعة سند القيد ${e.voucherNo}`}
                          className="min-h-[40px] px-3 py-1.5 bg-slate-100 hover:bg-slate-900 hover:text-white text-slate-700 rounded-lg text-[10px] font-black transition-all flex items-center justify-center gap-1 mx-auto cursor-pointer whitespace-nowrap"
                          title="معاينة وطباعة سند قيد اليومية"
                        >
                          <FileText size={12} />
                          <span>سند</span>
                        </button>
                      </td>
                    </tr>

                    {/* Credit Line */}
                    <tr className="bg-slate-50/30 hover:bg-slate-50/50 transition-colors border-b-2 border-slate-100">
                      <td className="p-2.5 font-black text-slate-700 pr-6">
                        <div className="flex items-center gap-1.5 min-w-[200px]">
                          <span className="px-1.5 py-0.5 bg-indigo-100 text-indigo-800 rounded text-[9px] font-mono shrink-0">إلى حـ/</span>
                          <span className="text-indigo-950 whitespace-normal break-words">{e.accountCredit}</span>
                        </div>
                      </td>
                      <td className="p-2.5 text-left font-mono text-slate-300 whitespace-nowrap">
                        —
                      </td>
                      <td className="p-2.5 text-left font-mono font-black text-indigo-700 whitespace-nowrap">
                        <span className="bidi-ltr">{formatKWD(e.credit)}</span>
                      </td>
                    </tr>
                  </React.Fragment>
                ))
              ) : (
                <tr>
                  <td colSpan={8} className="p-10 text-center text-slate-500 font-bold">
                    {errorMsg && reportRows.length === 0 ? (
                      <div className="flex flex-col items-center gap-3">
                        <p className="text-rose-700 font-black">تعذر تحميل بيانات القيود من المصدر</p>
                        <button
                          type="button"
                          onClick={() => loadData(true)}
                          className="min-h-[40px] px-4 py-2 bg-rose-600 text-white rounded-xl text-xs font-black cursor-pointer flex items-center gap-1.5"
                        >
                          <RotateCcw size={14} />
                          <span>إعادة المحاولة</span>
                        </button>
                      </div>
                    ) : journalEntries.length === 0 ? (
                      <p>لا توجد حركات مالية مسجلة في السجل العام حتى الآن</p>
                    ) : (
                      <div className="flex flex-col items-center gap-3">
                        <p>لا توجد قيود محاسبية مطابقة لمعايير البحث والتصفية الحالية</p>
                        <button
                          type="button"
                          onClick={resetFilters}
                          className="min-h-[40px] px-4 py-2 bg-slate-900 text-white rounded-xl text-xs font-black cursor-pointer flex items-center gap-1.5"
                        >
                          <RotateCcw size={14} />
                          <span>مسح الفلاتر وعرض الكل</span>
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              )}
            </tbody>

            {/* Total Balance Summary Foot */}
            <tfoot className="bg-slate-900 text-white font-black">
              <tr>
                <td colSpan={4} className="p-4 text-xs font-black">
                  إجمالي حركة دفتر القيود المحاسبية:
                </td>
                <td className="p-4 text-left font-mono text-sm text-emerald-400 font-black whitespace-nowrap">
                  {loading ? '...' : errorMsg && reportRows.length === 0 ? '—' : (<><span className="bidi-ltr">{formatKWD(totals.totalDebit)}</span> د.ك</>)}
                </td>
                <td className="p-4 text-left font-mono text-sm text-emerald-400 font-black whitespace-nowrap">
                  {loading ? '...' : errorMsg && reportRows.length === 0 ? '—' : (<><span className="bidi-ltr">{formatKWD(totals.totalCredit)}</span> د.ك</>)}
                </td>
                <td className={`p-4 text-center text-[10px] whitespace-nowrap ${
                  loading
                    ? 'text-slate-300'
                    : errorMsg && reportRows.length === 0
                    ? 'text-rose-400'
                    : filteredEntries.length === 0
                    ? 'text-slate-300'
                    : totals.isBalanced
                    ? 'text-emerald-400'
                    : 'text-rose-400'
                }`}>
                  {loading
                    ? 'جاري الفحص...'
                    : errorMsg && reportRows.length === 0
                    ? 'تعذر التحقق'
                    : filteredEntries.length === 0
                    ? 'لا توجد قيود'
                    : totals.isBalanced
                    ? 'متطابق ✅'
                    : 'غير متوازن ⚠️'}
                </td>
                <td className="no-print"></td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

        {/* Standardized Print Signatures with Stamp and Verification QR */}
        <div className="print-only hidden print:block mt-6">
          <PrintSignatures
            profile={companyProfile}
            showStamp={printOptions.showStamp}
            preparedBy="المحاسب المسؤول (رئيس قسم الحسابات)"
            auditedBy="مراجع الحسابات (المدقق المالي المعتمد)"
            approvedBy="المدير المالي (إدارة الرقابة المالية)"
            receivedBy="الاعتماد النهائي (الإدارة العامة)"
          />
        </div>
      </div>

      {/* Print Settings Modal */}
      <PrintSettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        onSaved={(p) => setCompanyProfile(p)}
      />

      {/* Voucher Print Modal */}
      <VoucherModal
        isOpen={isVoucherModalOpen}
        onClose={() => setIsVoucherModalOpen(false)}
        voucher={activeVoucher}
      />
    </div>
  );
}
