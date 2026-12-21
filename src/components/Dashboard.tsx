import { useState, useMemo, useEffect } from 'react';
import { motion } from 'motion/react';
import { Wallet, TrendingUp, TrendingDown, RefreshCw, Users, Activity, ArrowUpRight, ArrowDownRight, FileSpreadsheet, Search, ShieldCheck, Scale, Printer, Plus, FileText, AlertCircle, RotateCcw, Landmark } from 'lucide-react';
import { EmployeeBalance } from '../types';
import { formatKWD } from '../utils/format';
import { toKWD, toFils } from '../utils/money';
import { getKuwaitTodayISO, formatKuwaitDateTime, formatKuwaitDateLabel, formatSafePercentage } from '../utils/kuwaitTime';
import { splitCustodiesAndSuspense, getCanonicalDataVersion } from '../services/canonicalDataService';
import { exportReportToExcel } from '../utils/excelExport';
import CustodyAlertRadar from './CustodyAlertRadar';

interface DashboardProps {
  balances: EmployeeBalance[];
  loading: boolean;
  loadError?: string | null;
  sourceLabel?: string | null;
  ledgerRowCount?: number;
  derivedFromLedger?: boolean;
  onRefresh: () => void;
  onFeedCustody?: (employeeName: string) => void;
  onViewReport?: (employeeName: string) => void;
}

