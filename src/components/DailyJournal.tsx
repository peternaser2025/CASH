import React, { useState, useEffect, useMemo } from 'react';
import { 
  Calendar, 
  Printer, 
  FileSpreadsheet, 
  FileDown, 
  RefreshCw, 
  Search, 
  Wallet, 
  Building, 
  User, 
  ArrowDownRight, 
  Receipt, 
  ChevronDown,
  ChevronUp,
  FileText,
  AlertCircle,
  CalendarCheck2,
  TrendingDown,
  Coins,
  Layers,
  Scale,
  ArrowRightLeft
} from 'lucide-react';
import { gasService } from '../services/gasService';
import {
  fetchCanonicalLedger,
  subscribeDataVersion,
  CanonicalDataMeta
} from '../services/canonicalDataService';
import { EmployeeBalance } from '../types';
import { parseReportRow, safeParseReportRow, formatKWD, matchBranch, isTransferType, isAccrualType, isSettlementTransactionType, isExcludedFromOperatingExpense, isArabicSearchMatch, normalizeExcelDate } from '../utils/format';
import { toFils, toKWD } from '../utils/money';
import {
  FundDayRecord,
  FundExpenseItem,
  computeDailyFundPositions,
  buildDailyFundBridge
} from '../utils/fundJournalMath';
import {
  getKuwaitTodayISO,
  getKuwaitMonthStartISO,
  formatSafePercentage,
  dedupeStringList
} from '../utils/kuwaitTime';
import { exportReportToExcel } from '../utils/excelExport';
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
import VoucherModal, { VoucherData } from './VoucherModal';
import BranchMultiColumnJournal from './journal/BranchMultiColumnJournal';
import CashierDailyClosingJournal from './journal/CashierDailyClosingJournal';

export type { FundExpenseItem, FundDayRecord };

interface DailyJournalProps {
  balances: EmployeeBalance[];
  branches: string[];
  categories?: string[];
  employees: string[];
  onRefresh?: () => void;
  onViewReport?: (employeeName: string) => void;
}

