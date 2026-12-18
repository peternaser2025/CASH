import React, { useMemo } from 'react';
import { 
  Building2, 
  User, 
  Filter, 
  ArrowRightLeft, 
  Calendar, 
  Search, 
  Loader2, 
  CheckCircle2, 
  Layers,
  CalendarClock,
  X,
  RotateCcw
} from 'lucide-react';
import { CITY_DEPARTMENTS } from '../../constants';
import { ReportFilter } from '../../types';
import { formatMonthLabelAr } from '../../utils/format';
import {
  getKuwaitTodayISO,
  getKuwaitMonthStartISO,
  getKuwaitYearStartISO,
  getKuwaitYear,
  getKuwaitMonth,
  dedupeStringList
} from '../../utils/kuwaitTime';

interface ReportFilterSectionProps {
  filters: ReportFilter;
  onChangeFilters: (filters: ReportFilter) => void;
  employees: string[];
  branches: string[];
  availableTargetMonths?: string[];
  accrualFilter: 'All' | 'Due' | 'Paid';
  onChangeAccrualFilter: (status: 'All' | 'Due' | 'Paid') => void;
  onGenerate: () => void;
  loading: boolean;
  totalRecordsCount?: number;
}

export default function ReportFilterSection({
  filters,
  onChangeFilters,
  employees,
  branches,
  availableTargetMonths = [],
  accrualFilter,
  onChangeAccrualFilter,
  onGenerate,
  loading,
  totalRecordsCount
}: ReportFilterSectionProps) {
  const isCitySelected = filters.branch && (filters.branch.includes('سيتي') || filters.branch === 'سيتي');
  const uniqueEmployees = useMemo(() => dedupeStringList(employees), [employees]);
  const uniqueBranches = useMemo(() => dedupeStringList(branches), [branches]);

  const kuwaitToday = getKuwaitTodayISO();
  const kuwaitMonthStart = getKuwaitMonthStartISO();
  const kuwaitYearStart = getKuwaitYearStartISO();
  const kuwaitYear = getKuwaitYear();
  const kuwaitMonth = getKuwaitMonth();

  const prevMonthRange = useMemo(() => {
    const prevYear = kuwaitMonth === 1 ? kuwaitYear - 1 : kuwaitYear;
    const prevMonth = kuwaitMonth === 1 ? 12 : kuwaitMonth - 1;
    const mm = String(prevMonth).padStart(2, '0');
    const lastDay = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
    return {
      start: `${prevYear}-${mm}-01`,
      end: `${prevYear}-${mm}-${String(lastDay).padStart(2, '0')}`
    };
  }, [kuwaitYear, kuwaitMonth]);

  const hasFiltersActive = Boolean(
    filters.branch ||
    filters.department ||
    (filters.type && filters.type !== 'All') ||
    filters.startDate ||
    filters.endDate ||
    filters.searchKeyword ||
    filters.targetMonth ||
    accrualFilter !== 'All'
  );

  const handleResetFilters = () => {
    onChangeFilters({
      ...filters,
      branch: '',
      department: '',
      type: 'All',
      startDate: '',
      endDate: '',
      searchKeyword: '',
      targetMonth: ''
    });
    onChangeAccrualFilter('All');
  };

  return (
    <div className="relative no-print">
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
        <div className="p-4 sm:p-5 border-b border-slate-100 bg-slate-50/50 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 bg-slate-900 text-white rounded-xl flex items-center justify-center font-bold shrink-0">
              <Filter size={18} />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-extrabold text-slate-900">تصفية واستخراج كشف الحساب</h3>
              <p className="text-xs font-medium text-slate-500">حدد الموظف أو الفرع والفترة الزمنية لعرض كشف الحساب المالي التدقيقي</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {hasFiltersActive && (
              <button
                type="button"
                onClick={handleResetFilters}
                aria-label="إعادة ضبط فلاتر كشف الحساب"
                className="min-h-[40px] px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 text-xs font-black rounded-xl flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw size={13} />
                <span>مسح الفلاتر</span>
              </button>
            )}
            {typeof totalRecordsCount === 'number' && (
              <span className="px-3 py-1.5 bg-emerald-50 text-emerald-700 text-xs font-bold rounded-lg border border-emerald-200/60 flex items-center gap-1.5">
                <CheckCircle2 size={14} />
                <span>تم استخراج <span className="bidi-ltr font-mono">{totalRecordsCount}</span> حركة مالية</span>
              </span>
            )}
          </div>
        </div>

        {/* Real-time Search Any Word in Recorded Transactions */}
        <div className="p-3.5 bg-slate-50 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-0">
            <Search size={15} className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              aria-label="البحث الفوري في الحركات المسجلة"
              value={filters.searchKeyword || ''}
              onChange={(e) => onChangeFilters({ ...filters, searchKeyword: e.target.value })}
              placeholder="البحث الفوري عن أي كلمة في الحركات المسجلة (البيان، التصنيف، الموظف، الفرع، رقم الحركة، أو المبلغ)..."
              className="w-full min-h-[40px] pl-10 pr-10 py-2.5 bg-white border border-slate-300 hover:border-slate-400 focus:border-slate-900 rounded-xl font-bold text-xs text-slate-900 placeholder:text-slate-400 outline-none shadow-2xs transition-colors"
            />
            {filters.searchKeyword && (
              <button
                type="button"
                aria-label="مسح كلمة البحث"
                onClick={() => onChangeFilters({ ...filters, searchKeyword: '' })}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 rounded-md transition-colors cursor-pointer"
                title="مسح البحث"
              >
                <X size={14} />
              </button>
            )}
          </div>
          {filters.searchKeyword && (
            <span className="px-3 py-1.5 bg-amber-50 text-amber-900 border border-amber-300 rounded-xl text-xs font-black flex items-center gap-2 shrink-0 shadow-2xs">
              <span>تصفية بالكلمة: "{filters.searchKeyword}"</span>
              <button
                type="button"
                aria-label="إلغاء التصفية بالكلمة"
                onClick={() => onChangeFilters({ ...filters, searchKeyword: '' })}
                className="text-amber-700 hover:text-amber-950 font-black cursor-pointer px-1"
              >
                ×
              </button>
            </span>
          )}
        </div>

        {/* Quick Period Presets for Exact Account Statements (Asia/Kuwait) */}
        <div className="px-4 py-2.5 bg-slate-100/70 border-b border-slate-200/90 flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-slate-500 font-bold ml-1">فترة كشف الحساب:</span>
            <button
              type="button"
              onClick={() => onChangeFilters({ ...filters, startDate: '', endDate: '' })}
              className={`min-h-[40px] px-3 py-1.5 rounded-xl transition-all cursor-pointer font-extrabold whitespace-nowrap ${
                !filters.startDate && !filters.endDate 
                  ? 'bg-slate-900 text-white shadow-xs' 
                  : 'bg-white text-slate-700 hover:bg-slate-200 border border-slate-200'
              }`}
            >
              شامل كافة الحركات (السجل الكامل)
            </button>
            <button
              type="button"
              onClick={() => onChangeFilters({ ...filters, startDate: kuwaitMonthStart, endDate: kuwaitToday })}
              className={`min-h-[40px] px-3 py-1.5 rounded-xl transition-all cursor-pointer font-extrabold whitespace-nowrap ${
                filters.startDate === kuwaitMonthStart && filters.endDate === kuwaitToday
                  ? 'bg-slate-900 text-white shadow-xs' 
                  : 'bg-white text-slate-700 hover:bg-slate-200 border border-slate-200'
              }`}
            >
              الشهر الحالي
            </button>
            <button
              type="button"
              onClick={() => onChangeFilters({ ...filters, startDate: prevMonthRange.start, endDate: prevMonthRange.end })}
              className={`min-h-[40px] px-3 py-1.5 rounded-xl transition-all cursor-pointer font-extrabold whitespace-nowrap ${
                filters.startDate === prevMonthRange.start && filters.endDate === prevMonthRange.end
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'bg-white hover:bg-slate-200 text-slate-700 border border-slate-200'
              }`}
            >
              الشهر السابق
            </button>
            <button
              type="button"
              onClick={() => onChangeFilters({ ...filters, startDate: kuwaitYearStart, endDate: kuwaitToday })}
              className={`min-h-[40px] px-3 py-1.5 rounded-xl transition-all cursor-pointer font-extrabold whitespace-nowrap ${
                filters.startDate === kuwaitYearStart && filters.endDate === kuwaitToday
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'bg-white hover:bg-slate-200 text-slate-700 border border-slate-200'
              }`}
            >
              السنة الحالية (<span className="bidi-ltr">{kuwaitYear}</span>)
            </button>
          </div>
          {(!filters.startDate && !filters.endDate) && (
            <span className="text-[11px] font-black text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-lg border border-emerald-200/60">
              مطابقة شاملة ومباشرة مع الرصيد الحي
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-7 divide-y md:divide-y-0 md:divide-x md:divide-x-reverse divide-slate-200/70 p-2">
          {/* Employee */}
          <div className="p-3.5 space-y-2 min-w-0">
            <label htmlFor="report-filter-employee" className="flex items-center gap-1.5 text-xs font-bold text-slate-600">
              <User size={14} className="text-emerald-600" />
              الموظف المسؤول
            </label>
            <select
              id="report-filter-employee"
              aria-label="اختيار الموظف المسؤول"
              value={filters.employee}
              onChange={(e) => onChangeFilters({ ...filters, employee: e.target.value })}
              className="w-full min-h-[40px] bg-slate-50 hover:bg-slate-100 font-bold text-xs text-slate-900 p-2.5 rounded-xl border border-slate-200 outline-none transition-colors cursor-pointer"
            >
              <option value="">كافة الموظفين</option>
              {uniqueEmployees.map(emp => (
                <option key={emp} value={emp}>{emp}</option>
              ))}
            </select>
          </div>

          {/* Branch */}
          <div className="p-3.5 space-y-2 min-w-0">
            <label htmlFor="report-filter-branch" className="flex items-center gap-1.5 text-xs font-bold text-slate-600">
              <Building2 size={14} className="text-emerald-600" />
              الفرع / الموقع
            </label>
            <select
              id="report-filter-branch"
              aria-label="اختيار الفرع أو الموقع"
              value={filters.branch}
              onChange={(e) => {
                const newBranch = e.target.value;
                onChangeFilters({ 
                  ...filters, 
                  branch: newBranch,
                  department: (newBranch.includes('سيتي') || newBranch === 'سيتي') ? filters.department : ''
                });
              }}
              className="w-full min-h-[40px] bg-slate-50 hover:bg-slate-100 font-bold text-xs text-slate-900 p-2.5 rounded-xl border border-slate-200 outline-none transition-colors cursor-pointer"
            >
              <option value="">كافة الفروع</option>
              {uniqueBranches.map(br => (
                <option key={br} value={br}>{br}</option>
              ))}
            </select>
          </div>

          {/* City Department */}
          {isCitySelected && (
            <div className="p-3.5 space-y-2 bg-amber-50/30 rounded-xl border border-amber-200/50 min-w-0">
              <label htmlFor="report-filter-department" className="flex items-center gap-1.5 text-xs font-bold text-amber-900">
                <Layers size={14} className="text-amber-600" />
                تصفية حسب القسم (فرع سيتي)
              </label>
              <select
                id="report-filter-department"
                aria-label="تصفية حسب القسم لفرع سيتي"
                value={filters.department || ''}
                onChange={(e) => onChangeFilters({ ...filters, department: e.target.value })}
                className="w-full min-h-[40px] bg-white hover:bg-amber-50/50 font-bold text-xs text-amber-950 p-2.5 rounded-xl border border-amber-300 outline-none transition-colors cursor-pointer"
              >
                <option value="">كافة الأقسام</option>
                {CITY_DEPARTMENTS.map(dept => (
                  <option key={dept} value={dept}>قسم {dept}</option>
                ))}
                <option value="unassigned">غير محدد / بيانات سابقة</option>
              </select>
            </div>
          )}

          {/* Operation Type */}
          <div className="p-3.5 space-y-2 min-w-0">
            <label htmlFor="report-filter-type" className="flex items-center gap-1.5 text-xs font-bold text-slate-600">
              <ArrowRightLeft size={14} className="text-emerald-600" />
              نوع العملية
            </label>
            <select
              id="report-filter-type"
              aria-label="اختيار نوع العملية"
              value={filters.type}
              onChange={(e) => onChangeFilters({ ...filters, type: e.target.value })}
              className="w-full min-h-[40px] bg-slate-50 hover:bg-slate-100 font-bold text-xs text-slate-900 p-2.5 rounded-xl border border-slate-200 outline-none transition-colors cursor-pointer"
            >
              <option value="All">كافة العمليات</option>
              <option value="Expense">مصروفات</option>
              <option value="Income">توريدات</option>
              <option value="Transfer">تحويلات</option>
            </select>
          </div>

          {/* Accrual status */}
          <div className="p-3.5 space-y-2 min-w-0">
            <label htmlFor="report-filter-accrual" className="flex items-center gap-1.5 text-xs font-bold text-slate-600">
              <Filter size={14} className="text-emerald-600" />
              حالة الاستحقاق
            </label>
            <select
              id="report-filter-accrual"
              aria-label="تصفية حسب حالة الاستحقاق"
              value={accrualFilter}
              onChange={(e) => onChangeAccrualFilter(e.target.value as any)}
              className="w-full min-h-[40px] bg-slate-50 hover:bg-slate-100 font-bold text-xs text-slate-900 p-2.5 rounded-xl border border-slate-200 outline-none transition-colors cursor-pointer"
            >
              <option value="All">الكل (نقدي ومستحق)</option>
              <option value="Due">آجل / مستحق فقط</option>
              <option value="Paid">نقدي / مسدد فقط</option>
            </select>
          </div>

          {/* Target Due Month Filter */}
          <div className="p-3.5 space-y-2 min-w-0">
            <label htmlFor="report-filter-target-month" className="flex items-center gap-1.5 text-xs font-bold text-slate-600">
              <CalendarClock size={14} className="text-emerald-600" />
              شهر الاستحقاق
            </label>
            <select
              id="report-filter-target-month"
              aria-label="تصفية حسب شهر الاستحقاق"
              value={filters.targetMonth || ''}
              onChange={(e) => onChangeFilters({ ...filters, targetMonth: e.target.value })}
              className="w-full min-h-[40px] bg-slate-50 hover:bg-slate-100 font-bold text-xs text-slate-900 p-2.5 rounded-xl border border-slate-200 outline-none transition-colors cursor-pointer"
            >
              <option value="">كافة شهور الاستحقاق</option>
              {availableTargetMonths.map(m => (
                <option key={m} value={m}>{formatMonthLabelAr(m)}</option>
              ))}
            </select>
          </div>

          {/* Start Date */}
          <div className="p-3.5 space-y-2 min-w-0">
            <label htmlFor="report-filter-start-date" className="flex items-center gap-1.5 text-xs font-bold text-slate-600">
              <Calendar size={14} className="text-emerald-600" />
              من تاريخ
            </label>
            <input
              id="report-filter-start-date"
              type="date"
              aria-label="تاريخ البداية"
              value={filters.startDate}
              onChange={(e) => onChangeFilters({ ...filters, startDate: e.target.value })}
              className="bidi-ltr w-full min-h-[40px] bg-slate-50 hover:bg-slate-100 font-bold text-xs text-slate-900 p-2 rounded-xl border border-slate-200 outline-none"
            />
          </div>

          {/* End Date */}
          <div className="p-3.5 space-y-2 min-w-0">
            <label htmlFor="report-filter-end-date" className="flex items-center gap-1.5 text-xs font-bold text-slate-600">
              <Calendar size={14} className="text-emerald-600" />
              إلى تاريخ
            </label>
            <input
              id="report-filter-end-date"
              type="date"
              aria-label="تاريخ النهاية"
              value={filters.endDate}
              onChange={(e) => onChangeFilters({ ...filters, endDate: e.target.value })}
              className="bidi-ltr w-full min-h-[40px] bg-slate-50 hover:bg-slate-100 font-bold text-xs text-slate-900 p-2 rounded-xl border border-slate-200 outline-none"
            />
          </div>
        </div>
        
        <div className="border-t border-slate-200 p-4 bg-slate-50/80 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs font-medium text-slate-500">اختر اسم الموظف أو الفرع لمعاينة حركة عهدته وحسابه المالي بالتفصيل</p>
          
          <button
            type="button"
            onClick={onGenerate}
            disabled={loading}
            aria-label="عرض وتوليد كشف الحساب المالي"
            className="min-h-[40px] flex items-center gap-2 px-8 py-2.5 bg-slate-900 hover:bg-emerald-600 text-white rounded-xl font-extrabold text-xs transition-all shadow-sm active:scale-95 disabled:bg-slate-300 cursor-pointer whitespace-nowrap"
          >
            {loading ? <Loader2 size={16} className="animate-spin" /> : <Search size={16} />}
            <span>عرض وتوليد التقرير</span>
          </button>
        </div>
      </div>
    </div>
  );
}