export default function Dashboard({ balances, loading, loadError = null, sourceLabel = null, ledgerRowCount = 0, derivedFromLedger = false, onRefresh, onFeedCustody, onViewReport }: DashboardProps) {
  const [searchFilter, setSearchFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'positive' | 'negative'>('all');
  const [lastUpdatedLabel, setLastUpdatedLabel] = useState<string>(() => formatKuwaitDateTime());
  const dataVersion = getCanonicalDataVersion();

  useEffect(() => {
    if (!loading) {
      setLastUpdatedLabel(formatKuwaitDateTime());
    }
  }, [balances, loading]);

  const {
    employeeCustodies,
    suspenseFunds,
    totalPositiveLiquidityKWD,
    totalNegativeCustodyKWD,
    netPositionKWD
  } = useMemo(() => splitCustodiesAndSuspense(balances), [balances]);

  const totalBalance = netPositionKWD;
  const positiveBalances = employeeCustodies.filter(b => toFils(b.balance) > 0).length;
  const negativeBalances = employeeCustodies.filter(b => toFils(b.balance) < 0).length;

  const filteredBalances = employeeCustodies.filter(item => {
    const matchesSearch = item.name.toLowerCase().includes(searchFilter.toLowerCase());
    if (!matchesSearch) return false;
    const fils = toFils(item.balance);
    if (statusFilter === 'positive') return fils > 0;
    if (statusFilter === 'negative') return fils < 0;
    return true;
  });

  const handleExportDashboardExcel = () => {
    if (loading || balances.length === 0) return;
    const todayIso = getKuwaitTodayISO();
    const fileName = `المركز_المالي_الشامل_${todayIso}`;
    
    const headers = [
      'اسم الموظف / المسؤول',
      'السيولة والعهدة (د.ك)',
      'الحالة المالية للعهدة',
      'التصنيف المحاسبي',
      'تاريخ التحديث (توقيت الكويت)'
    ];

    const allExportItems = [
      ...employeeCustodies.map(emp => ({ ...emp, accountClass: 'عهدة موظف / أمين صندوق' })),
      ...suspenseFunds.map(fund => ({ ...fund, accountClass: 'حساب تسوية / مقبوضات وسيطة' }))
    ];

    const rows = allExportItems.map(emp => {
      const fils = toFils(emp.balance);
      let statusText = 'عهدة متوازنة (صفر)';
      if (fils > 0) statusText = 'رصيد سيولة متبقي بصندوق الموظف';
      else if (fils < 0) statusText = 'مستحق للموظف (عجز تغذية / صرف شخصي)';

      return [
        emp.name,
        emp.balance,
        statusText,
        emp.accountClass,
        lastUpdatedLabel
      ];
    });

    exportReportToExcel({
      fileName,
      sheetName: 'المركز المالي',
      reportTitle: 'تقرير المركز المالي الشامل وأرصدة السيولة النقدية',
      subtitle: `إجمالي السيولة الإيجابية بالعهد: ${formatKWD(totalPositiveLiquidityKWD)} د.ك | صافي المركز النقدي: ${formatKWD(totalBalance)} د.ك | توقيت الكويت: ${lastUpdatedLabel}`,
      summaryCards: [
        { label: 'السيولة النقدية المتاحة بالعهد الإيجابية', value: formatKWD(totalPositiveLiquidityKWD) },
        { label: 'صافي المركز النقدي (بعد العجز والوسيط)', value: formatKWD(totalBalance) },
        { label: 'عهدة بها سيولة متبقية (> 0)', value: `${positiveBalances} عهدة` },
        { label: 'عهدة بها عجز / مستحق للموظف (< 0)', value: `${negativeBalances} عهدة` },
        { label: 'حسابات وسيطة وتسويات', value: `${suspenseFunds.length} حساب` },
      ],
      headers,
      rows,
      totalsRow: [
        'الإجمالي الكلي للسيولة النقدية (الصافي)',
        totalBalance,
        totalBalance > 0 ? 'فائض سيولة بالعهد' : totalBalance < 0 ? 'إجمالي عجز التغذية المستحق' : 'متوازن',
        '-',
        '-'
      ]
    });
  };

  return (
    <div className="space-y-6 sm:space-y-8 min-w-0 max-w-full">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 sm:gap-6">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 mb-1">
            <h2 className="fluid-page-title font-black text-gray-900 tracking-tight">المركز المالي</h2>
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-black bg-slate-100 text-slate-700 border border-slate-200 whitespace-nowrap">
              {loading
                ? 'جاري المزامنة...'
                : loadError && balances.length === 0
                ? 'تعذر التحميل من المصدر'
                : balances.length > 0
                ? derivedFromLedger && ledgerRowCount > 0
                  ? `${sourceLabel || 'المصدر المالي'} (${ledgerRowCount.toLocaleString('en-US')} حركة • ${balances.length} عهدة • v${dataVersion})`
                  : `${sourceLabel || 'المصدر المالي'} (${balances.length} سجل • v${dataVersion})`
                : 'لا توجد سجلات محملة'}
            </span>
          </div>
          <p className="text-gray-500 mt-1 text-sm font-medium">نظرة شاملة على السيولة النقدية وأرصدة العهد (بتوقيت الكويت GMT+3)</p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
          <button
            onClick={() => window.print()}
            disabled={loading || balances.length === 0}
            aria-label="طباعة المركز المالي"
            className="flex items-center justify-center gap-2 px-4 sm:px-5 py-2.5 min-h-[42px] bg-white border-2 border-gray-900 hover:bg-gray-900 hover:text-white rounded-2xl font-bold text-xs sm:text-sm transition-all shadow-sm cursor-pointer no-print whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Printer size={17} />
            <span>طباعة المركز المالي</span>
          </button>
          <button
            onClick={handleExportDashboardExcel}
            disabled={loading || balances.length === 0}
            aria-label="تصدير المركز المالي إلى إكسيل"
            className="flex items-center justify-center gap-2 px-4 sm:px-5 py-2.5 min-h-[42px] bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl font-bold text-xs sm:text-sm transition-all shadow-sm cursor-pointer no-print whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <FileSpreadsheet size={17} />
            <span>تصدير المركز المالي (Excel)</span>
          </button>
          <button 
            onClick={onRefresh}
            disabled={loading}
            aria-label="تحديث بيانات المركز المالي"
            className="flex items-center justify-center gap-2 px-4 sm:px-5 py-2.5 min-h-[42px] bg-white border border-gray-200 rounded-2xl hover:bg-gray-50 transition-all shadow-sm hover:shadow-md text-xs sm:text-sm font-bold text-gray-700 active:scale-95 cursor-pointer no-print whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            <RefreshCw size={17} className={loading ? 'animate-spin' : ''} />
            <span>تحديث البيانات</span>
          </button>
        </div>
      </div>

      {/* Explicit Empty / Connection Error State when not loading and (loadError or 0 balances) */}
      {!loading && (loadError || balances.length === 0) && (
        <div className="no-print p-5 bg-rose-50 border-2 border-rose-200 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertCircle size={22} className="text-rose-600 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-black text-rose-900">
                {loadError ? 'فشل تحميل أرصدة العهد من Google Sheets' : 'لم يتم العثور على أرصدة عهد محملة في Google Sheets'}
              </h3>
              <p className="text-xs font-bold text-rose-700 mt-1">
                {loadError || 'تجنباً لعرض أصفار مضللة، يرجى إعادة المحاولة أو التحقق من اتصال Google Apps Script من تبويب الإعدادات.'}
              </p>
            </div>
          </div>
          <button
            onClick={onRefresh}
            aria-label="إعادة تحميل أرصدة العهد"
            className="min-h-[40px] px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-black flex items-center justify-center gap-2 cursor-pointer shrink-0"
          >
            <RotateCcw size={14} />
            <span>إعادة المحاولة</span>
          </button>
        </div>
      )}

      {/* Official Printable Header */}
      <div className="print-only mb-6 border-b-2 border-slate-900 pb-4">
        <div className="flex justify-between items-start gap-4">
          <div className="space-y-1">
            <h1 className="text-xl font-black text-slate-950">تقرير المركز المالي الشامل والسيولة النقدية</h1>
            <p className="text-xs text-slate-600 font-bold">الإدارة المالية والمحاسبية — كشف موقف السيولة النقدية وأرصدة العهد</p>
            <p className="text-[10px] text-slate-500 font-mono">FINANCIAL LIQUIDITY & CUSTODY POSITION REPORT</p>
          </div>
          <div className="text-left space-y-1 text-xs border border-slate-300 p-2.5 rounded-xl bg-slate-50 font-mono">
            <div><span className="font-bold text-slate-500">التاريخ: </span><span className="font-black text-slate-900 bidi-ltr">{formatKuwaitDateLabel()}</span></div>
            <div><span className="font-bold text-slate-500">السيولة الإيجابية: </span><span className="font-black text-emerald-700 bidi-ltr">{loading ? 'جاري التحميل...' : balances.length === 0 ? 'غير متاح' : `${formatKWD(totalPositiveLiquidityKWD)} د.ك`}</span></div>
            <div><span className="font-bold text-slate-500">صافي المركز: </span><span className="font-black text-slate-900 bidi-ltr">{loading ? 'جاري التحميل...' : balances.length === 0 ? 'غير متاح' : `${formatKWD(totalBalance)} د.ك`}</span></div>
            <div><span className="font-bold text-slate-500">عدد العهد: </span><span className="font-black text-slate-900 bidi-ltr">{loading ? 'جاري التحميل...' : balances.length === 0 ? 'غير متاح' : `${employeeCustodies.length} مسؤول`}</span></div>
          </div>
        </div>
      </div>

      {/* Smart Custody Alert Radar Section */}
      <CustodyAlertRadar 
        balances={balances}
        loading={loading}
        error={loadError}
        onRetry={onRefresh}
        onFeedCustody={onFeedCustody} 
        onViewReport={onViewReport} 
      />

      {/* Hero Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6">
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="sm:col-span-2 bg-emerald-600 p-5 sm:p-8 rounded-3xl sm:rounded-[2rem] text-white shadow-2xl shadow-emerald-500/30 relative overflow-hidden group min-w-0"
        >
          <div className="absolute top-0 right-0 p-12 bg-white/10 rounded-full -mr-12 -mt-12 blur-3xl group-hover:bg-white/20 transition-all duration-500"></div>
          <div className="relative z-10">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4 sm:mb-6">
              <div className="flex items-center gap-3">
                <div className="p-2.5 sm:p-3 bg-white/20 rounded-2xl backdrop-blur-md shrink-0">
                  <Wallet size={24} />
                </div>
                <div>
                  <span className="text-xs sm:text-sm font-black uppercase tracking-wider opacity-90 block">السيولة النقدية المتاحة بالعهد الإيجابية</span>
                  <span className="text-[11px] font-bold text-emerald-100">
                    صافي كافة الحسابات: <span className="bidi-ltr font-mono">{loading ? '...' : balances.length === 0 ? 'غير متاح' : `${formatKWD(totalBalance)} د.ك`}</span>
                  </span>
                </div>
              </div>
            </div>
            {loading ? (
              <div className="space-y-3 animate-pulse">
                <div className="h-10 bg-white/20 rounded-2xl w-52"></div>
                <div className="h-8 bg-white/15 rounded-xl w-64"></div>
              </div>
            ) : balances.length === 0 ? (
              <div className="space-y-2 py-2">
                <p className="fluid-kpi-lg font-black tracking-tight bidi-ltr">—</p>
                <p className="text-xs font-bold text-emerald-100/90">
                  {loadError ? 'تعذر جلب الأرصدة — اضغط إعادة المحاولة بالأعلى' : 'بانتظار توفر بيانات الأرصدة من المصدر'}
                </p>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-baseline gap-2.5">
                  <h3 className="fluid-kpi-lg font-black tracking-tight bidi-ltr">{formatKWD(totalPositiveLiquidityKWD)}</h3>
                  <span className="text-base sm:text-xl font-medium opacity-80">د.ك</span>
                </div>
                <div className="mt-6 sm:mt-8 flex flex-wrap gap-3">
                  <div className="flex items-center gap-2 bg-white/10 px-3.5 py-2 rounded-xl backdrop-blur-sm">
                    <TrendingUp size={16} className="text-emerald-300 shrink-0" />
                    <span className="text-xs font-bold"><span className="bidi-ltr">{positiveBalances}</span> عهد إيجابية</span>
                  </div>
                  <div className="flex items-center gap-2 bg-white/10 px-3.5 py-2 rounded-xl backdrop-blur-sm">
                    <TrendingDown size={16} className="text-red-300 shrink-0" />
                    <span className="text-xs font-bold"><span className="bidi-ltr">{negativeBalances}</span> عهد مدينة (<span className="bidi-ltr">{formatKWD(totalNegativeCustodyKWD)}</span> د.ك)</span>
                  </div>
                </div>
              </>
            )}
          </div>
        </motion.div>

        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 }}
          className="bg-white p-5 sm:p-7 rounded-3xl sm:rounded-[2rem] border border-gray-100 shadow-xl shadow-gray-200/50 flex flex-col justify-between group hover:border-emerald-200 transition-all min-w-0"
        >
          <div className="flex justify-between items-start gap-2">
            <div className="p-3.5 bg-blue-50 text-blue-600 rounded-2xl group-hover:bg-blue-600 group-hover:text-white transition-all shrink-0">
              <Users size={22} />
            </div>
            <div className={`flex items-center gap-1 font-bold text-xs px-2.5 py-1 rounded-lg whitespace-nowrap shrink-0 ${
              balances.length === 0 && !loading ? 'text-rose-600 bg-rose-50' : 'text-emerald-500 bg-emerald-50'
            }`}>
              <ArrowUpRight size={12} />
              <span>{loading ? '...' : balances.length === 0 ? 'غير متصل' : 'نشط'}</span>
            </div>
          </div>
          <div className="mt-4">
            <p className="text-xs sm:text-sm font-bold text-gray-400 uppercase mb-1">إجمالي أمناء العهد</p>
            {loading ? (
              <div className="h-9 bg-gray-100 rounded-xl w-20 animate-pulse mt-1"></div>
            ) : balances.length === 0 ? (
              <h4 className="fluid-kpi font-black text-gray-400 bidi-ltr">—</h4>
            ) : (
              <>
                <h4 className="fluid-kpi font-black text-gray-900 bidi-ltr">{employeeCustodies.length}</h4>
                {suspenseFunds.length > 0 && (
                  <p className="text-[11px] font-bold text-amber-700 mt-1">+ <span className="bidi-ltr">{suspenseFunds.length}</span> حساب تسوية/وسيط</p>
                )}
              </>
            )}
          </div>
        </motion.div>

        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.2 }}
          className="bg-white p-5 sm:p-7 rounded-3xl sm:rounded-[2rem] border border-gray-100 shadow-xl shadow-gray-200/50 flex flex-col justify-between group hover:border-amber-200 transition-all min-w-0"
        >
          <div className="flex justify-between items-start gap-2">
            <div className="p-3.5 bg-amber-50 text-amber-600 rounded-2xl group-hover:bg-amber-600 group-hover:text-white transition-all shrink-0">
              <Activity size={22} />
            </div>
            <p className="text-[10px] font-black text-gray-400 uppercase bidi-ltr">Asia/Kuwait</p>
          </div>
          <div className="mt-4">
            <p className="text-xs sm:text-sm font-bold text-gray-400 uppercase mb-1">آخر تحديث للبيانات</p>
            {loading ? (
              <div className="h-7 bg-gray-100 rounded-xl w-32 animate-pulse mt-1"></div>
            ) : (
              <h4 className="text-base sm:text-lg font-black text-gray-900 bidi-ltr">{lastUpdatedLabel}</h4>
            )}
          </div>
        </motion.div>
      </div>

      {/* Suspense & Clearing Funds Separation Banner (Only when clearing/suspense accounts exist) */}
      {!loading && suspenseFunds.length > 0 && (
        <div className="bg-amber-50/70 border border-amber-200 rounded-3xl p-4 sm:p-6 min-w-0 max-w-full">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <Landmark size={18} className="text-amber-700 shrink-0" />
              <h3 className="text-sm font-black text-amber-950">حسابات التسوية والمقبوضات الوسيطة (مفصولة عن عهد الموظفين)</h3>
            </div>
            <span className="text-[11px] font-bold text-amber-800 bg-white px-2.5 py-1 rounded-xl border border-amber-200">
              <span className="bidi-ltr">{suspenseFunds.length}</span> حساب وسيط
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {suspenseFunds.map((sf, idx) => (
              <div key={idx} className="bg-white rounded-2xl p-3.5 border border-amber-200/80 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-black text-slate-900 text-xs sm:text-sm whitespace-normal break-words">{sf.name}</p>
                  <p className="text-[10px] font-bold text-amber-700">حساب وسيط / تحصيل (لا يدخل في نسب سيولة الموظفين)</p>
                </div>
                <div className="text-left shrink-0">
                  <span className={`font-mono font-black text-sm bidi-ltr ${toFils(sf.balance) < 0 ? 'text-rose-600' : 'text-slate-900'}`}>
                    {formatKWD(sf.balance)} د.ك
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Balances Grid - Bento Style */}
      <div className="bg-white rounded-3xl sm:rounded-[2.5rem] border border-gray-100 shadow-2xl shadow-gray-200/40 overflow-hidden min-w-0 max-w-full">
        <div className="p-4 sm:p-6 lg:p-8 border-b border-gray-50 flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-gray-50/30">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-2 h-8 bg-emerald-500 rounded-full shrink-0"></div>
            <div className="min-w-0">
              <h3 className="fluid-section-title font-black text-gray-900">تفاصيل أرصدة العهد والمسؤولين</h3>
              <p className="text-xs text-gray-400 font-bold">تتبع فوري ومباشر لأرصدة الصناديق الفردية</p>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2.5 sm:gap-3">
            {/* Quick Search */}
            <div className="relative w-full sm:w-52">
              <Search className="absolute right-3.5 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
              <input
                type="text"
                placeholder="بحث باسم الموظف..."
                aria-label="بحث باسم الموظف أو العهدة"
                value={searchFilter}
                onChange={e => setSearchFilter(e.target.value)}
                className="w-full min-h-[40px] pr-10 pl-4 py-2 bg-white border border-gray-200 rounded-xl text-xs font-bold text-gray-800 outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all"
              />
            </div>

            {/* Filter Tabs */}
            <div className="flex flex-wrap items-center bg-gray-100 p-1 rounded-xl text-xs font-bold gap-1">
              <button
                onClick={() => setStatusFilter('all')}
                aria-label="عرض كافة عهد الموظفين"
                className={`min-h-[38px] px-3 py-1.5 rounded-lg transition-all cursor-pointer whitespace-nowrap ${statusFilter === 'all' ? 'bg-white text-gray-900 shadow-sm font-black' : 'text-gray-500 hover:text-gray-900'}`}
              >
                الكل (<span className="bidi-ltr">{employeeCustodies.length}</span>)
              </button>
              <button
                onClick={() => setStatusFilter('positive')}
                aria-label="عرض العهد ذات الرصيد الموجب فقط"
                className={`min-h-[38px] px-3 py-1.5 rounded-lg transition-all cursor-pointer whitespace-nowrap ${statusFilter === 'positive' ? 'bg-emerald-600 text-white shadow-sm font-black' : 'text-gray-500 hover:text-emerald-700'}`}
              >
                موجب (<span className="bidi-ltr">{positiveBalances}</span>)
              </button>
              <button
                onClick={() => setStatusFilter('negative')}
                aria-label="عرض العهد المدينة فقط"
                className={`min-h-[38px] px-3 py-1.5 rounded-lg transition-all cursor-pointer whitespace-nowrap ${statusFilter === 'negative' ? 'bg-rose-600 text-white shadow-sm font-black' : 'text-gray-500 hover:text-rose-700'}`}
              >
                مدين (<span className="bidi-ltr">{negativeBalances}</span>)
              </button>
            </div>
          </div>
        </div>

        <div className="overflow-x-auto max-w-full sticky-table">
          <table className="w-full text-right">
            <thead>
              <tr className="text-gray-500 text-xs font-black uppercase tracking-wider border-b border-gray-100 bg-slate-50">
                <th className="sticky top-0 right-0 z-20 bg-slate-50 px-4 sm:px-6 py-4 whitespace-nowrap border-l border-gray-100">الموظف / العهدة</th>
                <th className="sticky top-0 z-10 bg-slate-50 px-4 sm:px-6 py-4 text-center whitespace-nowrap">الحالة المالية</th>
                <th className="sticky top-0 z-10 bg-slate-50 px-4 sm:px-6 py-4 text-center whitespace-nowrap">نسبة الحصة من السيولة</th>
                <th className="sticky top-0 z-10 bg-slate-50 px-4 sm:px-6 py-4 whitespace-nowrap">الرصيد الحالي</th>
                <th className="sticky top-0 z-10 bg-slate-50 px-4 sm:px-6 py-4 text-center no-print whitespace-nowrap">الإجراءات والعمليات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {loading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i} className="animate-pulse">
                    <td className="px-8 py-6"><div className="h-6 bg-gray-100 rounded-xl w-48"></div></td>
                    <td className="px-8 py-6"><div className="h-6 bg-gray-100 rounded-xl w-24"></div></td>
                    <td className="px-8 py-6"><div className="h-6 bg-gray-100 rounded-xl w-32"></div></td>
                    <td className="px-8 py-6"><div className="h-6 bg-gray-100 rounded-xl w-32"></div></td>
                    <td className="px-8 py-6"><div className="h-6 bg-gray-100 rounded-xl w-16"></div></td>
                  </tr>
                ))
              ) : filteredBalances.length > 0 ? (
                filteredBalances.map((item, index) => {
                  const sharePct = item.balance > 0 ? formatSafePercentage(item.balance, totalPositiveLiquidityKWD, 1) : '0.0%';
                  const shareWidth = sharePct === '—' ? 0 : Math.min(100, Math.max(0, parseFloat(sharePct) || 0));

                  return (
                    <tr key={index} className="hover:bg-gray-50/70 transition-all group">
                      <td className="sticky right-0 z-10 bg-white group-hover:bg-gray-50 px-4 sm:px-6 py-4 border-l border-gray-50">
                        <div className="flex items-center gap-3 sm:gap-4">
                          <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-2xl bg-emerald-50 text-emerald-800 border border-emerald-100 flex items-center justify-center font-black text-base group-hover:bg-emerald-600 group-hover:text-white transition-all shadow-sm shrink-0">
                            {item.name.charAt(0)}
                          </div>
                          <div className="flex flex-col min-w-0">
                            <span className="font-black text-gray-900 text-sm sm:text-base whitespace-normal break-words">{item.name}</span>
                            <span className="text-[11px] text-gray-400 font-bold">مسؤول عهدة معتمد</span>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 sm:px-6 py-4 text-center">
                        <div className="inline-flex flex-col items-center gap-1">
                          <div className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-black tracking-wide whitespace-nowrap ${
                            item.balance > 0 
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' 
                              : item.balance < 0 
                              ? 'bg-rose-50 text-rose-700 border border-rose-200'
                              : 'bg-slate-100 text-slate-700 border border-slate-200'
                          }`}>
                            {item.balance > 0 ? <ArrowUpRight size={14} /> : item.balance < 0 ? <ArrowDownRight size={14} /> : <Scale size={14} />}
                            <span>{item.balance > 0 ? 'رصيد متوفر بالصندوق' : item.balance < 0 ? 'مستحق للموظف (عجز تغذية)' : 'عهدة متوازنة (صفر)'}</span>
                          </div>
                          {item.balance < 0 && (
                            <span className="text-[10px] font-bold text-rose-600">
                              صرف يتجاوز العهدة المستلمة (لا يدخل في سيولة الصناديق الموجبة)
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 sm:px-6 py-4 text-center">
                        <div className="w-32 mx-auto space-y-1">
                          <div className="flex justify-between text-[10px] font-bold text-gray-500">
                            <span>حصة السيولة:</span>
                            <span className="font-mono font-black bidi-ltr">{sharePct === '—' ? '0.0%' : sharePct}</span>
                          </div>
                          <div className="w-full bg-gray-100 h-2 rounded-full overflow-hidden">
                            <div 
                              className="bg-emerald-500 h-full rounded-full transition-all duration-500" 
                              style={{ width: `${shareWidth}%` }}
                            ></div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 sm:px-6 py-4 whitespace-nowrap">
                        <div className="flex flex-col">
                          <span className={`text-lg sm:text-xl font-black font-mono bidi-ltr w-fit ${item.balance < 0 ? 'text-rose-600' : 'text-gray-900'}`}>
                            {formatKWD(item.balance)}
                          </span>
                          <span className="text-[10px] text-gray-400 font-bold uppercase">دينار كويتي</span>
                        </div>
                      </td>
                      <td className="px-4 sm:px-6 py-4 text-center no-print whitespace-nowrap">
                        <div className="flex items-center justify-center gap-2">
                          {onFeedCustody && (
                            <button
                              onClick={() => onFeedCustody(item.name)}
                              aria-label={`تغذية عهدة ${item.name}`}
                              className="min-h-[40px] px-3.5 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 rounded-xl text-xs font-black transition-all flex items-center gap-1 border border-emerald-200 cursor-pointer shadow-2xs hover:scale-105 active:scale-95 whitespace-nowrap shrink-0"
                              title={`تغذية عهدة ${item.name}`}
                            >
                              <Plus size={13} className="stroke-[2.5]" />
                              <span>تغذية</span>
                            </button>
                          )}
                          {onViewReport && (
                            <button
                              onClick={() => onViewReport(item.name)}
                              aria-label={`عرض كشف حساب ${item.name}`}
                              className="min-h-[40px] px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-xs font-black transition-all flex items-center gap-1 border border-slate-200 cursor-pointer shadow-2xs hover:scale-105 active:scale-95 whitespace-nowrap shrink-0"
                              title={`كشف حساب ${item.name}`}
                            >
                              <FileText size={13} />
                              <span>كشف الحساب</span>
                            </button>
                          )}
                          <div className="hidden lg:inline-flex items-center gap-1 px-2 py-1 bg-slate-50 text-slate-500 rounded-lg text-[10px] font-bold border border-slate-200" title="عهدة موثقة ومطابقة">
                            <ShieldCheck size={12} className="text-emerald-600" />
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={5} className="px-8 py-16 text-center text-gray-400">
                    <div className="flex flex-col items-center gap-3">
                      <div className="w-16 h-16 bg-gray-50 rounded-full flex items-center justify-center">
                        <Users size={32} className="opacity-30" />
                      </div>
                      <p className="font-bold text-base text-gray-700">
                        {employeeCustodies.length === 0
                          ? 'لا توجد عهد موظفين محملة للعرض حالياً'
                          : 'لا توجد نتائج مطابقة للبحث أو التصفية المختارة'}
                      </p>
                      <p className="text-xs text-gray-400">
                        {employeeCustodies.length === 0
                          ? 'يرجى تحديث البيانات أو التحقق من اتصال Google Sheets'
                          : 'جرب البحث باسم آخر أو إعادة تعيين فلتر التصفية'}
                      </p>
                      {employeeCustodies.length > 0 && (searchFilter || statusFilter !== 'all') && (
                        <button
                          onClick={() => { setSearchFilter(''); setStatusFilter('all'); }}
                          aria-label="إعادة تعيين فلاتر جدول العهد"
                          className="min-h-[40px] px-4 py-2 bg-slate-900 hover:bg-black text-white rounded-xl text-xs font-black cursor-pointer flex items-center gap-1.5"
                        >
                          <RotateCcw size={14} />
                          <span>إعادة التعيين وعرض الكل</span>
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>

          {/* Official Executive Print Signatures Block */}
          <div className="print-signatures-block p-6 mt-4 border-t-2 border-dashed border-gray-300">
            <div className="print-signature-box">
              <span className="block font-black text-xs text-gray-900">إعداد / محاسب الخزينة والعهد</span>
              <p className="text-[10px] text-gray-500 mt-0.5">التوقيع والتاريخ</p>
              <div className="print-signature-line">التوقيع: ....................</div>
            </div>
            <div className="print-signature-box">
              <span className="block font-black text-xs text-gray-900">مراجعة وتدقيق رئيس الحسابات</span>
              <p className="text-[10px] text-gray-500 mt-0.5">التوقيع والتاريخ</p>
              <div className="print-signature-line">المراجع المالي: ....................</div>
            </div>
            <div className="print-signature-box">
              <span className="block font-black text-xs text-gray-900">اعتماد الإدارة العليا والمفوض</span>
              <p className="text-[10px] text-gray-500 mt-0.5">المدير العام / المفوض بالتوقيع</p>
              <div className="print-signature-line">الختم والاعتماد: ....................</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
