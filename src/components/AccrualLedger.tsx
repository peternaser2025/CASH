import React, { useState, useEffect, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  ShieldAlert, 
  CheckCircle2, 
  Clock, 
  Search, 
  Filter, 
  CreditCard, 
  Building, 
  User, 
  Calendar, 
  Plus, 
  RefreshCw, 
  Printer, 
  FileSpreadsheet,
  ArrowUpRight, 
  AlertTriangle, 
  Send, 
  BadgeAlert,
  Wallet,
  Tag,
  Info,
  Check,
  BarChart3,
  CalendarClock,
  Sparkles,
  ArrowDownRight,
  X,
  AlertCircle
} from 'lucide-react';
import { 
  ResponsiveContainer, 
  BarChart, 
  Bar, 
  XAxis, 
  YAxis, 
  Tooltip, 
  CartesianGrid, 
  Cell
} from 'recharts';
import { gasService } from '../services/gasService';
import {
  fetchCanonicalLedger,
  CanonicalDataMeta,
  invalidateCanonicalData,
  subscribeDataVersion
} from '../services/canonicalDataService';
import {
  formatKWD,
  isTransferType,
  matchBranch,
  parseReportRow,
  isAccrualType,
  isSettlementTransactionType,
  normalizeExcelDate
} from '../utils/format';
import {
  getKuwaitTodayISO,
  getKuwaitYearStartISO,
  formatKuwaitDateTime,
  hasMaxThreeDecimals,
  dedupeStringList
} from '../utils/kuwaitTime';
import { toFils, toKWD } from '../utils/money';
import {
  PayablesStatusFilter,
  filterPayableByStatus,
  computePayablesTotals
} from '../utils/payablesMath';
import { exportReportToExcel } from '../utils/excelExport';
import VoucherModal, { VoucherData } from './VoucherModal';

interface AccrualItem {
  id: string;
  rowIndex: number;
  date: string;
  branch: string;
  employee: string;
  category: string;
  description: string;
  amount: number;
  paidAmount: number;
  remainingAmount: number;
  status: 'Due' | 'PartiallyPaid' | 'Paid';
  vendorName: string;
  dueDate: string;
  type: string;
  rawRow: any;
}

interface AccrualLedgerProps {
  branches: string[];
  categories: string[];
  employees: string[];
  onRefresh: () => void;
}

