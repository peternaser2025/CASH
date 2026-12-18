import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Target,
  RefreshCw,
  TrendingUp,
  TrendingDown,
  CheckCircle2,
  ShieldAlert,
  Building,
  Layers,
  Save,
  DollarSign,
  PieChart as PieIcon,
  Printer,
  Database,
  AlertCircle
} from 'lucide-react';
import { gasService } from '../services/gasService';
import { apiService } from '../services/apiService';
import {
  fetchCanonicalLedger,
  invalidateCanonicalData,
  subscribeDataVersion,
  CanonicalDataMeta
} from '../services/canonicalDataService';
import {
  parseReportRow,
  isExcludedFromOperatingExpense,
  isIncomeType,
  matchBranch
} from '../utils/format';
import { toFils, toKWD } from '../utils/money';
import {
  getKuwaitYearMonth,
  formatKuwaitDateTime,
  formatSafePercentage,
  dedupeStringList
} from '../utils/kuwaitTime';

interface BudgetManagerProps {
  branches: string[];
  categories: string[];
  onRefresh: () => void;
}

interface BudgetSetting {
  [key: string]: number;
}

export default function BudgetManager({
  branches,
  categories,
  onRefresh
}: BudgetManagerProps) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [reportRows, setReportRows] = useState<any[]>([]);
  const [dataMeta, setDataMeta] = useState<CanonicalDataMeta | null>(null);
  const [budgetType, setBudgetType] = useState<'categories' | 'branches'>('categories');
  const [selectedMonth, setSelectedMonth] = useState<string>(() => getKuwaitYearMonth());

  // Clean stored budgets only (never invent fake default limits like 300 or 1500)
  const [categoryBudgets, setCategoryBudgets] = useState<BudgetSetting>(() => {
    try {
      const saved = localStorage.getItem('kwd_category_budgets');
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });

  const [branchBudgets, setBranchBudgets] = useState<BudgetSetting>(() => {
    try {
      const saved = localStorage.getItem('kwd_branch_budgets');
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });

  const [savedSuccess, setSavedSuccess] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const uniqueBranches = useMemo(() => dedupeStringList(branches), [branches]);
  const expenseCategories = useMemo(
    () =>
      dedupeStringList(categories).filter(
        c => !isIncomeType('', c) && !isExcludedFromOperatingExpense('', c)
      ),
    [categories]
  );

  const loadData = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetchCanonicalLedger({}, forceRefresh);
      setDataMeta(res.meta);
      if (res.meta.error) {
        setErrorMsg(res.meta.error);
        setReportRows([]);
      } else {
        setReportRows(res.rawRows || []);
      }
    } catch (e: any) {
      console.error('Failed to load budget transactions:', e);
      setErrorMsg(e?.message || 'تعذر تحميل بيانات الموازنة التقديرية. يرجى المحاولة مرة أخرى.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData(false);
    const unsub = subscribeDataVersion(() => {
      loadData(false);
    });
    return unsub;
  }, [loadData]);

  // Calculate actual spending vs budget in integer Fils
  const budgetAnalytics = useMemo(() => {
    const actualSpendingFils: Record<string, number> = {};

    reportRows.forEach(rawRow => {
      const pRow = parseReportRow(rawRow);
      const dateStr = pRow.date;
      if (!dateStr || !dateStr.startsWith(selectedMonth)) return;

      // Exclude transfers, settlements, and fund closings from operating budgets
      if (isExcludedFromOperatingExpense(pRow.type, pRow.category, pRow.description)) return;

      const cat = pRow.category || 'عام';
      const branch = pRow.branch || 'المركز الرئيسي';
      const expFils = toFils(pRow.expense);

      if (expFils > 0) {
        if (budgetType === 'categories') {
          actualSpendingFils[cat] = (actualSpendingFils[cat] || 0) + expFils;
        } else {
          const matchedBranchName = uniqueBranches.find(b => matchBranch(branch, b)) || branch;
          actualSpendingFils[matchedBranchName] = (actualSpendingFils[matchedBranchName] || 0) + expFils;
        }
      }
    });

    const activeList = budgetType === 'categories' ? expenseCategories : uniqueBranches;
    const currentBudgets = budgetType === 'categories' ? categoryBudgets : branchBudgets;

    let totalBudgetFils = 0;
    let totalActualFils = 0;
    let overBudgetCount = 0;
    let warningCount = 0;

    const items = activeList
      .map(item => {
        const rawBudget = currentBudgets[item];
        const budget = typeof rawBudget === 'number' && Number.isFinite(rawBudget) && rawBudget >= 0 ? rawBudget : 0;
        const budgetFils = toFils(budget);
        const actualFils = actualSpendingFils[item] || 0;
        const actual = toKWD(actualFils);
        const varianceFils = budgetFils - actualFils;
        const variance = toKWD(varianceFils);
        const percentage = budgetFils > 0 ? (actualFils / budgetFils) * 100 : null;
        const percentageLabel = formatSafePercentage(actualFils, budgetFils, 1);

        totalBudgetFils += budgetFils;
        totalActualFils += actualFils;

        let status: 'unassigned' | 'safe' | 'warning' | 'danger' = 'unassigned';
        if (budgetFils > 0 && percentage !== null) {
          if (percentage >= 100) {
            status = 'danger';
            overBudgetCount++;
          } else if (percentage >= 80) {
            status = 'warning';
            warningCount++;
          } else {
            status = 'safe';
          }
        }

        return {
          name: item,
          budget,
          actual,
          variance,
          percentage,
          percentageLabel,
          status
        };
      })
      .sort((a, b) => (b.percentage ?? -1) - (a.percentage ?? -1));

    const overallPercentageLabel = formatSafePercentage(totalActualFils, totalBudgetFils, 1);
    const overallVarianceFils = totalBudgetFils - totalActualFils;

    return {
      items,
      actualSpendingByKey: Object.fromEntries(
        Object.entries(actualSpendingFils).map(([k, v]) => [k, toKWD(v)])
      ),
      totalBudget: toKWD(totalBudgetFils),
      totalActual: toKWD(totalActualFils),
      overallVariance: toKWD(overallVarianceFils),
      overallPercentageLabel,
      overBudgetCount,
      warningCount
    };
  }, [reportRows, budgetType, selectedMonth, expenseCategories, uniqueBranches, categoryBudgets, branchBudgets]);

  const handleSaveBudgets = async () => {
    setSaving(true);
    setErrorMsg(null);
    try {
      localStorage.setItem('kwd_category_budgets', JSON.stringify(categoryBudgets));
      localStorage.setItem('kwd_branch_budgets', JSON.stringify(branchBudgets));

      const syncErrors: string[] = [];

      await apiService
        .saveBudgets([
          { type: 'categories', data: categoryBudgets, updatedAt: new Date().toISOString() },
          { type: 'branches', data: branchBudgets, updatedAt: new Date().toISOString() }
        ])
        .catch((err: any) => {
          console.warn('Budget backend sync:', err);
          syncErrors.push(err?.message || 'فشل المزامنة مع الخادم المحلي');
        });

      const [year, month] = selectedMonth.split('-');
      const budgetsToSync = Object.entries(categoryBudgets).map(([cat, limit]) => ({
        year,
        month,
        branch: 'ALL',
        category: cat,
        limit,
        budgetLimit: limit,
        actual: budgetAnalytics.actualSpendingByKey[cat] || 0,
        actualSpent: budgetAnalytics.actualSpendingByKey[cat] || 0
      }));
      const gasRes = await gasService.saveBudgets(budgetsToSync).catch((err: any) => {
        console.warn('Google Sheets budget sync failed:', err);
        syncErrors.push(err?.message || 'تعذر مزامنة السقف مع Google Sheets');
        return null;
      });
      if (gasRes && gasRes.success === false && gasRes.error) {
        syncErrors.push(gasRes.error);
      }

      invalidateCanonicalData();
      if (syncErrors.length > 0) {
        setErrorMsg(`تم الحفظ محلياً في المتصفح، لكن تعذرت المزامنة السحابية: ${syncErrors.join(' | ')}`);
      }
      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 2500);
    } catch (err: any) {
      setErrorMsg(err?.message || 'تعذر حفظ تعديلات الموازنة.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6 sm:space-y-8 min-w-0 max-w-full" dir="rtl">
      {errorMsg && (
        <div
          role="alert"
          className="no-print p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle size={16} className="shrink-0 text-rose-600" />
            <span className="break-words">{errorMsg}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => loadData(true)}
              className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-rose-600 text-white font-black cursor-pointer hover:bg-rose-700"
            >
              إعادة المحاولة
            </button>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="min-h-[40px] px-3 py-1.5 rounded-xl bg-white border border-rose-200 text-rose-700 font-black cursor-pointer"
            >
              إغلاق
            </button>
          </div>
        </div>
      )}

      {/* Banner */}
      <div className="no-print bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 text-white p-4 sm:p-6 lg:p-8 rounded-2xl sm:rounded-3xl border border-slate-700 shadow-xl flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4 sm:gap-6">
        <div className="flex items-start sm:items-center gap-3.5 sm:gap-4 min-w-0">
          <div className="p-3 sm:p-3.5 bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 rounded-2xl shrink-0">
            <Target size={28} />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 rounded-lg text-[10px] font-black uppercase tracking-wider">
                التخطيط والرقابة المالية (Budgeting &amp; Variance)
              </span>
              {dataMeta && (
                <span className="inline-flex items-center gap-1 text-[11px] text-slate-300 font-bold bg-slate-800/80 px-2.5 py-0.5 rounded-lg border border-slate-700">
                  <Database size={12} className="text-emerald-400 shrink-0" />
                  <span>{dataMeta.sourceLabelAr}</span>
                  <span>•</span>
                  <span className="bidi-ltr">{dataMeta.rowCount}</span> حركة
                  <span>•</span>
                  <span className="bidi-ltr">{dataMeta.asOf}</span>
                </span>
              )}
            </div>
            <h1 className="fluid-section-title font-black mt-1.5 leading-snug">سقف الموازنات التقديرية وضبط الانحرافات</h1>
            <p className="text-xs text-slate-300 font-bold mt-1 leading-relaxed">
              مقارنة الإنفاق التشغيلي الفعلي بالسقف المعتمد لكل بند وفرع واكتشاف تجاوزات الموازنة فور حدوثها
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto shrink-0">
          <button
            type="button"
            onClick={() => {
              loadData(true);
              onRefresh();
            }}
            disabled={loading}
            aria-label="تحديث بيانات الموازنات"
            className="min-h-[40px] flex-1 sm:flex-initial flex items-center justify-center gap-2 px-3.5 py-2 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 active:scale-95 text-slate-200 text-xs font-black rounded-xl border border-slate-600 transition-all cursor-pointer whitespace-nowrap"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin text-emerald-400' : ''} />
            <span>تحديث</span>
          </button>

          <button
            type="button"
            onClick={handleSaveBudgets}
            disabled={loading || saving}
            aria-label="حفظ سقف الموازنات"
            className="min-h-[40px] flex-1 sm:flex-initial flex items-center justify-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 active:scale-95 text-white text-xs font-black rounded-xl shadow-lg shadow-emerald-600/20 transition-all cursor-pointer whitespace-nowrap"
          >
            {savedSuccess ? <CheckCircle2 size={14} /> : <Save size={14} />}
            <span>{saving ? 'جاري الحفظ...' : savedSuccess ? 'تم حفظ التعديلات' : 'حفظ سقف الموازنات'}</span>
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            disabled={loading || (Boolean(errorMsg) && reportRows.length === 0)}
            aria-label="طباعة تقرير الموازنة التقديرية والانحرافات"
            className="min-w-[40px] min-h-[40px] p-2.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 active:scale-95 text-slate-200 rounded-xl border border-slate-600 transition-all cursor-pointer flex items-center justify-center shrink-0"
            title="طباعة تقرير الموازنة التقديرية والانحرافات"
          >
            <Printer size={16} />
          </button>
        </div>
      </div>

      {/* Printable Letterhead */}
      <div className="hidden print:block mb-6 p-4 border-b-2 border-slate-900 bg-white">
        <div className="flex justify-between items-start gap-4">
          <div>
            <h1 className="text-xl font-black text-slate-950">تقرير الموازنة التقديرية وتحليل الانحرافات المالية</h1>
            <p className="text-xs text-slate-600 font-bold mt-1">
              نظام إدارة العهد والمصروفات — دولة الكويت • لشهر: <span className="bidi-ltr">{selectedMonth}</span>
            </p>
            <p className="text-[10px] text-slate-500 font-mono mt-0.5">
              تاريخ الطباعة: <span className="bidi-ltr">{formatKuwaitDateTime()}</span>
            </p>
          </div>
          <div className="text-left bg-slate-50 p-2.5 rounded-xl border border-slate-300">
            <span className="text-[9px] text-slate-500 font-bold block">إجمالي الموازنة المعتمدة:</span>
            <span className="text-base font-black font-mono text-slate-900">
              <span className="bidi-ltr">{budgetAnalytics.totalBudget.toFixed(3)}</span> د.ك
            </span>
            <span className="text-[9px] text-slate-600 font-bold block mt-0.5">
              المنصرف الفعلي: <span className="bidi-ltr">{budgetAnalytics.totalActual.toFixed(3)}</span> د.ك ({budgetAnalytics.overallPercentageLabel})
            </span>
          </div>
        </div>
      </div>

      {/* Loading Skeleton or Error State or Overview */}
      {loading && reportRows.length === 0 ? (
        <div className="space-y-4 no-print" aria-busy="true" aria-label="جاري تحميل الموازنات التقديرية">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[1, 2, 3, 4].map(i => (
              <div key={i} className="h-28 bg-white border border-slate-200 rounded-2xl animate-pulse p-5" />
            ))}
          </div>
          <div className="h-72 bg-white border border-slate-200 rounded-2xl animate-pulse" />
        </div>
      ) : errorMsg && reportRows.length === 0 ? (
        <div className="bg-rose-50 border-2 border-rose-200 rounded-3xl p-8 text-center space-y-3 no-print">
          <AlertCircle size={28} className="text-rose-600 mx-auto" />
          <h3 className="text-base font-black text-rose-950">تعذر عرض أرقام الموازنة التقديرية</h3>
          <p className="text-xs font-bold text-rose-700 max-w-lg mx-auto">{errorMsg}</p>
          <button
            type="button"
            onClick={() => loadData(true)}
            className="min-h-[42px] px-5 py-2.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-black inline-flex items-center gap-2 cursor-pointer"
          >
            <RefreshCw size={14} />
            <span>إعادة المحاولة</span>
          </button>
        </div>
      ) : (
        <>
          {/* KPI Overview Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 no-print">
            {/* Total Budget */}
            <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between gap-3 min-w-0">
              <div className="min-w-0">
                <p className="text-[11px] font-black text-slate-400">إجمالي الموازنة التقديرية</p>
                <p className="fluid-kpi font-black text-slate-900 mt-1 font-mono">
                  <span className="bidi-ltr">{budgetAnalytics.totalBudget.toFixed(3)}</span> <span className="text-xs font-normal">د.ك</span>
                </p>
                <p className="text-[10px] text-slate-500 font-bold mt-0.5">سقف الإنفاق الشهري المعتمد</p>
              </div>
              <div className="p-3 bg-blue-50 text-blue-600 rounded-2xl shrink-0">
                <DollarSign size={22} />
              </div>
            </div>

            {/* Actual Spent */}
            <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between gap-3 min-w-0">
              <div className="min-w-0">
                <p className="text-[11px] font-black text-slate-400">الإنفاق التشغيلي الفعلي</p>
                <p className="fluid-kpi font-black text-slate-900 mt-1 font-mono">
                  <span className="bidi-ltr">{budgetAnalytics.totalActual.toFixed(3)}</span> <span className="text-xs font-normal">د.ك</span>
                </p>
                <p className="text-[10px] text-slate-500 font-bold mt-0.5">
                  نسبة الاستهلاك: <span className="bidi-ltr">{budgetAnalytics.overallPercentageLabel}</span>
                </p>
              </div>
              <div className="p-3 bg-indigo-50 text-indigo-600 rounded-2xl shrink-0">
                <PieIcon size={22} />
              </div>
            </div>

            {/* Total Variance / Remaining */}
            <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between gap-3 min-w-0">
              <div className="min-w-0">
                <p className="text-[11px] font-black text-slate-400">
                  {budgetAnalytics.overallVariance >= 0 ? 'الوفر المتبقي في الموازنة' : 'تجاوز الموازنة الإجمالية'}
                </p>
                <p
                  className={`fluid-kpi font-black mt-1 font-mono ${
                    budgetAnalytics.totalBudget === 0
                      ? 'text-slate-500'
                      : budgetAnalytics.overallVariance >= 0
                        ? 'text-emerald-600'
                        : 'text-rose-600'
                  }`}
                >
                  {budgetAnalytics.totalBudget === 0 ? (
                    '—'
                  ) : (
                    <>
                      <span className="bidi-ltr">{Math.abs(budgetAnalytics.overallVariance).toFixed(3)}</span>{' '}
                      <span className="text-xs font-normal">د.ك</span>
                    </>
                  )}
                </p>
                <p className="text-[10px] text-slate-400 font-bold mt-0.5">
                  {budgetAnalytics.totalBudget === 0
                    ? 'لم تُحدد موازنات بعد'
                    : budgetAnalytics.overallVariance >= 0
                      ? 'ضمن الحدود الآمنة'
                      : 'يوجد تجاوز مالي'}
                </p>
              </div>
              <div
                className={`p-3 rounded-2xl shrink-0 ${
                  budgetAnalytics.overallVariance >= 0 ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'
                }`}
              >
                {budgetAnalytics.overallVariance >= 0 ? <TrendingDown size={22} /> : <TrendingUp size={22} />}
              </div>
            </div>

            {/* Alert Summary */}
            <div
              className={`p-4 sm:p-5 rounded-2xl border shadow-sm flex items-center justify-between gap-3 min-w-0 ${
                budgetAnalytics.overBudgetCount > 0
                  ? 'bg-rose-50/80 border-rose-200'
                  : budgetAnalytics.warningCount > 0
                    ? 'bg-amber-50/80 border-amber-200'
                    : 'bg-emerald-50/80 border-emerald-200'
              }`}
            >
              <div className="min-w-0">
                <p className="text-[11px] font-black text-slate-600">رادار التجاوز والانحراف</p>
                <p className="text-base sm:text-lg font-black mt-1 leading-snug">
                  {budgetAnalytics.totalBudget === 0 ? (
                    'بانتظار تحديد السقوف'
                  ) : budgetAnalytics.overBudgetCount > 0 ? (
                    <>
                      <span className="bidi-ltr">{budgetAnalytics.overBudgetCount}</span> بنود تجاوزت السقف
                    </>
                  ) : budgetAnalytics.warningCount > 0 ? (
                    <>
                      <span className="bidi-ltr">{budgetAnalytics.warningCount}</span> بنود اقتربت من السقف
                    </>
                  ) : (
                    'كافة البنود المعتمدة آمنة'
                  )}
                </p>
                <p className="text-[10px] text-slate-600 font-bold mt-0.5">تنبيهات رئيس الحسابات</p>
              </div>
              <div className="p-3 bg-white/80 rounded-2xl shadow-sm shrink-0">
                <ShieldAlert
                  size={22}
                  className={budgetAnalytics.overBudgetCount > 0 ? 'text-rose-600' : 'text-emerald-600'}
                />
              </div>
            </div>
          </div>

          {/* Control Switch & Month Selector */}
          <div className="bg-white p-4 sm:p-5 rounded-2xl sm:rounded-3xl border border-slate-200 shadow-sm flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4 no-print">
            <div className="grid grid-cols-1 sm:grid-cols-2 bg-slate-100 p-1 rounded-2xl gap-1 w-full lg:w-auto">
              <button
                type="button"
                onClick={() => setBudgetType('categories')}
                className={`min-h-[42px] px-4 py-2 rounded-xl text-xs font-black transition-all flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap ${
                  budgetType === 'categories' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <Layers size={14} className="shrink-0" />
                <span>حسب بنود وتصنيفات المصروفات</span>
              </button>
              <button
                type="button"
                onClick={() => setBudgetType('branches')}
                className={`min-h-[42px] px-4 py-2 rounded-xl text-xs font-black transition-all flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap ${
                  budgetType === 'branches' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <Building size={14} className="shrink-0" />
                <span>حسب الفروع ومراكز التكلفة</span>
              </button>
            </div>

            <div className="flex flex-wrap sm:flex-nowrap items-center gap-3 w-full lg:w-auto">
              <span className="text-xs font-black text-slate-600 shrink-0">الشهر المالي:</span>
              <input
                type="month"
                dir="ltr"
                aria-label="اختيار الشهر المالي للموازنة"
                value={selectedMonth}
                onChange={e => setSelectedMonth(e.target.value)}
                className="w-full sm:w-auto min-h-[42px] bg-slate-50 border border-slate-200 rounded-xl px-4 py-2 text-xs font-bold text-slate-800 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {/* Main Budget Matrix Table */}
          <div className="bg-white rounded-2xl sm:rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-4 sm:p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
              <div className="min-w-0">
                <h2 className="text-base font-black text-slate-900">
                  جدول موازنات {budgetType === 'categories' ? 'بنود المصروفات' : 'الفروع ومراكز التكلفة'}
                </h2>
                <p className="text-xs text-slate-400 font-bold mt-0.5 leading-relaxed">
                  يمكنك تحديد أو تعديل سقف أي بند مباشرة بالضغط على حقل الموازنة التقديرية ثم الضغط على &quot;حفظ سقف الموازنات&quot; (القيمة 0 تعني غير محدد)
                </p>
              </div>
            </div>

            {budgetAnalytics.items.length === 0 ? (
              <div className="p-12 text-center text-slate-500 text-xs font-bold">
                لا توجد بنود أو فروع متاحة للعرض حالياً.
              </div>
            ) : (
              <div className="overflow-x-auto max-w-full">
                <table className="w-full text-right text-xs sticky-table">
                  <thead className="bg-slate-100 text-slate-700 font-black border-b border-slate-200">
                    <tr>
                      <th className="p-3.5 whitespace-nowrap sticky-th bg-slate-100">البند / المركز</th>
                      <th className="p-3.5 w-40 text-left whitespace-nowrap sticky-th bg-slate-100">الموازنة المعتمدة (د.ك)</th>
                      <th className="p-3.5 w-32 text-left whitespace-nowrap sticky-th bg-slate-100">الإنفاق الفعلي (د.ك)</th>
                      <th className="p-3.5 w-32 text-left whitespace-nowrap sticky-th bg-slate-100">الانحراف / المتبقي</th>
                      <th className="p-3.5 w-48 whitespace-nowrap sticky-th bg-slate-100">مؤشر الاستهلاك (%)</th>
                      <th className="p-3.5 w-32 text-center whitespace-nowrap sticky-th bg-slate-100">الحالة الرقابية</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-bold">
                    {budgetAnalytics.items.map(item => {
                      const isOver = item.status === 'danger';
                      const isWarn = item.status === 'warning';
                      const isUnassigned = item.status === 'unassigned';

                      return (
                        <tr key={item.name} className="hover:bg-slate-50/50 transition-colors">
                          <td className="p-3.5 font-black text-slate-900 whitespace-normal min-w-[140px]">
                            {item.name}
                          </td>

                          {/* Editable Budget Input */}
                          <td className="p-2.5 text-left whitespace-nowrap">
                            <div className="relative inline-block w-32">
                              <input
                                type="number"
                                dir="ltr"
                                min="0"
                                step="0.001"
                                aria-label={`الموازنة المعتمدة لبند ${item.name}`}
                                value={item.budget || ''}
                                placeholder="0.000"
                                onChange={e => {
                                  const raw = e.target.value;
                                  const val = raw === '' ? 0 : Math.max(0, toKWD(toFils(raw)));
                                  if (budgetType === 'categories') {
                                    setCategoryBudgets(prev => ({ ...prev, [item.name]: val }));
                                  } else {
                                    setBranchBudgets(prev => ({ ...prev, [item.name]: val }));
                                  }
                                }}
                                className="w-full min-h-[40px] bg-slate-50 hover:bg-slate-100 focus:bg-white border border-slate-200 focus:border-emerald-500 rounded-xl px-2.5 py-1.5 text-xs text-left font-mono font-black text-slate-900 focus:outline-none transition-all"
                              />
                            </div>
                          </td>

                          {/* Actual Spending */}
                          <td className="p-3.5 text-left font-mono font-black text-slate-900 whitespace-nowrap">
                            <span className="bidi-ltr">{item.actual.toFixed(3)}</span>
                          </td>

                          {/* Variance */}
                          <td
                            className={`p-3.5 text-left font-mono font-black whitespace-nowrap ${
                              isUnassigned
                                ? 'text-slate-400'
                                : item.variance >= 0
                                  ? 'text-emerald-600'
                                  : 'text-rose-600'
                            }`}
                          >
                            {isUnassigned ? (
                              '—'
                            ) : (
                              <span className="bidi-ltr">
                                {item.variance >= 0 ? `+${item.variance.toFixed(3)}` : item.variance.toFixed(3)}
                              </span>
                            )}
                          </td>

                          {/* Progress Bar */}
                          <td className="p-3.5 min-w-[160px]">
                            <div className="space-y-1">
                              <div className="flex items-center justify-between text-[10px] text-slate-500 font-mono">
                                <span className="bidi-ltr">{item.percentageLabel}</span>
                                <span>
                                  {item.budget > 0 ? (
                                    <>
                                      <span className="bidi-ltr">{item.variance.toFixed(3)}</span> د.ك متبقي
                                    </>
                                  ) : (
                                    'غير محدد'
                                  )}
                                </span>
                              </div>
                              <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                                <div
                                  className={`h-full rounded-full transition-all duration-500 ${
                                    isUnassigned
                                      ? 'bg-slate-300'
                                      : isOver
                                        ? 'bg-rose-500'
                                        : isWarn
                                          ? 'bg-amber-500'
                                          : 'bg-emerald-500'
                                  }`}
                                  style={{ width: `${Math.min(item.percentage ?? 0, 100)}%` }}
                                />
                              </div>
                            </div>
                          </td>

                          {/* Status Badge */}
                          <td className="p-3.5 text-center whitespace-nowrap">
                            <span
                              className={`px-2.5 py-1 rounded-lg text-[10px] font-black inline-flex items-center gap-1 whitespace-nowrap ${
                                isUnassigned
                                  ? 'bg-slate-100 text-slate-600'
                                  : isOver
                                    ? 'bg-rose-100 text-rose-800'
                                    : isWarn
                                      ? 'bg-amber-100 text-amber-800'
                                      : 'bg-emerald-100 text-emerald-800'
                              }`}
                            >
                              {isUnassigned
                                ? 'غير محدد'
                                : isOver
                                  ? 'تجاوز السقف'
                                  : isWarn
                                    ? 'تحذير (80%+)'
                                    : 'آمن ومطابق'}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot className="bg-slate-900 text-white font-black">
                    <tr>
                      <td className="p-4 text-xs font-black">إجمالي الخطة المالية:</td>
                      <td className="p-4 text-left font-mono text-sm text-emerald-400 font-black whitespace-nowrap">
                        <span className="bidi-ltr">{budgetAnalytics.totalBudget.toFixed(3)}</span> د.ك
                      </td>
                      <td className="p-4 text-left font-mono text-sm text-white font-black whitespace-nowrap">
                        <span className="bidi-ltr">{budgetAnalytics.totalActual.toFixed(3)}</span> د.ك
                      </td>
                      <td className="p-4 text-left font-mono text-sm text-emerald-400 font-black whitespace-nowrap">
                        {budgetAnalytics.totalBudget === 0 ? (
                          '—'
                        ) : (
                          <>
                            <span className="bidi-ltr">
                              {budgetAnalytics.overallVariance >= 0
                                ? `+${budgetAnalytics.overallVariance.toFixed(3)}`
                                : budgetAnalytics.overallVariance.toFixed(3)}
                            </span>{' '}
                            د.ك
                          </>
                        )}
                      </td>
                      <td colSpan={2} className="p-4 text-left text-xs text-slate-300 whitespace-nowrap">
                        متوسط الاستهلاك العام: <span className="bidi-ltr">{budgetAnalytics.overallPercentageLabel}</span>
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* Official Signatures Footer Block for Printing */}
      <div className="hidden print:block print-signatures-block">
        <div className="print-signature-box">
          <p>مسؤول التخطيط والموازنة</p>
          <div className="print-signature-line">التوقيع والتاريخ</div>
        </div>
        <div className="print-signature-box">
          <p>رئيس الحسابات / المراجع المالي</p>
          <div className="print-signature-line">التوقيع والتاريخ</div>
        </div>
        <div className="print-signature-box">
          <p>اعتماد المدير المالي العام</p>
          <div className="print-signature-line">الختم والاعتماد</div>
        </div>
      </div>
    </div>
  );
}

