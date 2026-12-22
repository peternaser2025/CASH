import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  ShieldAlert,
  TrendingDown,
  Sliders,
  Zap,
  CheckCircle2,
  RefreshCw,
  Printer,
  FileSpreadsheet,
  Plus,
  Trash2,
  Save,
  Building,
  Percent,
  Layers,
  Sparkles,
  Database,
  AlertCircle
} from 'lucide-react';
import {
  fetchCanonicalLedger,
  subscribeDataVersion,
  CanonicalDataMeta
} from '../services/canonicalDataService';
import {
  formatKWD,
  isExcludedFromOperatingExpense,
  isIncomeType,
  isExpenseType,
  matchBranch,
  parseReportRow
} from '../utils/format';
import { toFils, toKWD } from '../utils/money';
import {
  getKuwaitYearMonth,
  formatKuwaitDateTime,
  formatSafePercentage,
  dedupeStringList,
  hasMaxThreeDecimals
} from '../utils/kuwaitTime';
import { exportReportToExcel } from '../utils/excelExport';

interface CostControlProps {
  branches: string[];
  categories: string[];
  onRefresh: () => void;
}

interface CategoryBudget {
  category: string;
  monthlyLimit: number;
  isFixedCost: boolean; // Fixed vs Variable
}

interface CostAnomaly {
  id: string;
  category: string;
  amount: number;
  limit: number;
  severity: 'high' | 'medium' | 'low';
  title: string;
  description: string;
  recommendation: string;
}

interface OptimizationTask {
  id: string;
  title: string;
  category: string;
  estimatedSavingKWD: number;
  completed: boolean;
  priority: 'عالية' | 'متوسطة' | 'عادية';
}