export default function AccrualLedger({ branches, categories, employees, onRefresh }: AccrualLedgerProps) {
  const todayStr = getKuwaitTodayISO();
  const defaultStartDate = getKuwaitYearStartISO();

  const uniqueBranches = useMemo(() => dedupeStringList(branches), [branches]);
  const uniqueCategories = useMemo(() => dedupeStringList(categories), [categories]);
  const uniqueEmployees = useMemo(() => dedupeStringList(employees), [employees]);

  const [selectedBranch, setSelectedBranch] = useState<string>('All');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [selectedEmployeeFilter, setSelectedEmployeeFilter] = useState<string>('All');
  const [statusFilter, setStatusFilter] = useState<PayablesStatusFilter>('Outstanding');
  const [searchQuery, setSearchQuery] = useState<string>('');
  
  // Advanced Sort Options
  const [sortField, setSortField] = useState<'date' | 'amount' | 'remainingAmount' | 'vendorName'>('date');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  
  // Date Range Filters
  const [startDate, setStartDate] = useState<string>(defaultStartDate);
  const [endDate, setEndDate] = useState<string>(todayStr);
  const [enableDateFilter, setEnableDateFilter] = useState<boolean>(true);

  const [loading, setLoading] = useState<boolean>(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [dataMeta, setDataMeta] = useState<CanonicalDataMeta | null>(null);
  const [uiNotice, setUiNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [items, setItems] = useState<AccrualItem[]>([]);
  const [settledHistory, setSettledHistory] = useState<Record<string, number>>({});

  // Settlement Modal State
  const [selectedItemForSettlement, setSelectedItemForSettlement] = useState<AccrualItem | null>(null);
  const [settlementAmount, setSettlementAmount] = useState<string>('');
  const [settlementMethod, setSettlementMethod] = useState<string>('كاش (نقد)');
  const [settlementEmployee, setSettlementEmployee] = useState<string>('');
  const [settlementNotes, setSettlementNotes] = useState<string>('');
  const [settling, setSettling] = useState<boolean>(false);
  const [settlementSuccess, setSettlementSuccess] = useState<string | null>(null);
  const [settlementFormError, setSettlementFormError] = useState<string | null>(null);

  // Guarded Bulk Settlement Modal State
  const [isBulkConfirmOpen, setIsBulkConfirmOpen] = useState<boolean>(false);
  const [bulkAuditReason, setBulkAuditReason] = useState<string>('');

  // New Credit Purchase Modal State (no forced preselected branch/employee)
  const [isAddModalOpen, setIsAddModalOpen] = useState<boolean>(false);
  const [newItemData, setNewItemData] = useState({
    branch: '',
    employee: '',
    category: 'مشتريات',
    vendorName: '',
    amount: '',
    description: '',
    dueDate: '',
    type: 'Expense'
  });
  const [submittingNewItem, setSubmittingNewItem] = useState<boolean>(false);
  const [addFormError, setAddFormError] = useState<string | null>(null);

  // Load saved local settlements
  const [activeVoucher, setActiveVoucher] = useState<VoucherData | null>(null);
  const [isVoucherModalOpen, setIsVoucherModalOpen] = useState<boolean>(false);

  useEffect(() => {
    const savedSettlements = localStorage.getItem('kwd_accrual_settlements');
    if (savedSettlements) {
      try {
        setSettledHistory(JSON.parse(savedSettlements));
      } catch (e) {}
    }
  }, []);

  // Fetch all transactions from canonical data layer and extract Accrued/Credit items
  const fetchAccruals = async (forceRefresh = false) => {
    setLoading(true);
    setFetchError(null);
    try {
      const canonical = await fetchCanonicalLedger(
        {
          startDate: enableDateFilter ? startDate : '2020-01-01',
          endDate: enableDateFilter ? endDate : '2035-12-31'
        },
        forceRefresh
      );

      setDataMeta(canonical.meta);

      if (canonical.meta.source === 'unavailable') {
        setFetchError(canonical.meta.error || 'تعذر الاتصال بمصدر البيانات حالياً');
        setItems([]);
        return;
      }

      const rawRows = canonical.rawRows || [];
      const accruals: AccrualItem[] = [];
      const sheetsSettlementsFils: Record<string, number> = {};
      const keywordSettlements: { keyword: string; remainingFils: number }[] = [];

      // Pass 1: Identify all settlement transactions in Google Sheets and map their payments
      rawRows.forEach((rawRow: any) => {
        const pRow = parseReportRow(rawRow);
        const category = pRow.category.trim();
        const description = (pRow.description || '').trim();
        const expense = pRow.expense;

        const isSettlement =
          isSettlementTransactionType(pRow.type, category, description) ||
          /سداد|تسوية|سداد مشتريات|تسوية التزامات|تسديد|دفعة من|صافي مدفوع/i.test(`${category} ${description}`);

        if (isSettlement && expense > 0) {
          const expFils = toFils(expense);
          const refMatch = description.match(/ACCRUAL_REF:([^\s\]]+)/) || description.match(/REF:([^\s\]]+)/);
          if (refMatch && refMatch[1]) {
            const refId = refMatch[1];
            sheetsSettlementsFils[refId] = (sheetsSettlementsFils[refId] || 0) + expFils;
          }

          keywordSettlements.push({
            keyword: `${category} ${description}`.toLowerCase(),
            remainingFils: expFils
          });
        }
      });

      // Pass 2: Identify original Accrual / Deferred / Credit items (excluding settlements)
      rawRows.forEach((rawRow: any, index: number) => {
        const pRow = parseReportRow(rawRow);
        const date = normalizeExcelDate(pRow.date) || pRow.date;
        const branch = pRow.branch || 'عام';

        if (selectedBranch && selectedBranch !== 'All' && selectedBranch !== 'الكل' && !matchBranch(branch, selectedBranch)) return;

        const type = pRow.type;
        const category = pRow.category;
        const expense = pRow.expense;
        const income = pRow.income;
        const employee = pRow.employee;
        const description = pRow.description;

        if (isTransferType(type, category, description)) return;

        const combinedText = `${category} ${description}`;
        const isSettlementRow =
          isSettlementTransactionType(type, category, description) ||
          /سداد|تسوية|سداد مشتريات|تسوية التزامات|تسديد|دفعة من|صافي مدفوع/i.test(combinedText) ||
          /^دفع\s+/i.test(description) ||
          /^سداد\s+/i.test(description);

        if (isSettlementRow) return;

        const isAccrued = isAccrualType(type, category, description);

        if (isAccrued && (expense > 0 || income > 0)) {
          const originalAmount = expense > 0 ? expense : income;
          const originalFils = toFils(originalAmount);
          const itemId = pRow.id ? `id_${pRow.id}` : `row_${index}_${date}_${originalAmount}`;

          const isExplicitlyPaid = /تم السداد|مسدد|تم الدفع|مدفوع بالكامل|نقداً بالكامل|كاش مدفوع|مسددة/i.test(combinedText);

          let paidFromSheetsFils = sheetsSettlementsFils[itemId] || 0;

          if (paidFromSheetsFils === 0 && date) {
            Object.keys(sheetsSettlementsFils).forEach(refKey => {
              const amtStr = String(originalAmount);
              if (refKey.includes(date) && refKey.includes(amtStr)) {
                paidFromSheetsFils += sheetsSettlementsFils[refKey];
              }
            });
          }

          if (paidFromSheetsFils === 0) {
            const vendorLower = (employee || '').toLowerCase().trim();
            const descLower = description.toLowerCase().trim();

            for (const ks of keywordSettlements) {
              if (ks.remainingFils <= 0) continue;
              if (
                vendorLower.length > 3 &&
                ks.keyword.includes(vendorLower) &&
                descLower.length > 6 &&
                ks.keyword.includes(descLower.slice(0, 15))
              ) {
                const neededFils = Math.max(0, originalFils - paidFromSheetsFils);
                if (neededFils <= 0) break;
                const allocFils = Math.min(neededFils, ks.remainingFils);
                paidFromSheetsFils += allocFils;
                ks.remainingFils -= allocFils;
              }
            }
          }

          const paidFromLocalFils = toFils(
            settledHistory[itemId] || (pRow.id ? settledHistory[`row_${index}_${date}_${originalAmount}`] : 0) || 0
          );
          let paidFils = Math.max(paidFromSheetsFils, paidFromLocalFils);

          if (isExplicitlyPaid) {
            paidFils = Math.max(paidFils, originalFils);
          }

          // Cap paid amount at original liability to avoid negative balance drift
          paidFils = Math.min(paidFils, originalFils);
          const remainingFils = Math.max(0, originalFils - paidFils);

          let status: 'Due' | 'PartiallyPaid' | 'Paid' = 'Due';
          if (remainingFils === 0) {
            status = 'Paid';
          } else if (paidFils > 0) {
            status = 'PartiallyPaid';
          }

          let vendorName = employee || 'مورد / دائن غير مسمى';
          const vendorMatch = description.match(/(?:المورد|الشركة|الدائن|اسم المورد):\s*([^\n,]+)/);
          if (vendorMatch && vendorMatch[1]) {
            vendorName = vendorMatch[1].trim();
          }

          const dueDateMatch = description.match(/(?:تاريخ الاستحقاق):\s*(\d{4}-\d{2}-\d{2})/);
          const extractedDueDate = dueDateMatch?.[1] || date;

          accruals.push({
            id: itemId,
            rowIndex: index,
            date,
            branch,
            employee,
            category: category || 'آجل ومستحق',
            description,
            amount: toKWD(originalFils),
            paidAmount: toKWD(paidFils),
            remainingAmount: toKWD(remainingFils),
            status,
            vendorName,
            dueDate: extractedDueDate,
            type,
            rawRow
          });
        }
      });

      setItems(accruals);
    } catch (err: any) {
      console.error('Error fetching accruals:', err);
      setFetchError(err?.message || 'حدث خطأ أثناء جلب وتدقيق الالتزامات الآجلة');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAccruals(false);
    const unsub = subscribeDataVersion(() => fetchAccruals(false));
    return unsub;
  }, [selectedBranch, settledHistory, startDate, endDate, enableDateFilter]);

  // Filter-ready helper moved below filteredItems

  // Guarded Bulk Mark-All-Paid Confirmation
  const confirmBulkMarkAllAsPaid = () => {
    const targetItems = filteredItems.filter(i => toFils(i.remainingAmount) > 0);
    if (targetItems.length === 0) {
      setIsBulkConfirmOpen(false);
      return;
    }

    const updatedSettled = { ...settledHistory };
    let totalFilsMarked = 0;
    const affectedIds: string[] = [];

    targetItems.forEach(item => {
      updatedSettled[item.id] = item.amount;
      totalFilsMarked += toFils(item.remainingAmount);
      affectedIds.push(item.id);
    });

    setSettledHistory(updatedSettled);
    localStorage.setItem('kwd_accrual_settlements', JSON.stringify(updatedSettled));

    try {
      const existingAudit = JSON.parse(localStorage.getItem('kwd_accrual_bulk_audit') || '[]');
      const nextAudit = [
        {
          timestamp: formatKuwaitDateTime(new Date()),
          count: targetItems.length,
          totalKWD: toKWD(totalFilsMarked),
          reason: bulkAuditReason.trim() || 'تسوية أرشيفية مجمعة للبنود المعروضة',
          itemIds: affectedIds
        },
        ...(Array.isArray(existingAudit) ? existingAudit.slice(0, 49) : [])
      ];
      localStorage.setItem('kwd_accrual_bulk_audit', JSON.stringify(nextAudit));
    } catch {}

    setIsBulkConfirmOpen(false);
    setBulkAuditReason('');
    setUiNotice({
      type: 'success',
      text: `تم اعتبار ${targetItems.length} التزاماً بقيمة ${formatKWD(toKWD(totalFilsMarked))} د.ك مسددة في السجل المحلي مع توثيق عملية المراجعة.`
    });
  };

  // Handle Settlement Submission
  const handleSettle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItemForSettlement) return;
    setSettlementFormError(null);

    if (!settlementEmployee.trim()) {
      setSettlementFormError('يرجى تحديد الموظف / العهدة القائمة بالسداد لخصم المبلغ منها وتحديث الرصيد بدقة');
      return;
    }

    if (!hasMaxThreeDecimals(settlementAmount)) {
      setSettlementFormError('المبلغ يجب أن لا يتجاوز 3 خانات عشرية (فلس كويتي)');
      return;
    }

    const payVal = parseFloat(settlementAmount);
    const payFils = toFils(payVal);
    const remFils = toFils(selectedItemForSettlement.remainingAmount);

    if (isNaN(payVal) || payFils <= 0) {
      setSettlementFormError('يرجى إدخال مبلغ سداد صحيح أكبر من صفر');
      return;
    }

    if (payFils > remFils) {
      setSettlementFormError(`المبلغ المدخل (${formatKWD(payVal)} د.ك) يتجاوز الرصيد المتبقي (${formatKWD(selectedItemForSettlement.remainingAmount)} د.ك)`);
      return;
    }

    setSettling(true);
    setSettlementSuccess(null);

    try {
      const originalMonth = selectedItemForSettlement.date ? selectedItemForSettlement.date.slice(0, 7) : '';
      const payingEmployee = settlementEmployee.trim();
      const normalizedPay = toKWD(payFils);
      const newPaymentTrans = {
        date: getKuwaitTodayISO(),
        type: 'Expense',
        branch: selectedItemForSettlement.branch,
        category: 'سداد مشتريات آجلة ومستحقات (تسوية التزامات)',
        employee: payingEmployee,
        amount: normalizedPay,
        linkedAccrualId: selectedItemForSettlement.id,
        isSettlement: true,
        description: `[سداد مستحقات/آجل - ACCRUAL_REF:${selectedItemForSettlement.id}] [تخص شهر ${originalMonth}] سداد ${settlementMethod} للبند: [${selectedItemForSettlement.category}] - ${selectedItemForSettlement.description}. ${settlementNotes ? 'ملاحظة: ' + settlementNotes : ''}`
      };

      const res = await gasService.addTransaction(newPaymentTrans);

      if (res && res.success) {
        const newPaidKWD = toKWD(toFils(selectedItemForSettlement.paidAmount || 0) + payFils);
        const updatedSettled = {
          ...settledHistory,
          [selectedItemForSettlement.id]: newPaidKWD
        };

        setSettledHistory(updatedSettled);
        localStorage.setItem('kwd_accrual_settlements', JSON.stringify(updatedSettled));
        invalidateCanonicalData();

        setSettlementSuccess(`تم تسديد مبلغ ${formatKWD(normalizedPay)} د.ك بنجاح وتسجيل عملية الصرف بالمستندات!`);
        setTimeout(() => {
          setSelectedItemForSettlement(null);
          setSettlementSuccess(null);
          setSettlementFormError(null);
          setSettlementAmount('');
          setSettlementNotes('');
          onRefresh();
        }, 1500);
      } else {
        setSettlementFormError('حدث خطأ أثناء حفظ عملية السداد: ' + (res?.error || 'يرجى المحاولة لاحقاً'));
      }
    } catch (err) {
      console.error('Error settling accrual:', err);
      setSettlementFormError('تعذر الاتصال بخدمة الحفظ أثناء تنفيذ السداد');
    } finally {
      setSettling(false);
    }
  };

  // Add new Credit Purchase
  const handleAddNewCreditPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddFormError(null);

    if (!newItemData.branch.trim()) {
      setAddFormError('يرجى اختيار الفرع المعني بالالتزام');
      return;
    }
    if (!newItemData.employee.trim()) {
      setAddFormError('يرجى اختيار الموظف المسؤول عن المتابعة');
      return;
    }
    if (!newItemData.vendorName.trim()) {
      setAddFormError('يرجى إدخال اسم المورد أو الجهة الدائنة');
      return;
    }
    if (!hasMaxThreeDecimals(newItemData.amount)) {
      setAddFormError('المبلغ يجب أن يكون رقماً موجباً بحد أقصى 3 خانات عشرية (فلس)');
      return;
    }
    const parsedAmt = parseFloat(newItemData.amount);
    if (isNaN(parsedAmt) || toFils(parsedAmt) <= 0) {
      setAddFormError('يرجى إدخال مبلغ إجمالي صحيح أكبر من صفر');
      return;
    }
    if (!newItemData.description.trim()) {
      setAddFormError('يرجى كتابة البيان والتفاصيل');
      return;
    }

    setSubmittingNewItem(true);
    try {
      const fullDescription = `[مستحق/آجل] ${newItemData.description.trim()} ${newItemData.vendorName ? '- المورد/الدائن: ' + newItemData.vendorName.trim() : ''} ${newItemData.dueDate ? '- تاريخ الاستحقاق: ' + newItemData.dueDate : ''}`;

      const res = await gasService.addTransaction({
        date: getKuwaitTodayISO(),
        type: newItemData.type,
        branch: newItemData.branch,
        category: `${newItemData.category} (آجل/مستحق)`,
        employee: newItemData.employee,
        vendorName: newItemData.vendorName.trim(),
        amount: toKWD(toFils(parsedAmt)),
        description: fullDescription
      });

      if (res && res.success) {
        invalidateCanonicalData();
        setIsAddModalOpen(false);
        setAddFormError(null);
        setNewItemData({
          branch: '',
          employee: '',
          category: 'مشتريات',
          vendorName: '',
          amount: '',
          description: '',
          dueDate: '',
          type: 'Expense'
        });
        setUiNotice({ type: 'success', text: 'تم تسجيل الفاتورة والالتزام الآجل بنجاح.' });
        fetchAccruals(true);
        onRefresh();
      } else {
        setAddFormError('فشل إضافة المشتريات الآجلة: ' + (res?.error || 'خطأ غير معروف'));
      }
    } catch (e: any) {
      console.error('Error adding credit purchase:', e);
      setAddFormError(e?.message || 'حدث خطأ أثناء الاتصال بالخادم');
    } finally {
      setSubmittingNewItem(false);
    }
  };

  // Reset all filters to default state
  const handleResetFilters = () => {
    setSelectedBranch('All');
    setSelectedCategory('All');
    setSelectedEmployeeFilter('All');
    setStatusFilter('All');
    setSearchQuery('');
    setSortField('date');
    setSortOrder('desc');
  };

  // Toggle table header sort
  const handleHeaderSort = (field: 'date' | 'amount' | 'remainingAmount' | 'vendorName') => {
    if (sortField === field) {
      setSortOrder(prev => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortOrder('desc');
    }
  };

  // Filter and Sort items with memoization
  const filteredItems = useMemo(() => {
    let result = items.filter(item => {
      if (selectedCategory !== 'All' && !item.category.includes(selectedCategory)) return false;
      if (!filterPayableByStatus(item.status, item.remainingAmount, statusFilter)) return false;

      if (selectedEmployeeFilter !== 'All') {
        const selEmp = selectedEmployeeFilter.trim().toLowerCase();
        const itemEmp = (item.employee || '').trim().toLowerCase();
        if (itemEmp !== selEmp) return false;
      }

      if (searchQuery.trim() !== '') {
        const q = searchQuery.toLowerCase().trim();
        const matchCat = item.category.toLowerCase().includes(q);
        const matchDesc = item.description.toLowerCase().includes(q);
        const matchVendor = item.vendorName.toLowerCase().includes(q);
        const matchEmp = item.employee.toLowerCase().includes(q);
        const matchBranch = item.branch.toLowerCase().includes(q);
        const matchAmount = item.amount.toString().includes(q);
        const matchRemaining = item.remainingAmount.toString().includes(q);
        return matchCat || matchDesc || matchVendor || matchEmp || matchBranch || matchAmount || matchRemaining;
      }

      return true;
    });

    result.sort((a, b) => {
      let comparison = 0;
      if (sortField === 'date') {
        const timeA = Date.parse(a.dueDate || a.date) || 0;
        const timeB = Date.parse(b.dueDate || b.date) || 0;
        comparison = timeA - timeB;
      } else if (sortField === 'amount') {
        comparison = toFils(a.amount) - toFils(b.amount);
      } else if (sortField === 'remainingAmount') {
        comparison = toFils(a.remainingAmount) - toFils(b.remainingAmount);
      } else if (sortField === 'vendorName') {
        comparison = a.vendorName.localeCompare(b.vendorName, 'ar');
      }

      return sortOrder === 'asc' ? comparison : -comparison;
    });

    return result;
  }, [items, selectedCategory, statusFilter, selectedEmployeeFilter, searchQuery, sortField, sortOrder]);

  const dueVisibleSummary = useMemo(() => {
    const dueRows = filteredItems.filter(i => toFils(i.remainingAmount) > 0);
    const totalFils = dueRows.reduce((s, r) => s + toFils(r.remainingAmount), 0);
    return { rows: dueRows, count: dueRows.length, totalKWD: toKWD(totalFils) };
  }, [filteredItems]);

  // True headline KPI totals ALWAYS compute across ALL obligations (including Due + PartiallyPaid)
  // and NEVER shrink silently when statusFilter changes; filter-scoped metrics are tracked separately.
  const { trueTotals, filteredTotals } = useMemo(
    () => computePayablesTotals(items, filteredItems),
    [items, filteredItems]
  );

  const statusFilterLabel = useMemo(() => {
    switch (statusFilter) {
      case 'Outstanding':
        return 'القائمة المستحقة (غير مسدد + مسدد جزئياً)';
      case 'Due':
        return 'غير مسددة فقط';
      case 'PartiallyPaid':
        return 'مسددة جزئياً فقط';
      case 'Paid':
        return 'مسددة بالكامل فقط';
      default:
        return 'كافة الحالات';
    }
  }, [statusFilter]);

  const hasFilterNarrowing = items.length !== filteredItems.length;

  const [timelineTab, setTimelineTab] = useState<'chart' | 'timeline' | 'vendors'>('chart');

  // Cash planning & current month due commitments timeline logic (Kuwait timezone + integer Fils)
  const cashPlanningData = useMemo(() => {
    const kwToday = getKuwaitTodayISO();
    const [curYearStr, curMonthStr, curDayStr] = kwToday.split('-');
    const curYear = Number(curYearStr);
    const curMonthIdx = Number(curMonthStr) - 1;
    const curDay = Number(curDayStr);

    const dueItems = items.filter(i => toFils(i.remainingAmount) > 0);

    const weeklyFils = [0, 0, 0, 0];
    const weeklyDistribution = [
      { weekName: 'الأسبوع الأول (1-7)', shortLabel: 'الأسبوع 1', totalDue: 0, itemsCount: 0, color: '#f59e0b' },
      { weekName: 'الأسبوع الثاني (8-14)', shortLabel: 'الأسبوع 2', totalDue: 0, itemsCount: 0, color: '#ef4444' },
      { weekName: 'الأسبوع الثالث (15-21)', shortLabel: 'الأسبوع 3', totalDue: 0, itemsCount: 0, color: '#3b82f6' },
      { weekName: 'الأسبوع الرابع واللاحق (22+)', shortLabel: 'الأسبوع 4+', totalDue: 0, itemsCount: 0, color: '#10b981' },
    ];

    let currentMonthDueFils = 0;
    let next7DaysDueFils = 0;
    let overdueDueFils = 0;

    const todayTs = Date.UTC(curYear, curMonthIdx, curDay);
    const next7DaysTs = todayTs + 7 * 24 * 60 * 60 * 1000;

    dueItems.forEach(item => {
      const itemDateStr = normalizeExcelDate(item.dueDate || item.date) || (item.dueDate || item.date);
      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(itemDateStr || '');
      if (!m) return;

      const itemYear = Number(m[1]);
      const itemMonthIdx = Number(m[2]) - 1;
      const itemDay = Number(m[3]);
      const itemTs = Date.UTC(itemYear, itemMonthIdx, itemDay);
      const remFils = toFils(item.remainingAmount);

      if (itemTs < todayTs) {
        overdueDueFils += remFils;
      }

      if (itemTs >= todayTs && itemTs <= next7DaysTs) {
        next7DaysDueFils += remFils;
      }

      if (itemYear === curYear && itemMonthIdx === curMonthIdx) {
        currentMonthDueFils += remFils;

        if (itemDay <= 7) {
          weeklyFils[0] += remFils;
          weeklyDistribution[0].itemsCount += 1;
        } else if (itemDay <= 14) {
          weeklyFils[1] += remFils;
          weeklyDistribution[1].itemsCount += 1;
        } else if (itemDay <= 21) {
          weeklyFils[2] += remFils;
          weeklyDistribution[2].itemsCount += 1;
        } else {
          weeklyFils[3] += remFils;
          weeklyDistribution[3].itemsCount += 1;
        }
      }
    });

    weeklyDistribution.forEach((w, idx) => {
      w.totalDue = toKWD(weeklyFils[idx]);
    });

    const sortedDueItems = [...dueItems].sort((a, b) => {
      const tsA = Date.parse(a.dueDate || a.date) || 0;
      const tsB = Date.parse(b.dueDate || b.date) || 0;
      return tsA - tsB;
    });

    const vendorMap: Record<string, { vendorName: string; remainingFils: number; count: number; branch: string }> = {};
    dueItems.forEach(item => {
      const v = item.vendorName || 'غير محدد';
      if (!vendorMap[v]) {
        vendorMap[v] = { vendorName: v, remainingFils: 0, count: 0, branch: item.branch };
      }
      vendorMap[v].remainingFils += toFils(item.remainingAmount);
      vendorMap[v].count += 1;
    });

    const topVendorsDue = Object.values(vendorMap)
      .map(v => ({
        vendorName: v.vendorName,
        remainingAmount: toKWD(v.remainingFils),
        count: v.count,
        branch: v.branch
      }))
      .sort((a, b) => toFils(b.remainingAmount) - toFils(a.remainingAmount));

    return {
      currentMonthTotalDue: toKWD(currentMonthDueFils),
      next7DaysTotalDue: toKWD(next7DaysDueFils),
      overdueTotalDue: toKWD(overdueDueFils),
      weeklyDistribution,
      sortedDueItems,
      topVendorsDue
    };
  }, [items]);

  const handleExportAccrualsExcel = () => {
    if (loading || dataMeta?.source === 'unavailable') return;
    const fileName = `دفتر_المشتريات_والالتزامات_الآجلة_${selectedBranch}_${statusFilter}`;

    const headers = [
      'التاريخ',
      'الفرع',
      'اسم المورد / الجهة الدائنة',
      'التصنيف / البند',
      'البيان والتفاصيل الشاملة',
      'المبلغ الأصلي (د.ك)',
      'المسدد بالفعل (د.ك)',
      'الرصيد المتبقي (د.ك)',
      'حالة السداد'
    ];

    const rows = filteredItems.map(item => [
      item.date,
      item.branch,
      item.vendorName,
      item.category,
      item.description,
      item.amount,
      item.paidAmount,
      item.remainingAmount,
      item.status === 'Paid' ? 'مسدد بالكامل' : item.status === 'PartiallyPaid' ? 'مسدد جزئياً' : 'غير مسدد (مستحق)'
    ]);

    const vendorMap: Record<string, { count: number; totalAmountFils: number; totalRemainingFils: number }> = {};
    filteredItems.forEach(item => {
      const v = item.vendorName || 'غير محدد';
      if (!vendorMap[v]) vendorMap[v] = { count: 0, totalAmountFils: 0, totalRemainingFils: 0 };
      vendorMap[v].count += 1;
      vendorMap[v].totalAmountFils += toFils(item.amount);
      vendorMap[v].totalRemainingFils += toFils(item.remainingAmount);
    });

    const vendorRows = Object.entries(vendorMap).map(([vendor, stat]) => [
      vendor,
      stat.count,
      toKWD(stat.totalAmountFils),
      toKWD(stat.totalRemainingFils),
      stat.totalRemainingFils === 0 ? 'مكتمل السداد' : 'يوجد مستحقات قائمة'
    ]);

    exportReportToExcel({
      fileName,
      sheetName: 'دفتر المستحقات التفصيلي',
      reportTitle: 'دفتر المشتريات الآجلة والالتزامات المستحقة التفصيلي',
      subtitle: `الفرع: ${selectedBranch} | فلتر الجدول: ${statusFilterLabel} | تاريخ التصدير: ${formatKuwaitDateTime(new Date())}`,
      summaryCards: [
        { label: 'إجمالي المتبقي المستحق الحقيقي (غير مسدد + مسدد جزئياً)', value: trueTotals.totalRemaining },
        { label: 'إجمالي المستحقات المسجلة (كافة الحالات)', value: trueTotals.totalAccrued },
        { label: 'إجمالي المسدد بالفعل (كافة الحالات)', value: trueTotals.totalPaid },
        { label: 'عدد الالتزامات القائمة (غير مسدد + مسدد جزئياً)', value: `${trueTotals.outstandingCount} التزام (${trueTotals.unpaidCount} غير مسدد + ${trueTotals.partiallyPaidCount} جزئي)` },
        { label: `المتبقي ضمن الفلتر المعروض (${filteredItems.length} صف)`, value: filteredTotals.totalRemaining },
      ],
      headers,
      rows,
      totalsRow: [
        `المجموع الإجمالي للصفوف المعروضة (${filteredItems.length})`,
        '-',
        '-',
        '-',
        '-',
        filteredTotals.totalAccrued,
        filteredTotals.totalPaid,
        filteredTotals.totalRemaining,
        '-'
      ],
      sections: [
        {
          title: 'جدول ملخص المشتريات والالتزامات حسب المورد والجهة الدائنة (حسب الفلتر المعروض)',
          headers: ['اسم المورد / الشركة', 'عدد الفواتير', 'إجمالي مشتريات المورد (د.ك)', 'المتبقي المستحق للمورد (د.ك)', 'موقف السداد'],
          rows: vendorRows,
          totalsRow: [
            'المجموع الكلي للموردين (ضمن الفلتر)',
            filteredItems.length,
            filteredTotals.totalAccrued,
            filteredTotals.totalRemaining,
            '-'
          ]
        }
      ]
    });
  };

  const isDataUnavailable = loading || dataMeta?.source === 'unavailable';

  return (
    <div className="space-y-6 md:space-y-8 pb-20 min-w-0 max-w-full overflow-x-hidden">
      
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 md:gap-6 border-b border-slate-200 pb-6 no-print min-w-0">
        <div className="space-y-2 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="px-2.5 py-0.5 bg-amber-50 text-amber-800 text-xs font-bold rounded-md border border-amber-200">
              Accounts Payable & Accruals
            </span>
            {dataMeta && (
              <span className={`px-2.5 py-0.5 text-[11px] font-bold rounded-md border flex items-center gap-1.5 ${
                dataMeta.source === 'google_sheets' || dataMeta.source === 'express_server'
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : dataMeta.source === 'cache'
                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                  : 'bg-rose-50 text-rose-800 border-rose-200'
              }`}>
                <span className={`w-2 h-2 rounded-full ${
                  dataMeta.source === 'google_sheets' || dataMeta.source === 'express_server'
                    ? 'bg-emerald-500'
                    : dataMeta.source === 'cache'
                    ? 'bg-amber-500'
                    : 'bg-rose-500'
                }`} />
                <span>{dataMeta.sourceLabelAr}</span>
                <span className="bidi-ltr" dir="ltr">({dataMeta.rowCount ?? 0} سجل • {dataMeta.asOf || formatKuwaitDateTime(dataMeta.asOfIso)})</span>
              </span>
            )}
          </div>
          <h2 className="text-[clamp(1.35rem,2.4vw,1.95rem)] font-black text-slate-900 tracking-tight leading-snug">
            دفتر المشتريات الآجلة والالتزامات المستحقة
          </h2>
          <p className="text-slate-500 font-medium text-xs leading-relaxed max-w-2xl">
            سجل مالي متكامل لربط فواتير الشراء والخدمات الآجلة، متابعة المستحقات للدائنين والموردين، وتوثيق التسديدات بشكل دقيق.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            onClick={() => window.print()}
            disabled={isDataUnavailable}
            className="flex items-center gap-2 px-4 min-h-[40px] bg-white border-2 border-slate-900 hover:bg-slate-900 hover:text-white disabled:opacity-40 disabled:pointer-events-none text-slate-900 rounded-xl font-bold text-xs transition-all shadow-sm cursor-pointer whitespace-nowrap"
          >
            <Printer size={16} />
            طباعة الكشف المعتمد
          </button>

          <button
            onClick={handleExportAccrualsExcel}
            disabled={isDataUnavailable}
            className="flex items-center gap-2 px-4 min-h-[40px] bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 disabled:pointer-events-none text-white rounded-xl font-bold text-xs transition-all shadow-sm cursor-pointer whitespace-nowrap"
          >
            <FileSpreadsheet size={16} />
            تصدير إلى إكسيل (Excel)
          </button>

          <button
            onClick={() => {
              setAddFormError(null);
              setIsAddModalOpen(true);
            }}
            disabled={loading}
            className="flex items-center gap-2 px-4 min-h-[40px] bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white rounded-xl font-bold text-xs transition-all shadow-sm cursor-pointer whitespace-nowrap"
          >
            <Plus size={16} />
            إضافة مشتريات/مصاريف آجلة
          </button>

          <button
            onClick={() => fetchAccruals(true)}
            disabled={loading}
            className="flex items-center gap-2 px-4 min-h-[40px] bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-bold text-xs transition-all cursor-pointer border border-slate-200 whitespace-nowrap"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            تحديث البيانات
          </button>
        </div>
      </div>

      {/* Inline UI Notification Banner */}
      {uiNotice && (
        <div className={`p-4 rounded-2xl border-2 flex items-center justify-between gap-3 no-print ${
          uiNotice.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-rose-50 border-rose-200 text-rose-900'
        }`}>
          <div className="flex items-center gap-2.5 text-xs font-bold">
            {uiNotice.type === 'success' ? <CheckCircle2 size={18} className="text-emerald-600 shrink-0" /> : <AlertCircle size={18} className="text-rose-600 shrink-0" />}
            <span>{uiNotice.text}</span>
          </div>
          <button
            onClick={() => setUiNotice(null)}
            className="p-1.5 rounded-lg hover:bg-black/5 text-slate-500 cursor-pointer"
            aria-label="إغلاق التنبيه"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Fetch Error Banner with Retry */}
      {fetchError && (
        <div className="p-5 bg-rose-50 border-2 border-rose-300 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 no-print">
          <div className="flex items-center gap-3 text-rose-900">
            <AlertTriangle size={20} className="text-rose-600 shrink-0" />
            <div>
              <p className="text-xs font-black">فشل تحميل سجل الالتزامات والمشتريات الآجلة</p>
              <p className="text-xs font-medium text-rose-700">{fetchError}</p>
            </div>
          </div>
          <button
            onClick={() => fetchAccruals(true)}
            className="px-4 min-h-[40px] bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-bold text-xs flex items-center gap-2 cursor-pointer shrink-0"
          >
            <RefreshCw size={14} />
            إعادة المحاولة
          </button>
        </div>
      )}

      {/* Due Amounts Reminder Alert Banner */}
      <div className="bg-gradient-to-r from-amber-500/10 via-amber-50 to-rose-50 border-2 border-amber-200 rounded-3xl p-5 md:p-6 shadow-sm space-y-4 relative overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="p-3 bg-amber-500 text-white rounded-2xl shadow-md shrink-0 mt-0.5">
              <BadgeAlert size={22} className={loading ? '' : 'animate-pulse'} />
            </div>
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-black text-slate-900">
                  تذكير عاجل بالمستحقات المالية والديون القائمة
                </h3>
                <span className={`px-2.5 py-0.5 rounded-full font-bold text-[10px] border flex items-center gap-1 ${
                  loading
                    ? 'bg-slate-100 text-slate-700 border-slate-300'
                    : dataMeta?.source === 'google_sheets' || dataMeta?.source === 'express_server'
                    ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                    : dataMeta?.source === 'unavailable'
                    ? 'bg-rose-100 text-rose-800 border-rose-200'
                    : 'bg-amber-100 text-amber-800 border-amber-200'
                }`}>
                  <CheckCircle2 size={12} /> {loading ? 'جاري المزامنة...' : (dataMeta?.sourceLabelAr || 'وضع المزامنة')}
                </span>
              </div>
              <p className="text-xs font-bold text-slate-600 leading-relaxed">
                {loading ? (
                  'جاري تحميل وتدقيق الفواتير والمستحقات القائمة من المصدر...'
                ) : dataMeta?.source === 'unavailable' && items.length === 0 ? (
                  'تعذر جلب الالتزامات المستحقة من المصدر — يرجى الضغط على إعادة المحاولة أعلاه.'
                ) : (
                  <>
                    يوجد حالياً <strong className="text-amber-800 font-black bidi-ltr" dir="ltr">{trueTotals.outstandingCount}</strong> التزاماً قائماً (
                    <span className="bidi-ltr" dir="ltr">{trueTotals.unpaidCount}</span> غير مسدد بقيمة{' '}
                    <span className="font-mono bidi-ltr" dir="ltr">{formatKWD(trueTotals.unpaidRemaining)}</span> +{' '}
                    <span className="bidi-ltr" dir="ltr">{trueTotals.partiallyPaidCount}</span> مسدد جزئياً متبقٍ{' '}
                    <span className="font-mono bidi-ltr" dir="ltr">{formatKWD(trueTotals.partialRemaining)}</span>) بإجمالي متبقٍ{' '}
                    <strong className="text-rose-700 font-mono font-black bidi-ltr" dir="ltr">{formatKWD(trueTotals.totalRemaining)} د.ك</strong>.
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => setStatusFilter('Outstanding')}
              disabled={isDataUnavailable}
              className="px-4 min-h-[40px] bg-amber-600 hover:bg-amber-700 disabled:opacity-40 disabled:pointer-events-none text-white rounded-xl font-black text-xs transition-all shadow-md active:scale-95 cursor-pointer flex items-center gap-1.5 whitespace-nowrap"
            >
              <Filter size={14} />
              <span>عرض كافة المستحقات القائمة (غير مسدد + جزئي)</span>
            </button>
          </div>
        </div>
      </div>

      {/* KPI Stats Banner (Always reflects TRUE Portfolio Totals; never drops to 0 on statusFilter or loading) */}
      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map(idx => (
            <div key={idx} className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3 animate-pulse">
              <div className="h-4 w-1/2 bg-slate-200 rounded" />
              <div className="h-7 w-2/3 bg-slate-200 rounded" />
              <div className="h-3 w-3/4 bg-slate-100 rounded" />
            </div>
          ))}
        </div>
      ) : dataMeta?.source === 'unavailable' && items.length === 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            'إجمالي المستحقات المسجلة',
            'إجمالي المسدد بالفعل',
            'إجمالي المتبقي المستحق القائم',
            'الالتزامات القائمة (غير مسدد + جزئي)'
          ].map((lbl, idx) => (
            <div key={idx} className="bg-white border border-rose-200 rounded-2xl p-5 shadow-sm space-y-2 min-w-0">
              <span className="text-xs font-bold text-rose-700 block">{lbl}</span>
              <div className="text-[clamp(1.25rem,2vw,1.6rem)] font-extrabold font-mono text-slate-400 bidi-ltr" dir="ltr">—</div>
              <p className="text-[11px] font-bold text-rose-600">غير متاح — تعذر الاتصال بالمصدر</p>
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-2 min-w-0">
            <div className="flex justify-between items-center gap-2">
              <span className="text-xs font-bold text-slate-600">إجمالي المستحقات المسجلة (كافة الحالات)</span>
              <div className="p-2 bg-amber-50 text-amber-600 rounded-lg border border-amber-100 shrink-0">
                <ShieldAlert size={16} />
              </div>
            </div>
            <div>
              <div className="text-[clamp(1.25rem,2vw,1.6rem)] font-extrabold font-mono text-slate-900 bidi-ltr" dir="ltr">
                {formatKWD(trueTotals.totalAccrued)} <span className="text-xs text-slate-400 font-sans">د.ك</span>
              </div>
              <p className="text-[11px] font-medium text-slate-500 mt-0.5">
                إجمالي <span className="font-mono font-bold bidi-ltr">{trueTotals.totalCount}</span> التزام مسجل ضمن الفترة
              </p>
              {hasFilterNarrowing && (
                <p className="text-[10px] font-bold text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200 mt-1 w-fit">
                  ضمن الفلتر المعروض فقط ({filteredTotals.rowCount} صف): <span className="font-mono bidi-ltr">{formatKWD(filteredTotals.totalAccrued)} د.ك</span>
                </p>
              )}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-2 min-w-0">
            <div className="flex justify-between items-center gap-2">
              <span className="text-xs font-bold text-slate-600">إجمالي المسدد بالفعل (كافة الحالات)</span>
              <div className="p-2 bg-emerald-50 text-emerald-600 rounded-lg border border-emerald-100 shrink-0">
                <CheckCircle2 size={16} />
              </div>
            </div>
            <div>
              <div className="text-[clamp(1.25rem,2vw,1.6rem)] font-extrabold font-mono text-emerald-600 bidi-ltr" dir="ltr">
                {formatKWD(trueTotals.totalPaid)} <span className="text-xs text-emerald-500/70 font-sans">د.ك</span>
              </div>
              <p className="text-[11px] font-medium text-slate-500 mt-0.5">
                <span className="font-mono font-bold bidi-ltr">{trueTotals.paidCount}</span> مكتمل السداد • <span className="font-mono font-bold bidi-ltr">{trueTotals.partiallyPaidCount}</span> مسدد جزئياً
              </p>
              {hasFilterNarrowing && (
                <p className="text-[10px] font-bold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200 mt-1 w-fit">
                  المسدد ضمن الفلتر المعروض: <span className="font-mono bidi-ltr">{formatKWD(filteredTotals.totalPaid)} د.ك</span>
                </p>
              )}
            </div>
          </div>

          <div className="bg-white border-2 border-rose-200 rounded-2xl p-5 shadow-sm space-y-2 min-w-0">
            <div className="flex justify-between items-center gap-2">
              <span className="text-xs font-black text-rose-900">إجمالي المتبقي المستحق القائم</span>
              <div className="p-2 bg-rose-50 text-rose-600 rounded-lg border border-rose-100 shrink-0">
                <Wallet size={16} />
              </div>
            </div>
            <div>
              <div className="text-[clamp(1.25rem,2vw,1.6rem)] font-extrabold font-mono text-rose-600 bidi-ltr" dir="ltr">
                {formatKWD(trueTotals.totalRemaining)} <span className="text-xs text-rose-400 font-sans">د.ك</span>
              </div>
              <p className="text-[11px] font-bold text-slate-600 mt-0.5">
                غير مسدد: <span className="font-mono text-amber-800 bidi-ltr">{formatKWD(trueTotals.unpaidRemaining)}</span> + مسدد جزئياً: <span className="font-mono text-blue-700 bidi-ltr">{formatKWD(trueTotals.partialRemaining)} د.ك</span>
              </p>
              {hasFilterNarrowing && (
                <p className="text-[10px] font-bold text-rose-800 bg-rose-50 px-2 py-0.5 rounded border border-rose-200 mt-1 w-fit">
                  ضمن الفلتر المعروض ({statusFilterLabel}): <span className="font-mono bidi-ltr">{formatKWD(filteredTotals.totalRemaining)} د.ك</span>
                </p>
              )}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-2 min-w-0">
            <div className="flex justify-between items-center gap-2">
              <span className="text-xs font-bold text-slate-600">الالتزامات القائمة (غير مسدد + جزئي)</span>
              <div className="p-2 bg-slate-100 text-slate-700 rounded-lg border border-slate-200 shrink-0">
                <Clock size={16} />
              </div>
            </div>
            <div>
              <div className="text-[clamp(1.25rem,2vw,1.6rem)] font-extrabold font-mono text-slate-900 bidi-ltr" dir="ltr">
                {trueTotals.outstandingCount} <span className="text-xs text-slate-400 font-sans">التزام</span>
              </div>
              <p className="text-[11px] font-bold text-slate-600 mt-0.5">
                <span className="font-mono text-amber-800 bidi-ltr">{trueTotals.unpaidCount}</span> غير مسدد • <span className="font-mono text-blue-700 bidi-ltr">{trueTotals.partiallyPaidCount}</span> مسدد جزئياً
              </p>
              <p className="text-[10px] font-bold text-slate-500 mt-1">
                المعروض بالجدول ({statusFilterLabel}): <span className="font-mono text-slate-900 bidi-ltr">{filteredItems.length}</span> صف
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Cash Planning & Due Commitments Timeline View Section */}
      <div className="bg-white border-2 border-slate-900 rounded-[2.5rem] p-6 md:p-8 shadow-md space-y-6 relative overflow-hidden no-print">
        {/* Decorative background glow */}
        <div className="absolute -top-24 -left-24 w-72 h-72 bg-amber-500/10 rounded-full blur-3xl pointer-events-none"></div>

        {/* Section Header with Tabs */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-100 pb-5">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="px-2.5 py-0.5 bg-amber-100 text-amber-900 rounded-md font-bold text-[10px] flex items-center gap-1">
                <Sparkles size={12} /> تخطيط التدفقات النقدية الخارجية
              </span>
              <h3 className="text-lg font-black text-slate-900 flex items-center gap-2">
                <CalendarClock size={20} className="text-amber-600" />
                الجدول الزمني ومخطط الالتزامات المستحقة (Cash Flow Timeline)
              </h3>
            </div>
            <p className="text-xs text-slate-500 font-medium">
              توزيع زمني دقيق للمستحقات والالتزامات خلال الشهر الجاري لتسهيل التخطيط النقدي وتجنب انقطاع السيولة.
            </p>
          </div>

          {/* Sub Tab Switches */}
          <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1.5 rounded-2xl border border-slate-200/80 shrink-0 self-start lg:self-auto">
            <button
              onClick={() => setTimelineTab('chart')}
              className={`flex items-center gap-1.5 px-4 min-h-[40px] rounded-xl text-xs font-black transition-all cursor-pointer ${
                timelineTab === 'chart'
                  ? 'bg-amber-500 text-slate-950 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/50'
              }`}
            >
              <BarChart3 size={15} />
              <span>رسم بياني أسبوعي</span>
            </button>

            <button
              onClick={() => setTimelineTab('timeline')}
              className={`flex items-center gap-1.5 px-4 min-h-[40px] rounded-xl text-xs font-black transition-all cursor-pointer ${
                timelineTab === 'timeline'
                  ? 'bg-amber-500 text-slate-950 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/50'
              }`}
            >
              <CalendarClock size={15} />
              <span>الجدول الزمني التفصيلي ({isDataUnavailable ? '...' : cashPlanningData.sortedDueItems.length})</span>
            </button>

            <button
              onClick={() => setTimelineTab('vendors')}
              className={`flex items-center gap-1.5 px-4 min-h-[40px] rounded-xl text-xs font-black transition-all cursor-pointer ${
                timelineTab === 'vendors'
                  ? 'bg-amber-500 text-slate-950 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/50'
              }`}
            >
              <User size={15} />
              <span>حسب الموردين والجهات ({isDataUnavailable ? '...' : cashPlanningData.topVendorsDue.length})</span>
            </button>
          </div>
        </div>

        {/* Quick Summary Highlights for Cash Planning */}
        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {[0, 1, 2].map(idx => (
              <div key={idx} className="p-4 bg-slate-50 border border-slate-200 rounded-2xl animate-pulse space-y-2">
                <div className="h-3 w-1/2 bg-slate-200 rounded" />
                <div className="h-6 w-2/3 bg-slate-300 rounded" />
              </div>
            ))}
          </div>
        ) : dataMeta?.source === 'unavailable' && items.length === 0 ? (
          <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs font-bold text-rose-700 text-center">
            تعذر عرض تخطيط السيولة الأسبوعي لأن تحميل البيانات من المصدر غير متاح حالياً.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="p-4 bg-amber-50/70 border border-amber-200/80 rounded-2xl flex items-center justify-between gap-2 min-w-0">
              <div className="space-y-1 min-w-0">
                <span className="text-[11px] font-extrabold text-amber-900">مستحقات الشهر الجاري:</span>
                <p className="text-xl font-black font-mono text-amber-950 bidi-ltr" dir="ltr">
                  {formatKWD(cashPlanningData.currentMonthTotalDue)} <span className="text-xs font-sans">د.ك</span>
                </p>
              </div>
              <div className="p-2.5 bg-amber-500 text-white rounded-xl shadow-sm shrink-0">
                <Calendar size={18} />
              </div>
            </div>

            <div className="p-4 bg-rose-50/70 border border-rose-200/80 rounded-2xl flex items-center justify-between gap-2 min-w-0">
              <div className="space-y-1 min-w-0">
                <span className="text-[11px] font-extrabold text-rose-900">مستحقة الخصم (خلال 7 أيام):</span>
                <p className="text-xl font-black font-mono text-rose-950 bidi-ltr" dir="ltr">
                  {formatKWD(cashPlanningData.next7DaysTotalDue)} <span className="text-xs font-sans">د.ك</span>
                </p>
              </div>
              <div className="p-2.5 bg-rose-600 text-white rounded-xl shadow-sm shrink-0">
                <Clock size={18} />
              </div>
            </div>

            <div className="p-4 bg-slate-900 text-white border border-slate-800 rounded-2xl flex items-center justify-between gap-2 min-w-0">
              <div className="space-y-1 min-w-0">
                <span className="text-[11px] font-extrabold text-slate-300">مستحقات متأخرة واجبة السداد:</span>
                <p className="text-xl font-black font-mono text-emerald-400 bidi-ltr" dir="ltr">
                  {formatKWD(cashPlanningData.overdueTotalDue)} <span className="text-xs font-sans text-slate-300">د.ك</span>
                </p>
              </div>
              <div className="p-2.5 bg-emerald-500 text-slate-950 rounded-xl shadow-sm shrink-0">
                <ShieldAlert size={18} />
              </div>
            </div>
          </div>
        )}

        {/* TAB 1: Weekly Distribution Chart View */}
        {timelineTab === 'chart' && (
          <div className="space-y-4 pt-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-black text-slate-700 flex items-center gap-1.5">
                <BarChart3 size={15} className="text-amber-600" />
                توزيع الالتزامات المالية المستحقة على أسابيع الشهر الجاري
              </h4>
              <span className="text-[10px] text-slate-500 font-bold bg-slate-100 px-2.5 py-1 rounded-full">
                {loading ? 'جاري التحميل...' : dataMeta?.source === 'unavailable' && items.length === 0 ? 'غير متاح' : `إجمالي التزامات الشهر: ${formatKWD(cashPlanningData.currentMonthTotalDue)} د.ك`}
              </span>
            </div>

            <div className="h-64 w-full bg-slate-50/60 p-4 border border-slate-100 rounded-2xl">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={cashPlanningData.weeklyDistribution} margin={{ top: 10, right: 10, left: 10, bottom: 20 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                  <XAxis dataKey="shortLabel" tick={{ fontSize: 11, fontWeight: 'bold', fill: '#475569' }} />
                  <YAxis tick={{ fontSize: 10, fill: '#64748b' }} tickFormatter={v => `${v} د.ك`} />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (active && payload && payload.length) {
                        const data = payload[0].payload;
                        return (
                          <div className="bg-slate-900 text-white p-3 rounded-xl border border-slate-700 shadow-xl text-xs space-y-1">
                            <p className="font-bold text-amber-400">{data.weekName}</p>
                            <p className="font-mono font-extrabold text-emerald-400">
                              المطلوب سداده: {formatKWD(data.totalDue)} د.ك
                            </p>
                            <p className="text-[10px] text-slate-300">
                              عدد الفواتير والالتزامات: {data.itemsCount} فاتورة
                            </p>
                          </div>
                        );
                      }
                      return null;
                    }}
                  />
                  <Bar dataKey="totalDue" radius={[8, 8, 0, 0]}>
                    {cashPlanningData.weeklyDistribution.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.color} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {/* TAB 2: Detailed Chronological Timeline Schedule */}
        {timelineTab === 'timeline' && (
          <div className="space-y-4 pt-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-black text-slate-700 flex items-center gap-1.5">
                <CalendarClock size={15} className="text-amber-600" />
                الجدول الزمني للالتزامات مرتبة حسـب تاريخ الاستحقاق
              </h4>
              <span className="text-[10px] font-bold text-slate-500">
                عدد الفواتير المستحقة: {cashPlanningData.sortedDueItems.length}
              </span>
            </div>

            {cashPlanningData.sortedDueItems.length === 0 ? (
              <div className="p-8 text-center bg-slate-50 border border-slate-200 rounded-2xl space-y-2">
                <CheckCircle2 size={32} className="mx-auto text-emerald-500" />
                <p className="text-xs font-black text-slate-700">لا توجد أي التزامات أو مستحقات قائمة مسجلة حالياً</p>
                <p className="text-[11px] text-slate-500">جميع الفواتير والمشتريات الآجلة مسددة بالكامل.</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 max-h-96 overflow-y-auto pr-1">
                {cashPlanningData.sortedDueItems.map(item => {
                  const dueDateVal = item.dueDate || item.date;
                  return (
                    <div
                      key={item.id}
                      className="p-4 bg-slate-50/80 hover:bg-slate-100/80 border border-slate-200/90 rounded-2xl flex flex-col justify-between gap-3 transition-all shadow-2xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-black text-slate-900">{item.vendorName}</span>
                            <span className="px-2 py-0.5 bg-amber-100 text-amber-900 rounded text-[10px] font-bold">
                              {item.branch}
                            </span>
                          </div>
                          <p className="text-xs text-slate-600 font-medium line-clamp-2">{item.description}</p>
                        </div>

                        <div className="text-left shrink-0">
                          <span className="text-[10px] text-slate-400 block font-mono">المتبقي</span>
                          <span className="text-sm font-extrabold font-mono text-rose-600">
                            {formatKWD(item.remainingAmount)} <span className="text-[10px]">د.ك</span>
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center justify-between border-t border-slate-200/60 pt-2.5 text-xs">
                        <div className="flex items-center gap-1.5 text-slate-500 font-mono text-[11px] font-bold">
                          <Calendar size={13} className="text-slate-400" />
                          <span>الاستحقاق: {dueDateVal}</span>
                        </div>

                        <button
                          onClick={() => {
                            setSettlementFormError(null);
                            setSelectedItemForSettlement(item);
                            setSettlementAmount(String(item.remainingAmount));
                            setSettlementEmployee(uniqueEmployees.includes(item.employee) ? item.employee : '');
                          }}
                          className="px-3 min-h-[36px] bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold text-[11px] transition-all shadow-2xs flex items-center gap-1 cursor-pointer"
                        >
                          <CreditCard size={12} />
                          <span>تسديد الدفعة</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* TAB 3: Due Liabilities by Vendor */}
        {timelineTab === 'vendors' && (
          <div className="space-y-4 pt-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-black text-slate-700 flex items-center gap-1.5">
                <User size={15} className="text-amber-600" />
                توزيع المبالغ المستحقة حسب المورد والجهة الدائنة
              </h4>
              <span className="text-[10px] font-bold text-slate-500">
                إجمالي الدائنين: {cashPlanningData.topVendorsDue.length} جهة
              </span>
            </div>

            <div className="space-y-2">
              {cashPlanningData.topVendorsDue.map((v, idx) => (
                <div
                  key={idx}
                  className="p-3.5 bg-slate-50 border border-slate-200/80 rounded-2xl flex items-center justify-between gap-4"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-xl bg-amber-500/10 text-amber-800 font-black text-xs flex items-center justify-center shrink-0 border border-amber-300/40">
                      #{idx + 1}
                    </div>
                    <div>
                      <p className="text-xs font-black text-slate-900">{v.vendorName}</p>
                      <p className="text-[10px] font-bold text-slate-500">{v.count} فواتير/التزامات مستحقة - {v.branch}</p>
                    </div>
                  </div>

                  <div className="text-left font-mono font-black text-slate-900 text-sm">
                    {formatKWD(v.remainingAmount)} <span className="text-xs font-sans text-slate-500">د.ك</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Advanced Filter and Search Bar */}
      <div className="bg-white border-2 border-slate-200 rounded-2xl p-5 shadow-sm space-y-4 no-print">
        {/* Top Header Row of Filter Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div className="flex items-center gap-2">
            <div className="p-2 bg-amber-500/10 text-amber-700 rounded-xl">
              <Search size={18} />
            </div>
            <div>
              <h3 className="text-sm font-black text-slate-900">شريط البحث والتصفية المتقدم</h3>
              <p className="text-[11px] font-bold text-slate-500">فلترة الديون والالتزامات حسب المورد، الموظف المسؤول، القيمة، أو التاريخ</p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <span className="px-3 py-1 bg-slate-100 text-slate-700 rounded-full font-bold text-xs border border-slate-200">
              {loading ? (
                'جاري التحميل...'
              ) : dataMeta?.source === 'unavailable' && items.length === 0 ? (
                'نتائج البحث: غير متاح'
              ) : (
                <>
                  نتائج البحث: <strong className="text-amber-700 font-mono font-black">{filteredItems.length}</strong> من أصل <span className="font-mono">{items.length}</span>
                </>
              )}
            </span>

            {(searchQuery || selectedBranch !== 'All' || selectedEmployeeFilter !== 'All' || statusFilter !== 'All' || selectedCategory !== 'All' || sortField !== 'date' || sortOrder !== 'desc') && (
              <button
                onClick={handleResetFilters}
                className="px-3 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200/80 rounded-full text-xs font-bold transition-all cursor-pointer flex items-center gap-1"
                title="إعادة ضبط كافة الفلاتر والبحث"
              >
                <span>إعادة ضبط الفلاتر ↺</span>
              </button>
            )}
          </div>
        </div>

        {/* Search Input & Core Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3">
          {/* Main Search Input */}
          <div className="relative lg:col-span-4">
            <Search size={16} className="absolute right-3.5 top-1/2 -translate-y-1/2 text-amber-600" />
            <input
              type="text"
              placeholder="بحث باسم المورد، الموظف المسؤول، الفاتورة أو البيان..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="w-full pr-10 pl-8 py-2.5 bg-slate-50 border border-slate-200 focus:border-amber-500 focus:bg-white rounded-xl font-bold text-xs text-slate-900 outline-none transition-all placeholder:text-slate-400 placeholder:font-normal"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 font-bold text-xs p-1"
              >
                ✕
              </button>
            )}
          </div>

          {/* Employee Filter */}
          <div className="flex items-center gap-2 bg-slate-50 px-3.5 py-2.5 rounded-xl border border-slate-200 lg:col-span-3 focus-within:border-amber-500 focus-within:bg-white transition-all">
            <User size={15} className="text-amber-600 shrink-0" />
            <span className="text-xs font-bold text-slate-500 shrink-0">الموظف المسؤول:</span>
            <select
              value={selectedEmployeeFilter}
              onChange={e => setSelectedEmployeeFilter(e.target.value)}
              className="w-full bg-transparent font-bold text-xs text-slate-900 outline-none cursor-pointer"
            >
              <option value="All">كافة الموظفين / المسئولين</option>
              {uniqueEmployees.map(emp => (
                <option key={emp} value={emp}>{emp}</option>
              ))}
            </select>
          </div>

          {/* Sort Field Selection */}
          <div className="flex items-center gap-2 bg-slate-50 px-3.5 py-2.5 rounded-xl border border-slate-200 lg:col-span-3 focus-within:border-amber-500 focus-within:bg-white transition-all">
            <Filter size={15} className="text-amber-600 shrink-0" />
            <span className="text-xs font-bold text-slate-500 shrink-0">ترتيب حسب:</span>
            <select
              value={sortField}
              onChange={e => setSortField(e.target.value as any)}
              className="w-full bg-transparent font-bold text-xs text-slate-900 outline-none cursor-pointer"
            >
              <option value="date">تاريخ الاستحقاق / التسجيل</option>
              <option value="amount">القيمة الكلية للالتزام</option>
              <option value="remainingAmount">المبلغ المتبقي المستحق</option>
              <option value="vendorName">اسم المورد / الجهة الدائنة</option>
            </select>
          </div>

          {/* Sort Order Toggle Button */}
          <div className="lg:col-span-2">
            <button
              onClick={() => setSortOrder(prev => (prev === 'asc' ? 'desc' : 'asc'))}
              className="w-full min-h-[40px] py-2.5 px-3 bg-slate-100 hover:bg-amber-50 text-slate-800 hover:text-amber-900 border border-slate-200 rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-2 cursor-pointer shadow-sm active:scale-98"
              title="تغيير اتجاه الفرز (تصاعدي / تنازلي)"
            >
              <span>{sortOrder === 'desc' ? 'تنازلي (الأعلى/الأحدث)' : 'تصاعدي (الأقل/الأقدم)'}</span>
              {sortOrder === 'desc' ? <ArrowDownRight size={15} className="text-rose-600" /> : <ArrowUpRight size={15} className="text-emerald-600" />}
            </button>
          </div>
        </div>

        {/* Second Row: Secondary Filters (Branch, Status, Category) */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
          {/* Branch Filter */}
          <div className="flex items-center gap-2 bg-slate-50 px-3.5 min-h-[40px] py-2 rounded-xl border border-slate-200 text-xs">
            <Building size={14} className="text-slate-500 shrink-0" />
            <span className="font-bold text-slate-500 shrink-0">الفرع:</span>
            <select
              value={selectedBranch}
              onChange={e => setSelectedBranch(e.target.value)}
              className="w-full bg-transparent font-bold text-slate-900 outline-none cursor-pointer"
            >
              <option value="All">كافة الفروع</option>
              {uniqueBranches.map(b => (
                <option key={b} value={b}>{b}</option>
              ))}
            </select>
          </div>

          {/* Status Filter */}
          <div className="flex items-center gap-2 bg-slate-50 px-3.5 min-h-[40px] py-2 rounded-xl border border-slate-200 text-xs">
            <Clock size={14} className="text-slate-500 shrink-0" />
            <span className="font-bold text-slate-500 shrink-0">حالة السداد:</span>
            <select
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value as any)}
              className="w-full bg-transparent font-bold text-slate-900 outline-none cursor-pointer"
            >
              <option value="Outstanding">القائمة المستحقة (غير مسددة + مسددة جزئياً ⚠️)</option>
              <option value="All">كافة الحالات</option>
              <option value="Due">غير مسددة فقط (مستحقة ⚠️)</option>
              <option value="PartiallyPaid">مسددة جزئياً فقط (⏳)</option>
              <option value="Paid">مسددة بالكامل فقط (✅)</option>
            </select>
          </div>

          {/* Category Filter */}
          <div className="flex items-center gap-2 bg-slate-50 px-3.5 min-h-[40px] py-2 rounded-xl border border-slate-200 text-xs">
            <Tag size={14} className="text-slate-500 shrink-0" />
            <span className="font-bold text-slate-500 shrink-0">التصنيف:</span>
            <select
              value={selectedCategory}
              onChange={e => setSelectedCategory(e.target.value)}
              className="w-full bg-transparent font-bold text-slate-900 outline-none cursor-pointer"
            >
              <option value="All">كافة التصنيفات</option>
              {uniqueCategories.map(c => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
        </div>

        {/* Date Filter Controls Bar */}
        <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 font-bold text-slate-700 cursor-pointer min-h-[40px]">
              <input
                type="checkbox"
                checked={enableDateFilter}
                onChange={e => setEnableDateFilter(e.target.checked)}
                className="w-4 h-4 rounded text-emerald-600 border-slate-300 focus:ring-emerald-500 cursor-pointer"
              />
              <span>فلتر تحديد تاريخ الكشف</span>
            </label>

            {enableDateFilter && (
              <div className="flex flex-wrap items-center gap-2 bg-slate-50 p-1.5 rounded-xl border border-slate-200">
                <div className="flex items-center gap-1.5 px-2">
                  <Calendar size={14} className="text-slate-500" />
                  <span className="font-bold text-slate-600 text-[11px]">من:</span>
                  <input
                    type="date"
                    dir="ltr"
                    value={startDate}
                    onChange={e => setStartDate(e.target.value)}
                    className="bg-white px-2 py-1.5 min-h-[36px] border border-slate-200 rounded-lg text-xs font-mono font-bold text-slate-900 outline-none cursor-pointer bidi-ltr"
                  />
                </div>
                <div className="flex items-center gap-1.5 px-2 border-r border-slate-200">
                  <span className="font-bold text-slate-600 text-[11px]">إلى:</span>
                  <input
                    type="date"
                    dir="ltr"
                    value={endDate}
                    onChange={e => setEndDate(e.target.value)}
                    className="bg-white px-2 py-1.5 min-h-[36px] border border-slate-200 rounded-lg text-xs font-mono font-bold text-slate-900 outline-none cursor-pointer bidi-ltr"
                  />
                </div>
              </div>
            )}
          </div>

          <button
            onClick={() => setIsBulkConfirmOpen(true)}
            disabled={isDataUnavailable || dueVisibleSummary.count === 0}
            className="px-3.5 min-h-[40px] bg-slate-100 hover:bg-slate-200 disabled:opacity-40 disabled:pointer-events-none text-slate-700 font-bold rounded-xl transition-colors flex items-center gap-1.5 text-xs border border-slate-300 cursor-pointer shadow-sm"
            title="معاينة واعتماد اعتبار جميع الحركات المعروضة مسددة بالكامل كحركات قديمة"
          >
            <CheckCircle2 size={14} className="text-emerald-600" />
            <span>اعتبار المعروض مسدد بالكامل ({dueVisibleSummary.count})</span>
          </button>
        </div>
      </div>

      {/* Main Accrual Ledger Table */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-6 space-y-5 shadow-sm min-w-0">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="min-w-0">
            <h3 className="text-lg font-black text-slate-900">
              سجل الفواتير والمستحقات المكتشفة ({loading ? 'جاري التحميل...' : dataMeta?.source === 'unavailable' && items.length === 0 ? 'غير متاح' : `${filteredItems.length} من أصل ${items.length} • ${statusFilterLabel}`})
            </h3>
            <p className="text-xs font-medium text-slate-500 mt-0.5">كشف تفصيلي بكافة المشتريات والمصاريف ذات الصبغة الآجلة والمستحقة (اضغط رأس العمود للفرز السريع)</p>
          </div>
          <div className="flex items-center gap-2 no-print flex-wrap">
            <button
              onClick={handleExportAccrualsExcel}
              disabled={isDataUnavailable}
              className="px-3.5 min-h-[40px] bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <FileSpreadsheet size={14} />
              تصدير إكسيل
            </button>
            <button
              onClick={() => window.print()}
              disabled={isDataUnavailable}
              className="px-4 min-h-[40px] bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white rounded-xl text-xs font-bold flex items-center gap-2 cursor-pointer transition-colors whitespace-nowrap"
            >
              <Printer size={14} />
              طباعة الكشف
            </button>
          </div>
        </div>

        {loading ? (
          <div className="py-16 text-center space-y-3">
            <RefreshCw size={28} className="animate-spin text-amber-500 mx-auto" />
            <p className="font-bold text-xs text-slate-500">جاري جلب وتدقيق السجلات من المصدر المعتمد...</p>
          </div>
        ) : items.length === 0 ? (
          <div className="py-12 text-center space-y-2 bg-slate-50 rounded-xl border border-dashed border-slate-200">
            <BadgeAlert size={36} className="text-slate-300 mx-auto" />
            <p className="font-bold text-slate-700 text-sm">لا توجد التزامات أو مشتريات آجلة مسجلة ضمن الفترة المحددة</p>
            <p className="text-xs font-medium text-slate-400">يمكنك إضافة فاتورة آجلة جديدة أو توسيع نطاق التاريخ.</p>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="py-12 text-center space-y-3 bg-slate-50 rounded-xl border border-dashed border-slate-200">
            <BadgeAlert size={36} className="text-slate-300 mx-auto" />
            <p className="font-bold text-slate-700 text-sm">لا توجد فواتير مطابقة لمعايير التصفية والبحث الحالية</p>
            <button
              onClick={handleResetFilters}
              className="px-4 min-h-[38px] bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-xl text-xs font-bold cursor-pointer"
            >
              إعادة ضبط الفلاتر وعرض الكل
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto max-w-full rounded-xl border border-slate-200 shadow-sm">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="bg-slate-900 text-slate-100 text-xs font-bold select-none">
                  <th 
                    onClick={() => handleHeaderSort('date')}
                    className="px-4 py-3 border-b border-slate-800 cursor-pointer hover:bg-slate-800 transition-colors"
                    title="انقر للفرز حسب التاريخ"
                  >
                    <div className="flex items-center gap-1">
                      <span>التاريخ</span>
                      {sortField === 'date' && (sortOrder === 'asc' ? '⬆️' : '⬇️')}
                    </div>
                  </th>
                  <th className="px-4 py-3 border-b border-slate-800">الفرع</th>
                  <th 
                    onClick={() => handleHeaderSort('vendorName')}
                    className="px-4 py-3 border-b border-slate-800 cursor-pointer hover:bg-slate-800 transition-colors"
                    title="انقر للفرز حسب اسم المورد"
                  >
                    <div className="flex items-center gap-1">
                      <span>المورد / الجهة / الموظف</span>
                      {sortField === 'vendorName' && (sortOrder === 'asc' ? '⬆️' : '⬇️')}
                    </div>
                  </th>
                  <th className="px-4 py-3 border-b border-slate-800">التصنيف والبيان</th>
                  <th 
                    onClick={() => handleHeaderSort('amount')}
                    className="px-4 py-3 border-b border-slate-800 text-center cursor-pointer hover:bg-slate-800 transition-colors"
                    title="انقر للفرز حسب المبلغ الأصلي"
                  >
                    <div className="flex items-center justify-center gap-1">
                      <span>المبلغ الأصلي</span>
                      {sortField === 'amount' && (sortOrder === 'asc' ? '⬆️' : '⬇️')}
                    </div>
                  </th>
                  <th className="px-4 py-3 border-b border-slate-800 text-center">المسدد</th>
                  <th 
                    onClick={() => handleHeaderSort('remainingAmount')}
                    className="px-4 py-3 border-b border-slate-800 text-center cursor-pointer hover:bg-slate-800 transition-colors"
                    title="انقر للفرز حسب المبلغ المتبقي المستحق"
                  >
                    <div className="flex items-center justify-center gap-1">
                      <span>المتبقي المستحق</span>
                      {sortField === 'remainingAmount' && (sortOrder === 'asc' ? '⬆️' : '⬇️')}
                    </div>
                  </th>
                  <th className="px-4 py-3 border-b border-slate-800 text-center">حالة السداد</th>
                  <th className="px-4 py-3 text-center no-print border-b border-slate-800">إجراء التسديد</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80 font-semibold text-xs text-slate-800 bg-white">
                {filteredItems.map(item => {
                  return (
                    <tr key={item.id} className="hover:bg-slate-50 transition-colors">
                      <td className="px-4 py-3 font-mono text-slate-600 bidi-ltr whitespace-nowrap" dir="ltr">
                        {item.date}
                      </td>

                      <td className="px-4 py-3 font-bold text-slate-900">
                        {item.branch}
                      </td>

                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <User size={14} className="text-amber-600 shrink-0" />
                          <span className="font-bold text-slate-900">{item.vendorName}</span>
                        </div>
                      </td>

                      <td className="px-4 py-3 space-y-1">
                        <span className="px-2 py-0.5 bg-amber-50 text-amber-800 rounded text-[10px] font-bold inline-block border border-amber-200/60">
                          {item.category}
                        </span>
                        <p className="text-xs font-medium text-slate-700 leading-snug">{item.description}</p>
                      </td>

                      <td className="px-4 py-3 text-center font-mono font-bold text-slate-900 bidi-ltr whitespace-nowrap" dir="ltr">
                        {formatKWD(item.amount)}
                      </td>

                      <td className="px-4 py-3 text-center font-mono font-bold text-emerald-600 bidi-ltr whitespace-nowrap" dir="ltr">
                        {formatKWD(item.paidAmount)}
                      </td>

                      <td className="px-4 py-3 text-center font-mono font-extrabold text-rose-600 bg-rose-50/20 bidi-ltr whitespace-nowrap" dir="ltr">
                        {formatKWD(item.remainingAmount)}
                      </td>

                      <td className="px-4 py-3 text-center">
                        {item.status === 'Paid' ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-50 text-emerald-700 border border-emerald-200/80 rounded-md text-[11px] font-bold whitespace-nowrap">
                            <CheckCircle2 size={12} /> مسدد بالكامل
                          </span>
                        ) : item.status === 'PartiallyPaid' ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-blue-50 text-blue-700 border border-blue-200/80 rounded-md text-[11px] font-bold whitespace-nowrap">
                            <Clock size={12} /> مسدد جزئياً
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-amber-50 text-amber-800 border border-amber-200/80 rounded-md text-[11px] font-bold whitespace-nowrap">
                            <AlertTriangle size={12} /> غير مسدد
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-3 text-center no-print">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            onClick={() => {
                              setActiveVoucher({
                                voucherNo: `ACC-${item.date.replace(/-/g, '')}-${item.rowIndex}`,
                                voucherType: 'Payment',
                                date: item.date,
                                amount: item.amount,
                                beneficiary: item.vendorName,
                                employee: item.employee,
                                branch: item.branch,
                                category: item.category,
                                description: `فاتورة والتزام مستحق: ${item.description}`,
                                paymentMethod: item.status === 'Paid' ? 'Cash' : 'Accrual',
                                referenceNo: `REF-${item.rowIndex}`
                              });
                              setIsVoucherModalOpen(true);
                            }}
                            className="px-2.5 min-h-[36px] bg-slate-100 hover:bg-slate-900 hover:text-white text-slate-700 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-1 whitespace-nowrap"
                            title="معاينة وطباعة سند الصرف / الفاتورة"
                          >
                            <Printer size={12} />
                            <span>سند</span>
                          </button>

                          {item.remainingAmount > 0 && item.status !== 'Paid' ? (
                            <button
                              onClick={() => {
                                setSettlementFormError(null);
                                setSelectedItemForSettlement(item);
                                setSettlementAmount(String(item.remainingAmount));
                                setSettlementEmployee(uniqueEmployees.includes(item.employee) ? item.employee : '');
                              }}
                              className="px-3 min-h-[36px] bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold shadow-sm transition-all cursor-pointer flex items-center gap-1 whitespace-nowrap"
                              title="تسديد المبلغ واختيار العهدة لخصم القيمة منها وتحديث الرصيد"
                            >
                              <CreditCard size={13} />
                              <span>تسديد الدفعة</span>
                            </button>
                          ) : (
                            <span className="text-emerald-600 text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap">
                              <CheckCircle2 size={13} /> مكتمل
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Official Printable Signature Approval Block */}
        <div className="print-signatures-block mt-8 pt-6 border-t-2 border-dashed border-slate-300">
          <div className="print-signature-box">
            <span className="block font-black text-xs text-slate-900">إعداد / مسؤول المشتريات والمستحقات</span>
            <p className="text-[10px] text-slate-500 mt-0.5">التوقيع والتاريخ</p>
            <div className="print-signature-line">اسم الموظف: ....................</div>
          </div>
          <div className="print-signature-box">
            <span className="block font-black text-xs text-slate-900">مراجعة وتدقيق الحسابات والدائنين</span>
            <p className="text-[10px] text-slate-500 mt-0.5">التوقيع والتاريخ</p>
            <div className="print-signature-line">المراجع المالي: ....................</div>
          </div>
          <div className="print-signature-box">
            <span className="block font-black text-xs text-slate-900">الاعتماد النهائي للتسديدات والالتزامات</span>
            <p className="text-[10px] text-slate-500 mt-0.5">مدير الشركة / الكفيل</p>
            <div className="print-signature-line">التوقيع والختم: ....................</div>
          </div>
        </div>
      </div>

      {/* Settlement Modal */}
      <AnimatePresence>
        {selectedItemForSettlement && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-gray-900/60 backdrop-blur-sm">
              <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white border-2 border-gray-900 rounded-[2.5rem] max-w-lg w-full max-h-[90vh] overflow-y-auto p-6 sm:p-8 space-y-5 shadow-2xl relative"
            >
              <div className="flex items-center justify-between border-b border-gray-100 pb-4">
                <div className="flex items-center gap-3">
                  <div className="p-3 bg-emerald-500 text-white rounded-2xl">
                    <CreditCard size={22} />
                  </div>
                  <div>
                    <h3 className="text-lg font-black text-gray-900">تسديد مستحقات / فاتورة آجل</h3>
                    <p className="text-xs font-bold text-gray-400">سداد كلي أو جزئي مع التسجيل الفوري بصندوق الموظف</p>
                  </div>
                </div>
                <button
                  onClick={() => {
                    setSelectedItemForSettlement(null);
                    setSettlementFormError(null);
                  }}
                  className="text-gray-400 hover:text-gray-600 font-black text-lg p-2 cursor-pointer"
                >
                  ✕
                </button>
              </div>

              {settlementFormError && (
                <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-xs font-bold text-rose-800 flex items-start gap-2">
                  <AlertCircle size={16} className="text-rose-600 shrink-0 mt-0.5" />
                  <span>{settlementFormError}</span>
                </div>
              )}

              {settlementSuccess ? (
                <div className="p-6 bg-emerald-50 border border-emerald-200 rounded-2xl text-center space-y-3">
                  <CheckCircle2 size={40} className="text-emerald-600 mx-auto" />
                  <p className="font-black text-emerald-900 text-base">{settlementSuccess}</p>
                </div>
              ) : (
                <form onSubmit={handleSettle} className="space-y-4">
                  <div className="p-4 bg-gray-50 rounded-2xl border border-gray-200 space-y-2 text-xs">
                    <div className="flex justify-between items-center gap-2">
                      <span className="font-black text-gray-900">البند: {selectedItemForSettlement.category}</span>
                      <span className="px-2 py-0.5 bg-amber-100 text-amber-800 rounded font-bold text-[10px] bidi-ltr" dir="ltr">
                        شهر {selectedItemForSettlement.date.slice(0, 7)}
                      </span>
                    </div>
                    <p className="text-gray-600 font-bold">المورد / الجهة: {selectedItemForSettlement.vendorName}</p>
                    <div className="flex justify-between items-center font-mono pt-1 border-t border-gray-200 text-gray-700 font-bold gap-2">
                      <span className="bidi-ltr" dir="ltr">إجمالي الدين: {formatKWD(selectedItemForSettlement.amount)} د.ك</span>
                      <span className="text-rose-600 bidi-ltr" dir="ltr">المتبقي المطلوب: {formatKWD(selectedItemForSettlement.remainingAmount)} د.ك</span>
                    </div>
                  </div>

                  {/* Cash box Employee Selector */}
                  <div className="space-y-2 p-4 bg-emerald-50/80 border-2 border-emerald-200 rounded-2xl">
                    <label className="block text-xs font-black text-emerald-950 flex items-center justify-between">
                      <span>💳 خصم السداد من عهدة الموظف / الصندوق:</span>
                      <span className="text-rose-600 font-bold text-[11px]">* مطلوب للتحديث</span>
                    </label>
                    <select
                      required
                      value={settlementEmployee}
                      onChange={e => setSettlementEmployee(e.target.value)}
                      className="w-full px-4 min-h-[42px] bg-white border border-emerald-300 rounded-xl font-black text-xs text-gray-900 outline-none focus:border-emerald-600 shadow-sm cursor-pointer"
                    >
                      <option value="">-- اختر الموظف / العهدة القائمة بالسداد --</option>
                      {uniqueEmployees.map(emp => (
                        <option key={emp} value={emp}>{emp}</option>
                      ))}
                    </select>
                    <p className="text-[11px] text-emerald-800 font-bold leading-relaxed">
                      تنبيه: سيتم تسجيل حركة مصروف سداد مخصومة فوراً من عهدة <span className="underline font-black">{settlementEmployee || 'الموظف المحدد'}</span> في شيت جوجل لتحديث رصيد الصندوق الفعلي.
                    </p>
                  </div>

                  <div className="space-y-2">
                    <div className="flex justify-between items-center gap-2">
                      <label className="block text-xs font-black text-gray-700">المبلغ المراد تسديده الآن (د.ك)</label>
                      <span className="text-[11px] font-bold text-slate-500">اختر سداد سريع أو أدخل مبلغ:</span>
                    </div>

                    {/* Quick Payment Preset Buttons */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pb-1">
                      <button
                        type="button"
                        onClick={() => setSettlementAmount(selectedItemForSettlement.remainingAmount.toFixed(3))}
                        className="py-2 px-2 min-h-[38px] bg-emerald-100 hover:bg-emerald-200 text-emerald-900 border border-emerald-300 rounded-lg text-[11px] font-black transition-all text-center cursor-pointer"
                      >
                        كامل المتبقي ({formatKWD(selectedItemForSettlement.remainingAmount)})
                      </button>
                      <button
                        type="button"
                        onClick={() => setSettlementAmount(toKWD(Math.round(toFils(selectedItemForSettlement.remainingAmount) * 0.5)).toFixed(3))}
                        className="py-2 px-2 min-h-[38px] bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 rounded-lg text-[11px] font-bold transition-all text-center cursor-pointer"
                      >
                        النصف 50% ({formatKWD(toKWD(Math.round(toFils(selectedItemForSettlement.remainingAmount) * 0.5)))})
                      </button>
                      <button
                        type="button"
                        onClick={() => setSettlementAmount(toKWD(Math.round(toFils(selectedItemForSettlement.remainingAmount) * 0.25)).toFixed(3))}
                        className="py-2 px-2 min-h-[38px] bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 rounded-lg text-[11px] font-bold transition-all text-center cursor-pointer"
                      >
                        الربع 25% ({formatKWD(toKWD(Math.round(toFils(selectedItemForSettlement.remainingAmount) * 0.25)))})
                      </button>
                    </div>

                    <input
                      type="number"
                      step="0.001"
                      min="0.001"
                      dir="ltr"
                      required
                      max={selectedItemForSettlement.remainingAmount}
                      value={settlementAmount}
                      onChange={e => setSettlementAmount(e.target.value)}
                      className="w-full px-5 py-3 bg-gray-50 border border-gray-300 rounded-2xl font-mono text-xl font-black text-center text-emerald-600 outline-none focus:border-emerald-500 shadow-inner bidi-ltr"
                    />
                  </div>

                  {/* Dynamic Math Preview for Partial Payments */}
                  {(() => {
                    const payVal = parseFloat(settlementAmount) || 0;
                    const remFilsAfter = Math.max(0, toFils(selectedItemForSettlement.remainingAmount) - toFils(payVal));
                    return (
                      <div className="p-3 bg-amber-50/70 border border-amber-200/80 rounded-xl space-y-1 text-xs font-bold text-amber-900">
                        <div className="flex justify-between">
                          <span>المسدد في هذه العملية:</span>
                          <span className="font-mono font-extrabold text-emerald-700 bidi-ltr" dir="ltr">{formatKWD(payVal)} د.ك</span>
                        </div>
                        <div className="flex justify-between border-t border-amber-200/60 pt-1">
                          <span>المتبقي في السجل بعد السداد:</span>
                          <span className="font-mono font-extrabold text-rose-700 bidi-ltr" dir="ltr">{formatKWD(toKWD(remFilsAfter))} د.ك</span>
                        </div>
                      </div>
                    );
                  })()}

                  <div className="space-y-1.5">
                    <label className="block text-xs font-black text-gray-700">طريقة الدفع والصرف</label>
                    <div className="grid grid-cols-3 gap-2">
                      {['كاش (نقد)', 'KNET', 'تحويل بنكي'].map(m => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setSettlementMethod(m)}
                          className={`min-h-[40px] py-2 rounded-xl font-black text-xs transition-all border cursor-pointer ${
                            settlementMethod === m ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-gray-50 text-gray-700 border-gray-200'
                          }`}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-xs font-black text-gray-700">ملاحظات أو رقم وصل الاستلام (اختياري)</label>
                    <input
                      type="text"
                      placeholder="رقم الفاتورة أو وصل الاستلام..."
                      value={settlementNotes}
                      onChange={e => setSettlementNotes(e.target.value)}
                      className="w-full px-4 min-h-[40px] py-2.5 bg-gray-50 border border-gray-300 rounded-xl font-bold text-xs outline-none focus:border-emerald-500"
                    />
                  </div>

                  {/* Accounting Protection Rule Badge */}
                  <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-[11px] text-blue-900 flex items-start gap-2 leading-tight">
                    <Info size={16} className="text-blue-600 shrink-0 mt-0.5" />
                    <div>
                      <strong>ضمان الحسابات:</strong> سيُخصم مبلغ الدفع فوراً من صندوق الموظف (<span className="font-bold">{settlementEmployee || selectedItemForSettlement.employee}</span>)، ويُستبعد أوتوماتيكياً من مصاريف P&L الشهرية لتجنب تكرار الاحتساب، ويُحدث رصيد الدين المتبقي بالسجل دون أي حذف.
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={settling}
                    className="w-full min-h-[44px] py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white font-black rounded-2xl text-base shadow-lg transition-all flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {settling ? <RefreshCw size={18} className="animate-spin" /> : <Send size={18} />}
                    تأكيد وتسجيل التسديد بالصندوق
                  </button>
                </form>
              )}
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Guarded Bulk Mark-All-Paid Preview & Confirmation Modal */}
      <AnimatePresence>
        {isBulkConfirmOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-gray-900/60 backdrop-blur-sm">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white border-2 border-slate-900 rounded-3xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-6 space-y-4 shadow-2xl"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2.5">
                  <div className="p-2.5 bg-amber-100 text-amber-700 rounded-xl">
                    <AlertTriangle size={20} />
                  </div>
                  <div>
                    <h3 className="text-base font-black text-slate-900">تأكيد ومراجعة تصفير الالتزامات المعروضة</h3>
                    <p className="text-xs text-slate-500 font-medium">إجراء أرشيفي محلي لا يحذف أو يعدّل أي بيانات في Google Sheets</p>
                  </div>
                </div>
                <button
                  onClick={() => setIsBulkConfirmOpen(false)}
                  className="p-1.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl space-y-2 text-xs">
                <div className="flex justify-between font-bold text-slate-700">
                  <span>عدد البنود المستحقة التي سيتم اعتبارها مسددة:</span>
                  <span className="font-mono font-black text-amber-800 bidi-ltr" dir="ltr">{dueVisibleSummary.count} بند</span>
                </div>
                <div className="flex justify-between font-bold text-slate-700 border-t border-amber-200/70 pt-2">
                  <span>إجمالي القيمة المتبقية المتأثرة:</span>
                  <span className="font-mono font-black text-rose-700 bidi-ltr" dir="ltr">{formatKWD(dueVisibleSummary.totalKWD)} د.ك</span>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-black text-slate-700">سبب أو مرجع التصفير المجمع (توثيق التدقيق)</label>
                <input
                  type="text"
                  placeholder="مثال: تسوية فواتير سابقة تمت مطابقتها يدوياً..."
                  value={bulkAuditReason}
                  onChange={e => setBulkAuditReason(e.target.value)}
                  className="w-full px-4 min-h-[40px] bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold outline-none focus:border-amber-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsBulkConfirmOpen(false)}
                  className="px-4 min-h-[40px] bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="button"
                  onClick={confirmBulkMarkAllAsPaid}
                  disabled={dueVisibleSummary.count === 0}
                  className="px-5 min-h-[40px] bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-black cursor-pointer"
                >
                  اعتماد وتوثيق ({dueVisibleSummary.count})
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Add Credit Purchase Modal */}
      <AnimatePresence>
        {isAddModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-gray-900/60 backdrop-blur-sm">
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white border-2 border-gray-900 rounded-[2.5rem] max-w-xl w-full max-h-[90vh] overflow-y-auto p-6 sm:p-8 space-y-5 shadow-2xl relative"
            >
              <div className="flex items-center justify-between border-b border-gray-100 pb-4">
                <div className="flex items-center gap-3">
                  <div className="p-3 bg-amber-500 text-white rounded-2xl">
                    <Plus size={22} />
                  </div>
                  <div>
                    <h3 className="text-lg font-black text-gray-900">تسجيل مشتريات / مصروف آجل جديد</h3>
                    <p className="text-xs font-bold text-gray-400">إضافة فاتورة بالدين أو الالتزامات المالية للشركة</p>
                  </div>
                </div>
                <button
                  onClick={() => {
                    setIsAddModalOpen(false);
                    setAddFormError(null);
                  }}
                  className="text-gray-400 hover:text-gray-600 font-black text-lg p-2 cursor-pointer"
                >
                  ✕
                </button>
              </div>

              {addFormError && (
                <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-xs font-bold text-rose-800 flex items-start gap-2">
                  <AlertCircle size={16} className="text-rose-600 shrink-0 mt-0.5" />
                  <span>{addFormError}</span>
                </div>
              )}

              <form onSubmit={handleAddNewCreditPurchase} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="text-xs font-black text-gray-700">الفرع</label>
                    <select
                      required
                      value={newItemData.branch}
                      onChange={e => setNewItemData({ ...newItemData, branch: e.target.value })}
                      className="w-full px-4 min-h-[40px] bg-gray-50 border border-gray-300 rounded-xl font-bold text-xs"
                    >
                      <option value="">-- اختر الفرع --</option>
                      {uniqueBranches.map(b => <option key={b} value={b}>{b}</option>)}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-black text-gray-700">الموظف المسؤول</label>
                    <select
                      required
                      value={newItemData.employee}
                      onChange={e => setNewItemData({ ...newItemData, employee: e.target.value })}
                      className="w-full px-4 min-h-[40px] bg-gray-50 border border-gray-300 rounded-xl font-bold text-xs"
                    >
                      <option value="">-- اختر الموظف المسؤول --</option>
                      {uniqueEmployees.map(e => <option key={e} value={e}>{e}</option>)}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="text-xs font-black text-gray-700">التصنيف الرئيسي</label>
                    <select
                      value={newItemData.category}
                      onChange={e => setNewItemData({ ...newItemData, category: e.target.value })}
                      className="w-full px-4 min-h-[40px] bg-gray-50 border border-gray-300 rounded-xl font-bold text-xs"
                    >
                      {uniqueCategories.map(c => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-black text-gray-700">اسم المورد / الجهة الدائنة</label>
                    <input
                      type="text"
                      required
                      placeholder="شركة..."
                      value={newItemData.vendorName}
                      onChange={e => setNewItemData({ ...newItemData, vendorName: e.target.value })}
                      className="w-full px-4 min-h-[40px] bg-gray-50 border border-gray-300 rounded-xl font-bold text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="text-xs font-black text-gray-700">المبلغ الإجمالي بالدين (د.ك)</label>
                    <input
                      type="number"
                      step="0.001"
                      min="0.001"
                      dir="ltr"
                      required
                      placeholder="0.000"
                      value={newItemData.amount}
                      onChange={e => setNewItemData({ ...newItemData, amount: e.target.value })}
                      className="w-full px-5 py-3 bg-gray-50 border border-gray-300 rounded-2xl font-mono text-xl font-black text-amber-600 bidi-ltr"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-black text-gray-700">تاريخ الاستحقاق (اختياري)</label>
                    <input
                      type="date"
                      dir="ltr"
                      value={newItemData.dueDate}
                      onChange={e => setNewItemData({ ...newItemData, dueDate: e.target.value })}
                      className="w-full px-4 min-h-[46px] bg-gray-50 border border-gray-300 rounded-2xl font-mono text-xs font-bold text-slate-900 bidi-ltr"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-black text-gray-700">البيان والتفاصيل</label>
                  <textarea
                    rows={3}
                    required
                    placeholder="رقم الفاتورة، التفاصيل، وشروط الدفع..."
                    value={newItemData.description}
                    onChange={e => setNewItemData({ ...newItemData, description: e.target.value })}
                    className="w-full px-4 py-2.5 bg-gray-50 border border-gray-300 rounded-xl font-medium text-xs resize-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submittingNewItem}
                  className="w-full min-h-[44px] py-4 bg-amber-600 hover:bg-amber-700 text-white font-black rounded-2xl text-base shadow-lg transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  {submittingNewItem ? <RefreshCw size={18} className="animate-spin" /> : <Plus size={18} />}
                  حفظ الفاتورة بالآجل
                </button>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Official Voucher Print Modal */}
      <VoucherModal
        isOpen={isVoucherModalOpen}
        onClose={() => setIsVoucherModalOpen(false)}
        voucher={activeVoucher}
      />
    </div>
  );
}
