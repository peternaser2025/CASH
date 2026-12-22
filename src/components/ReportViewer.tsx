import React, { useState, useEffect, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  FileText, 
  Printer, 
  FileSpreadsheet,
  Columns,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Info,
  Trash2,
  X
} from 'lucide-react';
import { exportReportToExcel } from '../utils/excelExport';
import { exportElementToPDF } from '../utils/pdfExport';
import { 
  getCompanyProfile, 
  getPrintDisplayOptions, 
  PrintDisplayOptions,
  CompanyPrintProfile
} from '../utils/printConfig';
import PrintHeader from './print/PrintHeader';
import PrintWatermark from './print/PrintWatermark';
import PrintToolbar from './print/PrintToolbar';
import PrintSettingsModal from './PrintSettingsModal';
import { gasService, isIgnoredSheetName, OpeningBalanceConfig } from '../services/gasService';
import {
  fetchCanonicalLedger,
  fetchCanonicalBalances,
  invalidateCanonicalData,
  subscribeDataVersion,
  CanonicalDataMeta
} from '../services/canonicalDataService';
import { ReportFilter, ReportData, EmployeeBalance } from '../types';
import VoucherModal, { VoucherData } from './VoucherModal';
import { 
  formatKWD, 
  isTransferType, 
  isAccrualType, 
  getAccountingOperationType,
  matchBranch,
  parseReportRow,
  NormalizedReportRow,
  normalizeExcelDate,
  isValidDateLike,
  getEffectiveDueMonth,
  formatMonthLabelAr,
  isArabicSearchMatch,
  calculateRowCashFlow
} from '../utils/format';
import { toFils, toKWD } from '../utils/money';
import {
  formatKuwaitDateLabel,
  formatSafePercentage,
  dedupeStringList
} from '../utils/kuwaitTime';
import {
  computeStatementMetrics,
  normalizeEntityName
} from '../utils/statementMath';

import ReportTable, { ComputedReportRow } from './report/ReportTable';
import ReportAnalytics from './report/ReportAnalytics';
import ReportFilterSection from './report/ReportFilterSection';
import ReportMetricCards from './report/ReportMetricCards';
import ColumnCustomizationModal from './report/ColumnCustomizationModal';
import EditTransactionModal from './report/EditTransactionModal';
import ReportPrintFooter from './report/ReportPrintFooter';

export type ReportColumnId = 'date' | 'branch' | 'opType' | 'category' | 'description' | 'income' | 'expense' | 'balance';

export const ALL_COLUMNS: { id: ReportColumnId; label: string; desc: string }[] = [
  { id: 'date', label: 'التاريخ', desc: 'تاريخ تنفيذ الحركة المالية' },
  { id: 'branch', label: 'الفرع', desc: 'الفرع التابع للعملية' },
  { id: 'opType', label: 'نوع العملية', desc: 'مبيعات / مشتريات / مصاريف / تسوية' },
  { id: 'category', label: 'التصنيف / الموظف', desc: 'تصنيف البند والموظف المسؤول' },
  { id: 'description', label: 'البيان والتفاصيل (عريض وواضح)', desc: 'البيان والملاحظات المحاسبية بالكامل' },
  { id: 'income', label: 'وارد / مدين (+)', desc: 'المبالغ المقبوضة والتوريدات' },
  { id: 'expense', label: 'صادر / دائن (-)', desc: 'المصاريف والمشتريات المدفوعة' },
  { id: 'balance', label: 'الرصيد التراكمي', desc: 'رصيد العهدة/الصندوق بعد الحركة' },
];

interface ReportViewerProps {
  employees: string[];
  balances?: EmployeeBalance[];
  branches: string[];
  categories: string[];
  initialEmployee?: string;
  onRefreshBalances?: () => void;
}