export default function DailyJournal({
  balances,
  branches,
  employees,
  onRefresh,
  onViewReport
}: DailyJournalProps) {
  // Today's date & relative presets anchored strictly to Asia/Kuwait
  const todayStr = useMemo(() => getKuwaitTodayISO(), []);
  const yesterdayStr = useMemo(() => getKuwaitTodayISO(new Date(Date.now() - 86400000)), []);
  const twoDaysAgoStr = useMemo(() => getKuwaitTodayISO(new Date(Date.now() - 2 * 86400000)), []);
  const monthStartStr = useMemo(() => getKuwaitMonthStartISO(), []);

  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
  const [journalViewMode, setJournalViewMode] = useState<'cashier-closing' | 'branch-multicolumn' | 'fund-summary'>('cashier-closing');
  const [selectedBranch, setSelectedBranch] = useState<string>('all');
  const [selectedEmployee, setSelectedEmployee] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'spent' | 'owing' | 'inactive'>('all');
  const [fundScopeFilter, setFundScopeFilter] = useState<'all' | 'dashboard_custody'>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const uniqueBranches = useMemo(() => dedupeStringList(branches), [branches]);

  // Expansion state for accordion rows (to show what each fund spent)
  const [expandedEmployees, setExpandedEmployees] = useState<Record<string, boolean>>({});

  // Data states (initialized loading=true so initial render never flashes 0.000)
  const [loading, setLoading] = useState(true);
  const [allRows, setAllRows] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [dataMeta, setDataMeta] = useState<CanonicalDataMeta | null>(null);

  // Print & PDF states
  const [companyProfile, setCompanyProfile] = useState<CompanyPrintProfile>(getCompanyProfile());
  const [printOptions, setPrintOptions] = useState<PrintDisplayOptions>(() => ({
    ...getPrintDisplayOptions(),
    paperSize: 'A4-landscape'
  }));
  const [printDetailLevel] = useState<'summary' | 'detailed'>('detailed');
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [pdfLoading, setPdfLoading] = useState(false);

  // Voucher modal state
  const [activeVoucher, setActiveVoucher] = useState<VoucherData | null>(null);
  const [isVoucherModalOpen, setIsVoucherModalOpen] = useState(false);

  // Fetch full report data from canonical layer
  const loadAllTransactions = async (forceRefresh = false) => {
    setLoading(true);
    setError(null);
    try {
      const result = await fetchCanonicalLedger({}, forceRefresh);
      setDataMeta(result.meta);
      if (result.meta.error) {
        setError(result.meta.error);
        setAllRows([]);
      } else {
        setAllRows(result.rawRows || []);
      }
    } catch (err: any) {
      console.error('Error fetching transactions for Daily Journal:', err);
      setError(err?.message ? `تعذر جلب سجل الحركات: ${err.message}` : 'تعذر جلب سجل الحركات من السيرفر. يرجى المحاولة مرة أخرى.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAllTransactions();
    const unsub = subscribeDataVersion(() => {
      loadAllTransactions(false);
    });
    return unsub;
  }, []);

  // Parse all rows
  const parsedRows = useMemo(() => {
    return allRows
      .map((r, i) => safeParseReportRow(r, i))
      .filter((r): r is NonNullable<typeof r> => r !== null);
  }, [allRows]);

  // Build the complete list of ALL cash funds / custodies in the organization
  const allKnownFundNames = useMemo(() => {
    const ignoreNames = [
      'balances', 'settings', 'sheet1', 'الرئيسية', 'عمليات', 
      'employee', 'البيانات', 'dashboard', 'sheet2', 'sheet3', 'users'
    ];
    const set = new Set<string>();

    // 1. From balances prop
    balances.forEach(b => {
      const clean = (b.name || '').trim();
      if (clean && !ignoreNames.includes(clean.toLowerCase())) {
        set.add(clean);
      }
    });

    // 2. From employees prop
    employees.forEach(emp => {
      const clean = (emp || '').trim();
      if (clean && !ignoreNames.includes(clean.toLowerCase())) {
        set.add(clean);
      }
    });

    // 3. From transactions history
    parsedRows.forEach(r => {
      const clean = (r.employee || '').trim();
      if (clean && clean !== 'عام' && !ignoreNames.includes(clean.toLowerCase())) {
        set.add(clean);
      }
    });

    if (set.size === 0) {
      set.add('الخزينة الرئيسية');
    }

    return Array.from(set).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [balances, employees, parsedRows]);

  // CORE COMPUTATION (delegated to pure accounting helper so operating expenses NEVER include transfers/settlements)
  const allFundRecords = useMemo<FundDayRecord[]>(() => {
    return computeDailyFundPositions({
      fundNames: allKnownFundNames,
      parsedRows,
      selectedDate,
      balances
    });
  }, [allKnownFundNames, parsedRows, selectedDate, balances]);

  // Unfiltered scope/expense bridge for selectedDate (reconciles directly with Cashier, Matrix, and Dashboard)
  const allScopeBridge = useMemo(() => {
    return buildDailyFundBridge(allFundRecords, balances);
  }, [allFundRecords, balances]);

  // Apply user filters
  const filteredFundRecords = useMemo(() => {
    return allFundRecords.filter(rec => {
      // Scope filter
      if (fundScopeFilter === 'dashboard_custody' && rec.scope !== 'dashboard_custody') {
        return false;
      }
      // Branch filter
      if (selectedBranch !== 'all' && !matchBranch(rec.branch, selectedBranch)) {
        return false;
      }
      // Employee filter
      if (selectedEmployee !== 'all' && rec.employee.trim().toLowerCase() !== selectedEmployee.trim().toLowerCase()) {
        return false;
      }
      // Status filter
      if (statusFilter === 'spent' && !rec.hasSpentToday) return false;
      if (statusFilter === 'owing' && rec.closingBalance <= 0) return false;
      if (statusFilter === 'inactive' && rec.hasActivityToday) return false;

      // Search query (matches fund name, branch, or spent/transfer/income item descriptions/categories/amounts)
      if (searchQuery.trim()) {
        const activityTexts = [
          ...rec.spentItems.map(i => `${i.category} ${i.description} ${i.amount} ${i.branch || ''}`),
          ...rec.transferOutItems.map(i => `${i.category} ${i.description} ${i.amount} ${i.branch || ''}`),
          ...rec.settlementItems.map(i => `${i.category} ${i.description} ${i.amount} ${i.branch || ''}`),
          ...rec.incomeItems.map(i => `${i.category} ${i.description} ${i.amount} ${i.branch || ''}`)
        ].join(' ');
        if (!isArabicSearchMatch(searchQuery, rec.employee, rec.branch, activityTexts)) {
          return false;
        }
      }

      return true;
    });
  }, [allFundRecords, fundScopeFilter, selectedBranch, selectedEmployee, statusFilter, searchQuery]);

  // Aggregate Top Daily Metrics using exact integer fils
  const dailyTotals = useMemo(() => {
    let totalOpeningFils = 0;
    let totalOperatingIncomeFils = 0;
    let totalTransfersInFils = 0;
    let totalIncomeFils = 0;
    let totalSpentFils = 0;
    let totalTransfersOutFils = 0;
    let totalSettlementsFils = 0;
    let totalCashOutFils = 0;
    let totalClosingFils = 0;
    let totalAccrualsFils = 0;
    let fundsSpentCount = 0;
    let totalSpentTransactions = 0;
    let transferOutCount = 0;
    let settlementCount = 0;

    filteredFundRecords.forEach(rec => {
      totalOpeningFils += toFils(rec.openingBalance);
      totalOperatingIncomeFils += toFils(rec.todayOperatingIncome);
      totalTransfersInFils += toFils(rec.todayTransfersIn);
      totalIncomeFils += toFils(rec.todayIncome);
      totalSpentFils += toFils(rec.todaySpent);
      totalTransfersOutFils += toFils(rec.todayTransfersOut);
      totalSettlementsFils += toFils(rec.todaySettlements);
      totalCashOutFils += toFils(rec.totalCashOut);
      totalClosingFils += toFils(rec.closingBalance);
      totalAccrualsFils += toFils(rec.unpaidAccruals);
      if (rec.hasSpentToday) {
        fundsSpentCount += 1;
        totalSpentTransactions += rec.spentCount;
      }
      transferOutCount += rec.transferOutCount;
      settlementCount += rec.settlementCount;
    });

    return {
      totalOpening: toKWD(totalOpeningFils),
      totalOperatingIncome: toKWD(totalOperatingIncomeFils),
      totalTransfersIn: toKWD(totalTransfersInFils),
      totalIncome: toKWD(totalIncomeFils),
      totalSpent: toKWD(totalSpentFils),
      totalTransfersOut: toKWD(totalTransfersOutFils),
      totalSettlements: toKWD(totalSettlementsFils),
      totalCashOut: toKWD(totalCashOutFils),
      totalClosing: toKWD(totalClosingFils),
      totalAccruals: toKWD(totalAccrualsFils),
      fundsSpentCount,
      totalSpentTransactions,
      transferOutCount,
      settlementCount,
      totalFunds: filteredFundRecords.length
    };
  }, [filteredFundRecords]);

  // Bridge for current filtered scope (matches what's displayed on screen)
  const filteredBridge = useMemo(() => {
    return buildDailyFundBridge(filteredFundRecords, balances);
  }, [filteredFundRecords, balances]);

  // Operating expense items ONLY on this day (matches Cashier & Matrix)
  const allTodaySpentItems = useMemo(() => {
    const items: (FundExpenseItem & { employee: string })[] = [];
    filteredFundRecords.forEach(rec => {
      rec.spentItems.forEach(item => {
        items.push({
          ...item,
          employee: rec.employee
        });
      });
    });
    return items.sort((a, b) => b.amount - a.amount);
  }, [filteredFundRecords]);

  // Outgoing transfers separated from operating expenses
  const allTodayTransferOutItems = useMemo(() => {
    const items: (FundExpenseItem & { employee: string })[] = [];
    filteredFundRecords.forEach(rec => {
      rec.transferOutItems.forEach(item => {
        items.push({
          ...item,
          employee: rec.employee
        });
      });
    });
    return items.sort((a, b) => b.amount - a.amount);
  }, [filteredFundRecords]);

  // Settlements / Fund closings separated from operating expenses
  const allTodaySettlementItems = useMemo(() => {
    const items: (FundExpenseItem & { employee: string })[] = [];
    filteredFundRecords.forEach(rec => {
      rec.settlementItems.forEach(item => {
        items.push({
          ...item,
          employee: rec.employee
        });
      });
    });
    return items.sort((a, b) => b.amount - a.amount);
  }, [filteredFundRecords]);

  // Toggle expand/collapse for a fund row
  const toggleEmployeeExpand = (emp: string) => {
    setExpandedEmployees(prev => ({
      ...prev,
      [emp]: !prev[emp]
    }));
  };

  const expandAll = () => {
    const all: Record<string, boolean> = {};
    filteredFundRecords.forEach(r => {
      if (r.spentItems.length > 0) {
        all[r.employee] = true;
      }
    });
    setExpandedEmployees(all);
  };

  const collapseAll = () => {
    setExpandedEmployees({});
  };

  // Open voucher modal
  const handleOpenVoucher = (item: FundExpenseItem, employee: string) => {
    setActiveVoucher({
      voucherNo: `PV-${item.date.replace(/-/g, '')}-${item.id || '1'}`,
      voucherType: item.isTransfer ? 'Transfer' : 'Payment',
      date: item.date,
      amount: item.amount,
      beneficiary: item.category || 'الجهة المستفيدة',
      payer: employee,
      employee: employee,
      paymentMethod: 'Cash',
      category: item.category,
      branch: item.branch,
      description: item.description,
      targetMonth: ''
    });
    setIsVoucherModalOpen(true);
  };

  // Export to Excel
  const handleExportExcel = () => {
    const normSelected = normalizeExcelDate(selectedDate);

    if (journalViewMode === 'cashier-closing') {
      const filteredDayTx = parsedRows.filter(row => {
        const normRowDate = normalizeExcelDate(row.date);
        if (!normRowDate || !normSelected || normRowDate !== normSelected) return false;
        if (selectedBranch !== 'all' && !matchBranch(row.branch, selectedBranch)) return false;
        if (selectedEmployee !== 'all' && row.employee.trim().toLowerCase() !== selectedEmployee.trim().toLowerCase()) return false;
        if (searchQuery.trim() && !isArabicSearchMatch(searchQuery, row.employee, row.category, row.description, row.branch)) {
          return false;
        }
        return true;
      });

      const recs = filteredDayTx.filter(r => r.income > 0 && !isTransferType(r.type, r.category, r.description));
      const exps = filteredDayTx.filter(r =>
        r.expense > 0 &&
        !isAccrualType(r.type, r.category, r.description) &&
        !isExcludedFromOperatingExpense(r.type, r.category, r.description)
      );
      const transfersInDayFils = filteredDayTx
        .filter(r => r.income > 0 && isTransferType(r.type, r.category, r.description))
        .reduce((sum, r) => sum + toFils(r.income), 0);
      const transfersOutDayFils = filteredDayTx
        .filter(r => r.expense > 0 && isTransferType(r.type, r.category, r.description))
        .reduce((sum, r) => sum + toFils(r.expense), 0);
      const settlementsDayFils = filteredDayTx
        .filter(r => r.expense > 0 && isSettlementTransactionType(r.type, r.category, r.description))
        .reduce((sum, r) => sum + toFils(r.expense), 0);
      const maxL = Math.max(recs.length, exps.length, 1);

      let totRFils = 0;
      let totEFils = 0;
      const bSums: Record<string, { totalFils: number; count: number }> = {};

      const paired = [];
      for (let i = 0; i < maxL; i++) {
        const r = recs[i];
        const e = exps[i];
        if (r) totRFils += toFils(r.income);
        if (e) {
          const eFils = toFils(e.expense);
          totEFils += eFils;
          const b = e.branch || 'عام';
          if (!bSums[b]) bSums[b] = { totalFils: 0, count: 0 };
          bSums[b].totalFils += eFils;
          bSums[b].count += 1;
        }

        paired.push([
          i + 1,
          r ? r.date : '-',
          r ? r.description : '-',
          r ? r.branch : '-',
          r ? r.income : 0,
          '||',
          e ? e.branch : '-',
          e ? e.date : '-',
          e ? e.description : '-',
          e ? e.employee : '-',
          e ? e.expense : 0
        ]);
      }

      const totR = toKWD(totRFils);
      const totE = toKWD(totEFils);

      const headers = [
        'م',
        'تاريخ القبض',
        'البيان والمصدر (المقبوضات)',
        'الفرع التابع',
        'مبلغ المقبوضات (+)',
        '||',
        'الفرع (فرع كذا)',
        'تاريخ الصرف (يوم كذا)',
        'بيان ما صرفه (صرف كذا)',
        'المسؤول / الصندوق',
        'مبلغ المنصرف (-)'
      ];

      const totalsRow = [
        'الإجمالي العام لتقفيل الصندوق',
        '-',
        `عدد المقبوضات: ${recs.length}`,
        '-',
        totR,
        '||',
        `عدد الفروع: ${Object.keys(bSums).length}`,
        '-',
        `عدد المصروفات: ${exps.length}`,
        '-',
        totE
      ];

      const branchList = Object.entries(bSums).map(([bName, val]) => [
        bName,
        toKWD(val.totalFils),
        formatSafePercentage(val.totalFils, totEFils),
        val.count
      ]);

      let opBalFils = 0;
      parsedRows.forEach(row => {
        const normRowDate = normalizeExcelDate(row.date);
        if (normRowDate && normSelected && normRowDate < normSelected) {
          if (selectedEmployee !== 'all' && row.employee.trim().toLowerCase() !== selectedEmployee.trim().toLowerCase()) {
            return;
          }
          if (selectedBranch !== 'all' && !matchBranch(row.branch, selectedBranch)) {
            return;
          }
          opBalFils += toFils(row.income || 0);
          if (!isAccrualType(row.type, row.category, row.description)) {
            opBalFils -= toFils(row.expense || 0);
          }
        }
      });
      const opBal = toKWD(opBalFils);
      const closeBal = toKWD(opBalFils + totRFils + transfersInDayFils - totEFils - transfersOutDayFils - settlementsDayFils);

      exportReportToExcel({
        fileName: `تقفيل_صندوق_كاشير_${selectedDate}`,
        sheetName: 'تقفيل الصندوق اليومي',
        reportTitle: `محضر تقفيل الصندوق اليومي وجدول المقبوضات ومنصرف الأفرع (نظام الكاشير)`,
        subtitle: `تاريخ التقفيل: ${selectedDate} | رصيد أول: ${formatKWD(opBal)} د.ك | مقبوضات: ${formatKWD(totR)} د.ك | منصرف أفرع: ${formatKWD(totE)} د.ك | تحويلات عهد (وارد/صادر): ${formatKWD(toKWD(transfersInDayFils))} / ${formatKWD(toKWD(transfersOutDayFils))} د.ك | سداد مستحقات: ${formatKWD(toKWD(settlementsDayFils))} د.ك | رصيد الإغلاق: ${formatKWD(closeBal)} د.ك`,
        summaryCards: [
          { label: 'رصيد أول الصندوق (الافتتاحي)', value: opBal },
          { label: 'إجمالي المقبوضات (+)', value: totR },
          { label: 'إجمالي منصرف الأفرع (-)', value: totE },
          { label: 'رصيد الإغلاق المتبقي بالصندوق', value: closeBal }
        ],
        headers,
        rows: paired,
        totalsRow,
        sections: [
          {
            title: `تجميعات منصرف الأفرع بالتفصيل ليوم ${selectedDate}`,
            headers: ['الفرع (فرع كذا)', 'إجمالي المنصرف (صرف كذا) (د.ك)', 'نسبة المنصرف', 'عدد الحركات'],
            rows: branchList,
            totalsRow: ['إجمالي كل الأفرع', totE, totEFils > 0 ? '100%' : '—', exps.length]
          }
        ]
      });
      return;
    }

    if (journalViewMode === 'branch-multicolumn') {
      const activeBranches = uniqueBranches.filter(b => b && b !== 'all' && b !== 'عام');
      const filteredDayTx = parsedRows.filter(row => {
        const normRowDate = normalizeExcelDate(row.date);
        if (!normRowDate || !normSelected || normRowDate !== normSelected) return false;
        if (selectedBranch !== 'all' && !matchBranch(row.branch, selectedBranch)) return false;
        if (selectedEmployee !== 'all' && row.employee.trim().toLowerCase() !== selectedEmployee.trim().toLowerCase()) return false;
        if (searchQuery.trim() && !isArabicSearchMatch(searchQuery, row.employee, row.category, row.description, row.branch)) {
          return false;
        }
        return true;
      }).filter(row => !isTransferType(row.type, row.category, row.description) && !isSettlementTransactionType(row.type, row.category, row.description));

      const branchHeaders = activeBranches.map(b => `مصروفات فرع ${b} (-)`);
      const headers = [
        'م',
        'المسؤول / الصندوق',
        'الفرع التابع',
        'التصنيف',
        'البيان والتفاصيل',
        'عمود المقبوضات (وارد +)',
        ...branchHeaders,
        'مصروفات أخرى / غير مصنفة (-)',
        'إجمالي المصروفات (-)',
        'صافي الأثر النقدي (د.ك)'
      ];

      let totReceiptsFils = 0;
      let totExpensesFils = 0;
      const branchExpenseSumsFils: Record<string, number> = {};
      activeBranches.forEach(b => { branchExpenseSumsFils[b] = 0; });
      let totOtherFils = 0;

      const rows = filteredDayTx.map((row, idx) => {
        const isAccrual = isAccrualType(row.type, row.category, row.description);
        const receiptFils = row.income > 0 ? toFils(row.income) : 0;
        const expFils = (row.expense > 0 && !isAccrual && !isExcludedFromOperatingExpense(row.type, row.category, row.description))
          ? toFils(row.expense)
          : 0;
        totReceiptsFils += receiptFils;
        totExpensesFils += expFils;

        let matchedBranch = '';
        if (expFils > 0) {
          for (const b of activeBranches) {
            if (matchBranch(row.branch, b)) {
              matchedBranch = b;
              break;
            }
          }
          if (matchedBranch) {
            branchExpenseSumsFils[matchedBranch] = (branchExpenseSumsFils[matchedBranch] || 0) + expFils;
          } else {
            totOtherFils += expFils;
          }
        }

        const expAmt = toKWD(expFils);
        const receiptAmt = toKWD(receiptFils);

        return [
          idx + 1,
          row.employee,
          row.branch,
          row.category,
          row.description,
          receiptAmt,
          ...activeBranches.map(b => b === matchedBranch ? expAmt : 0),
          matchedBranch ? 0 : expAmt,
          expAmt,
          toKWD(receiptFils - expFils)
        ];
      });

      const totReceipts = toKWD(totReceiptsFils);
      const totExpenses = toKWD(totExpensesFils);

      const totalsRow = [
        'الإجمالي العام لليومية',
        '-',
        '-',
        '-',
        `عدد العمليات: ${rows.length}`,
        totReceipts,
        ...activeBranches.map(b => toKWD(branchExpenseSumsFils[b] || 0)),
        toKWD(totOtherFils),
        totExpenses,
        toKWD(totReceiptsFils - totExpensesFils)
      ];

      exportReportToExcel({
        fileName: `يومية_المقبوضات_ومصروفات_الأفرع_${selectedDate}`,
        sheetName: 'اليومية التحليلية بالأفرع',
        reportTitle: `دفتر اليومية العامة والتحليلية متعددة الأعمدة (المقبوضات ومصروفات الأفرع)`,
        subtitle: `تاريخ اليومية: ${selectedDate} | إجمالي المقبوضات: ${formatKWD(totReceipts)} د.ك | إجمالي المصروفات: ${formatKWD(totExpenses)} د.ك | صافي اليومية: ${formatKWD(totReceipts - totExpenses)} د.ك`,
        summaryCards: [
          { label: 'إجمالي المقبوضات اليومية (+)', value: totReceipts },
          { label: 'إجمالي مصروفات الأفرع (-)', value: totExpenses },
          { label: 'صافي حركة اليومية (د.ك)', value: totReceipts - totExpenses },
          { label: 'عدد العمليات', value: `${rows.length} حركة` }
        ],
        headers,
        rows,
        totalsRow
      });
      return;
    }

    const fileName = `يومية_الصناديق_صرف_وعليه_${selectedDate}`;

    // Table 1: Funds Summary (صرف إيه وعليه إيه)
    const summaryHeaders = [
      'م',
      'الصندوق / أمين العهدة',
      'نطاق الحساب',
      'الفرع التابع',
      'رصيد أول اليوم (د.ك)',
      'الوارد والتغذية اليوم (+)',
      'مصروفات التشغيل (صرف إيه) (-)',
      'تحويلات عهد صادرة (مستبعدة) (-)',
      'ما عليه بنهاية اليوم (عليه إيه) (د.ك)',
      'التزامات آجلة',
      'عدد حركات الصرف',
      'الموقف المالي'
    ];

    const summaryRows = filteredFundRecords.map((rec, idx) => {
      const status = rec.closingBalance > 0 ? 'عهدة قائمة في ذمته' : (rec.closingBalance < 0 ? 'مستحق له (دائن)' : 'مسوّى مطابق');
      const scopeAr = rec.scope === 'dashboard_custody' ? 'عهدة بالمركز المالي' : rec.scope === 'dashboard_suspense' ? 'حساب وسيط/تسوية' : 'حساب من الحركات فقط';
      return [
        idx + 1,
        rec.employee,
        scopeAr,
        rec.branch,
        rec.openingBalance,
        rec.todayIncome,
        rec.todaySpent,
        rec.todayTransfersOut,
        rec.closingBalance,
        rec.unpaidAccruals,
        rec.spentCount,
        status
      ];
    });

    // Table 2: Detailed Operating Expense Items Spent
    const detailHeaders = [
      'م',
      'الصندوق / العهدة',
      'الفرع',
      'نوع الصرف',
      'التصنيف / البند',
      'البيان والشرح التفصيلي',
      'المبلغ المنصرف (د.ك)'
    ];

    const detailRows = allTodaySpentItems.map((item, idx) => [
      idx + 1,
      item.employee,
      item.branch,
      'مصروف تشغيلي نقدي',
      item.category,
      item.description,
      item.amount
    ]);

    const transferRows = allTodayTransferOutItems.map((item, idx) => [
      idx + 1,
      item.employee,
      item.branch,
      'تحويل عهدة صادر (مستبعد من المصروف)',
      item.category,
      item.description,
      item.amount
    ]);

    const excelSections: any[] = [
      {
        title: `بيان مفردات وبنود المصروفات التشغيلية لتاريخ ${selectedDate} (مطابق للكاشير والمصفوفة)`,
        headers: detailHeaders,
        rows: detailRows,
        totalsRow: [
          'إجمالي المصروفات التشغيلية',
          '-',
          '-',
          '-',
          '-',
          `عدد البنود: ${allTodaySpentItems.length}`,
          dailyTotals.totalSpent
        ]
      }
    ];

    if (transferRows.length > 0) {
      excelSections.push({
        title: `تحويلات العهد الصادرة المنفصلة بتاريخ ${selectedDate} (لا تدخل في إجمالي المصروفات)`,
        headers: detailHeaders,
        rows: transferRows,
        totalsRow: [
          'إجمالي تحويلات العهد الصادرة',
          '-',
          '-',
          '-',
          '-',
          `عدد التحويلات: ${allTodayTransferOutItems.length}`,
          dailyTotals.totalTransfersOut
        ]
      });
    }

    exportReportToExcel({
      fileName,
      sheetName: 'يومية الصناديق',
      reportTitle: `تقرير اليومية المجمعة للصناديق والعهد (بيان ما صُرف وما في الذمة)`,
      subtitle: `تاريخ اليومية: ${selectedDate} | عدد الصناديق: ${filteredFundRecords.length} | المصروف التشغيلي: ${formatKWD(dailyTotals.totalSpent)} د.ك | تحويلات عهد صادرة (منفصلة): ${formatKWD(dailyTotals.totalTransfersOut)} د.ك`,
      summaryCards: [
        { label: 'إجمالي المصروفات التشغيلية (صرف إيه)', value: dailyTotals.totalSpent },
        { label: 'تحويلات العهد الصادرة (منفصلة)', value: dailyTotals.totalTransfersOut },
        { label: 'إجمالي الوارد والتغذية اليوم (+)', value: dailyTotals.totalIncome },
        { label: 'إجمالي العهد القائمة (عليه إيه)', value: dailyTotals.totalClosing },
        { label: 'رصيد أول اليوم لكافة الصناديق', value: dailyTotals.totalOpening }
      ],
      headers: summaryHeaders,
      rows: summaryRows,
      totalsRow: [
        'الإجمالي المجمع لكافة الصناديق',
        '-',
        '-',
        '-',
        dailyTotals.totalOpening,
        dailyTotals.totalIncome,
        dailyTotals.totalSpent,
        dailyTotals.totalTransfersOut,
        dailyTotals.totalClosing,
        dailyTotals.totalAccruals,
        dailyTotals.totalSpentTransactions,
        '-'
      ],
      sections: excelSections
    });
  };

  // Export to PDF
  const handleExportPDF = async () => {
    const targetId = journalViewMode === 'cashier-closing'
      ? 'printable-cashier-closing'
      : (journalViewMode === 'branch-multicolumn' ? 'printable-branch-journal' : 'printable-daily-journal');
    const el = document.getElementById(targetId);
    if (!el) return;

    setPdfLoading(true);
    setPdfError(null);
    try {
      const orientation = printOptions.paperSize === 'A4-portrait' ? 'portrait' : 'landscape';
      const filename = journalViewMode === 'cashier-closing'
        ? `محضر_تقفيل_الصندوق_واليومية_${selectedDate}.pdf`
        : (journalViewMode === 'branch-multicolumn'
          ? `يومية_المقبوضات_ومصروفات_الأفرع_${selectedDate}.pdf`
          : `يومية_الصناديق_صرف_وعليه_${selectedDate}.pdf`);
      await exportElementToPDF(el, {
        filename,
        orientation,
        margins: 'narrow',
        scale: 100
      });
    } catch (err) {
      console.error('Error exporting PDF:', err);
      setPdfError('حدث خطأ أثناء تصدير ملف اليومية كـ PDF. يرجى المحاولة مرة أخرى.');
    } finally {
      setPdfLoading(false);
    }
  };

  // Direct Browser Print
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

  const hasActiveFilters =
    selectedBranch !== 'all' ||
    selectedEmployee !== 'all' ||
    statusFilter !== 'all' ||
    fundScopeFilter !== 'all' ||
    searchQuery.trim() !== '';

  const resetAllFilters = () => {
    setSelectedBranch('all');
    setSelectedEmployee('all');
    setStatusFilter('all');
    setFundScopeFilter('all');
    setSearchQuery('');
  };

  return (
    <div className="max-w-7xl mx-auto space-y-6 pb-24 min-w-0">
      {/* Top Header Section */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 no-print border-b border-gray-200 pb-6 min-w-0">
        <div className="space-y-3 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse"></span>
            <span className="text-xs font-black text-emerald-800 uppercase tracking-widest">
              Daily Cash Reconciliation & Fund Auditing
            </span>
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
          <h1 className="fluid-page-title font-black text-slate-950 tracking-tight leading-tight flex flex-wrap items-center gap-2">
            <span>دفتر</span>
            <span className="text-emerald-600 font-serif italic">اليومية المجمعة</span>
          </h1>
          <p className="text-slate-600 max-w-2xl font-medium text-sm sm:text-base leading-relaxed">
            حدد أي تاريخ لعرض الموقف المالي الدقيق لكل صندوق وعُهدة: <strong className="text-slate-900 font-black">صرف إيه في هذا اليوم</strong> بالتفصيل، و<strong className="text-emerald-700 font-black">عليه إيه في ذمته</strong> من رصيد عهدة متبقية.
          </p>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              loadAllTransactions(true);
              if (onRefresh) onRefresh();
            }}
            disabled={loading}
            aria-label="تحديث بيانات اليومية المجمعة من الخادم"
            className="min-h-[40px] px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-bold text-xs flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50 whitespace-nowrap"
            title="تحديث البيانات من السيرفر"
          >
            <RefreshCw size={16} className={loading ? 'animate-spin text-emerald-600' : ''} />
            <span>تحديث</span>
          </button>

          <button
            type="button"
            onClick={handleExportPDF}
            disabled={loading || pdfLoading || (journalViewMode === 'fund-summary' ? filteredFundRecords.length === 0 : parsedRows.length === 0)}
            aria-label="تصدير دفتر اليومية إلى ملف PDF"
            className="min-h-[40px] px-4 py-2.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-black text-xs flex items-center gap-2 shadow-sm transition-all cursor-pointer disabled:opacity-40 whitespace-nowrap"
          >
            <FileDown size={16} />
            <span>{pdfLoading ? 'جاري إنشاء PDF...' : 'تصدير PDF'}</span>
          </button>

          <button
            type="button"
            onClick={handleExportExcel}
            disabled={loading || (journalViewMode === 'fund-summary' ? filteredFundRecords.length === 0 : parsedRows.length === 0)}
            aria-label="تصدير دفتر اليومية إلى ملف إكسيل Excel"
            className="min-h-[40px] px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-black text-xs flex items-center gap-2 shadow-sm transition-all cursor-pointer disabled:opacity-40 whitespace-nowrap"
          >
            <FileSpreadsheet size={16} />
            <span>تصدير إكسيل (Excel)</span>
          </button>

          <button
            type="button"
            onClick={handlePrint}
            disabled={loading || (journalViewMode === 'fund-summary' ? filteredFundRecords.length === 0 : parsedRows.length === 0)}
            aria-label="طباعة دفتر اليومية المجمعة"
            className="min-h-[40px] px-5 py-2.5 bg-slate-950 hover:bg-black text-white rounded-xl font-black text-xs flex items-center gap-2 shadow-md transition-all cursor-pointer disabled:opacity-40 whitespace-nowrap"
          >
            <Printer size={16} />
            <span>طباعة اليومية</span>
          </button>
        </div>
      </div>

      {/* View Mode Switcher (No Print) */}
      <div className="no-print bg-slate-100 p-1.5 rounded-2xl flex flex-col md:flex-row items-stretch gap-2 border border-slate-200">
        {/* 1. Cashier Closing & Counter-Facing Journal (PRIMARY) */}
        <button
          onClick={() => setJournalViewMode('cashier-closing')}
          className={`flex-1 py-3 px-4 rounded-xl text-xs sm:text-sm font-black transition-all flex items-center justify-center sm:justify-start gap-2.5 cursor-pointer ${
            journalViewMode === 'cashier-closing'
              ? 'bg-emerald-900 text-white shadow-xs'
              : 'text-slate-700 hover:text-slate-950 hover:bg-slate-200/60'
          }`}
        >
          <Receipt size={18} className={journalViewMode === 'cashier-closing' ? 'text-emerald-300' : 'text-slate-500'} />
          <div className="text-right">
            <div className="flex items-center gap-2">
              <span className="font-black">نظام الكاشير وتقفيل الصندوق اليومي</span>
              <span className={`text-[10px] px-2 py-0.5 rounded-md font-bold ${
                journalViewMode === 'cashier-closing' ? 'bg-emerald-700 text-emerald-100' : 'bg-slate-200 text-slate-700'
              }`}>
                مقبوضات يقابلها منصرف الأفرع
              </span>
            </div>
            <span className={`text-[11px] block font-medium ${journalViewMode === 'cashier-closing' ? 'text-emerald-200' : 'text-slate-500'}`}>
              عمود مقبوضات يقابله فرع كذا يوم كذا صرف كذا + تجميعات بالكل تحت والرصيد وجرد الدرج
            </span>
          </div>
        </button>

        {/* 2. Branch Multi-Column Matrix */}
        <button
          onClick={() => setJournalViewMode('branch-multicolumn')}
          className={`flex-1 py-3 px-4 rounded-xl text-xs sm:text-sm font-black transition-all flex items-center justify-center sm:justify-start gap-2.5 cursor-pointer ${
            journalViewMode === 'branch-multicolumn'
              ? 'bg-white text-emerald-950 shadow-xs border border-slate-200'
              : 'text-slate-700 hover:text-slate-950 hover:bg-slate-200/60'
          }`}
        >
          <Layers size={18} className={journalViewMode === 'branch-multicolumn' ? 'text-emerald-600' : 'text-slate-400'} />
          <div className="text-right">
            <div className="flex items-center gap-2">
              <span className="font-black">اليومية التحليلية الشبكية (Matrix)</span>
              <span className={`text-[10px] px-2 py-0.5 rounded-md font-bold ${
                journalViewMode === 'branch-multicolumn' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'
              }`}>
                أعمدة أفقية
              </span>
            </div>
            <span className="text-[11px] text-slate-500 font-medium">
              عمود مستقل لكل فرع في جدول أفقي موسع مع إجمالي المنصرف
            </span>
          </div>
        </button>

        {/* 3. Funds & Custody Balances Summary */}
        <button
          onClick={() => setJournalViewMode('fund-summary')}
          className={`flex-1 py-3 px-4 rounded-xl text-xs sm:text-sm font-black transition-all flex items-center justify-center sm:justify-start gap-2.5 cursor-pointer ${
            journalViewMode === 'fund-summary'
              ? 'bg-white text-slate-950 shadow-xs border border-slate-200'
              : 'text-slate-700 hover:text-slate-950 hover:bg-slate-200/60'
          }`}
        >
          <Wallet size={18} className={journalViewMode === 'fund-summary' ? 'text-emerald-600' : 'text-slate-400'} />
          <div className="text-right">
            <span className="font-black">موقف الصناديق والعهد (صرف إيه وعليه إيه)</span>
            <span className="text-[11px] text-slate-500 font-medium block">
              كشف تفصيلي لحسابات أمناء الصناديق والعهد المعلقة
            </span>
          </div>
        </button>
      </div>

      {/* Filter Control Bar (no-print) */}
      <div className="no-print bg-white p-4 sm:p-6 rounded-3xl border border-slate-200/90 shadow-xs space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* 1. Date Selector */}
          <div className="space-y-1.5 min-w-0">
            <label htmlFor="daily-journal-date" className="text-xs font-black text-slate-800 flex items-center gap-1.5">
              <Calendar size={15} className="text-emerald-600" />
              <span>تاريخ اليومية المطلوب</span>
            </label>
            <input
              id="daily-journal-date"
              type="date"
              aria-label="تاريخ اليومية المطلوب"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="bidi-ltr w-full min-h-[40px] px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 outline-hidden transition-all"
            />
          </div>

          {/* 2. Branch Filter */}
          <div className="space-y-1.5 min-w-0">
            <label htmlFor="daily-journal-branch" className="text-xs font-black text-slate-800 flex items-center gap-1.5">
              <Building size={15} className="text-emerald-600" />
              <span>الفرع المستهدف</span>
            </label>
            <select
              id="daily-journal-branch"
              aria-label="الفرع المستهدف"
              value={selectedBranch}
              onChange={(e) => setSelectedBranch(e.target.value)}
              className="w-full min-h-[40px] px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 outline-hidden transition-all cursor-pointer"
            >
              <option value="all">كافة الفروع والمواقع</option>
              {uniqueBranches.map(b => (
                <option key={b} value={b}>{b}</option>
              ))}
            </select>
          </div>

          {/* 3. Employee / Custodian Filter */}
          <div className="space-y-1.5 min-w-0">
            <label htmlFor="daily-journal-employee" className="text-xs font-black text-slate-800 flex items-center gap-1.5">
              <User size={15} className="text-emerald-600" />
              <span>الصندوق / أمين العهدة</span>
            </label>
            <select
              id="daily-journal-employee"
              aria-label="الصندوق أو أمين العهدة"
              value={selectedEmployee}
              onChange={(e) => setSelectedEmployee(e.target.value)}
              className="w-full min-h-[40px] px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 outline-hidden transition-all cursor-pointer"
            >
              <option value="all">كافة الصناديق والعهد ({loading && allRows.length === 0 ? '...' : allKnownFundNames.length} صندوق)</option>
              {allKnownFundNames.map(emp => (
                <option key={emp} value={emp}>{emp}</option>
              ))}
            </select>
          </div>

          {/* 4. Quick Search */}
          <div className="space-y-1.5 min-w-0">
            <label htmlFor="daily-journal-search" className="text-xs font-black text-slate-800 flex items-center gap-1.5">
              <Search size={15} className="text-emerald-600" />
              <span>بحث سريع في الصندوق أو البند</span>
            </label>
            <div className="relative">
              <input
                id="daily-journal-search"
                type="text"
                aria-label="بحث سريع في الصندوق أو البند"
                placeholder="ابحث باسم الصندوق أو بند الصرف..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full min-h-[40px] px-3.5 py-2.5 pr-9 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 outline-hidden transition-all"
              />
              <Search size={14} className="absolute right-3 top-3 text-slate-400" />
            </div>
          </div>
        </div>

        {/* Quick Date Presets & Status Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100 text-xs">
          {/* Quick Date Buttons anchored to Asia/Kuwait */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-slate-500 font-bold ml-1">تاريخ سريع (توقيت الكويت):</span>
            <button
              type="button"
              onClick={() => setSelectedDate(todayStr)}
              aria-label="اختيار تاريخ اليوم"
              className={`min-h-[40px] px-3 py-1.5 rounded-lg transition-all cursor-pointer font-black whitespace-nowrap ${
                selectedDate === todayStr ? 'bg-emerald-600 text-white shadow-xs' : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
              }`}
            >
              اليوم (<span className="bidi-ltr">{todayStr}</span>)
            </button>
            <button
              type="button"
              onClick={() => setSelectedDate(yesterdayStr)}
              aria-label="اختيار تاريخ أمس"
              className={`min-h-[40px] px-3 py-1.5 rounded-lg transition-all cursor-pointer font-bold whitespace-nowrap ${
                selectedDate === yesterdayStr ? 'bg-emerald-600 text-white shadow-xs' : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
              }`}
            >
              أمس
            </button>
            <button
              type="button"
              onClick={() => setSelectedDate(twoDaysAgoStr)}
              aria-label="اختيار تاريخ قبل يومين"
              className={`min-h-[40px] px-3 py-1.5 rounded-lg transition-all cursor-pointer font-bold whitespace-nowrap ${
                selectedDate === twoDaysAgoStr ? 'bg-emerald-600 text-white shadow-xs' : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
              }`}
            >
              قبل يومين
            </button>
            <button
              type="button"
              onClick={() => setSelectedDate(monthStartStr)}
              aria-label="اختيار أول الشهر الحالي"
              className={`min-h-[40px] px-3 py-1.5 rounded-lg transition-all cursor-pointer font-bold whitespace-nowrap ${
                selectedDate === monthStartStr ? 'bg-emerald-600 text-white shadow-xs' : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
              }`}
            >
              أول الشهر
            </button>
          </div>

          {/* Fund Scope & Status Toggle Filter + Reset */}
          <div className="flex flex-wrap items-center gap-2">
            {journalViewMode === 'fund-summary' && (
              <div className="flex flex-wrap items-center gap-1 bg-indigo-50 p-1 rounded-xl border border-indigo-200">
                <button
                  type="button"
                  onClick={() => setFundScopeFilter('all')}
                  className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                    fundScopeFilter === 'all' ? 'bg-indigo-700 text-white shadow-xs font-black' : 'text-indigo-800 hover:bg-indigo-100'
                  }`}
                >
                  كافة الحسابات والصناديق ({loading && allRows.length === 0 ? '...' : allFundRecords.length})
                </button>
                <button
                  type="button"
                  onClick={() => setFundScopeFilter('dashboard_custody')}
                  className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                    fundScopeFilter === 'dashboard_custody' ? 'bg-indigo-700 text-white shadow-xs font-black' : 'text-indigo-800 hover:bg-indigo-100'
                  }`}
                >
                  نطاق عهد المركز المالي فقط ({loading && allRows.length === 0 ? '...' : allScopeBridge.custodyFundsCount})
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => setStatusFilter('all')}
                className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                  statusFilter === 'all' ? 'bg-white text-slate-950 shadow-xs font-black' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                كافة الصناديق (<span className="bidi-ltr">{loading && allRows.length === 0 ? '...' : allFundRecords.length}</span>)
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('spent')}
                className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                  statusFilter === 'spent' ? 'bg-white text-rose-700 shadow-xs font-black' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                صرفت تشغيل اليوم (<span className="bidi-ltr">{loading && allRows.length === 0 ? '...' : allFundRecords.filter(r => r.hasSpentToday).length}</span>)
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('owing')}
                className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                  statusFilter === 'owing' ? 'bg-white text-emerald-800 shadow-xs font-black' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                عليها عهدة في ذمتها (<span className="bidi-ltr">{loading && allRows.length === 0 ? '...' : allFundRecords.filter(r => r.closingBalance > 0).length}</span>)
              </button>
            </div>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetAllFilters}
                aria-label="إعادة تعيين فلاتر اليومية"
                className="min-h-[40px] px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 rounded-xl font-black text-xs cursor-pointer whitespace-nowrap"
              >
                إعادة ضبط الفلاتر
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Error & PDF Error Banners */}
      {(error || pdfError) && (
        <div className="p-4 bg-rose-50 border border-rose-200 text-rose-800 text-sm font-bold rounded-2xl flex flex-wrap items-center justify-between gap-3 no-print">
          <div className="flex items-center gap-3">
            <AlertCircle size={18} className="text-rose-600 shrink-0" />
            <span>{error || pdfError}</span>
          </div>
          <div className="flex items-center gap-2">
            {error && (
              <button
                type="button"
                onClick={() => loadAllTransactions(true)}
                className="min-h-[40px] px-4 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-black cursor-pointer whitespace-nowrap"
              >
                إعادة المحاولة
              </button>
            )}
            {pdfError && (
              <button
                type="button"
                onClick={() => setPdfError(null)}
                className="min-h-[40px] px-3 py-1.5 bg-white border border-rose-200 text-rose-700 rounded-xl text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                إغلاق التنبيه
              </button>
            )}
          </div>
        </div>
      )}

      {/* Primary Content: Cashier Closing Journal (Default) vs Branch Matrix vs Fund Summary */}
      {journalViewMode === 'cashier-closing' ? (
        <CashierDailyClosingJournal
          selectedDate={selectedDate}
          transactions={parsedRows}
          branches={uniqueBranches}
          companyProfile={companyProfile}
          printOptions={printOptions}
          onChangePrintOptions={setPrintOptions}
          onOpenSettings={() => setIsSettingsOpen(true)}
          searchQuery={searchQuery}
          selectedBranchFilter={selectedBranch}
          selectedEmployeeFilter={selectedEmployee}
          loading={loading}
        />
      ) : journalViewMode === 'branch-multicolumn' ? (
        <BranchMultiColumnJournal
          selectedDate={selectedDate}
          transactions={parsedRows}
          branches={uniqueBranches}
          companyProfile={companyProfile}
          printOptions={printOptions}
          onChangePrintOptions={setPrintOptions}
          onOpenSettings={() => setIsSettingsOpen(true)}
          searchQuery={searchQuery}
          selectedBranchFilter={selectedBranch}
          selectedEmployeeFilter={selectedEmployee}
          loading={loading}
        />
      ) : (
        <>
          {/* Print Toolbar Component */}
          <div className="no-print">
        <PrintToolbar
          options={printOptions}
          onChangeOptions={setPrintOptions}
          onPrint={handlePrint}
          onExportPDF={handleExportPDF}
          pdfLoading={pdfLoading}
          onOpenSettings={() => setIsSettingsOpen(true)}
          allowThermal={true}
        />
      </div>

      {/* Main Printable & Display Container */}
      <div 
        id="printable-daily-journal" 
        className="bg-white rounded-3xl border border-slate-200/80 shadow-sm overflow-hidden print:border-none print:shadow-none print:overflow-visible relative"
      >
        <PrintWatermark type={printOptions.watermark} />

        {/* Global Print CSS Styles */}
        <style dangerouslySetInnerHTML={{ __html: `
          @media print {
            html, body, #root, .flex.h-screen, main, [dir="rtl"] {
              height: auto !important;
              min-height: 0 !important;
              max-height: none !important;
              overflow: visible !important;
              display: block !important;
              position: static !important;
            }
            aside, header, .no-print {
              display: none !important;
            }
            @page {
              margin: 8mm;
              size: ${printOptions.paperSize === 'A4-portrait' ? 'A4 portrait' : 'A4 landscape'};
            }
            body {
              background: white !important;
              color: black !important;
              -webkit-print-color-adjust: exact;
              print-color-adjust: exact;
              font-family: system-ui, -apple-system, sans-serif !important;
            }
            #printable-daily-journal {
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
              margin: 0 auto !important;
              border: 1px solid #475569 !important;
            }
            tr {
              page-break-inside: avoid !important;
              break-inside: avoid !important;
            }
            th, td {
              border: 1px solid #94a3b8 !important;
              padding: 4px 6px !important;
              text-align: right !important;
              font-size: 8.5pt !important;
            }
            th {
              font-weight: 800 !important;
              background-color: #f1f5f9 !important;
              color: #0f172a !important;
            }
            .print-hidden-row {
              display: none !important;
            }
            .break-inside-avoid {
              page-break-inside: avoid !important;
              break-inside: avoid !important;
            }
          }
        ` }} />

        {/* Printable Official Document Header */}
        <div className="p-6 border-b border-slate-200">
          <PrintHeader
            documentTitleAr="يومية الصناديق والعهد (بيان ما صُرف وما في الذمة)"
            documentTitleEn="DAILY CONSOLIDATED CASH JOURNAL & CUSTODY BALANCES"
            documentNumber={`JRNL-${selectedDate.replace(/-/g, '')}`}
            date={selectedDate}
            profile={companyProfile}
            showQRCode={printOptions.showQRCode}
            showLetterhead={printOptions.showLetterhead}
            qrPayload={JSON.stringify({
              org: companyProfile.companyNameAr,
              doc: 'يومية الصناديق',
              dt: selectedDate,
              spent: dailyTotals.totalSpent,
              owing: dailyTotals.totalClosing,
              funds: filteredFundRecords.length
            })}
            extraMeta={[
              { label: 'تاريخ اليومية', value: selectedDate },
              { label: 'الفرع المستهدف', value: selectedBranch === 'all' ? 'كافة الفروع' : selectedBranch },
              {
                label: 'إجمالي المصروفات التشغيلية (صرف إيه)',
                value: loading && allRows.length === 0
                  ? 'جاري التحميل...'
                  : error && allRows.length === 0
                  ? 'غير متاح'
                  : `${formatKWD(dailyTotals.totalSpent)} د.ك`
              },
              {
                label: 'إجمالي العهد القائمة (عليه إيه)',
                value: loading && allRows.length === 0
                  ? 'جاري التحميل...'
                  : error && allRows.length === 0
                  ? 'غير متاح'
                  : `${formatKWD(dailyTotals.totalClosing)} د.ك`
              }
            ]}
          />
        </div>

        {/* Top 4 Financial Metric Cards: (صرف إيه وعليه إيه) */}
        <div className="p-4 sm:p-6 bg-slate-50/70 border-b border-slate-200">
          {loading && allRows.length === 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {[0, 1, 2, 3].map(idx => (
                <div key={idx} className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs animate-pulse space-y-2.5">
                  <div className="h-3.5 w-2/3 bg-slate-200 rounded" />
                  <div className="h-7 w-1/2 bg-slate-300 rounded" />
                  <div className="h-3 w-3/4 bg-slate-100 rounded" />
                </div>
              ))}
            </div>
          ) : error && allRows.length === 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                'إجمالي المصروفات التشغيلية (صرف إيه)',
                'الوارد والتغذية المستلمة',
                'العهد القائمة (عليه إيه)',
                'رصيد أول اليوم في الذمة'
              ].map((lbl, idx) => (
                <div key={idx} className="bg-white p-4 rounded-2xl border border-rose-200 shadow-xs min-w-0">
                  <p className="text-xs font-black text-rose-700 mb-1">{lbl}</p>
                  <p className="fluid-kpi font-black text-slate-400 font-mono">—</p>
                  <p className="text-[11px] font-bold text-rose-600 mt-1">غير متاح حالياً</p>
                </div>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {/* Card 1: Operating Expenses ONLY (matches Cashier & Matrix) */}
              <div className="bg-white p-4 rounded-2xl border-2 border-rose-200 shadow-xs min-w-0">
                <div className="flex items-center justify-between text-rose-600 mb-1">
                  <span className="text-xs font-black uppercase">إجمالي المنصرف التشغيلي (صرف إيه)</span>
                  <TrendingDown size={18} />
                </div>
                <p className="fluid-kpi font-black text-rose-700 font-mono">
                  <span className="bidi-ltr">{formatKWD(dailyTotals.totalSpent)}</span> <span className="text-xs font-bold font-sans">د.ك</span>
                </p>
                <p className="text-[11px] text-slate-500 font-bold mt-1">
                  مطابق للكاشير والمصفوفة: <span className="bidi-ltr">{dailyTotals.fundsSpentCount}</span> صناديق (<span className="bidi-ltr">{dailyTotals.totalSpentTransactions}</span> مصروف)
                </p>
                {dailyTotals.totalTransfersOut > 0 && (
                  <p className="text-[10px] font-black text-indigo-700 mt-1 bg-indigo-50 px-2 py-0.5 rounded-md border border-indigo-200 w-fit">
                    + تحويلات عهد صادرة منفصلة: <span className="bidi-ltr font-mono">{formatKWD(dailyTotals.totalTransfersOut)} د.ك</span>
                  </p>
                )}
              </div>

              {/* Card 2: What was received today (الوارد والتغذية) */}
              <div className="bg-white p-4 rounded-2xl border-2 border-blue-200 shadow-xs min-w-0">
                <div className="flex items-center justify-between text-blue-600 mb-1">
                  <span className="text-xs font-black uppercase">الوارد والتغذية المستلمة</span>
                  <ArrowDownRight size={18} />
                </div>
                <p className="fluid-kpi font-black text-blue-700 font-mono">
                  <span className="bidi-ltr">{formatKWD(dailyTotals.totalIncome)}</span> <span className="text-xs font-bold font-sans">د.ك</span>
                </p>
                <p className="text-[11px] text-slate-500 font-bold mt-1">
                  مقبوضات: <span className="bidi-ltr font-mono">{formatKWD(dailyTotals.totalOperatingIncome)}</span> • تحويل وارد: <span className="bidi-ltr font-mono">{formatKWD(dailyTotals.totalTransfersIn)}</span>
                </p>
              </div>

              {/* Card 3: What funds owe / Custody Remaining (عليه إيه في ذمته) */}
              <div className="bg-white p-4 rounded-2xl border-2 border-emerald-300 shadow-xs min-w-0">
                <div className="flex items-center justify-between text-emerald-700 mb-1">
                  <span className="text-xs font-black uppercase">العهد القائمة (عليه إيه)</span>
                  <Wallet size={18} />
                </div>
                <p className="fluid-kpi font-black text-emerald-800 font-mono">
                  <span className="bidi-ltr">{formatKWD(dailyTotals.totalClosing)}</span> <span className="text-xs font-bold font-sans">د.ك</span>
                </p>
                <p className="text-[11px] text-slate-500 font-bold mt-1">
                  {fundScopeFilter === 'dashboard_custody'
                    ? 'نطاق عهد الموظفين المعتمدة بالمركز المالي فقط'
                    : `شامل كافة الصناديق والحسابات (${filteredFundRecords.length} حساب)`}
                </p>
              </div>

              {/* Card 4: Opening balance of all funds (رصيد أول اليوم) */}
              <div className="bg-slate-900 text-white p-4 rounded-2xl border border-slate-800 shadow-xs min-w-0">
                <div className="flex items-center justify-between text-slate-300 mb-1">
                  <span className="text-xs font-black uppercase">رصيد أول اليوم في الذمة</span>
                  <Coins size={18} className="text-amber-400" />
                </div>
                <p className="fluid-kpi font-black text-amber-400 font-mono">
                  <span className="bidi-ltr">{formatKWD(dailyTotals.totalOpening)}</span> <span className="text-xs font-bold font-sans">د.ك</span>
                </p>
                <p className="text-[11px] text-slate-400 font-bold mt-1">
                  الرصيد في ذمة الصناديق عند بداية اليوم
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Numeric Reconciliation Bridge Panel (Reconciles Fund View ⇄ Cashier/Matrix ⇄ Dashboard) */}
        {!(loading && allRows.length === 0) && !(error && allRows.length === 0) && (
          <div className="p-4 sm:p-6 bg-indigo-50/40 border-b border-indigo-200/80 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Scale size={18} className="text-indigo-700 shrink-0" />
                <h3 className="text-xs sm:text-sm font-black text-indigo-950">
                  جسر المطابقة الرقمية: موقف الصناديق ⇄ الكاشير والمصفوفة ⇄ المركز المالي
                </h3>
              </div>
              <span className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-white border border-indigo-200 text-indigo-800">
                المعروض: {fundScopeFilter === 'dashboard_custody' ? 'نطاق عهد المركز المالي فقط' : 'كافة الصناديق وحسابات سجل الحركات'}
              </span>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
              {/* Left: Expense Bridge vs Cashier/Matrix */}
              <div className="bg-white rounded-2xl p-4 border border-rose-200/80 shadow-2xs space-y-2.5">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                  <span className="font-black text-slate-900">1. مطابقة المنصرف اليومي مع الكاشير والمصفوفة</span>
                  <span className="px-2 py-0.5 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded font-black text-[10px]">
                    تحويلات العهد مستبعدة من المصروفات
                  </span>
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-700">إجمالي المصروفات التشغيلية (مطابق للكاشير والمصفوفة):</span>
                    <span className="font-mono font-black text-rose-700 bidi-ltr">{formatKWD(filteredBridge.operatingExpensesKWD)} د.ك</span>
                  </div>
                  <div className="flex items-center justify-between text-indigo-800">
                    <span className="font-bold">(+) تحويلات عهد صادرة منفصلة (لا تدخل ضمن المصروفات):</span>
                    <span className="font-mono font-black bidi-ltr">{formatKWD(filteredBridge.outgoingTransfersKWD)} د.ك</span>
                  </div>
                  {filteredBridge.settlementsAndClosingsKWD > 0 && (
                    <div className="flex items-center justify-between text-amber-800">
                      <span className="font-bold">(+) سداد التزامات آجلة وتصفية صناديق (منفصلة عن المصروف):</span>
                      <span className="font-mono font-black bidi-ltr">{formatKWD(filteredBridge.settlementsAndClosingsKWD)} د.ك</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between pt-1.5 border-t border-slate-200 font-black text-slate-950">
                    <span>إجمالي التدفق النقدي الخارج من الصناديق اليوم:</span>
                    <span className="font-mono bidi-ltr">{formatKWD(filteredBridge.totalCashOutflowsKWD)} د.ك</span>
                  </div>
                </div>
              </div>

              {/* Right: Scope & Balance Bridge vs Dashboard */}
              <div className="bg-white rounded-2xl p-4 border border-emerald-200/80 shadow-2xs space-y-2.5">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                  <span className="font-black text-slate-900">2. جسر نطاق الأرصدة مع المركز المالي (Dashboard)</span>
                  <span className="px-2 py-0.5 bg-slate-100 text-slate-700 border border-slate-200 rounded font-bold text-[10px]">
                    حتى تاريخ <span className="bidi-ltr">{selectedDate}</span>
                  </span>
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-slate-700">
                      عهد الموظفين المعتمدة بالمركز المالي (<span className="bidi-ltr">{allScopeBridge.custodyFundsCount}</span> عهدة):
                    </span>
                    <span className="font-mono font-black text-emerald-800 bidi-ltr">
                      {formatKWD(allScopeBridge.custodyLedgerNetKWD)} د.ك
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-amber-800">
                    <span className="font-bold">
                      (+) حسابات التسوية والوسيطة في Employees ({allScopeBridge.suspenseFundsCount}):
                    </span>
                    <span className="font-mono font-black bidi-ltr">
                      {formatKWD(allScopeBridge.suspenseLedgerNetKWD)} د.ك
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-indigo-800">
                    <span className="font-bold">
                      (+) حسابات إضافية من سجل الحركات فقط ({allScopeBridge.extraAccountsCount}
                      {allScopeBridge.extraAccountNames.length > 0 ? `: ${allScopeBridge.extraAccountNames.join('، ')}` : ''}):
                    </span>
                    <span className="font-mono font-black bidi-ltr">
                      {formatKWD(allScopeBridge.extraAccountsLedgerNetKWD)} د.ك
                    </span>
                  </div>
                  <div className="flex items-center justify-between pt-1.5 border-t border-slate-200 font-black text-slate-950">
                    <span>الإجمالي الكلي لنطاق موقف الصناديق (كافة الحسابات):</span>
                    <span className="font-mono bidi-ltr">{formatKWD(allScopeBridge.totalAllFundsClosingKWD)} د.ك</span>
                  </div>
                  <div className="pt-1.5 border-t border-dashed border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 font-bold">
                    <span>
                      مرجع المركز المالي الحالي (<span className="bidi-ltr">{allScopeBridge.dashboardCustodyCount}</span> عهدة): السيولة الإيجابية{' '}
                      <strong className="font-mono text-emerald-700 bidi-ltr">{formatKWD(allScopeBridge.dashboardPositiveLiquidityKWD)}</strong> • الصافي{' '}
                      <strong className="font-mono text-slate-900 bidi-ltr">{formatKWD(allScopeBridge.dashboardNetPositionKWD)} د.ك</strong>
                    </span>
                    <span>
                      فارق دفتر التاريخ عن شيت Employees:{' '}
                      <strong className="font-mono bidi-ltr">{formatKWD(allScopeBridge.custodyVsDashboardNetDiffKWD)} د.ك</strong>
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Section 1: Main Table (كل صندوق: صرف إيه وعليه إيه) */}
        <div className="p-4 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
            <div>
              <div className="flex items-center gap-2">
                <CalendarCheck2 size={20} className="text-emerald-600" />
                <h2 className="text-base sm:text-lg font-black text-slate-900">
                  أولاً: موقف كافة الصناديق والعهد بتاريخ <span className="bidi-ltr">{selectedDate}</span> (صرف إيه وعليه إيه)
                </h2>
              </div>
              <p className="text-xs text-slate-500 font-medium mt-0.5">
                جدول تدقيق تفصيلي يوضح الرصيد الافتتاحي، الوارد، ما صرفه كل صندوق، وما في ذمته حتى نهاية اليوم
              </p>
            </div>

            {/* Expand / Collapse All Details Buttons (no-print) */}
            <div className="flex flex-wrap items-center gap-2 no-print">
              <button
                type="button"
                onClick={expandAll}
                className="min-h-[40px] px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap"
              >
                فتح كافة بنود الصرف
              </button>
              <button
                type="button"
                onClick={collapseAll}
                className="min-h-[40px] px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap"
              >
                طي التفاصيل
              </button>
            </div>
          </div>

          {loading && allRows.length === 0 ? (
            <div className="space-y-3 py-6">
              {[1, 2, 3, 4].map((skeletonIdx) => (
                <div key={skeletonIdx} className="h-14 bg-slate-100 rounded-xl animate-pulse" />
              ))}
              <p className="text-center text-xs font-bold text-slate-500 pt-2">
                جاري تجميع وحساب أرصدة ومصروفات الصناديق من المصدر...
              </p>
            </div>
          ) : error && allRows.length === 0 ? (
            <div className="py-12 text-center bg-rose-50/70 rounded-2xl border border-rose-200 space-y-3">
              <p className="text-sm font-black text-rose-800">{error}</p>
              <button
                type="button"
                onClick={() => loadAllTransactions(true)}
                className="min-h-[40px] px-5 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-black cursor-pointer"
              >
                إعادة المحاولة
              </button>
            </div>
          ) : filteredFundRecords.length === 0 ? (
            <div className="py-16 text-center text-slate-500 bg-slate-50/50 rounded-2xl border border-dashed border-slate-300 space-y-3">
              <p className="text-sm font-bold text-slate-700">
                {hasActiveFilters
                  ? 'لا توجد صناديق مطابقة للفلاتر أو البحث المحدد.'
                  : 'لا توجد بيانات صناديق أو حركات مسجلة في السجل حالياً.'}
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="min-h-[40px] px-4 py-2 bg-slate-900 hover:bg-black text-white rounded-xl text-xs font-black cursor-pointer"
                >
                  عرض كافة الصناديق وإزالة الفلاتر
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[70vh] rounded-xl border border-slate-200">
              <table className="w-full text-xs text-right border-collapse sticky-table">
                <thead>
                  <tr className="bg-slate-100 text-slate-900 border-b-2 border-slate-300">
                    <th className="sticky-th py-3 px-2 w-10 text-center bg-slate-100">م</th>
                    <th className="sticky-th sticky-col py-3 px-3 bg-slate-100">الصندوق / أمين العهدة</th>
                    <th className="sticky-th py-3 px-3 bg-slate-100">الفرع التابع</th>
                    <th className="sticky-th py-3 px-3 font-bold text-slate-700 text-left bg-slate-100">رصيد أول اليوم</th>
                    <th className="sticky-th py-3 px-3 font-black text-blue-700 text-left bg-slate-100">الوارد اليوم (+)</th>
                    <th className="sticky-th py-3 px-4 font-black text-rose-700 text-left bg-rose-50">
                      ما صرفه اليوم (صرف إيه) (-)
                    </th>
                    <th className="sticky-th py-3 px-4 font-black text-emerald-800 text-left bg-emerald-50">
                      ما عليه في ذمته (عليه إيه)
                    </th>
                    <th className="sticky-th py-3 px-3 bg-slate-100">بيان بنود ما صُرف</th>
                    <th className="sticky-th py-3 px-2.5 text-center no-print w-20 bg-slate-100">تفاصيل</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredFundRecords.map((rec, idx) => {
                    const isExpanded = !!expandedEmployees[rec.employee];
                    const hasSpent = rec.hasSpentToday;

                    return (
                      <React.Fragment key={rec.employee}>
                        <tr 
                          className={`hover:bg-slate-50 transition-colors ${
                            hasSpent ? 'bg-white' : 'bg-slate-50/30'
                          }`}
                        >
                          {/* 1. Index */}
                          <td className="py-2.5 px-2 text-center text-slate-400 font-mono">{idx + 1}</td>

                          {/* 2. Employee / Fund Name + Explicit Scope Badge */}
                          <td className="py-2.5 px-3">
                            <div className="flex flex-col gap-1">
                              <div className="flex items-center gap-2">
                                <span className={`w-2 h-2 rounded-full shrink-0 ${hasSpent ? 'bg-rose-500 animate-pulse' : 'bg-slate-300'}`}></span>
                                <span className="font-black text-slate-950 text-xs sm:text-sm">{rec.employee}</span>
                              </div>
                              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded w-fit border ${
                                rec.scope === 'dashboard_custody'
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  : rec.scope === 'dashboard_suspense'
                                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                                  : 'bg-indigo-50 text-indigo-800 border-indigo-200'
                              }`}>
                                {rec.scope === 'dashboard_custody'
                                  ? 'عهدة معتمدة بالمركز المالي'
                                  : rec.scope === 'dashboard_suspense'
                                  ? 'حساب تسوية / وسيط'
                                  : 'حساب إضافي (سجل الحركات فقط)'}
                              </span>
                            </div>
                          </td>

                          {/* 3. Branch */}
                          <td className="py-2.5 px-3 text-slate-600 font-medium">{rec.branch}</td>

                          {/* 4. Opening Balance (أول اليوم) */}
                          <td className="py-2.5 px-3 font-mono font-bold text-slate-700 text-left">
                            {formatKWD(rec.openingBalance)}
                          </td>

                          {/* 5. Today Received (الوارد) */}
                          <td className="py-2.5 px-3 font-mono font-bold text-blue-700 text-left">
                            {rec.todayIncome > 0 ? (
                              <span className="text-blue-700">+{formatKWD(rec.todayIncome)}</span>
                            ) : (
                              <span className="text-slate-300">-</span>
                            )}
                          </td>

                          {/* 6. WHAT WAS SPENT TODAY (صرف إيه - المصروفات التشغيلية فقط!) */}
                          <td className="py-2.5 px-4 font-mono font-black text-rose-700 text-left bg-rose-50/40">
                            <div className="space-y-1">
                              {rec.todaySpent > 0 ? (
                                <div className="flex items-center justify-end gap-1.5">
                                  <span className="text-rose-700 font-black text-xs sm:text-sm">
                                    -{formatKWD(rec.todaySpent)}
                                  </span>
                                  <span className="px-1.5 py-0.5 bg-rose-100 text-rose-800 rounded-md font-sans text-[10px] font-black">
                                    {rec.spentCount} بنود
                                  </span>
                                </div>
                              ) : (
                                <span className="text-slate-400 font-sans font-bold text-[11px] block">لا يوجد مصروف تشغيلي</span>
                              )}
                              {rec.todayTransfersOut > 0 && (
                                <div className="text-[10px] font-sans font-black text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded border border-indigo-200 w-fit mr-auto">
                                  + تحويل صادر: <span className="font-mono bidi-ltr">{formatKWD(rec.todayTransfersOut)}</span>
                                </div>
                              )}
                              {rec.todaySettlements > 0 && (
                                <div className="text-[10px] font-sans font-black text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200 w-fit mr-auto">
                                  + سداد آجل: <span className="font-mono bidi-ltr">{formatKWD(rec.todaySettlements)}</span>
                                </div>
                              )}
                            </div>
                          </td>

                          {/* 7. WHAT DOES HE OWE (عليه إيه!) */}
                          <td className="py-2.5 px-4 font-mono font-black text-left bg-emerald-50/40">
                            {rec.closingBalance > 0 ? (
                              <div className="flex items-center justify-end gap-1.5">
                                <span className="text-emerald-800 text-xs sm:text-sm">
                                  {formatKWD(rec.closingBalance)} د.ك
                                </span>
                                <span className="px-1.5 py-0.5 bg-emerald-100 text-emerald-800 rounded-md font-sans text-[10px] font-black">
                                  في ذمته
                                </span>
                              </div>
                            ) : rec.closingBalance < 0 ? (
                              <div className="flex items-center justify-end gap-1.5">
                                <span className="text-rose-700 text-xs sm:text-sm">
                                  {formatKWD(rec.closingBalance)} د.ك
                                </span>
                                <span className="px-1.5 py-0.5 bg-rose-100 text-rose-800 rounded-md font-sans text-[10px] font-black">
                                  مستحق له
                                </span>
                              </div>
                            ) : (
                              <span className="text-slate-500 font-sans font-bold text-[11px]">مسوّى (0.000)</span>
                            )}
                          </td>

                          {/* 8. Summary of items spent */}
                          <td className="py-2.5 px-3 max-w-xs">
                            {rec.spentItems.length > 0 ? (
                              <div className="text-[11px] text-slate-700 truncate space-x-1" title={rec.spentItems.map(i => `${i.category}: ${i.description} (${formatKWD(i.amount)})`).join(' | ')}>
                                {rec.spentItems.map((item, iIdx) => (
                                  <span key={iIdx} className="inline-block px-1.5 py-0.5 bg-slate-100 text-slate-800 rounded text-[10px] font-medium ml-1">
                                    {item.category}: {formatKWD(item.amount)}
                                  </span>
                                ))}
                              </div>
                            ) : (
                              <span className="text-slate-300 text-[11px]">-</span>
                            )}
                          </td>

                          {/* 9. Action Button to expand / collapse & view report */}
                          <td className="py-2.5 px-2.5 text-center no-print">
                            <div className="flex items-center justify-center gap-1">
                              {onViewReport && (
                                <button
                                  onClick={() => onViewReport(rec.employee)}
                                  className="p-1.5 rounded-lg text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-700 transition-all cursor-pointer flex items-center justify-center"
                                  title={`عرض كشف الحساب التفصيلي لـ ${rec.employee}`}
                                >
                                  <FileText size={14} />
                                </button>
                              )}
                              {rec.spentItems.length > 0 ? (
                                <button
                                  onClick={() => toggleEmployeeExpand(rec.employee)}
                                  className={`p-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center justify-center ${
                                    isExpanded ? 'bg-slate-900 text-white' : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                                  }`}
                                  title="عرض بنود ما تم صرفه"
                                >
                                  {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                                </button>
                              ) : null}
                            </div>
                          </td>
                        </tr>

                        {/* EXPANDED ACCORDION: What this specific fund spent in detail */}
                        {(isExpanded || (rec.spentItems.length > 0 && printDetailLevel === 'detailed')) && (
                          <tr className="bg-slate-50/80 border-b border-slate-200">
                            <td colSpan={9} className="p-3 pr-8">
                              <div className="bg-white p-3.5 rounded-xl border border-rose-200/80 shadow-2xs space-y-2">
                                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                                  <div className="flex items-center gap-2">
                                    <Receipt size={15} className="text-rose-600" />
                                    <span className="text-xs font-black text-slate-900">
                                      مفردات وبنود ما صرفه ({rec.employee}) في تاريخ {selectedDate}:
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-3">
                                    <span className="text-xs font-mono font-black text-rose-700">
                                      إجمالي المنصرف: {formatKWD(rec.todaySpent)} د.ك
                                    </span>
                                    {onViewReport && (
                                      <button
                                        onClick={() => onViewReport(rec.employee)}
                                        className="px-2.5 py-1 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-[10px] font-bold flex items-center gap-1 cursor-pointer transition-colors shadow-2xs"
                                        title={`الانتقال إلى كشف الحساب لـ ${rec.employee}`}
                                      >
                                        <FileText size={12} />
                                        <span>كشف الحساب الكامل</span>
                                      </button>
                                    )}
                                  </div>
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
                                  {rec.spentItems.map((item, itemIdx) => (
                                    <div 
                                      key={itemIdx} 
                                      className="p-2.5 bg-slate-50 rounded-lg border border-slate-200/70 flex items-start justify-between gap-2"
                                    >
                                      <div className="space-y-0.5 flex-1 min-w-0">
                                        <div className="flex items-center gap-1.5">
                                          <span className="px-1.5 py-0.5 bg-slate-200 text-slate-800 rounded text-[10px] font-black">
                                            {item.category}
                                          </span>
                                          {item.isTransfer && (
                                            <span className="px-1 py-0.5 bg-blue-100 text-blue-800 rounded text-[9px] font-bold">
                                              تحويل
                                            </span>
                                          )}
                                        </div>
                                        <p className="text-slate-800 font-medium text-[11px] truncate" title={item.description}>
                                          {item.description}
                                        </p>
                                        <p className="text-[10px] text-slate-400">
                                          الفرع: {item.branch || rec.branch}
                                        </p>
                                      </div>

                                      <div className="text-left shrink-0 space-y-1">
                                        <p className="font-mono font-black text-rose-700 text-xs">
                                          {formatKWD(item.amount)} د.ك
                                        </p>
                                        <button
                                          onClick={() => handleOpenVoucher(item, rec.employee)}
                                          className="no-print p-1 hover:bg-slate-200 text-slate-600 rounded transition-colors cursor-pointer text-[10px] flex items-center gap-1"
                                          title="طباعة سند صرف رسمي لهذا البند"
                                        >
                                          <Printer size={11} />
                                          <span>سند</span>
                                        </button>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>

                {/* Footer Totals Row */}
                <tfoot>
                  <tr className="bg-slate-900 text-white font-black">
                    <td colSpan={3} className="py-3 px-3 text-right">
                      الإجمالي المجمع لكافة الصناديق ({filteredFundRecords.length} صندوق)
                    </td>
                    <td className="py-3 px-3 font-mono text-left text-amber-300">
                      {formatKWD(dailyTotals.totalOpening)} د.ك
                    </td>
                    <td className="py-3 px-3 font-mono text-left text-blue-300">
                      {formatKWD(dailyTotals.totalIncome)} د.ك
                    </td>
                    <td className="py-3 px-4 font-mono text-left text-rose-300 bg-rose-950/50 text-sm">
                      <div>{formatKWD(dailyTotals.totalSpent)} د.ك</div>
                      {dailyTotals.totalTransfersOut > 0 && (
                        <div className="text-[10px] font-sans text-indigo-300 font-bold">
                          + تحويلات منفصلة: {formatKWD(dailyTotals.totalTransfersOut)} د.ك
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono text-left text-emerald-300 bg-emerald-950/50 text-sm">
                      {formatKWD(dailyTotals.totalClosing)} د.ك
                    </td>
                    <td colSpan={2} className="py-3 px-3 text-[11px] text-slate-300 text-left">
                      صافي العهد القائمة في الذمة: {formatKWD(dailyTotals.totalClosing)} د.ك
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>

        {/* Section 2: Full Detailed Operating Expenses Ledger (مطابق للكاشير والمصفوفة - بدون تحويلات) */}
        {allTodaySpentItems.length > 0 && (
          <div className="p-6 bg-slate-50/40 border-t border-slate-200 break-inside-avoid">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2">
                <FileText size={18} className="text-rose-600" />
                <h3 className="text-sm font-black text-slate-900">
                  ثانياً: بيان كافة بنود ومفردات المصروفات التشغيلية ليوم {selectedDate} ({allTodaySpentItems.length} حركة صرف)
                </h3>
              </div>
              <span className="text-xs font-mono font-black text-rose-700">
                إجمالي المصروفات التشغيلية: {formatKWD(dailyTotals.totalSpent)} د.ك
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse">
                <thead>
                  <tr className="bg-slate-200/80 text-slate-900 border-b border-slate-300">
                    <th className="py-2 px-2.5 w-10 text-center">م</th>
                    <th className="py-2 px-3">الصندوق / أمين العهدة</th>
                    <th className="py-2 px-3">الفرع</th>
                    <th className="py-2 px-3">التصنيف / البند</th>
                    <th className="py-2 px-4">البيان والشرح التفصيلي</th>
                    <th className="py-2 px-3 text-rose-700 font-black text-left">المبلغ المنصرف (د.ك)</th>
                    <th className="py-2 px-2.5 text-center no-print w-16">سند</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white">
                  {allTodaySpentItems.map((item, idx) => (
                    <tr key={idx} className="hover:bg-slate-50 transition-colors">
                      <td className="py-2 px-2.5 text-center text-slate-400 font-mono">{idx + 1}</td>
                      <td className="py-2 px-3 font-black text-slate-950">{item.employee}</td>
                      <td className="py-2 px-3 text-slate-600">{item.branch}</td>
                      <td className="py-2 px-3 font-bold text-slate-800">
                        <span className="px-2 py-0.5 bg-slate-100 text-slate-800 rounded">
                          {item.category}
                        </span>
                      </td>
                      <td className="py-2 px-4 text-slate-900 leading-relaxed">
                        {item.description}
                      </td>
                      <td className="py-2 px-3 font-mono font-black text-rose-700 text-left">
                        {formatKWD(item.amount)}
                      </td>
                      <td className="py-2 px-2.5 text-center no-print">
                        <button
                          onClick={() => handleOpenVoucher(item, item.employee)}
                          className="p-1.5 hover:bg-slate-100 text-slate-600 hover:text-slate-950 rounded transition-colors cursor-pointer"
                          title="طباعة سند صرف"
                        >
                          <Receipt size={14} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-slate-800 text-white font-black">
                    <td colSpan={5} className="py-2.5 px-4 text-right">إجمالي المصروفات التشغيلية (لا يشمل التحويلات الداخلية)</td>
                    <td className="py-2.5 px-3 font-mono text-rose-300 text-left">
                      {formatKWD(dailyTotals.totalSpent)} د.ك
                    </td>
                    <td className="no-print"></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        )}

        {/* Section 2-B: Separate Outgoing Custody Transfers & Settlements (never included in Operating Expense totals) */}
        {(allTodayTransferOutItems.length > 0 || allTodaySettlementItems.length > 0) && (
          <div className="p-6 bg-indigo-50/40 border-t border-indigo-200 break-inside-avoid space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ArrowRightLeft size={18} className="text-indigo-700" />
                <h3 className="text-sm font-black text-indigo-950">
                  ثانياً-ب: تحويلات العهد الصادرة وتسويات الالتزامات الآجلة (مفصولة عن إجمالي المصروفات)
                </h3>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs font-mono font-black">
                {allTodayTransferOutItems.length > 0 && (
                  <span className="px-2.5 py-1 bg-indigo-100 text-indigo-900 rounded-lg border border-indigo-200">
                    تحويلات صادرة: {formatKWD(dailyTotals.totalTransfersOut)} د.ك
                  </span>
                )}
                {allTodaySettlementItems.length > 0 && (
                  <span className="px-2.5 py-1 bg-amber-100 text-amber-900 rounded-lg border border-amber-200">
                    سداد التزامات: {formatKWD(dailyTotals.totalSettlements)} د.ك
                  </span>
                )}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse">
                <thead>
                  <tr className="bg-indigo-100/80 text-indigo-950 border-b border-indigo-200">
                    <th className="py-2 px-2.5 w-10 text-center">م</th>
                    <th className="py-2 px-3">الصندوق المُحوِّل / المسدِّد</th>
                    <th className="py-2 px-3">الفرع</th>
                    <th className="py-2 px-3">الطبيعة المحاسبية</th>
                    <th className="py-2 px-4">البيان والشرح التفصيلي</th>
                    <th className="py-2 px-3 text-indigo-800 font-black text-left">المبلغ (د.ك)</th>
                    <th className="py-2 px-2.5 text-center no-print w-16">سند</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-indigo-100 bg-white">
                  {[...allTodayTransferOutItems, ...allTodaySettlementItems].map((item, idx) => (
                    <tr key={idx} className="hover:bg-indigo-50/40 transition-colors">
                      <td className="py-2 px-2.5 text-center text-slate-400 font-mono">{idx + 1}</td>
                      <td className="py-2 px-3 font-black text-slate-950">{item.employee}</td>
                      <td className="py-2 px-3 text-slate-600">{item.branch}</td>
                      <td className="py-2 px-3 font-bold">
                        <span className={`px-2 py-0.5 rounded text-[11px] ${
                          item.isTransfer ? 'bg-indigo-100 text-indigo-900' : 'bg-amber-100 text-amber-900'
                        }`}>
                          {item.isTransfer ? 'تحويل عهدة صادر (عهدة إلى عهدة)' : 'سداد التزام آجل / تصفية'}
                        </span>
                      </td>
                      <td className="py-2 px-4 text-slate-900 leading-relaxed">{item.description}</td>
                      <td className="py-2 px-3 font-mono font-black text-indigo-800 text-left">
                        {formatKWD(item.amount)}
                      </td>
                      <td className="py-2 px-2.5 text-center no-print">
                        <button
                          onClick={() => handleOpenVoucher(item, item.employee)}
                          className="p-1.5 hover:bg-indigo-100 text-indigo-700 rounded transition-colors cursor-pointer"
                          title="طباعة سند التحويل / السداد"
                        >
                          <Receipt size={14} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Section 3: Official Signatures */}
        <div className="p-6 border-t border-slate-200 break-inside-avoid">
          <PrintSignatures
            preparedBy="المحاسب المالي"
            auditedBy="أمين الصندوق / العهدة"
            approvedBy="المدير المالي / الاعتماد"
            receivedBy="المستلم / صاحب العلاقة"
            profile={companyProfile}
          />
        </div>
      </div>
    </>
  )}

      {/* Print Settings Modal */}
      <PrintSettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        onSaved={(updatedProfile) => {
          setCompanyProfile(updatedProfile);
          setPrintOptions(getPrintDisplayOptions());
        }}
      />

      {/* Official Voucher Modal */}
      {isVoucherModalOpen && activeVoucher && (
        <VoucherModal
          isOpen={isVoucherModalOpen}
          onClose={() => setIsVoucherModalOpen(false)}
          voucher={activeVoucher}
        />
      )}
    </div>
  );
}