export default function CostControl({ branches, categories, onRefresh }: CostControlProps) {
  const uniqueBranches = useMemo(() => dedupeStringList(branches), [branches]);
  const [selectedBranch, setSelectedBranch] = useState<string>(() => branches[0] || 'الكل');

  useEffect(() => {
    if (uniqueBranches.length > 0 && (!selectedBranch || (selectedBranch !== 'الكل' && !uniqueBranches.includes(selectedBranch)))) {
      setSelectedBranch(uniqueBranches[0]);
    }
  }, [uniqueBranches, selectedBranch]);

  const [selectedMonth, setSelectedMonth] = useState<string>(() => getKuwaitYearMonth());

  // Category Budgets state (no hardcoded demo limits)
  const [budgets, setBudgets] = useState<Record<string, CategoryBudget>>(() => {
    const saved = localStorage.getItem('kwd_cost_budgets');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch (e) {
        console.error('Error reading budgets', e);
      }
    }
    return {};
  });

  // Actual monthly expenses per category pulled from canonical ledger
  const [actualExpenses, setActualExpenses] = useState<Record<string, number>>({});
  const [totalSales, setTotalSales] = useState<number>(0);
  const [loadingData, setLoadingData] = useState<boolean>(true);
  const [dataMeta, setDataMeta] = useState<CanonicalDataMeta | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Custom budget edit form inputs
  const [editingCategory, setEditingCategory] = useState<string>('');
  const [newLimitInput, setNewLimitInput] = useState<string>('');
  const [newIsFixed, setNewIsFixed] = useState<boolean>(false);
  const [limitValidationError, setLimitValidationError] = useState<string | null>(null);

  // Cost Optimization Action Tasks (no fabricated demo checklist)
  const [optimizationTasks, setOptimizationTasks] = useState<OptimizationTask[]>(() => {
    const saved = localStorage.getItem('kwd_cost_tasks');
    if (saved) {
      try { return JSON.parse(saved); } catch (e) {}
    }
    return [];
  });

  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskSaving, setNewTaskSaving] = useState('');
  const [newTaskCat, setNewTaskCat] = useState('');

  // Save budgets to local storage
  const saveBudgetsToStorage = (updatedBudgets: Record<string, CategoryBudget>) => {
    setBudgets(updatedBudgets);
    localStorage.setItem('kwd_cost_budgets', JSON.stringify(updatedBudgets));
  };

  // Save tasks to local storage
  const saveTasksToStorage = (updatedTasks: OptimizationTask[]) => {
    setOptimizationTasks(updatedTasks);
    localStorage.setItem('kwd_cost_tasks', JSON.stringify(updatedTasks));
  };

  // Pull actual expenses for selected month & branch
  const fetchCostData = useCallback(async (forceRefresh = false) => {
    setLoadingData(true);
    setErrorMsg(null);
    try {
      const [year, monthStr] = selectedMonth.split('-');
      const yearNum = parseInt(year, 10);
      const monthNum = parseInt(monthStr, 10);
      const startDate = `${year}-${monthStr}-01`;
      const lastDay = new Date(Date.UTC(yearNum, monthNum, 0)).getUTCDate();
      const endDate = `${year}-${monthStr}-${String(lastDay).padStart(2, '0')}`;

      const res = await fetchCanonicalLedger({ startDate, endDate }, forceRefresh);
      setDataMeta(res.meta);

      if (res.meta.error) {
        setErrorMsg(res.meta.error);
        setActualExpenses({});
        setTotalSales(0);
        return;
      }

      const catFils: Record<string, number> = {};
      let totalBranchSalesFils = 0;

      res.rawRows.forEach((rawRow: any) => {
        const pRow = parseReportRow(rawRow);
        if (!pRow.date || !pRow.date.startsWith(selectedMonth)) return;

        const rowBranch = pRow.branch || 'عام';
        if (selectedBranch && selectedBranch !== 'All' && selectedBranch !== 'الكل' && !matchBranch(rowBranch, selectedBranch)) {
          return;
        }

        const type = pRow.type;
        const category = pRow.category || 'عام';
        const incFils = toFils(pRow.income);
        const expFils = toFils(pRow.expense);
        const description = pRow.description;

        // Exclude transfers, settlements, and fund closings
        if (isExcludedFromOperatingExpense(type, category, description)) {
          return;
        }

        if (isIncomeType(type, category, description) || ((type.includes('إيراد') || type.toLowerCase().includes('income')) && incFils > 0)) {
          totalBranchSalesFils += incFils;
        } else if (incFils > 0 && !isExpenseType(type, category, description)) {
          totalBranchSalesFils += incFils;
        }

        if (expFils > 0) {
          catFils[category] = (catFils[category] || 0) + expFils;
        }
      });

      const catTotals: Record<string, number> = {};
      Object.entries(catFils).forEach(([k, v]) => {
        catTotals[k] = toKWD(v);
      });

      setActualExpenses(catTotals);
      setTotalSales(toKWD(totalBranchSalesFils));
    } catch (err: any) {
      console.error('Error pulling cost control data:', err);
      setErrorMsg(err?.message || 'تعذر تحميل بيانات ضبط التكاليف. يرجى المحاولة مرة أخرى.');
    } finally {
      setLoadingData(false);
    }
  }, [selectedBranch, selectedMonth]);

  useEffect(() => {
    fetchCostData(false);
    const unsub = subscribeDataVersion(() => {
      fetchCostData(false);
    });
    return unsub;
  }, [fetchCostData]);

  // Handle Budget Limit Save
  const handleUpdateBudget = (catName: string) => {
    setLimitValidationError(null);
    const trimmed = newLimitInput.trim();
    const val = trimmed === '' ? 0 : parseFloat(trimmed);
    if (isNaN(val) || val < 0) {
      setLimitValidationError(`يرجى إدخال قيمة سقف صحيحة (أكبر من أو تساوي 0) لبند "${catName}".`);
      return;
    }
    if (trimmed !== '' && !hasMaxThreeDecimals(trimmed)) {
      setLimitValidationError(`يجب أن لا يتجاوز سقف "${catName}" ثلاث منازل عشرية (دقة الفلس الكويتي: 0.001 د.ك).`);
      return;
    }

    const updated = {
      ...budgets,
      [catName]: {
        category: catName,
        monthlyLimit: toKWD(toFils(val)),
        isFixedCost: newIsFixed
      }
    };
    saveBudgetsToStorage(updated);
    setEditingCategory('');
    setNewLimitInput('');
  };

  // Add Optimization Task
  const handleAddTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    const nextTaskSeq = optimizationTasks.reduce((max, t) => {
      const m = String(t.id || '').match(/(\d+)$/);
      const n = m ? parseInt(m[1], 10) : 0;
      return n > max && n < 1000000 ? n : max;
    }, 0) + 1;
    const newTask: OptimizationTask = {
      id: `task-${nextTaskSeq}`,
      title: newTaskTitle.trim(),
      category: newTaskCat.trim() || 'عام',
      estimatedSavingKWD: Math.max(0, toKWD(toFils(parseFloat(newTaskSaving) || 0))),
      completed: false,
      priority: 'متوسطة'
    };
    const updated = [newTask, ...optimizationTasks];
    saveTasksToStorage(updated);
    setNewTaskTitle('');
    setNewTaskSaving('');
    setNewTaskCat('');
  };

  const toggleTaskCompletion = (id: string) => {
    const updated = optimizationTasks.map(t => t.id === id ? { ...t, completed: !t.completed } : t);
    saveTasksToStorage(updated);
  };

  const deleteTask = (id: string) => {
    const updated = optimizationTasks.filter(t => t.id !== id);
    saveTasksToStorage(updated);
  };

  // Expense categories only (exclude revenue, transfer, settlement categories)
  const allCategories = useMemo(
    () =>
      dedupeStringList([...categories, ...Object.keys(budgets), ...Object.keys(actualExpenses)]).filter(
        cat => !isIncomeType('', cat) && !isExcludedFromOperatingExpense('', cat)
      ),
    [categories, budgets, actualExpenses]
  );

  let totalActualFils = 0;
  let totalBudgetFils = 0;
  let totalFixedFils = 0;
  let totalVariableFils = 0;

  const anomalies: CostAnomaly[] = [];

  allCategories.forEach(cat => {
    const actual = actualExpenses[cat] || 0;
    const actualFils = toFils(actual);
    const budgetConf = budgets[cat] || { category: cat, monthlyLimit: 0, isFixedCost: false };
    const limitFils = toFils(budgetConf.monthlyLimit);

    totalActualFils += actualFils;
    totalBudgetFils += limitFils;

    if (budgetConf.isFixedCost) {
      totalFixedFils += actualFils;
    } else {
      totalVariableFils += actualFils;
    }

    if (limitFils > 0 && actualFils > limitFils) {
      const overFils = actualFils - limitFils;
      const overAmount = toKWD(overFils);
      const overPercentage = Math.round((overFils / limitFils) * 100);

      let severity: 'high' | 'medium' | 'low' = 'low';
      if (overPercentage > 30 || overAmount > 200) severity = 'high';
      else if (overPercentage > 10) severity = 'medium';

      anomalies.push({
        id: cat,
        category: cat,
        amount: actual,
        limit: budgetConf.monthlyLimit,
        severity,
        title: `تجاوز الميزانية في بند "${cat}" بنسبة ${overPercentage}%`,
        description: `بلغت المصاريف الحقيقية ${formatKWD(actual)} د.ك بينما السقف المعتمد هو ${formatKWD(budgetConf.monthlyLimit)} د.ك (زيادة ${formatKWD(overAmount)} د.ك).`,
        recommendation: `يوصى بمراجعة الفواتير الفردية لهذا البند وتقييم أسباب الارتفاع خلال شهر ${selectedMonth}.`
      });
    }
  });

  const totalActualExpenses = toKWD(totalActualFils);
  const totalBudgetCeiling = toKWD(totalBudgetFils);
  const totalFixedExpenses = toKWD(totalFixedFils);
  const totalVariableExpenses = toKWD(totalVariableFils);
  const costToSalesNumeric = totalSales > 0 ? (totalActualExpenses / totalSales) * 100 : null;
  const costToSalesRatio = formatSafePercentage(totalActualExpenses, totalSales, 1);
  const achievedSavings = toKWD(
    optimizationTasks.filter(t => t.completed).reduce((sumFils, t) => sumFils + toFils(t.estimatedSavingKWD), 0)
  );

  const handleExportCostControlExcel = () => {
    const fileName = `تقرير_ضبط_التكاليف_والميزانية_${selectedBranch}_${selectedMonth}`;

    const headers = [
      'التصنيف / التوزيع',
      'نوع التكلفة',
      'الميزانية (السقف المحدد) (د.ك)',
      'المصاريف الفعلية (د.ك)',
      'نسبة الاستهلاك (%)',
      'الفارق المتبقي (د.ك)',
      'حالة الالتزام'
    ];

    const rows = allCategories.map(cat => {
      const actual = actualExpenses[cat] || 0;
      const budgetConf = budgets[cat] || { category: cat, monthlyLimit: 0, isFixedCost: false };
      const limit = budgetConf.monthlyLimit;
      const isOver = limit > 0 && actual > limit;
      const percentage = limit > 0 ? formatSafePercentage(actual, limit, 0) : '—';
      const diff = limit > 0 ? toKWD(toFils(limit) - toFils(actual)) : '—';

      return [
        cat,
        budgetConf.isFixedCost ? 'تكلفة ثابتة' : 'تكلفة متغيرة',
        limit > 0 ? limit : 'غير محدد',
        actual,
        percentage,
        diff,
        isOver ? 'تجاوز السقف' : limit > 0 ? 'ضمن الحدود' : 'بدون ميزانية'
      ];
    });

    const overallSavings = toKWD(toFils(totalBudgetCeiling) - toFils(totalActualExpenses));

    exportReportToExcel({
      fileName,
      sheetName: 'ضبط التكاليف',
      reportTitle: 'تقرير ضبط التكاليف وتحليل ميزانية التشغيل',
      subtitle: `الفرع: ${selectedBranch} | الشهر: ${selectedMonth} | تاريخ التصدير: ${formatKuwaitDateTime()}`,
      summaryCards: [
        { label: 'سقف الميزانية المحدد', value: formatKWD(totalBudgetCeiling) },
        { label: 'إجمالي المصاريف الفعلية', value: formatKWD(totalActualExpenses) },
        { label: 'التكاليف الثابتة', value: formatKWD(totalFixedExpenses) },
        { label: 'التكاليف المتغيرة', value: formatKWD(totalVariableExpenses) },
        { label: 'الفارق الإجمالي للميزانية', value: totalBudgetCeiling > 0 ? formatKWD(overallSavings) : '—' }
      ],
      headers,
      rows,
      totalsRow: [
        'الإجمالي الكلي',
        '-',
        totalBudgetCeiling,
        totalActualExpenses,
        '-',
        totalBudgetCeiling > 0 ? overallSavings : '—',
        totalBudgetCeiling === 0 ? 'بدون سقف محدد' : overallSavings >= 0 ? 'توفير والتزام' : 'تجاوز للميزانية'
      ]
    });
  };

  const printReport = () => {
    window.print();
  };

  return (
    <div className="space-y-6 sm:space-y-8 pb-12 sm:pb-20 min-w-0 max-w-full">
      {errorMsg && (
        <div role="alert" className="no-print p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle size={16} className="shrink-0 text-rose-600" />
            <span className="break-words">{errorMsg}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => fetchCostData(true)}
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

      {/* Official Printable Header */}
      <div className="print-only mb-6 border-b-2 border-slate-900 pb-4">
        <div className="flex justify-between items-start">
          <div className="space-y-1">
            <h1 className="text-xl font-black text-slate-950">تقرير ضبط وترشيد التكاليف والمصروفات التشغيلية</h1>
            <p className="text-xs text-slate-600 font-bold">الإدارة المالية والمحاسبية — كشف مطابقة ومقارنة المصاريف الفعلية بأسقف الميزانية</p>
            <p className="text-[10px] text-slate-500 font-mono">COST CONTROL &amp; BUDGET VARIANCE ANALYSIS</p>
          </div>
          <div className="text-left space-y-1 text-xs border border-slate-300 p-2.5 rounded-xl bg-slate-50 font-mono">
            <div><span className="font-bold text-slate-500">الفرع المستهدف: </span><span className="font-black text-slate-900">{selectedBranch}</span></div>
            <div><span className="font-bold text-slate-500">شهر التقرير: </span><span className="font-black text-slate-900 bidi-ltr">{selectedMonth}</span></div>
            <div><span className="font-bold text-slate-500">تاريخ الطباعة: </span><span className="font-black text-slate-900 bidi-ltr">{formatKuwaitDateTime()}</span></div>
          </div>
        </div>
      </div>

      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-5 sm:gap-8 border-b border-gray-200 pb-6 sm:pb-8 no-print">
        <div className="space-y-2.5 sm:space-y-3 min-w-0">
          <div className="flex items-center gap-2">
            <div className="w-8 h-[2px] bg-emerald-500 shrink-0"></div>
            <span className="text-[10px] font-black text-emerald-600 uppercase tracking-widest">Smart Cost Control Radar</span>
          </div>
          <h2 className="fluid-page-title font-black text-gray-900 tracking-tighter">
            رادار التكاليف والرقابة المالية
          </h2>
          <p className="text-gray-500 max-w-xl font-medium text-sm sm:text-base leading-relaxed">
            ضبط المصاريف التشغيلية، تحديد أسقف الميزانيات، كشف التجاوزات، وتقسيم التكاليف الثابتة والمتغيرة بدقة.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 shrink-0">
          <button
            type="button"
            onClick={handleExportCostControlExcel}
            disabled={loadingData || (Boolean(errorMsg) && Object.keys(actualExpenses).length === 0)}
            className="min-h-[40px] flex items-center justify-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl font-bold text-xs transition-all shadow-sm cursor-pointer whitespace-nowrap"
          >
            <FileSpreadsheet size={16} />
            تصدير إلى إكسيل (Excel)
          </button>

          <button
            type="button"
            onClick={() => {
              fetchCostData(true);
              if (onRefresh) onRefresh();
            }}
            disabled={loadingData}
            className="min-h-[40px] flex items-center justify-center gap-2 px-4 py-2.5 bg-gray-100 hover:bg-gray-200 disabled:opacity-50 text-gray-800 rounded-xl font-black text-xs transition-all cursor-pointer whitespace-nowrap"
          >
            <RefreshCw size={14} className={loadingData ? 'animate-spin' : ''} />
            تحديث البيانات
          </button>

          <button
            type="button"
            onClick={printReport}
            disabled={loadingData || (Boolean(errorMsg) && Object.keys(actualExpenses).length === 0)}
            className="min-h-[40px] flex items-center justify-center gap-2 px-4 py-2.5 bg-gray-900 hover:bg-gray-800 disabled:opacity-50 text-white rounded-xl font-black text-xs transition-all shadow-sm cursor-pointer whitespace-nowrap"
          >
            <Printer size={14} />
            طباعة تقرير ضبط التكاليف
          </button>
        </div>
      </div>

      {/* Control Toolbar: Branch & Month */}
      <div className="bg-white border-2 border-gray-900 rounded-2xl sm:rounded-3xl p-4 sm:p-6 shadow-sm no-print flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4 sm:gap-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full lg:w-auto">
          <div className="flex items-center gap-2 bg-gray-50 px-4 py-2 min-h-[44px] rounded-2xl border border-gray-200 min-w-0">
            <Building size={16} className="text-emerald-600 shrink-0" />
            <span className="text-xs font-black text-gray-400 shrink-0">الفرع:</span>
            <select
              aria-label="اختيار الفرع لرادار التكاليف"
              value={selectedBranch}
              onChange={e => setSelectedBranch(e.target.value)}
              className="w-full min-w-0 bg-transparent font-black text-sm text-gray-900 outline-none cursor-pointer"
            >
              <option value="الكل">كافة الفروع</option>
              {uniqueBranches.map(b => (
                <option key={b} value={b}>{b}</option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2 bg-gray-50 px-4 py-2 min-h-[44px] rounded-2xl border border-gray-200 min-w-0">
            <Sliders size={16} className="text-emerald-600 shrink-0" />
            <span className="text-xs font-black text-gray-400 shrink-0">الشهر:</span>
            <input
              type="month"
              dir="ltr"
              aria-label="اختيار الشهر لرادار التكاليف"
              value={selectedMonth}
              onChange={e => setSelectedMonth(e.target.value)}
              className="w-full min-w-0 bg-transparent font-black text-sm text-gray-900 outline-none cursor-pointer"
            />
          </div>
        </div>

        {/* Real Data Source Metadata */}
        <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-gray-600 bg-slate-50 px-4 py-2.5 rounded-2xl border border-slate-200">
          <Database size={14} className={dataMeta?.error ? 'text-rose-600 shrink-0' : 'text-emerald-600 shrink-0'} />
          <span>{dataMeta?.sourceLabelAr || 'جاري الاتصال بمصدر البيانات...'}</span>
          {dataMeta && !dataMeta.error && (
            <>
              <span>•</span>
              <span>السجلات: <span className="bidi-ltr font-mono">{dataMeta.rowCount}</span></span>
              <span>•</span>
              <span>بتوقيت: <span className="bidi-ltr font-mono">{dataMeta.asOf}</span></span>
            </>
          )}
        </div>
      </div>

      {/* Top Smart Analytics Cards */}
      {loadingData ? (
        <div className="space-y-4 no-print" aria-busy="true">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6">
            {[1, 2, 3, 4].map(i => (
              <div key={i} className="h-32 bg-white border-2 border-gray-200 rounded-2xl animate-pulse" />
            ))}
          </div>
          <div className="h-72 bg-white border-2 border-gray-200 rounded-2xl animate-pulse" />
        </div>
      ) : errorMsg && Object.keys(actualExpenses).length === 0 ? (
        <div className="bg-rose-50 border-2 border-rose-200 rounded-2xl sm:rounded-3xl p-6 sm:p-8 text-center space-y-3 no-print">
          <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
            <AlertCircle size={24} />
          </div>
          <h3 className="text-base sm:text-lg font-black text-rose-950">تعذر تحميل بيانات رادار التكاليف</h3>
          <p className="text-xs font-bold text-rose-700 max-w-lg mx-auto">{errorMsg}</p>
          <button
            type="button"
            onClick={() => fetchCostData(true)}
            className="min-h-[42px] px-5 py-2.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-black inline-flex items-center gap-2 cursor-pointer"
          >
            <RefreshCw size={14} />
            <span>إعادة محاولة التحميل</span>
          </button>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6">
            {/* Total Expenses vs Budget */}
            <div className="bg-white border-2 border-gray-900 rounded-2xl sm:rounded-3xl p-4 sm:p-6 shadow-sm flex flex-col justify-between space-y-4 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">إجمالي المصاريف التشغيلية</span>
                <div className="w-9 h-9 bg-red-50 text-red-600 rounded-xl flex items-center justify-center font-black shrink-0">
                  <TrendingDown size={18} />
                </div>
              </div>
              <div>
                <div className="flex flex-wrap items-baseline gap-1.5">
                  <span className="fluid-kpi font-black font-mono tracking-tight text-gray-900 bidi-ltr">
                    {formatKWD(totalActualExpenses)}
                  </span>
                  <span className="text-xs font-black text-gray-400">د.ك</span>
                </div>
                <p className="text-[11px] font-bold text-gray-500 mt-2">
                  سقف الميزانية المحدد: <span className="font-mono text-gray-800 bidi-ltr">{formatKWD(totalBudgetCeiling)} د.ك</span>
                </p>
              </div>
            </div>

            {/* Cost to Sales Ratio */}
            <div className="bg-white border-2 border-gray-900 rounded-2xl sm:rounded-3xl p-4 sm:p-6 shadow-sm flex flex-col justify-between space-y-4 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">نسبة المصاريف للمبيعات</span>
                <div className="w-9 h-9 bg-amber-50 text-amber-600 rounded-xl flex items-center justify-center font-black shrink-0">
                  <Percent size={18} />
                </div>
              </div>
              <div>
                <div className="flex items-baseline gap-1">
                  <span className={`fluid-kpi font-black font-mono tracking-tight bidi-ltr ${
                    costToSalesNumeric === null ? 'text-gray-400' : costToSalesNumeric > 35 ? 'text-rose-600' : costToSalesNumeric > 20 ? 'text-amber-600' : 'text-emerald-600'
                  }`}>
                    {costToSalesRatio}
                  </span>
                </div>
                <p className="text-[11px] font-bold text-gray-500 mt-2">
                  المبيعات الإجمالية: <span className="font-mono text-gray-800 bidi-ltr">{formatKWD(totalSales)} د.ك</span>
                </p>
              </div>
            </div>

            {/* Fixed vs Variable Split */}
            <div className="bg-white border-2 border-gray-900 rounded-2xl sm:rounded-3xl p-4 sm:p-6 shadow-sm flex flex-col justify-between space-y-4 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">تكاليف ثابتة مقابل متغيرة</span>
                <div className="w-9 h-9 bg-blue-50 text-blue-600 rounded-xl flex items-center justify-center font-black shrink-0">
                  <Layers size={18} />
                </div>
              </div>
              <div className="space-y-1.5">
                <div className="flex flex-wrap justify-between gap-1 text-xs font-black">
                  <span className="text-blue-700">ثابتة: <span className="bidi-ltr">{formatKWD(totalFixedExpenses)}</span> د.ك</span>
                  <span className="text-amber-700">متغيرة: <span className="bidi-ltr">{formatKWD(totalVariableExpenses)}</span> د.ك</span>
                </div>
                <div className="w-full h-3 bg-gray-100 rounded-full overflow-hidden flex">
                  <div
                    className="bg-blue-500 h-full transition-all"
                    style={{ width: `${totalActualExpenses > 0 ? (totalFixedExpenses / totalActualExpenses) * 100 : 0}%` }}
                  />
                  <div
                    className="bg-amber-400 h-full transition-all"
                    style={{ width: `${totalActualExpenses > 0 ? (totalVariableExpenses / totalActualExpenses) * 100 : 0}%` }}
                  />
                </div>
              </div>
            </div>

            {/* Leakage Anomalies Count */}
            <div className="bg-white border-2 border-gray-900 rounded-2xl sm:rounded-3xl p-4 sm:p-6 shadow-sm flex flex-col justify-between space-y-4 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">تجاوزات الأسقف</span>
                <div className={`w-9 h-9 rounded-xl flex items-center justify-center font-black shrink-0 ${
                  anomalies.length > 0 ? 'bg-rose-50 text-rose-600' : 'bg-emerald-50 text-emerald-600'
                }`}>
                  <ShieldAlert size={18} />
                </div>
              </div>
              <div>
                <div className="flex items-baseline gap-2">
                  <span className="fluid-kpi font-black font-mono tracking-tight text-gray-900 bidi-ltr">
                    {anomalies.length}
                  </span>
                  <span className="text-xs font-bold text-gray-400">تنبيه ميزانية</span>
                </div>
                <p className="text-[11px] font-bold text-gray-500 mt-2">
                  {totalBudgetCeiling === 0 ? 'قم بتحديد الأسقف لتفعيل التنبيهات' : anomalies.length > 0 ? 'توجد بنود تتجاوز السقف المحدد' : 'جميع البنود المعتمدة ضمن النطاق الآمن'}
                </p>
              </div>
            </div>
          </div>

          {/* Smart Leakage & Anomaly Radar Section */}
          {anomalies.length > 0 && (
            <div className="bg-rose-50/50 border-2 border-rose-500 rounded-2xl sm:rounded-3xl p-4 sm:p-6 lg:p-8 space-y-5 sm:space-y-6">
              <div className="flex items-start sm:items-center gap-3">
                <div className="p-3 bg-rose-500 text-white rounded-2xl shadow-sm shrink-0">
                  <ShieldAlert size={22} />
                </div>
                <div className="min-w-0">
                  <h3 className="fluid-section-title font-black text-rose-950">تنبيهات تجاوز سقوف التكاليف (Radar Alerts)</h3>
                  <p className="text-xs font-bold text-rose-700 mt-0.5">تم رصد تجاوزات في البنود التالية لهذا الشهر:</p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {anomalies.map(anom => (
                  <div key={anom.id} className="bg-white p-4 sm:p-6 rounded-2xl border border-rose-200 shadow-sm space-y-3 min-w-0">
                    <div className="flex flex-wrap justify-between items-start gap-2">
                      <span className="px-3 py-1 bg-rose-100 text-rose-800 text-[10px] font-black rounded-lg">
                        {anom.category}
                      </span>
                      <span className="font-mono text-xs font-black text-rose-600 whitespace-nowrap">
                        +<span className="bidi-ltr">{formatKWD(toKWD(toFils(anom.amount) - toFils(anom.limit)))}</span> د.ك زيادة
                      </span>
                    </div>
                    <h4 className="font-black text-sm text-gray-900 leading-snug">{anom.title}</h4>
                    <p className="text-xs text-gray-600 leading-relaxed font-semibold">{anom.description}</p>
                    <div className="p-3 bg-amber-50 rounded-xl border border-amber-200 text-[11px] font-bold text-amber-900 flex items-start gap-2">
                      <Zap size={14} className="text-amber-600 shrink-0 mt-0.5" />
                      <span><strong>التوصية:</strong> {anom.recommendation}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Main Budget vs Actual Matrix */}
          <div className="bg-white border-2 border-gray-900 rounded-2xl sm:rounded-3xl p-4 sm:p-6 lg:p-8 space-y-5 sm:space-y-6 shadow-sm">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-gray-100 pb-4">
              <div className="min-w-0">
                <h3 className="fluid-section-title font-black text-gray-900">مصفوفة الرقابة المالية والميزانيات (Cost Allocation Matrix)</h3>
                <p className="text-xs font-bold text-gray-400 mt-1">مقارنة التكاليف الفعلية بالسقف المحدد لكل بند مع التحكم المباشر</p>
              </div>
            </div>

            {limitValidationError && (
              <div role="alert" className="no-print p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold flex items-center justify-between gap-2">
                <span>{limitValidationError}</span>
                <button type="button" onClick={() => setLimitValidationError(null)} className="text-rose-700 font-black cursor-pointer">✕</button>
              </div>
            )}

            <div className="overflow-x-auto max-w-full">
              <table className="w-full text-right border-collapse border-2 border-gray-900 sticky-table">
                <thead>
                  <tr className="bg-gray-900 text-white text-[10px] font-black uppercase tracking-wider">
                    <th className="px-4 sm:px-6 py-4 border-l border-white/10 whitespace-nowrap sticky-th bg-gray-900">بند التكلفة</th>
                    <th className="px-4 sm:px-6 py-4 border-l border-white/10 text-center whitespace-nowrap sticky-th bg-gray-900">نوع التكلفة</th>
                    <th className="px-4 sm:px-6 py-4 border-l border-white/10 text-center whitespace-nowrap sticky-th bg-gray-900">السقف المعتمد (د.ك)</th>
                    <th className="px-4 sm:px-6 py-4 border-l border-white/10 text-center whitespace-nowrap sticky-th bg-gray-900">الفعلي المجرود (د.ك)</th>
                    <th className="px-4 sm:px-6 py-4 border-l border-white/10 text-center whitespace-nowrap sticky-th bg-gray-900">نسبة الاستهلاك</th>
                    <th className="px-4 sm:px-6 py-4 border-l border-white/10 text-center whitespace-nowrap sticky-th bg-gray-900">الفارق والزيادة</th>
                    <th className="px-4 sm:px-6 py-4 text-center no-print whitespace-nowrap sticky-th bg-gray-900">تعديل السقف</th>
                  </tr>
                </thead>
                <tbody className="divide-y-2 divide-gray-900 font-bold text-xs text-gray-800">
                  {allCategories.map(cat => {
                    const actual = actualExpenses[cat] || 0;
                    const budgetConf = budgets[cat] || { category: cat, monthlyLimit: 0, isFixedCost: false };
                    const limit = budgetConf.monthlyLimit;
                    const usagePercent = limit > 0 ? Math.round((toFils(actual) / toFils(limit)) * 100) : null;
                    const variance = toKWD(toFils(actual) - toFils(limit));
                    const isEditingThis = editingCategory === cat;

                    return (
                      <tr key={cat} className="hover:bg-slate-50 transition-colors">
                        <td className="px-4 sm:px-6 py-4 border-l border-gray-900 font-black text-sm whitespace-normal min-w-[140px]">
                          {cat}
                        </td>

                        <td className="px-4 sm:px-6 py-4 border-l border-gray-900 text-center whitespace-nowrap">
                          {isEditingThis ? (
                            <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-bold">
                              <input
                                type="checkbox"
                                checked={newIsFixed}
                                onChange={e => setNewIsFixed(e.target.checked)}
                                className="w-4 h-4 rounded text-blue-600"
                              />
                              <span>ثابتة</span>
                            </label>
                          ) : (
                            <span className={`px-3 py-1 rounded-lg text-[10px] font-black inline-block ${
                              budgetConf.isFixedCost ? 'bg-blue-50 text-blue-700 border border-blue-200' : 'bg-amber-50 text-amber-800 border border-amber-200'
                            }`}>
                              {budgetConf.isFixedCost ? 'ثابتة (Fixed)' : 'متغيرة (Variable)'}
                            </span>
                          )}
                        </td>

                        <td className="px-4 sm:px-6 py-4 border-l border-gray-900 text-center font-mono whitespace-nowrap">
                          {isEditingThis ? (
                            <input
                              type="number"
                              dir="ltr"
                              min="0"
                              step="0.001"
                              value={newLimitInput}
                              onChange={e => setNewLimitInput(e.target.value)}
                              placeholder={String(limit)}
                              className="w-24 min-h-[38px] px-2 py-1 bg-white border border-gray-400 rounded text-center text-xs font-mono font-bold"
                            />
                          ) : (
                            <span className="text-gray-700 bidi-ltr">{limit > 0 ? formatKWD(limit) : 'غير محدد'}</span>
                          )}
                        </td>

                        <td className="px-4 sm:px-6 py-4 border-l border-gray-900 text-center font-mono font-black text-gray-900 whitespace-nowrap">
                          <span className="bidi-ltr">{formatKWD(actual)}</span>
                        </td>

                        <td className="px-4 sm:px-6 py-4 border-l border-gray-900 text-center min-w-[120px]">
                          <div className="space-y-1">
                            <div className="flex justify-between items-center text-[10px] font-mono font-black">
                              <span className="bidi-ltr">{usagePercent !== null ? `${usagePercent}%` : '—'}</span>
                            </div>
                            <div className="w-full bg-gray-200 h-2 rounded-full overflow-hidden">
                              <div
                                className={`h-full transition-all ${
                                  usagePercent === null ? 'bg-gray-300' : usagePercent > 100 ? 'bg-rose-500' : usagePercent > 80 ? 'bg-amber-500' : 'bg-emerald-500'
                                }`}
                                style={{ width: `${Math.min(usagePercent ?? 0, 100)}%` }}
                              />
                            </div>
                          </div>
                        </td>

                        <td className={`px-4 sm:px-6 py-4 border-l border-gray-900 text-center font-mono font-black whitespace-nowrap ${
                          limit === 0 ? 'text-gray-400' : variance > 0 ? 'text-rose-600 bg-rose-50/20' : 'text-emerald-600'
                        }`}>
                          <span className="bidi-ltr">{limit === 0 ? '—' : variance > 0 ? `+${formatKWD(variance)}` : formatKWD(variance)}</span>
                        </td>

                        <td className="px-4 sm:px-6 py-4 text-center no-print whitespace-nowrap">
                          {isEditingThis ? (
                            <div className="flex items-center justify-center gap-2">
                              <button
                                type="button"
                                onClick={() => handleUpdateBudget(cat)}
                                className="min-w-[40px] min-h-[40px] p-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 text-xs flex items-center justify-center cursor-pointer"
                                title="حفظ السقف"
                              >
                                <Save size={14} />
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingCategory('')}
                                className="min-h-[40px] px-3 py-1.5 bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300 text-xs font-bold cursor-pointer whitespace-nowrap"
                              >
                                إلغاء
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingCategory(cat);
                                setNewLimitInput(String(limit));
                                setNewIsFixed(budgetConf.isFixedCost);
                              }}
                              className="min-h-[40px] px-3 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-800 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap"
                            >
                              ضبط السقف
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              <div className="print-signatures-block p-6 border-t-2 border-dashed border-gray-300">
                <div className="print-signature-box">
                  <span className="block font-black text-xs text-gray-900">إعداد / محاسب التكاليف والفرع</span>
                  <p className="text-[10px] text-gray-500 mt-0.5">التوقيع والتاريخ</p>
                  <div className="print-signature-line">التوقيع: ....................</div>
                </div>
                <div className="print-signature-box">
                  <span className="block font-black text-xs text-gray-900">مراجعة وتدقيق رئيس الحسابات</span>
                  <p className="text-[10px] text-gray-500 mt-0.5">التوقيع والتاريخ</p>
                  <div className="print-signature-line">المراجع المالي: ....................</div>
                </div>
                <div className="print-signature-box">
                  <span className="block font-black text-xs text-gray-900">اعتماد خطة الترشيد والمدير العام</span>
                  <p className="text-[10px] text-gray-500 mt-0.5">المدير العام / المفوض</p>
                  <div className="print-signature-line">الختم والاعتماد: ....................</div>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Cost Optimization Action Checklist (خطة ضغط التكاليف الفعالة) */}
      <div className="bg-white border-2 border-gray-900 rounded-2xl sm:rounded-3xl p-4 sm:p-6 lg:p-8 space-y-5 sm:space-y-6 shadow-sm no-print">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-gray-100 pb-4">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div className="p-3 bg-amber-500 text-white rounded-2xl shadow-sm shrink-0">
              <Sparkles size={20} />
            </div>
            <div className="min-w-0">
              <h3 className="fluid-section-title font-black text-gray-900">خطة ضغط وتخفيض التكاليف الموجهة (Actionable Savings Plan)</h3>
              <p className="text-xs font-bold text-gray-400 mt-0.5">مهام وتوجيهات عملية لتقليل المصاريف وتوفير السيولة النقدية للفرع</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 bg-emerald-50 px-4 py-2 rounded-2xl border border-emerald-200 shrink-0">
            <span className="text-xs font-black text-emerald-800">إجمالي التوفير المحقق:</span>
            <span className="font-mono font-black text-emerald-600 text-base bidi-ltr">+{formatKWD(achievedSavings)} د.ك</span>
          </div>
        </div>

        {/* Add Task Form */}
        <form onSubmit={handleAddTask} className="bg-gray-50 p-3.5 sm:p-4 rounded-2xl border border-gray-200 flex flex-col lg:flex-row gap-3 items-stretch lg:items-center">
          <input
            type="text"
            placeholder="اكتب مهمة جديدة لضغط المصاريف..."
            value={newTaskTitle}
            onChange={e => setNewTaskTitle(e.target.value)}
            className="w-full lg:flex-1 min-w-0 min-h-[42px] px-4 py-2 bg-white border border-gray-300 rounded-xl text-xs font-bold outline-none focus:border-emerald-500"
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:flex gap-3 w-full lg:w-auto">
            <input
              type="text"
              placeholder="البند المالي..."
              value={newTaskCat}
              onChange={e => setNewTaskCat(e.target.value)}
              className="w-full lg:w-36 min-w-0 min-h-[42px] px-3 py-2 bg-white border border-gray-300 rounded-xl text-xs font-bold outline-none focus:border-emerald-500"
            />
            <input
              type="number"
              dir="ltr"
              min="0"
              step="0.001"
              placeholder="الوفر المتوقع (د.ك)"
              value={newTaskSaving}
              onChange={e => setNewTaskSaving(e.target.value)}
              className="w-full lg:w-36 min-w-0 min-h-[42px] px-3 py-2 bg-white border border-gray-300 rounded-xl text-xs font-mono font-bold outline-none focus:border-emerald-500"
            />
          </div>
          <button
            type="submit"
            className="w-full lg:w-auto min-h-[42px] px-5 py-2 bg-gray-900 hover:bg-gray-800 text-white rounded-xl text-xs font-black flex items-center justify-center gap-1.5 transition-all shrink-0 cursor-pointer whitespace-nowrap"
          >
            <Plus size={16} />
            إضافة للمهمات
          </button>
        </form>

        {/* Tasks List */}
        {optimizationTasks.length === 0 ? (
          <div className="p-8 text-center bg-gray-50 border border-dashed border-gray-200 rounded-2xl text-xs font-bold text-gray-500">
            لا توجد مهام ترشيد مضافة بعد — أضف مهمة جديدة أعلاه لبدء متابعة خطة التوفير.
          </div>
        ) : (
          <div className="space-y-3">
            {optimizationTasks.map(task => (
              <div
                key={task.id}
                className={`p-3.5 sm:p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 transition-all ${
                  task.completed ? 'bg-emerald-50/50 border-emerald-200 text-gray-400 line-through' : 'bg-white border-gray-200 text-gray-800'
                }`}
              >
                <div className="flex items-start sm:items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => toggleTaskCompletion(task.id)}
                    className="min-w-[40px] min-h-[40px] flex items-center justify-center shrink-0 cursor-pointer"
                    aria-label="تبديل حالة المهمة"
                  >
                    <span className={`w-6 h-6 rounded-lg border-2 flex items-center justify-center transition-all ${
                      task.completed ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-gray-400 bg-white'
                    }`}>
                      {task.completed && <CheckCircle2 size={16} />}
                    </span>
                  </button>
                  <div className="min-w-0">
                    <p className="font-black text-xs text-gray-900 leading-relaxed break-words">{task.title}</p>
                    <span className="text-[10px] font-bold text-gray-400">البند: {task.category}</span>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-3 shrink-0">
                  <span className="font-mono font-black text-xs text-emerald-600 bg-emerald-50 px-3 py-1.5 rounded-xl border border-emerald-100 whitespace-nowrap">
                    +<span className="bidi-ltr">{formatKWD(task.estimatedSavingKWD)}</span> د.ك
                  </span>
                  <button
                    type="button"
                    onClick={() => deleteTask(task.id)}
                    className="min-w-[40px] min-h-[40px] p-2 text-rose-400 hover:bg-rose-50 hover:text-rose-600 rounded-lg transition-all flex items-center justify-center cursor-pointer"
                    aria-label="حذف المهمة"
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

    </div>
  );
}