export default function ReportViewer({ 
  employees, 
  balances = [], 
  branches, 
  categories, 
  initialEmployee,
  onRefreshBalances
}: ReportViewerProps) {
  const [filters, setFilters] = useState<ReportFilter>({
    employee: initialEmployee || '',
    branch: '',
    department: '',
    type: 'All',
    startDate: '',
    endDate: ''
  });

  const [currentBalances, setCurrentBalances] = useState<EmployeeBalance[]>(balances);
  useEffect(() => {
    setCurrentBalances(balances);
  }, [balances]);

  const uniqueBranches = useMemo(() => dedupeStringList(branches), [branches]);
  const uniqueCategories = useMemo(() => dedupeStringList(categories), [categories]);

  const refreshLiveBalances = async () => {
    try {
      const fresh = await fetchCanonicalBalances(true);
      if (Array.isArray(fresh.balances) && fresh.balances.length > 0) {
        setCurrentBalances(fresh.balances);
      }
      if (onRefreshBalances) {
        onRefreshBalances();
      }
    } catch (e) {
      console.warn('Error refreshing live balances:', e);
    }
  };

  const [report, setReport] = useState<ReportData | null>(null);
  const [openingBalances, setOpeningBalances] = useState<OpeningBalanceConfig[]>(() => gasService.getCachedOpeningBalances());
  const [dataMeta, setDataMeta] = useState<CanonicalDataMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingTransaction, setEditingTransaction] = useState<any | null>(null);
  const [editingRowIndex, setEditingRowIndex] = useState<number | null>(null);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'warning' | 'info' | 'error' } | null>(null);
  const [deletingItem, setDeletingItem] = useState<{ row: ComputedReportRow; rowIndex: number } | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [accrualFilter, setAccrualFilter] = useState<'All' | 'Due' | 'Paid'>('All');
  const [activeVoucher, setActiveVoucher] = useState<VoucherData | null>(null);
  const [isVoucherModalOpen, setIsVoucherModalOpen] = useState(false);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [activeReportSection, setActiveReportSection] = useState<'all' | 'table' | 'dueMonths' | 'charts'>('all');

  const showToast = (message: string, type: 'success' | 'warning' | 'info' | 'error' = 'success') => {
    setToast({ message, type });
    setTimeout(() => {
      setToast(prev => (prev?.message === message ? null : prev));
    }, 4500);
  };

  // Live Ledger Balance for selected employee (normalized Arabic/whitespace matching)
  const liveEmployeeBalance = React.useMemo(() => {
    if (!filters.employee || !currentBalances.length) return null;
    const cleanEmp = normalizeEntityName(filters.employee);
    if (!cleanEmp) return null;
    const found = currentBalances.find(b => normalizeEntityName(b.name) === cleanEmp);
    return found ? found.balance : null;
  }, [filters.employee, currentBalances]);

  // Column Customization State
  const [visibleColumns, setVisibleColumns] = useState<Record<ReportColumnId, boolean>>({
    date: true,
    branch: true,
    opType: true,
    category: true,
    description: true,
    income: true,
    expense: true,
    balance: true,
  });
  const [showColumnModal, setShowColumnModal] = useState(false);

  // Print Configuration State
  const [companyProfile, setCompanyProfile] = useState<CompanyPrintProfile>(getCompanyProfile());
  const [printOptions, setPrintOptions] = useState<PrintDisplayOptions>(() => ({
    ...getPrintDisplayOptions(),
    paperSize: 'A4-landscape'
  }));
  const [isPrintSettingsModalOpen, setIsPrintSettingsModalOpen] = useState(false);

  // Load FULL unfiltered ledger via canonical layer so opening balance,
  // running balances, subsequent movements, and live reconciliation are exact.
  const loadStatement = async (_targetFilters: ReportFilter, forceRefresh: boolean = false) => {
    setLoading(true);
    setError(null);
    try {
      const [result, freshOpenings] = await Promise.all([
        fetchCanonicalLedger({}, forceRefresh),
        gasService.getOpeningBalances(forceRefresh).catch(() => gasService.getCachedOpeningBalances())
      ]);
      if (Array.isArray(freshOpenings)) {
        setOpeningBalances(freshOpenings);
      }
      setDataMeta(result.meta);
      if (result.meta.source === 'unavailable' || result.meta.error) {
        setError(result.meta.error || 'تعذر جلب سجل الحركات الكامل من المصدر.');
        setReport(null);
        return;
      }
      setError(null);
      setReport({
        rows: result.rawRows || [],
        openingBalance: 0,
        finalBalance: 0,
        totalIncome: 0,
        totalExpense: 0
      });
    } catch (err: any) {
      console.error('Failed to load statement:', err);
      setError(err?.message ? `حدث خطأ أثناء جلب كشف الحساب: ${err.message}` : 'حدث خطأ غير متوقع أثناء جلب كشف الحساب. يرجى إعادة المحاولة.');
      setReport(null);
    } finally {
      setLoading(false);
    }
  };

  // Auto-generate report when initialEmployee is passed from parent
  useEffect(() => {
    if (initialEmployee) {
      const nextFilters: ReportFilter = {
        ...filters,
        employee: initialEmployee,
        startDate: '',
        endDate: ''
      };
      setFilters(nextFilters);
      loadStatement(nextFilters, false);
    }
  }, [initialEmployee]);

  useEffect(() => {
    const unsub = subscribeDataVersion(() => {
      if (filters.employee || filters.branch) {
        loadStatement(filters, false);
      }
    });
    return unsub;
  }, [filters.employee, filters.branch]);

  const toggleColumn = (colId: ReportColumnId) => {
    setVisibleColumns(prev => {
      const updated = { ...prev, [colId]: !prev[colId] };
      if (!Object.values(updated).some(Boolean)) return prev;
      return updated;
    });
  };

  const selectAllColumns = () => {
    setVisibleColumns({
      date: true,
      branch: true,
      opType: true,
      category: true,
      description: true,
      income: true,
      expense: true,
      balance: true,
    });
  };

  const applyPreset = (preset: 'all' | 'essential' | 'financial' | 'nodetails') => {
    if (preset === 'all') {
      selectAllColumns();
    } else if (preset === 'essential') {
      setVisibleColumns({
        date: true,
        branch: false,
        opType: true,
        category: true,
        description: true,
        income: true,
        expense: true,
        balance: true,
      });
    } else if (preset === 'financial') {
      setVisibleColumns({
        date: true,
        branch: false,
        opType: false,
        category: true,
        description: false,
        income: true,
        expense: true,
        balance: true,
      });
    } else if (preset === 'nodetails') {
      setVisibleColumns({
        date: true,
        branch: true,
        opType: true,
        category: true,
        description: false,
        income: true,
        expense: true,
        balance: true,
      });
    }
  };

  const handleGenerate = async (forceRefresh: boolean = false) => {
    if (!filters.employee && !filters.branch) {
      setError('يرجى اختيار موظف أو فرع على الأقل لتوليد كشف الحساب.');
      return;
    }
    await loadStatement(filters, forceRefresh);
  };

  const handlePrint = () => {
    if (printOptions.paperSize === 'thermal-80mm') {
      document.body.classList.add('thermal-mode');
    } else {
      document.body.classList.remove('thermal-mode');
    }
    setTimeout(() => {
      window.print();
      setTimeout(() => {
        document.body.classList.remove('thermal-mode');
      }, 1000);
    }, 150);
  };

  const handleExportPDF = async () => {
    const el = document.getElementById('printable-report');
    if (!el || !report) return;

    setPdfLoading(true);
    try {
      const entity = filters.employee || filters.branch || 'تقرير_كشف_حساب';
      const cleanEntity = entity.replace(/[/\\?%*:|"<>]/g, '_');
      const filename = `كشف_حساب_${cleanEntity}_${filters.startDate}_إلى_${filters.endDate}.pdf`;

      const orientation = printOptions.paperSize === 'A4-landscape' ? 'landscape' : 'portrait';
      await exportElementToPDF(el, {
        filename,
        orientation: orientation,
        margins: 'narrow',
        scale: 100
      });
    } catch (err) {
      console.error('Error generating PDF:', err);
      showToast('حدث خطأ أثناء إنشاء ملف PDF، يرجى المحاولة مرة أخرى.', 'error');
    } finally {
      setPdfLoading(false);
    }
  };

  const handleUpdate = async (e: React.FormEvent, customUpdatedData?: any) => {
    e.preventDefault();
    const sourceData = customUpdatedData || editingTransaction;
    if (!sourceData) {
      return { success: false, error: 'لا توجد بيانات حركة لتحديثها.' };
    }
    
    setIsUpdating(true);
    const amountVal = parseFloat(String(sourceData.amount).replace(/,/g, '').trim()) || 0;
    const isInc = sourceData.type === 'Income' || sourceData.type === 'إيراد';
    const isExp = sourceData.type === 'Expense' || sourceData.type === 'مصروف';
    const isTransferIn = sourceData.type === 'Transfer-In' || sourceData.type === 'تحويل وارد';
    const isTransferOut = sourceData.type === 'Transfer-Out' || sourceData.type === 'تحويل صادر';
    const isTransfer = sourceData.type === 'Transfer' || isTransferIn || isTransferOut;
    const incAmt = (isInc || isTransferIn) ? amountVal : 0;
    const expAmt = (isExp || isTransferOut || sourceData.type === 'Transfer') ? amountVal : 0;

    const canonicalType = isTransferIn
      ? 'Transfer-In'
      : isTransferOut || sourceData.type === 'Transfer'
      ? 'Transfer-Out'
      : isInc
      ? 'Income'
      : 'Expense';

    const updatedData = {
      ...sourceData,
      amount: amountVal,
      income: incAmt,
      expense: expAmt,
      type: canonicalType,
      related_id: String(sourceData.related_id ?? sourceData.relatedId ?? ''),
      targetMonth: sourceData.targetMonth || '',
      isAccrual: sourceData.isAccrual,
      vendorName: sourceData.vendorName,
      sender: sourceData.sender,
      receiver: sourceData.receiver
    };

    try {
      // STRICT: Wait for confirmed backend write BEFORE mutating local state, closing modal, or showing success
      const res = await gasService.updateTransaction(sourceData.id, updatedData);
      if (!res || res.success !== true || res.updated === false) {
        const errMsg = res?.error || 'تعذر تأكيد حفظ التعديل في Google Sheets — لم يتم تغيير السجل.';
        setIsUpdating(false);
        showToast(errMsg, 'error');
        return { success: false, error: errMsg };
      }

      // Apply confirmed update to local state, invalidate cache, close modal, and refresh from server
      if (report && Array.isArray(report.rows)) {
        const newRows = report.rows.map((r: any, idx: number) => {
          const p = parseReportRow(r);
          const isMatch =
            (editingRowIndex !== null && idx === editingRowIndex) ||
            (sourceData.hasExplicitId &&
              sourceData.id &&
              (String(p.id).trim() === String(sourceData.id).trim() ||
                (typeof r === 'object' && r && r.id && String(r.id).trim() === String(sourceData.id).trim()) ||
                (typeof r === 'object' && r && r.rowId && String(r.rowId).trim() === String(sourceData.id).trim())));

          if (isMatch) {
            if (typeof r === 'object' && !Array.isArray(r)) {
              return {
                ...r,
                id: r.id || sourceData.id,
                rowId: r.rowId || sourceData.id,
                date: updatedData.date,
                branch: updatedData.branch,
                category: updatedData.category,
                department: updatedData.department,
                description: updatedData.description,
                amount: amountVal,
                income: incAmt,
                expense: expAmt,
                type: updatedData.type,
                targetMonth: updatedData.targetMonth,
                employee: updatedData.employee,
                isAccrual: Boolean(updatedData.isAccrual),
                isAccrued: Boolean(updatedData.isAccrual),
                vendorName: updatedData.vendorName || '',
                sender: updatedData.sender || '',
                receiver: updatedData.receiver || ''
              };
            } else if (Array.isArray(r)) {
              const arr = [...r];
              if (isValidDateLike(arr[1])) {
                arr[1] = updatedData.date;
                arr[2] = updatedData.branch;
                arr[3] = updatedData.category;
                arr[4] = updatedData.description;
                arr[5] = incAmt;
                arr[6] = expAmt;
                if (arr.length > 8) arr[8] = updatedData.targetMonth || '';
                if (arr.length > 9) arr[9] = updatedData.employee || arr[9];
              } else if (isValidDateLike(arr[0])) {
                arr[0] = updatedData.date;
                arr[1] = updatedData.type;
                arr[2] = updatedData.category;
                arr[3] = updatedData.employee;
                arr[4] = amountVal;
                arr[5] = updatedData.description;
                arr[6] = updatedData.branch;
                if (arr.length > 7) arr[7] = updatedData.targetMonth || '';
              }
              return arr;
            }
          }
          return r;
        });
        setReport({ ...report, rows: newRows });
      }

      setIsUpdating(false);
      setIsEditModalOpen(false);
      invalidateCanonicalData();
      showToast('تم حفظ وتحديث الحركة المالية وتحديث الرصيد في المصدر بنجاح', 'success');
      await Promise.all([
        refreshLiveBalances(),
        loadStatement(filters, true)
      ]);
      return { success: true, data: res };
    } catch (err: any) {
      const errMsg = err?.message || 'تعذر إتمام التحديث في المصدر الرئيسي، يرجى التحقق من الاتصال.';
      setIsUpdating(false);
      showToast(errMsg, 'error');
      return { success: false, error: errMsg };
    }
  };

  // Parse raw rows preserving original indices, explicit ID flag, and 1-based sheet rowIndex
  const rawRows = useMemo(() => {
    if (!report || !Array.isArray(report.rows)) return [];
    return report.rows.map((row: any, originalIndex: number) => {
      const p = parseReportRow(row);
      const explicitRawId =
        typeof row === 'object' && row !== null && !Array.isArray(row)
          ? (row.id ?? row.rowId ?? null)
          : p.id;
      const hasExplicitId =
        explicitRawId !== null &&
        explicitRawId !== undefined &&
        String(explicitRawId).trim() !== '' &&
        !/^row_\d+$/i.test(String(explicitRawId).trim());
      const rawSheetRow =
        typeof row === 'object' && row !== null && !Array.isArray(row)
          ? parseInt(String(row.rowIndex ?? ''), 10)
          : NaN;
      const sheetRowIndex = !isNaN(rawSheetRow) && rawSheetRow >= 2 ? rawSheetRow : originalIndex + 2;
      const rowId = hasExplicitId ? explicitRawId : `row_${originalIndex}`;
      return {
        ...p,
        id: rowId,
        hasExplicitId,
        sheetRowIndex,
        originalRowIndex: originalIndex
      };
    });
  }, [report]);

  // Always derive the complete custodian dropdown list from props, live balances,
  // and the loaded transactions dataset so no custodian (e.g. بيتر) can ever be hidden.
  const uniqueEmployees = useMemo(() => {
    const byNorm = new Map<string, string>();
    const pushName = (raw: unknown) => {
      const cleaned = String(raw ?? '').trim();
      if (!cleaned || isIgnoredSheetName(cleaned)) return;
      const key = normalizeEntityName(cleaned);
      if (key && !byNorm.has(key)) {
        byNorm.set(key, cleaned);
      }
    };
    employees.forEach(pushName);
    currentBalances.forEach(b => pushName(b.name));
    rawRows.forEach(r => pushName(r.employee));
    return dedupeStringList(Array.from(byNorm.values()));
  }, [employees, currentBalances, rawRows]);

  // Available unique due months across all raw rows for filter selector
  const availableTargetMonths = useMemo(() => {
    const monthsSet = new Set<string>();
    rawRows.forEach(row => {
      const m = getEffectiveDueMonth(row);
      if (m && m !== 'غير محدد') monthsSet.add(m);
    });
    return Array.from(monthsSet).sort((a, b) => b.localeCompare(a));
  }, [rawRows]);

  // Single-source-of-truth statement metrics computed strictly from FULL history + optional Settings opening cutoff
  const statementMetrics = useMemo(() => {
    return computeStatementMetrics({
      rawRows,
      filters: {
        employee: filters.employee,
        branch: filters.branch,
        department: filters.department,
        startDate: filters.startDate,
        endDate: filters.endDate
      },
      liveEmployeeBalance,
      openingBalances
    });
  }, [rawRows, filters.employee, filters.branch, filters.department, filters.startDate, filters.endDate, liveEmployeeBalance, openingBalances]);

  const allPeriodComputedRows = statementMetrics.allPeriodComputedRows;

  // Apply display-only filters (type, targetMonth, searchKeyword, accrualFilter)
  // CRITICAL: Every displayed row preserves its TRUE historical computedBalance,
  // and period headline/footer/print totals remain anchored to the FULL period!
  const hasTypeFilter = !!(filters.type && filters.type !== 'All' && filters.type !== 'الكل');

  const computedRows: ComputedReportRow[] = useMemo(() => {
    return allPeriodComputedRows.filter(pRow => {
      if (hasTypeFilter) {
        const wanted = String(filters.type || '').toLowerCase();
        const isTr = pRow.isTransfer;
        const isInc = pRow.income > 0 && !isTr;
        const isExp = pRow.expense > 0 && !isTr;
        if (wanted === 'income' || wanted === 'إيراد') {
          if (!isInc) return false;
        } else if (wanted === 'expense' || wanted === 'مصروف') {
          if (!isExp) return false;
        } else if (wanted === 'transfer' || wanted === 'تحويل') {
          if (!isTr) return false;
        } else if (wanted === 'accrual' || wanted === 'آجل') {
          if (!pRow.isAccrued) return false;
        } else if (String(pRow.type || '').toLowerCase() !== wanted) {
          return false;
        }
      }

      if (filters.targetMonth && filters.targetMonth !== 'All' && filters.targetMonth !== 'الكل' && filters.targetMonth !== '') {
        const rowDueMonth = getEffectiveDueMonth(pRow);
        if (rowDueMonth !== filters.targetMonth) return false;
      }

      if (filters.searchKeyword && filters.searchKeyword.trim() !== '') {
        const matchesSearch = isArabicSearchMatch(
          filters.searchKeyword,
          pRow.description,
          pRow.category,
          pRow.employee,
          pRow.branch,
          pRow.department,
          pRow.id,
          pRow.type,
          pRow.targetMonth,
          pRow.income > 0 ? pRow.income : '',
          pRow.expense > 0 ? pRow.expense : '',
          pRow.amount
        );
        if (!matchesSearch) return false;
      }

      if (accrualFilter === 'Due') return pRow.isAccrued;
      if (accrualFilter === 'Paid') return !pRow.isAccrued;
      return true;
    });
  }, [allPeriodComputedRows, hasTypeFilter, filters.type, filters.targetMonth, filters.searchKeyword, accrualFilter]);

  // Display-filtered subtotals (shown separately only when a display filter is active)
  const displaySubtotals = useMemo(() => {
    let incFils = 0;
    let cashOutFils = 0;
    let accrualFils = 0;
    computedRows.forEach(r => {
      incFils += toFils(r.income);
      const expFils = toFils(r.expense);
      if (!r.isAccrued) cashOutFils += expFils;
      else accrualFils += expFils;
    });
    return {
      income: toKWD(incFils),
      cashOut: toKWD(cashOutFils),
      unpaidAccruals: toKWD(accrualFils)
    };
  }, [computedRows]);

  const isSearchActive =
    hasTypeFilter ||
    !!(filters.searchKeyword && filters.searchKeyword.trim() !== '') ||
    !!(filters.targetMonth && filters.targetMonth !== 'All' && filters.targetMonth !== 'الكل' && filters.targetMonth !== '') ||
    accrualFilter !== 'All';

  // Authoritative period cash-scope figures (always identical across cards, table tfoot, print, and Excel)
  const initialOpeningBalance = statementMetrics.openingBalance;
  const periodOperatingReceipts = statementMetrics.periodOperatingReceipts;
  const periodTransfersIn = statementMetrics.periodTransfersIn;
  const filteredIn = statementMetrics.periodTotalReceipts;
  const periodOperatingCashPayments = statementMetrics.periodOperatingCashPayments;
  const periodTransfersOut = statementMetrics.periodTransfersOut;
  const periodSettlements = statementMetrics.periodSettlements;
  const filteredCashOut = statementMetrics.periodTotalCashPayments;
  const filteredUnpaidAccruals = statementMetrics.periodUnpaidAccruals;
  const filteredTotalExpense = statementMetrics.periodTotalExpense;
  const cashEndingBalance = statementMetrics.periodClosingBalance;

  const handleExportExcel = () => {
    if (!report) return;
    const fileName = `كشف_حساب_${filters.employee || 'كل_الموظفين'}_${filters.startDate}_إلى_${filters.endDate}`;
    
    const headers: string[] = [];
    if (visibleColumns.date) headers.push('التاريخ');
    if (visibleColumns.branch) headers.push('الفرع');
    if (visibleColumns.category) headers.push('الموظف المسؤول');
    if (visibleColumns.opType) headers.push('نوع الحركة');
    if (visibleColumns.category) headers.push('التصنيف / البند');
    if (visibleColumns.description) headers.push('البيان والتفاصيل الشاملة');
    if (visibleColumns.income) headers.push('وارد (+)');
    if (visibleColumns.expense) headers.push('صادر (-)');
    if (visibleColumns.balance) headers.push('الرصيد التراكمي (د.ك)');

    const openingRow: (string | number)[] = [];
    if (visibleColumns.date) openingRow.push('---');
    if (visibleColumns.branch) openingRow.push(filters.branch || 'كافة الفروع');
    if (visibleColumns.category) openingRow.push(filters.employee || 'كافة الموظفين');
    if (visibleColumns.opType) openingRow.push('رصيد افتتاحي');
    if (visibleColumns.category) openingRow.push('رصيد سابق');
    if (visibleColumns.description) openingRow.push('الرصيد المرحل بداية الفترة المالية');
    if (visibleColumns.income) openingRow.push(0);
    if (visibleColumns.expense) openingRow.push(0);
    if (visibleColumns.balance) openingRow.push(initialOpeningBalance);

    const rows: (string | number)[][] = [openingRow];
    const categoryTotals: Record<string, { count: number; totalExpenseFils: number; totalIncomeFils: number }> = {};
    
    computedRows.forEach(row => {
      if (!categoryTotals[row.category]) {
        categoryTotals[row.category] = { count: 0, totalExpenseFils: 0, totalIncomeFils: 0 };
      }
      categoryTotals[row.category].count += 1;
      categoryTotals[row.category].totalExpenseFils += toFils(row.expense);
      categoryTotals[row.category].totalIncomeFils += toFils(row.income);

      const r: (string | number)[] = [];
      if (visibleColumns.date) r.push(row.date);
      if (visibleColumns.branch) r.push(row.branch);
      if (visibleColumns.category) r.push(row.employee);
      if (visibleColumns.opType) r.push(row.opType);
      if (visibleColumns.category) r.push(row.category);
      if (visibleColumns.description) r.push(row.description);
      if (visibleColumns.income) r.push(row.income > 0 ? row.income : 0);
      if (visibleColumns.expense) r.push(row.expense > 0 ? row.expense : 0);
      if (visibleColumns.balance) r.push(row.computedBalance);

      rows.push(r);
    });

    const totalsRow: (string | number)[] = [];
    if (visibleColumns.date) totalsRow.push('الإجمالي النهائي');
    if (visibleColumns.branch) totalsRow.push('-');
    if (visibleColumns.category) totalsRow.push('-');
    if (visibleColumns.opType) totalsRow.push('-');
    if (visibleColumns.category) totalsRow.push('-');
    if (visibleColumns.description) totalsRow.push('إجمالي الفترة الكاملة (نطاق السيولة النقدية بالصندوق)');
    if (visibleColumns.income) totalsRow.push(filteredIn);
    if (visibleColumns.expense) totalsRow.push(filteredCashOut);
    if (visibleColumns.balance) totalsRow.push(cashEndingBalance);

    const categoryBreakdownRows = Object.entries(categoryTotals).map(([catName, stat]) => {
      const sharePercentage = formatSafePercentage(toKWD(stat.totalExpenseFils), isSearchActive ? displaySubtotals.cashOut : filteredCashOut);
      return [
        catName,
        stat.count,
        toKWD(stat.totalIncomeFils),
        toKWD(stat.totalExpenseFils),
        sharePercentage
      ];
    });

    const bridgeRows: (string | number)[][] = [
      ['الرصيد الافتتاحي قبل الفترة', initialOpeningBalance, `${statementMetrics.priorRowCount} حركة سابقة`],
      ['(+) مقبوضات تشغيلية داخل الفترة', periodOperatingReceipts, 'نطاق السيولة النقدية'],
      ['(+) تحويلات عهد واردة داخل الفترة', periodTransfersIn, 'تحويل بين عهد'],
      ['(-) مدفوعات نقدية تشغيلية داخل الفترة', periodOperatingCashPayments, 'صرف نقدي'],
      ['(-) تحويلات عهد صادرة داخل الفترة', periodTransfersOut, 'تحويل بين عهد'],
      ['(-) تسويات وسداد مستحقات / إغلاق صندوق', periodSettlements, 'تخفيض نقدي غير تشغيلي'],
      ['(=) رصيد نهاية الفترة بالكشف', cashEndingBalance, 'مطابق لمعادلة الفترة'],
    ];
    if (statementMetrics.subsequentRowCount > 0) {
      bridgeRows.push(['(+) صافي حركات بعد نهاية الفترة', statementMetrics.subsequentNet, `${statementMetrics.subsequentRowCount} حركة لاحقة`]);
    }
    if (statementMetrics.otherBranchRowCount > 0) {
      bridgeRows.push(['(+) صافي حركات فروع/أقسام أخرى لنفس الموظف', statementMetrics.otherBranchScopeNet, `${statementMetrics.otherBranchRowCount} حركة خارج فلتر الفرع`]);
    }
    if (statementMetrics.liveBalance !== null) {
      bridgeRows.push(['(+) فرق الرصيد المسجل بجدول الموظفين عن مجموع السجل', statementMetrics.sheetVsHistoryDiff ?? 0, 'يحتاج مراجعة قيد افتتاحي/تعديل يدوي إن لم يكن صفراً']);
      bridgeRows.push(['(=) الرصيد الحي المعتمد بجدول الموظفين', statementMetrics.liveBalance, 'الرصيد الحي']);
    }

    exportReportToExcel({
      fileName,
      sheetName: 'كشف الحساب التفصيلي',
      reportTitle: 'كشف الحساب المالي والعهد التفصيلي للموظف',
      subtitle: `الموظف المسؤول: ${filters.employee || 'كافة الموظفين'} | الفرع: ${filters.branch || 'كافة الفروع'} | الفترة: من ${filters.startDate || 'البداية'} إلى ${filters.endDate || 'الآن'} | النطاق: السيولة النقدية بالصندوق`,
      summaryCards: [
        { label: 'الرصيد الافتتاحي (د.ك)', value: initialOpeningBalance },
        { label: 'إجمالي المقبوضات (+)', value: filteredIn },
        { label: 'إجمالي المدفوعات النقدية (-)', value: filteredCashOut },
        { label: 'مشتريات وآجل مستحق (غير مخصوم)', value: filteredUnpaidAccruals },
        { label: 'رصيد نهاية الفترة بالصندوق', value: cashEndingBalance },
      ],
      headers,
      rows,
      totalsRow,
      sections: [
        {
          title: 'معادلة المطابقة وجسر الرصيد الحي (نطاق السيولة النقدية بالصندوق)',
          headers: ['البند', 'المبلغ (د.ك)', 'ملاحظة التدقيق'],
          rows: bridgeRows
        },
        {
          title: 'جدول تفصيلي بمشتريات ومصاريف كل بند على حدة (ملخص التصنيفات)',
          headers: ['التصنيف / البند', 'عدد العمليات', 'إجمالي الوارد (+)', 'إجمالي الصادر / المشتريات (-)', 'نسبة الاستهلاك من الصادر'],
          rows: categoryBreakdownRows,
          totalsRow: [
            'المجموع الكلي للبنود الظاهرة',
            computedRows.length,
            isSearchActive ? displaySubtotals.income : filteredIn,
            isSearchActive ? displaySubtotals.cashOut : filteredCashOut,
            (isSearchActive ? displaySubtotals.cashOut : filteredCashOut) > 0 ? '100%' : '—'
          ]
        }
      ]
    });
  };

  const handlePrintVoucher = (row: ComputedReportRow, rowIndexInSheet: number) => {
    const isTransfer = isTransferType(row.type);
    const isIncome = row.income > 0 && !isTransfer;
    const amount = isIncome ? row.income : row.expense;
    const vType = isTransfer ? 'transfer' : (isIncome ? 'receipt' : 'payment');
    
    setActiveVoucher({
      voucherNumber: `VCH-${row.date.replace(/-/g, '')}-${rowIndexInSheet}`,
      type: vType as any,
      date: row.date,
      amount: amount,
      paidTo: isTransfer ? (row.employee || 'المستلم') : (row.category || 'الجهة المستفيدة'),
      receivedFrom: isTransfer ? (row.employee || 'المحول') : 'الخزينة العامة',
      paymentMethod: 'cash',
      category: row.category,
      branch: row.branch,
      department: row.department,
      description: row.description,
      targetMonth: row.targetMonth,
      preparedBy: 'المحاسب المسؤول'
    });
    setIsVoucherModalOpen(true);
  };

  const handleEditTransaction = (row: ComputedReportRow, rowIndexInSheet: number) => {
    const rawIdx = (row as any).originalRowIndex !== undefined ? (row as any).originalRowIndex : Math.max(0, rowIndexInSheet - 2);
    const rawRowObj = typeof row.raw === 'object' && row.raw !== null && !Array.isArray(row.raw) ? row.raw : null;
    const rawSheetIdx = (row as any).sheetRowIndex ?? parseInt(String(rawRowObj?.rowIndex ?? ''), 10);
    const sheetRowIndex = !isNaN(Number(rawSheetIdx)) && Number(rawSheetIdx) >= 2
      ? Number(rawSheetIdx)
      : (rowIndexInSheet >= 2 ? rowIndexInSheet : rawIdx + 2);
    const hasExplicitId =
      (row as any).hasExplicitId !== undefined
        ? Boolean((row as any).hasExplicitId)
        : Boolean(row.id !== undefined && row.id !== null && String(row.id).trim() !== '' && !/^row_\d+$/i.test(String(row.id).trim()));
    const calculatedRowId = hasExplicitId ? row.id : `row_${rawIdx}`;
    const isTransfer = isTransferType(row.type, row.category, row.description);
    const isIncome = row.income > 0 && !isTransfer;

    const isAccrued = row.isAccrued || isAccrualType(row.type, row.category, row.description);
    const desc = row.description || '';
    const vendorMatch = desc.match(/(?:-?\s*المورد:\s*|المورد\s*:\s*)([^-\]]+)/);
    const vendorName = vendorMatch ? vendorMatch[1].trim() : '';

    let sender = isTransfer ? row.employee : '';
    let receiver = '';
    const transferMatch = desc.match(/من\s+([^\s]+(?:\s+[^\s]+)?)\s+إلى\s+([^\s]+(?:\s+[^\s]+)?)/);
    if (transferMatch) {
      sender = transferMatch[1].trim();
      receiver = transferMatch[2].trim();
    } else if (row.category.includes('صادر إلى')) {
      const matchTo = row.category.match(/صادر إلى\s+([^)]+)/);
      if (matchTo) receiver = matchTo[1].trim();
    } else if (row.category.includes('وارد من')) {
      const matchFrom = row.category.match(/وارد من\s+([^)]+)/);
      if (matchFrom) sender = matchFrom[1].trim();
      receiver = row.employee;
    }

    const rowAmount = row.income > 0 ? row.income : row.expense;

    setEditingRowIndex(rawIdx);
    setEditingTransaction({
      id: calculatedRowId,
      hasExplicitId,
      sheetRowIndex,
      rowIndex: sheetRowIndex,
      originalRowIndex: rawIdx,
      previousEmployee: row.employee,
      previousDate: row.date,
      previousAmount: rowAmount,
      previousDescription: row.description,
      previousCategory: row.category,
      previousBranch: row.branch,
      previousType: rawRowObj?.type ?? row.type,
      date: row.date,
      branch: row.branch,
      category: row.category,
      department: row.department,
      description: row.description,
      amount: rowAmount,
      type: isTransfer ? (row.type === 'Transfer-In' ? 'Transfer-In' : 'Transfer-Out') : (isIncome ? 'Income' : 'Expense'),
      related_id: String(rawRowObj?.related_id ?? rawRowObj?.Related_ID ?? rawRowObj?.relatedId ?? rawRowObj?.ref ?? rawRowObj?.linkedAccrualId ?? ''),
      targetMonth: row.targetMonth || '',
      hasTargetMonth: !!(row.targetMonth && row.targetMonth.trim() !== ''),
      employee: row.employee,
      sender: sender || row.employee,
      receiver: receiver || '',
      isAccrual: isAccrued,
      vendorName: vendorName
    });
    setIsEditModalOpen(true);
  };

  const handleDeleteTransaction = (row: ComputedReportRow, rowIndexInSheet: number) => {
    const rawIdx = (row as any).originalRowIndex !== undefined ? (row as any).originalRowIndex : rowIndexInSheet;
    setDeletingItem({ row, rowIndex: rawIdx });
  };

  const confirmDelete = async () => {
    if (!deletingItem) return;
    const { row, rowIndex } = deletingItem;
    const rawIdx = (row as any).originalRowIndex !== undefined ? (row as any).originalRowIndex : rowIndex;
    const calculatedRowId = row.id || `row_${rawIdx}`;

    setDeletingItem(null);
    showToast('جاري حذف العملية وتحديث الرصيد...', 'info');

    try {
      const res = await gasService.deleteTransaction(calculatedRowId, {
        id: calculatedRowId,
        employee: row.employee
      });
      if (res && res.success === true && res.deleted !== false) {
        if (report && Array.isArray(report.rows)) {
          const newRows = report.rows.filter((r: any, idx: number) => {
            const p = parseReportRow(r);
            const rId = (typeof r === 'object' && r !== null ? (r.id || r.rowId) : null) || p.id;
            return !(rId === calculatedRowId || idx === rawIdx);
          });
          setReport({ ...report, rows: newRows });
        }
        invalidateCanonicalData();
        showToast('تم حذف الحركة المالية وتحديث الرصيد بنجاح', 'success');
        await refreshLiveBalances();
        handleGenerate(true);
      } else {
        showToast(res?.error || 'تعذر تأكيد الحذف مع المصدر، لم يتم تغيير السجل.', 'error');
      }
    } catch (err: any) {
      showToast('حدث خطأ أثناء حذف العملية من المصدر.', 'error');
    }
  };

  return (
    <div className="max-w-7xl mx-auto space-y-6 pb-20 min-w-0">
      {/* Header Section */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 no-print border-b border-gray-200 pb-6 min-w-0">
        <div className="space-y-3 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-8 h-px bg-emerald-500"></div>
            <span className="text-[11px] font-black text-emerald-700 uppercase tracking-[0.3em]">Financial Intelligence</span>
            {dataMeta && (
              <span className={`px-2.5 py-0.5 rounded-lg text-[11px] font-bold border ${
                dataMeta.source === 'unavailable'
                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                  : 'bg-emerald-50 text-emerald-800 border-emerald-200'
              }`}>
                المصدر: {dataMeta.sourceLabelAr} • <span className="bidi-ltr">{dataMeta.rowCount}</span> حركة • <span className="bidi-ltr">{dataMeta.asOf}</span>
              </span>
            )}
          </div>
          <h2 className="fluid-page-title font-black text-gray-900 tracking-tight leading-tight">
            كشف <span className="text-emerald-600 italic font-serif font-light">الحساب</span>
          </h2>
          <p className="text-gray-500 max-w-xl font-medium text-sm sm:text-base leading-relaxed">
            تحليل دقيق وشامل لكافة الحركات المالية والعهد النقدية بنظام التدقيق الموحد.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowColumnModal(true)}
            disabled={loading || !report}
            aria-label="تحديد الأعمدة الظاهرة في الكشف والتصدير"
            className="min-h-[40px] flex items-center gap-2 px-4 py-2.5 bg-amber-500 hover:bg-amber-600 text-slate-950 rounded-2xl font-black text-xs shadow-sm transition-all disabled:opacity-40 disabled:pointer-events-none cursor-pointer whitespace-nowrap"
          >
            <Columns size={16} />
            <span>تحديد أعمدة الـ PDF</span>
            <span className="bidi-ltr px-2 py-0.5 bg-slate-900 text-amber-400 rounded-md text-[10px] font-black">
              {Object.values(visibleColumns).filter(Boolean).length}/{ALL_COLUMNS.length}
            </span>
          </button>

          <button
            type="button"
            onClick={handleExportPDF}
            disabled={loading || !report || pdfLoading}
            aria-label="تصدير كشف الحساب إلى PDF"
            className="min-h-[40px] flex items-center gap-2 px-4 py-2.5 bg-red-600 hover:bg-red-700 text-white rounded-2xl font-bold text-xs shadow-sm transition-all disabled:opacity-40 disabled:pointer-events-none cursor-pointer whitespace-nowrap"
          >
            {pdfLoading ? <Loader2 size={16} className="animate-spin" /> : <FileText size={16} />}
            <span>تصدير كـ PDF</span>
          </button>

          <button
            type="button"
            onClick={handleExportExcel}
            disabled={loading || !report}
            aria-label="تصدير كشف الحساب إلى إكسيل Excel"
            className="min-h-[40px] flex items-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl font-bold text-xs shadow-sm transition-all disabled:opacity-40 disabled:pointer-events-none cursor-pointer whitespace-nowrap"
          >
            <FileSpreadsheet size={16} />
            <span>تصدير إلى إكسيل (Excel)</span>
          </button>

          <button
            type="button"
            onClick={handlePrint}
            disabled={loading || !report}
            aria-label="طباعة كشف الحساب فوراً"
            className="min-h-[40px] flex items-center gap-2 px-4 py-2.5 bg-slate-900 hover:bg-black text-white rounded-2xl font-bold text-xs shadow-sm transition-all disabled:opacity-40 disabled:pointer-events-none cursor-pointer whitespace-nowrap"
          >
            <Printer size={16} />
            <span>طباعة فورية</span>
          </button>
        </div>
      </div>

      {/* Filter Section Module */}
      <ReportFilterSection
        filters={filters}
        onChangeFilters={setFilters}
        employees={uniqueEmployees}
        branches={uniqueBranches}
        availableTargetMonths={availableTargetMonths}
        accrualFilter={accrualFilter}
        onChangeAccrualFilter={setAccrualFilter}
        onGenerate={() => handleGenerate(false)}
        loading={loading}
        totalRecordsCount={report ? report.rows.length : undefined}
      />

      {/* Live Custody Ledger Summary Card & Reconciliation Bridge */}
      {filters.employee && liveEmployeeBalance !== null && (
        <div className="no-print space-y-3">
          <div className="p-4 bg-emerald-50/80 border border-emerald-200 rounded-2xl flex flex-wrap items-center justify-between gap-4 shadow-2xs">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-11 h-11 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-black text-base shadow-xs shrink-0">
                {filters.employee.charAt(0)}
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-base font-black text-slate-900">{filters.employee}</span>
                  <span className="px-2.5 py-0.5 bg-emerald-100 text-emerald-800 rounded-lg text-xs font-black">
                    رصيد الخزينة الحي
                  </span>
                  {report && !loading && Math.abs(cashEndingBalance - liveEmployeeBalance) < 0.001 ? (
                    <span className="px-2.5 py-0.5 bg-emerald-600 text-white rounded-lg text-[11px] font-black flex items-center gap-1 shadow-2xs">
                      <CheckCircle2 size={12} />
                      مطابق 100% مع كشف الحساب
                    </span>
                  ) : report && !loading ? (
                    <span className="px-2.5 py-0.5 bg-blue-100 text-blue-900 rounded-lg text-[11px] font-black">
                      فارق عن الرصيد الحي: <span className="bidi-ltr font-mono">{formatKWD(statementMetrics.totalLiveGap ?? 0)}</span> د.ك
                    </span>
                  ) : null}
                </div>
                <p className="text-xs text-slate-600 font-medium">الرصيد الفعلي المعتمد في السجلات المركزية للعهدة (شامل كامل التاريخ)</p>
              </div>
            </div>
            
            <div className="flex flex-wrap items-center gap-4 sm:gap-6">
              {report && (
                <div className="text-right pl-4 border-l border-emerald-200/80">
                  <span className="text-[11px] font-bold text-slate-500 block">رصيد نهاية الفترة بالكشف</span>
                  <span className="text-lg font-black font-mono text-slate-900">
                    {loading ? '—' : <><span className="bidi-ltr">{formatKWD(cashEndingBalance)}</span> د.ك</>}
                  </span>
                </div>
              )}
              <div className="text-left font-mono">
                <span className="text-[11px] font-bold text-slate-500 block text-right font-sans">الرصيد الحي المعتمد</span>
                <span className={`fluid-kpi font-black ${liveEmployeeBalance < 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                  <span className="bidi-ltr">{formatKWD(liveEmployeeBalance)}</span> د.ك
                </span>
              </div>
              {report && !loading && Math.abs(cashEndingBalance - liveEmployeeBalance) >= 0.001 && (
                <button
                  type="button"
                  onClick={() => {
                    const next = { ...filters, startDate: '', endDate: '', branch: '' };
                    setFilters(next);
                    loadStatement(next, true);
                  }}
                  className="min-h-[40px] px-3 py-1.5 bg-white hover:bg-emerald-100 text-emerald-900 rounded-xl text-xs font-black border border-emerald-300 transition-all cursor-pointer shadow-2xs whitespace-nowrap"
                  title="عرض كشف الحساب الشامل من البداية حتى الآن للمطابقة التامة"
                >
                  عرض السجل الكامل للمطابقة
                </button>
              )}
            </div>
          </div>

          {report && !loading && Math.abs(cashEndingBalance - liveEmployeeBalance) >= 0.001 && (
            <div className="p-4 bg-white border border-blue-200 rounded-2xl shadow-2xs space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                <span className="font-black text-slate-900 flex items-center gap-1.5">
                  <Info size={14} className="text-blue-600 shrink-0" />
                  جسر مطابقة رصيد نهاية الفترة مع الرصيد الحي
                </span>
                <span className="text-[11px] font-bold text-slate-500">
                  {statementMetrics.isLiveIdentityReconciled ? 'المعادلة متوازنة بالفلس' : 'يرجى المراجعة'}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
                <div className="p-2.5 bg-slate-50 rounded-xl border border-slate-200">
                  <span className="text-[10px] font-bold text-slate-500 block">رصيد نهاية الفترة</span>
                  <span className="font-mono font-black text-slate-900 bidi-ltr">{formatKWD(cashEndingBalance)} د.ك</span>
                </div>
                <div className="p-2.5 bg-blue-50/60 rounded-xl border border-blue-100">
                  <span className="text-[10px] font-bold text-blue-800 block">
                    حركات بعد نهاية الفترة ({statementMetrics.subsequentRowCount})
                  </span>
                  <span className="font-mono font-black text-blue-900 bidi-ltr">
                    {statementMetrics.subsequentNet >= 0 ? '+' : ''}{formatKWD(statementMetrics.subsequentNet)} د.ك
                  </span>
                </div>
                <div className="p-2.5 bg-indigo-50/60 rounded-xl border border-indigo-100">
                  <span className="text-[10px] font-bold text-indigo-800 block">
                    فروع/أقسام أخرى ({statementMetrics.otherBranchRowCount})
                  </span>
                  <span className="font-mono font-black text-indigo-900 bidi-ltr">
                    {statementMetrics.otherBranchScopeNet >= 0 ? '+' : ''}{formatKWD(statementMetrics.otherBranchScopeNet)} د.ك
                  </span>
                </div>
                <div className="p-2.5 bg-amber-50/70 rounded-xl border border-amber-200">
                  <span className="text-[10px] font-bold text-amber-900 block">
                    فرق جدول الموظفين عن السجل
                  </span>
                  <span className="font-mono font-black text-amber-900 bidi-ltr">
                    {(statementMetrics.sheetVsHistoryDiff ?? 0) >= 0 ? '+' : ''}{formatKWD(statementMetrics.sheetVsHistoryDiff ?? 0)} د.ك
                  </span>
                </div>
                <div className="p-2.5 bg-slate-900 text-white rounded-xl">
                  <span className="text-[10px] font-bold text-emerald-400 block">الرصيد الحي المعتمد</span>
                  <span className="font-mono font-black bidi-ltr">{formatKWD(liveEmployeeBalance)} د.ك</span>
                </div>
              </div>
              {statementMetrics.undatedRowCount > 0 && (
                <p className="text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
                  تنبيه تدقيقي: توجد <span className="bidi-ltr font-mono">{statementMetrics.undatedRowCount}</span> حركة بدون تاريخ صالح في سجل هذه العهدة، وتم إدراجها ضمن الفترة لعدم إسقاط أي مبلغ من المطابقة.
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Error Message with Retry & Clear */}
      {error && (
        <div className="no-print p-4 bg-red-50 border border-red-200 text-red-700 text-sm font-bold rounded-2xl flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <AlertTriangle size={18} className="text-red-600 shrink-0" />
            <span>{error}</span>
          </div>
          <div className="flex items-center gap-2">
            {(filters.employee || filters.branch) && (
              <button
                type="button"
                onClick={() => handleGenerate(true)}
                className="min-h-[40px] px-4 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-black cursor-pointer whitespace-nowrap"
              >
                إعادة المحاولة
              </button>
            )}
            <button
              type="button"
              onClick={() => setError(null)}
              className="min-h-[40px] px-3 py-1.5 bg-white border border-red-200 text-red-700 rounded-xl text-xs font-bold cursor-pointer whitespace-nowrap"
            >
              إغلاق
            </button>
          </div>
        </div>
      )}

      {/* Loading Skeleton instead of empty state / zero values */}
      {loading && !report && (
        <div className="no-print bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            {[1, 2, 3, 4, 5].map(i => (
              <div key={i} className="h-24 bg-slate-100 rounded-xl animate-pulse" />
            ))}
          </div>
          <div className="space-y-2.5">
            {[1, 2, 3, 4, 5].map(i => (
              <div key={i} className="h-12 bg-slate-100 rounded-xl animate-pulse" />
            ))}
          </div>
          <p className="text-center text-xs font-bold text-slate-500">
            جاري تحميل كشف الحساب التفصيلي من المصدر...
          </p>
        </div>
      )}

      {/* Main Report View */}
      <AnimatePresence>
        {report && (
          <div className="space-y-6">
            {/* Top Print Toolbar */}
            <div className="no-print">
              <PrintToolbar
                options={printOptions}
                onChangeOptions={setPrintOptions}
                onPrint={handlePrint}
                onExportPDF={handleExportPDF}
                pdfLoading={pdfLoading}
                onOpenSettings={() => setIsPrintSettingsModalOpen(true)}
                allowThermal={true}
              />
            </div>

            <motion.div
              initial={{ opacity: 0, y: 15 }}
              animate={{ opacity: 1, y: 0 }}
              className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden print:shadow-none print:border-none print:overflow-visible relative"
              id="printable-report"
            >
              <PrintWatermark type={printOptions.watermark} />
              
              <style dangerouslySetInnerHTML={{ __html: `
                @media print {
                  html, body, #root, .flex.h-screen, main, [dir="rtl"] {
                    height: auto !important;
                    min-height: 0 !important;
                    max-height: none !important;
                    overflow: visible !important;
                    display: block !important;
                    position: static !important;
                    letter-spacing: normal !important;
                  }
                  aside, header, .no-print {
                    display: none !important;
                  }
                  body.voucher-modal-active #printable-report,
                  body.order-invoice-active #printable-report {
                    display: none !important;
                  }
                  @page {
                    margin: 8mm;
                    size: ${printOptions.paperSize === 'A4-landscape' ? 'A4 landscape' : printOptions.paperSize === 'A5' ? 'A5' : 'A4 portrait'};
                  }
                  body, * {
                    -webkit-print-color-adjust: exact !important;
                    print-color-adjust: exact !important;
                  }
                  body, table, th, td, div, p, span, h1, h2, h3, h4 {
                    font-family: 'IBM Plex Sans Arabic', 'Tajawal', 'Cairo', sans-serif !important;
                    letter-spacing: normal !important;
                    color: #0f172a !important;
                  }
                  #printable-report {
                    font-size: 8.5pt;
                    width: 100% !important;
                    max-width: 100% !important;
                    margin: 0 auto !important;
                    padding: 0 !important;
                    background: white !important;
                    box-shadow: none !important;
                    border: none !important;
                  }
                  table {
                    border-collapse: collapse !important;
                    width: 100% !important;
                    margin: 4px 0 !important;
                  }
                  tr {
                    page-break-inside: avoid !important;
                    break-inside: avoid !important;
                  }
                  th, td {
                    border: 1px solid #94a3b8 !important;
                    padding: 5px 6px !important;
                    text-align: right !important;
                    font-size: 8pt !important;
                  }
                  th {
                    font-weight: 800 !important;
                    background-color: #0f172a !important;
                    color: #ffffff !important;
                    border: 1px solid #0f172a !important;
                  }
                  tr:nth-child(even) td {
                    background-color: #f8fafc !important;
                  }
                  .col-description, td.col-description, th.col-description {
                    font-size: 9.5pt !important;
                    font-weight: 700 !important;
                    color: #000000 !important;
                    line-height: 1.45 !important;
                    text-align: right !important;
                    min-width: 180px !important;
                  }
                  tfoot td {
                    background-color: #f1f5f9 !important;
                    font-weight: 800 !important;
                    border-top: 2px solid #0f172a !important;
                    border-bottom: 3px double #0f172a !important;
                  }
                  .break-inside-avoid {
                    page-break-inside: avoid !important;
                    break-inside: avoid !important;
                  }
                  .no-print { display: none !important; }
                  .print-only { display: block !important; }
                  .font-mono, td.font-mono, span.font-mono, [class*="font-mono"] {
                    font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace !important;
                  }
                }
              ` }} />

              {/* Print Header */}
              <div className="hidden print:block print-only mb-4 p-2 sm:p-4">
                <PrintHeader
                  documentTitleAr="كشف حساب مالي تفصيلي ومطابقة عهدة"
                  documentTitleEn="FINANCIAL STATEMENT & RECONCILIATION SCHEDULE"
                  documentNumber={`STMT-${Date.now().toString().slice(-6)}`}
                  date={formatKuwaitDateLabel()}
                  profile={companyProfile}
                  showQRCode={printOptions.showQRCode}
                  showLetterhead={printOptions.showLetterhead}
                  qrPayload={JSON.stringify({
                    org: companyProfile.companyNameAr,
                    type: 'STATEMENT',
                    emp: filters.employee,
                    br: filters.branch,
                    start: filters.startDate,
                    end: filters.endDate,
                    bal: cashEndingBalance
                  })}
                  extraMeta={[
                    { label: 'الموظف / العهدة', value: filters.employee || 'كافة الموظفين' },
                    { label: 'الفرع المستفيد', value: filters.branch || 'كافة الفروع' },
                    { label: 'فترة الكشف', value: `${filters.startDate || 'البداية'} إلى ${filters.endDate || 'الآن'}` },
                    { label: 'الرصيد الختامي', value: `${formatKWD(cashEndingBalance)} د.ك` }
                  ]}
                />

                {/* Official Executive Statement Summary Schedule (Print Only) */}
                <div className="mt-3 mb-3 border border-slate-300 rounded-xl overflow-hidden break-inside-avoid">
                  <div className="bg-slate-900 text-white px-3 py-1.5 flex justify-between items-center text-[8.5pt] font-black">
                    <span className="flex items-center gap-1.5">
                      <span>ملخص المركز المالي لحساب الفترة — نطاق السيولة النقدية بالصندوق</span>
                    </span>
                    <span className="font-mono text-emerald-400 text-[8pt]">العملة: دينار كويتي (KWD) • 1 د.ك = 1000 فلس</span>
                  </div>
                  <div className="grid grid-cols-5 divide-x divide-x-reverse divide-slate-300 text-center bg-slate-50 text-slate-900 p-2 text-[8pt]">
                    <div className="p-1">
                      <span className="text-[7.5pt] font-bold text-slate-500 block">
                        الرصيد الافتتاحي ({statementMetrics.appliedOpeningCutoff?.effectiveDate ? `قطع ${statementMetrics.appliedOpeningCutoff.effectiveDate}` : `${statementMetrics.priorRowCount} حركة`}):
                      </span>
                      <span className="font-black font-mono text-[9pt] text-slate-800"><span className="bidi-ltr">{formatKWD(initialOpeningBalance)}</span> د.ك</span>
                    </div>
                    <div className="p-1">
                      <span className="text-[7.5pt] font-bold text-emerald-800 block">إجمالي المقبوضات (مدين):</span>
                      <span className="font-black font-mono text-[9pt] text-emerald-700"><span className="bidi-ltr">+{formatKWD(filteredIn)}</span> د.ك</span>
                      {(periodTransfersIn > 0) && (
                        <span className="block text-[6.5pt] text-slate-600 font-bold">
                          تشغيلي: {formatKWD(periodOperatingReceipts)} | تحويل: {formatKWD(periodTransfersIn)}
                        </span>
                      )}
                    </div>
                    <div className="p-1">
                      <span className="text-[7.5pt] font-bold text-rose-800 block">إجمالي المدفوعات النقدية (دائن):</span>
                      <span className="font-black font-mono text-[9pt] text-rose-700"><span className="bidi-ltr">-{formatKWD(filteredCashOut)}</span> د.ك</span>
                      {(periodTransfersOut > 0 || periodSettlements > 0) && (
                        <span className="block text-[6.5pt] text-slate-600 font-bold">
                          تشغيلي: {formatKWD(periodOperatingCashPayments)} | تحويل: {formatKWD(periodTransfersOut)} | تسويات: {formatKWD(periodSettlements)}
                        </span>
                      )}
                    </div>
                    <div className="p-1">
                      <span className="text-[7.5pt] font-bold text-amber-800 block">الآجل غير المسدد:</span>
                      <span className="font-black font-mono text-[9pt] text-amber-700"><span className="bidi-ltr">{formatKWD(filteredUnpaidAccruals)}</span> د.ك</span>
                    </div>
                    <div className="p-1 bg-slate-900 text-white rounded-lg">
                      <span className="text-[7.5pt] font-bold text-emerald-400 block">رصيد العهدة الختامي:</span>
                      <span className="font-black font-mono text-[9.5pt] text-white"><span className="bidi-ltr">{formatKWD(cashEndingBalance)}</span> د.ك</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* On-screen Header */}
              <div className="p-4 sm:p-6 border-b border-slate-200 flex flex-wrap justify-between items-center gap-4 print:hidden bg-slate-900 text-white">
                <div className="flex gap-3 sm:gap-4 items-center min-w-0">
                  <div className="w-11 h-11 sm:w-12 sm:h-12 bg-white/10 rounded-xl flex items-center justify-center text-emerald-400 shrink-0">
                    <FileText size={24} />
                  </div>
                  <div className="min-w-0">
                    <h1 className="text-lg sm:text-xl font-black text-white">كشف الحساب التدقيقي التفصيلي</h1>
                    <div className="flex flex-wrap gap-2 mt-1">
                      <span className="px-2.5 py-0.5 bg-white/10 text-emerald-300 text-xs font-bold rounded-md">
                        {filters.employee || 'كافة الموظفين'}
                      </span>
                      <span className="bidi-ltr px-2.5 py-0.5 bg-white/10 text-slate-300 text-xs font-bold rounded-md">
                        {filters.startDate || 'البداية'} ↔ {filters.endDate || 'الآن'}
                      </span>
                      {filters.targetMonth && (
                        <span className="px-2.5 py-0.5 bg-amber-400/20 text-amber-300 border border-amber-400/30 text-xs font-bold rounded-md">
                          شهر الاستحقاق: {formatMonthLabelAr(filters.targetMonth)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={handleExportPDF}
                    disabled={!report || pdfLoading}
                    aria-label="تصدير كشف الحساب إلى PDF"
                    className="min-h-[40px] px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all shadow-sm cursor-pointer disabled:opacity-40 whitespace-nowrap"
                  >
                    {pdfLoading ? <Loader2 size={15} className="animate-spin" /> : <FileText size={15} />}
                    <span>تصدير كـ PDF</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportExcel}
                    aria-label="تصدير كشف الحساب إلى إكسيل"
                    className="min-h-[40px] px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all shadow-sm cursor-pointer whitespace-nowrap"
                  >
                    <FileSpreadsheet size={15} />
                    <span>تصدير إكسيل (.xlsx)</span>
                  </button>
                </div>
              </div>

              {/* Metric Cards Module */}
              <ReportMetricCards
                openingBalance={initialOpeningBalance}
                priorRowCount={statementMetrics.priorRowCount}
                filteredIn={filteredIn}
                operatingReceipts={periodOperatingReceipts}
                transfersIn={periodTransfersIn}
                filteredCashOut={filteredCashOut}
                operatingCashPayments={periodOperatingCashPayments}
                transfersOut={periodTransfersOut}
                settlements={periodSettlements}
                filteredUnpaidAccruals={filteredUnpaidAccruals}
                cashEndingBalance={cashEndingBalance}
                liveEmployeeBalance={liveEmployeeBalance}
                isLoading={loading}
                scopeLabel="نطاق السيولة النقدية بالصندوق (يشمل المقبوضات والتحويلات والتسويات ويستبعد الآجل غير المسدد)"
                startDateLabel={statementMetrics.normStartDate || undefined}
              />

              {/* Modern Structural Section Switcher (No Print) */}
              <div className="no-print px-4 sm:px-6 py-3.5 bg-slate-100/90 border-b border-slate-200/90 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-black text-slate-800">طريقة العرض والتنقل:</span>
                  <div className="inline-flex p-1 bg-white rounded-xl border border-slate-200 shadow-2xs">
                    <button
                      type="button"
                      onClick={() => setActiveReportSection('all')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-black transition-all cursor-pointer ${
                        activeReportSection === 'all'
                          ? 'bg-slate-900 text-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      العرض الشامل الموحد
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveReportSection('table')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-black transition-all cursor-pointer ${
                        activeReportSection === 'table'
                          ? 'bg-blue-600 text-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      كشف الحساب والعمليات ({computedRows.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveReportSection('dueMonths')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-black transition-all cursor-pointer ${
                        activeReportSection === 'dueMonths'
                          ? 'bg-amber-600 text-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      المصاريف حسب شهور الاستحقاق
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveReportSection('charts')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-black transition-all cursor-pointer ${
                        activeReportSection === 'charts'
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      الرسوم البيانية والتحليل
                    </button>
                  </div>
                </div>

                <div className="text-xs text-slate-500 font-bold hidden md:block">
                  تطوير هيكلي تفاعلي مع حفظ كامل البيانات دون حذف أو اختصار
                </div>
              </div>

              {/* Modular Table Component */}
              <div className={`${activeReportSection === 'all' || activeReportSection === 'table' ? 'block' : 'hidden print:block'}`}>
                <ReportTable
                  computedRows={computedRows}
                  openingBalance={initialOpeningBalance}
                  priorRowCount={statementMetrics.priorRowCount}
                  finalBalance={cashEndingBalance}
                  totalIncome={filteredIn}
                  operatingReceipts={periodOperatingReceipts}
                  transfersIn={periodTransfersIn}
                  totalExpense={filteredTotalExpense}
                  totalCashExpense={filteredCashOut}
                  operatingCashPayments={periodOperatingCashPayments}
                  transfersOut={periodTransfersOut}
                  settlements={periodSettlements}
                  totalAccrual={filteredUnpaidAccruals}
                  filteredSubtotalIncome={displaySubtotals.income}
                  filteredSubtotalCashOut={displaySubtotals.cashOut}
                  visibleColumns={visibleColumns}
                  searchKeyword={filters.searchKeyword || ''}
                  onSearchChange={(val) => setFilters(prev => ({ ...prev, searchKeyword: val }))}
                  totalUnfilteredCount={allPeriodComputedRows.length}
                  isSearchActive={isSearchActive}
                  onResetAllFilters={() => {
                    setFilters(prev => ({ ...prev, searchKeyword: '', targetMonth: '', type: 'All' }));
                    setAccrualFilter('All');
                  }}
                  onPrintVoucher={handlePrintVoucher}
                  onEditTransaction={handleEditTransaction}
                  onDeleteTransaction={handleDeleteTransaction}
                  onOpenColumnCustomization={() => setShowColumnModal(true)}
                />
              </div>

              {/* Modular Financial Analytics & Charts Component */}
              <div className={`${activeReportSection === 'all' || activeReportSection === 'dueMonths' || activeReportSection === 'charts' ? 'block' : 'hidden print:block'}`}>
                <ReportAnalytics
                  rows={report.rows}
                  computedRows={computedRows}
                  onEditTransaction={handleEditTransaction}
                  viewMode={activeReportSection === 'dueMonths' ? 'dueMonthsOnly' : activeReportSection === 'charts' ? 'chartsOnly' : 'all'}
                />
              </div>

              {/* Formal Bank Style Print Footer */}
              <ReportPrintFooter
                rows={report.rows}
                computedRows={allPeriodComputedRows}
                openingBalance={initialOpeningBalance}
                finalBalance={cashEndingBalance}
                totalIncome={filteredIn}
                operatingReceipts={periodOperatingReceipts}
                transfersIn={periodTransfersIn}
                totalExpense={filteredTotalExpense}
                totalCashExpense={filteredCashOut}
                operatingCashPayments={periodOperatingCashPayments}
                transfersOut={periodTransfersOut}
                settlements={periodSettlements}
                unpaidAccruals={filteredUnpaidAccruals}
                subsequentNet={statementMetrics.subsequentNet}
                subsequentRowCount={statementMetrics.subsequentRowCount}
                otherBranchScopeNet={statementMetrics.otherBranchScopeNet}
                sheetVsHistoryDiff={statementMetrics.sheetVsHistoryDiff}
                liveBalance={statementMetrics.liveBalance}
                companyProfile={companyProfile}
                showSignatures={printOptions.showSignatures}
                showStamp={printOptions.showStamp}
                employeeName={filters.employee}
              />
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Edit Transaction Modal Module */}
      <EditTransactionModal
        isOpen={isEditModalOpen}
        onClose={() => setIsEditModalOpen(false)}
        transaction={editingTransaction}
        onChangeTransaction={setEditingTransaction}
        onSubmit={handleUpdate}
        employees={uniqueEmployees}
        branches={uniqueBranches}
        categories={uniqueCategories}
        isUpdating={isUpdating}
      />

      {/* Column Customization Modal Module */}
      <ColumnCustomizationModal
        isOpen={showColumnModal}
        onClose={() => setShowColumnModal(false)}
        visibleColumns={visibleColumns}
        onToggleColumn={toggleColumn}
        onApplyPreset={applyPreset}
      />

      {/* Official Voucher Print Modal */}
      <VoucherModal
        isOpen={isVoucherModalOpen}
        onClose={() => setIsVoucherModalOpen(false)}
        voucher={activeVoucher}
      />

      {/* In-app Toast Notification */}
      {toast && (
        <div className={`fixed top-6 left-1/2 -translate-x-1/2 z-[200] px-6 py-3.5 rounded-2xl shadow-2xl border font-bold text-sm flex items-center gap-3 backdrop-blur-md transition-all animate-in fade-in slide-in-from-top-4 duration-300 no-print ${
          toast.type === 'success' ? 'bg-emerald-950/95 text-emerald-100 border-emerald-500/50 shadow-emerald-950/40' :
          toast.type === 'warning' ? 'bg-amber-950/95 text-amber-100 border-amber-500/50 shadow-amber-950/40' :
          toast.type === 'error' ? 'bg-rose-950/95 text-rose-100 border-rose-500/50 shadow-rose-950/40' :
          'bg-slate-950/95 text-slate-100 border-slate-700 shadow-slate-950/40'
        }`}>
          {toast.type === 'success' && <CheckCircle2 size={18} className="text-emerald-400 shrink-0" />}
          {toast.type === 'warning' && <AlertTriangle size={18} className="text-amber-400 shrink-0" />}
          {toast.type === 'error' && <XCircle size={18} className="text-rose-400 shrink-0" />}
          {toast.type === 'info' && <Info size={18} className="text-blue-400 shrink-0" />}
          <span>{toast.message}</span>
          <button 
            onClick={() => setToast(null)} 
            className="p-1 hover:bg-white/20 rounded-lg cursor-pointer transition-colors text-slate-300 hover:text-white"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deletingItem && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs no-print">
          <div className="bg-white max-w-md w-full max-h-[92dvh] overflow-y-auto rounded-3xl p-6 shadow-2xl border border-slate-200 space-y-5 animate-in zoom-in-95 duration-200">
            <div className="flex items-center gap-3 text-rose-600">
              <div className="p-3 bg-rose-50 rounded-2xl shrink-0">
                <Trash2 size={24} />
              </div>
              <div>
                <h3 className="font-black text-slate-900 text-base">تأكيد حذف الحركة المالية</h3>
                <p className="text-xs text-slate-400 font-bold">سيتم حذف المعاملة وتحديث الرصيد المحاسبي</p>
              </div>
            </div>
            
            <div className="p-4 bg-slate-50 rounded-2xl border border-slate-100 text-xs space-y-1.5 font-bold text-slate-700">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">التاريخ:</span>
                <span className="bidi-ltr font-mono text-slate-900">{deletingItem.row.date}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">المبلغ:</span>
                <span className="bidi-ltr font-mono text-rose-700 font-black">
                  {formatKWD(deletingItem.row.income > 0 ? deletingItem.row.income : deletingItem.row.expense)} د.ك
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">البيان:</span>
                <span className="text-slate-900 text-left break-words">{deletingItem.row.description || '-'}</span>
              </div>
            </div>

            <div className="flex flex-wrap gap-3 pt-2">
              <button
                type="button"
                onClick={confirmDelete}
                className="min-h-[40px] flex-1 py-3 bg-rose-600 hover:bg-rose-700 text-white font-black text-sm rounded-xl transition-all shadow-md shadow-rose-600/20 cursor-pointer"
              >
                نعم، احذف العملية
              </button>
              <button
                type="button"
                onClick={() => setDeletingItem(null)}
                className="min-h-[40px] px-6 py-3 bg-slate-100 hover:bg-slate-200 text-slate-700 font-black text-sm rounded-xl transition-all cursor-pointer"
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Print Settings Modal */}
      <PrintSettingsModal
        isOpen={isPrintSettingsModalOpen}
        onClose={() => setIsPrintSettingsModalOpen(false)}
        onSaved={(p) => {
          setCompanyProfile(p);
          setPrintOptions(getPrintDisplayOptions());
        }}
      />
    </div>
  );
}
