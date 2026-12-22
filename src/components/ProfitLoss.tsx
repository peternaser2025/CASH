import React, { useState, useEffect, useMemo, useRef } from 'react';
import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import 'jspdf-autotable';
import {
  Scale,
  FileSpreadsheet,
  FileText,
  FileDown,
  Printer,
  Save,
  Plus,
  RefreshCw,
  Search,
  PenSquare,
  Trash2,
  Check,
  Ban,
  Building,
  ChevronDown,
  ChevronUp,
  Boxes,
  Calculator,
  ArrowRightLeft,
  ListChecks,
  Tags,
  Wallet,
  X,
  Calendar,
  AlertCircle,
  Eye,
  CheckCircle2,
  Loader2,
  TrendingUp,
  Sparkles,
  Coins
} from 'lucide-react';
import { gasService } from '../services/gasService';
import { apiService } from '../services/apiService';
import {
  CanonicalDataMeta,
  fetchCanonicalLedger,
  invalidateCanonicalData,
  subscribeDataVersion
} from '../services/canonicalDataService';
import { EmployeeBalance } from '../types';
import {
  parseReportRow,
  normalizeExcelDate,
  isTransferType,
  isAccrualType,
  isSettlementTransactionType,
  isExcludedFromOperatingExpense
} from '../utils/format';
import {
  getKuwaitTodayISO,
  getKuwaitYear,
  getKuwaitMonth,
  isPlausibleFiscalDate,
  hasMaxThreeDecimals,
  formatSafePercentage,
  formatSafeKuwaitLastUpdated,
  dedupeStringList
} from '../utils/kuwaitTime';
import { toFils, toKWD } from '../utils/money';
import { computeProfitLossStats } from '../utils/profitLossMath';
import { getCompanyProfile } from '../utils/printConfig';
import PrintHeader from './print/PrintHeader';
import PrintSignatures from './print/PrintSignatures';

interface ProfitLossProps {
  branches: string[];
  categories?: string[];
  balances?: EmployeeBalance[];
  onRefresh?: () => void;
}

export interface PLTransaction {
  _uid: number;
  ID: string | number;
  Date: Date | null;
  DateStr: string;
  Employee: string;
  Branch: string;
  Type: 'Income' | 'Expense' | 'Transfer-In' | 'Transfer-Out' | string;
  Category: string;
  Amount: number;
  Description: string;
  Related_ID?: string | number;
  isExcluded: number; // 1 = excluded from P&L, 0 = included
  isAccrual?: number; // 1 = unpaid accrued expense from sheet, 0 = cash/settled
}

export interface AccrualItem {
  id: number;
  type: 'رواتب' | 'إيجار' | 'أخرى';
  employee: string;
  branch: string;
  amount: number;
  description: string;
}

export interface ReportHeaderConfig {
  company: string;
  subtitle: string;
  address: string;
  phone: string;
  email: string;
  license: string;
  note: string;
}

interface FundSummary {
  name: string;
  opening: number;
  receipts: number;
  payments: number;
  tin: number;
  tout: number;
  closing: number;
  count: number;
  lines: PLTransaction[];
}

const MONTH_AR = ['', 'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const COGS_CATS = new Set(['مشتريات', 'مشتريات (آجل/مستحق)', 'تكلفة البضاعة المباعة', 'بضاعة']);

function normalizeType(raw: any): 'Income' | 'Expense' | 'Transfer-In' | 'Transfer-Out' {
  const t = String(raw || '').trim();
  if (/^transfer-in$/i.test(t) || /تحويل\s*وارد/.test(t) || t === 'وارد') return 'Transfer-In';
  if (/^transfer-out$/i.test(t) || /تحويل\s*صادر/.test(t) || t === 'صادر') return 'Transfer-Out';
  if (/^expense$/i.test(t) || t === 'مصروف' || t === 'مدفوع' || t === 'صادر / مدفوعات') return 'Expense';
  if (/^income$/i.test(t) || t === 'إيراد' || t === 'ايراد' || t === 'مقبوضات' || t === 'مقبوض' || t === 'وارد / مقبوضات' || t === 'مبيعات') return 'Income';
  if (/transfer/i.test(t) || t === 'تحويل') return 'Transfer-Out';
  return 'Expense';
}

function pickAmount(r: any): number {
  for (const k of Object.keys(r)) {
    if (/مبلغ|amount|expense|income|قيمة/i.test(k) && r[k] !== '' && r[k] != null) {
      const n = parseFloat(String(r[k]).replace(/,/g, ''));
      if (!isNaN(n) && n > 0) return n;
    }
  }
  return parseFloat(r.Amount || 0) || 0;
}

function pickDate(r: any): Date | null {
  const raw = r.Date || r['التاريخ'] || r['تاريخ'] || '';
  const normIso = normalizeExcelDate(raw);
  if (!normIso || !isPlausibleFiscalDate(normIso)) return null;
  const dt = new Date(normIso + 'T12:00:00Z');
  return isNaN(dt.getTime()) ? null : dt;
}

function isoDate(d: Date | null | undefined): string {
  if (!d || isNaN(d.getTime())) return '';
  const iso = d.toISOString().slice(0, 10);
  return isPlausibleFiscalDate(iso) ? iso : '';
}

function getKuwaitMonthBounds(year: number, month: number) {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const startIso = `${year}-${String(month).padStart(2, '0')}-01`;
  const endIso = `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return {
    startIso,
    endIso,
    startTs: Date.UTC(year, month - 1, 1, 0, 0, 0, 0),
    endTs: Date.UTC(year, month - 1, lastDay, 23, 59, 59, 999)
  };
}

export default function ProfitLoss({ branches: propBranches = [], categories = [], balances = [], onRefresh }: ProfitLossProps) {
  const companyProfile = useMemo(() => getCompanyProfile(), []);

  // Master transactions data
  const [allData, setAllData] = useState<PLTransaction[]>([]);
  // Separate baseline opening balances ONLY from an uploaded Excel opening sheet.
  // Live `balances` prop holds CURRENT cumulative balances (all history), so adding
  // priorLines on top of it would double-count pre-period movements and leak period rows.
  const [uploadedOpeningBalances, setUploadedOpeningBalances] = useState<Record<string, number>>({});
  const [dataMeta, setDataMeta] = useState<CanonicalDataMeta | null>(null);
  const [isLoadingLive, setIsLoadingLive] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  
  // Period and filter selections (Kuwait timezone anchored)
  const [selYear, setSelYear] = useState<number>(() => getKuwaitYear());
  const [selMonth, setSelMonth] = useState<number>(() => getKuwaitMonth());
  const [selBranch, setSelBranch] = useState<string>('ALL');
  const [accountingBasis, setAccountingBasis] = useState<'accrual' | 'cash'>('accrual');
  const [avoidAccrualCashOverlap, setAvoidAccrualCashOverlap] = useState<boolean>(true);
  const selCurrency = 'د.ك';

  // Inventory & Accruals
  const [invOpening, setInvOpening] = useState<number>(0);
  const [invClosing, setInvClosing] = useState<number>(0);
  const [accrualLines, setAccrualLines] = useState<AccrualItem[]>([]);
  const [nextAccId, setNextAccId] = useState<number>(1);

  // New accrual input state
  const [newAccType, setNewAccType] = useState<'رواتب' | 'إيجار' | 'أخرى'>('رواتب');
  const [newAccEmp, setNewAccEmp] = useState<string>('');
  const [newAccBranch, setNewAccBranch] = useState<string>('');
  const [newAccAmt, setNewAccAmt] = useState<string>('');
  const [newAccDesc, setNewAccDesc] = useState<string>('');

  // Active Tab
  const [activeTab, setActiveTab] = useState<'pnl' | 'sales' | 'inv' | 'trans' | 'audit' | 'classify' | 'funds'>('pnl');

  // Header Config & Accordion
  const [isHeaderOpen, setIsHeaderOpen] = useState<boolean>(false);
  const [headerConfig, setHeaderConfig] = useState<ReportHeaderConfig>({
    company: '',
    subtitle: '',
    address: '',
    phone: '',
    email: '',
    license: '',
    note: ''
  });

  // Reclassification state
  const [clsFrom, setClsFrom] = useState<string>('');
  const [clsTo, setClsTo] = useState<string>('');
  const [clsNew, setClsNew] = useState<string>('');

  // Funds tab state
  const [fundSelect, setFundSelect] = useState<string>('ALL');
  const [fundGroupBy, setFundGroupBy] = useState<'employee' | 'branch' | 'emp_branch'>('employee');

  // Audit Search & Pagination
  const [auditSearch, setAuditSearch] = useState<string>('');
  const [auditPage, setAuditPage] = useState<number>(1);
  const [fundLedgerPage, setFundLedgerPage] = useState<number>(1);

  // UI helpers
  const [loadingMsg, setLoadingMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Quick direct sales entry state (Kuwait date, no forced branch/employee fallback)
  const [quickSaleDate, setQuickSaleDate] = useState<string>(() => getKuwaitTodayISO());
  const [quickSaleBranch, setQuickSaleBranch] = useState<string>('');
  const [quickSaleEmployee, setQuickSaleEmployee] = useState<string>('');
  const [quickSaleCategory, setQuickSaleCategory] = useState<string>('مبيعات');
  const [quickSaleAmount, setQuickSaleAmount] = useState<string>('');
  const [quickSaleDesc, setQuickSaleDesc] = useState<string>('');
  const [quickSaleSubmitting, setQuickSaleSubmitting] = useState<boolean>(false);
  const [savingRow, setSavingRow] = useState<boolean>(false);

  // Guarded delete & In-app printable preview modals
  const [pendingDeleteUid, setPendingDeleteUid] = useState<number | null>(null);
  const [inAppPrintModal, setInAppPrintModal] = useState<{
    isOpen: boolean;
    mode: 'pnl' | 'fund';
  } | null>(null);

  // Modals state
  const [editModalData, setEditModalData] = useState<{
    isOpen: boolean;
    idx: number;
    targetUid?: number;
    targetId?: string | number;
    DateStr: string;
    Branch: string;
    Employee: string;
    Type: string;
    Category: string;
    Amount: number | string;
    isExcluded: number;
    Description: string;
  } | null>(null);

  const [detailModal, setDetailModal] = useState<{
    isOpen: boolean;
    key: string;
    label: string;
  } | null>(null);

  const toast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => {
      setToastMsg(prev => (prev === msg ? null : prev));
    }, 3200);
  };

  const periodKey = useMemo(() => {
    return `${selYear}-${String(selMonth).padStart(2, '0')}`;
  }, [selYear, selMonth]);

  // Live `balances` prop intentionally NOT copied into opening balances because it
  // represents the CURRENT end-of-history balance (would double-count prior transactions).

  // Restore saved session extras (header/inventory/accruals) from localStorage on mount
  useEffect(() => {
    try {
      const hRaw = localStorage.getItem('pl_header_v1');
      if (hRaw) {
        const parsedHeader = JSON.parse(hRaw);
        if (parsedHeader && typeof parsedHeader === 'object') {
          setHeaderConfig(prev => ({ ...prev, ...parsedHeader }));
        }
      } else {
        setHeaderConfig(prev => ({
          ...prev,
          company: companyProfile.companyNameAr || prev.company,
          subtitle: companyProfile.subTitleAr || prev.subtitle,
          address: companyProfile.address || prev.address,
          license: companyProfile.commercialRegistration || prev.license
        }));
      }
      const saved = localStorage.getItem('pl_audit_v2');
      if (saved) {
        const obj = JSON.parse(saved);
        if (obj.inv) {
          setInvOpening(parseFloat(obj.inv.op) || 0);
          setInvClosing(parseFloat(obj.inv.cl) || 0);
        }
        if (Array.isArray(obj.accruals)) {
          setAccrualLines(obj.accruals);
          setNextAccId(obj.accruals.reduce((m: number, r: AccrualItem) => Math.max(m, r.id || 0), 0) + 1);
        }
      }
    } catch (e) {
      console.error('Failed to restore P&L state:', e);
    }
  }, [companyProfile]);

  const loadLiveData = async (forceRefresh: boolean = false) => {
    setIsLoadingLive(true);
    setLoadError(null);
    if (forceRefresh) {
      setLoadingMsg('جاري مزامنة كافة المعاملات من المصدر الموحد...');
    }
    try {
      const result = await fetchCanonicalLedger({}, forceRefresh);
      setDataMeta(result.meta);

      if (result.meta.source === 'unavailable') {
        setLoadError(result.meta.error || 'تعذر جلب البيانات المالية من Google Sheets أو الخادم');
        return;
      }

      const safeRows = Array.isArray(result.rows) ? result.rows : [];
      const mapped: PLTransaction[] = safeRows.map((parsed, idx) => {
        const rawType = parsed.type || (parsed.income > 0 ? 'Income' : 'Expense');
        const type = normalizeType(rawType);
        const cat = parsed.category || '';
        const desc = parsed.description || '';
        const isExcludedOp =
          type === 'Transfer-In' ||
          type === 'Transfer-Out' ||
          isExcludedFromOperatingExpense(rawType, cat, desc);
        const isAccrualOp = isAccrualType(rawType, cat, desc);
        const validIso = parsed.date && isPlausibleFiscalDate(parsed.date) ? parsed.date : '';
        const dateObj = validIso ? new Date(validIso + 'T12:00:00Z') : null;
        const amt = toKWD(toFils(parsed.income > 0 ? parsed.income : (parsed.expense > 0 ? parsed.expense : parsed.amount)));

        return {
          _uid: idx + 1,
          ID: parsed.id ?? (idx + 1),
          Date: dateObj,
          DateStr: validIso,
          Employee: (parsed.employee || '').trim(),
          Branch: (parsed.branch || '').trim(),
          Type: type,
          Category: cat || (isTransferType(rawType, cat, desc) ? 'تحويل' : ''),
          Amount: amt,
          Description: desc,
          Related_ID: parsed.raw?.Related_ID || '',
          isExcluded: isExcludedOp ? 1 : 0,
          isAccrual: isAccrualOp ? 1 : 0
        };
      }).filter(r => r.Type || r.Category || r.Amount > 0);

      // Live mode derives opening balances strictly from full history rows `< startIso`
      setUploadedOpeningBalances({});
      setAllData(mapped);
      const validWithDates = mapped.filter(r => r.Date && isPlausibleFiscalDate(r.DateStr));
      if (validWithDates.length > 0 && forceRefresh) {
        toast(`تم تحميل ${mapped.length.toLocaleString('en-US')} حركة من ${result.meta.sourceLabelAr}`);
      }
      if (validWithDates.length > 0 && !forceRefresh) {
        const latest = [...validWithDates].sort((a, b) => (b.Date?.getTime() || 0) - (a.Date?.getTime() || 0))[0];
        if (latest && latest.Date) {
          setSelYear(latest.Date.getUTCFullYear());
          setSelMonth(latest.Date.getUTCMonth() + 1);
        }
      }
    } catch (e: any) {
      console.error('Error fetching live P&L data:', e);
      setLoadError(e?.message || 'تعذر جلب البيانات المالية السحابية');
    } finally {
      setIsLoadingLive(false);
      setLoadingMsg(null);
    }
  };

  // Canonical subscription & initial load
  useEffect(() => {
    loadLiveData(false);
    const unsubscribe = subscribeDataVersion(() => {
      loadLiveData(true);
    });
    return unsubscribe;
  }, []);

  // Reset pagination when filters/search/fund change
  useEffect(() => {
    setAuditPage(1);
    setFundLedgerPage(1);
  }, [selYear, selMonth, selBranch, auditSearch, fundSelect, fundGroupBy]);

  // When periodKey changes, restore period extras if saved
  useEffect(() => {
    try {
      const pRaw = localStorage.getItem('pl_period_' + periodKey);
      if (pRaw) {
        const pObj = JSON.parse(pRaw);
        if (pObj.inv) {
          setInvOpening(parseFloat(pObj.inv.op) || 0);
          setInvClosing(parseFloat(pObj.inv.cl) || 0);
        }
        if (Array.isArray(pObj.accruals)) {
          setAccrualLines(pObj.accruals);
          setNextAccId(pObj.accruals.reduce((m: number, r: AccrualItem) => Math.max(m, r.id || 0), 0) + 1);
        }
      }
    } catch (_) {}
  }, [periodKey]);

  // Upload Excel file handler
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLoadingMsg('قراءة ملف Excel وتحليل الحركات...');
    const reader = new FileReader();
    reader.onload = ev => {
      try {
        const wb = XLSX.read(new Uint8Array(ev.target?.result as ArrayBuffer), { type: 'array', cellDates: true });
        
        // Load opening balances if exists
        const bMap: Record<string, number> = {};
        const empSheetName = wb.SheetNames.find(n => /emp|موظف|عهد|رصيد/i.test(n));
        if (empSheetName) {
          const empRows: any[] = XLSX.utils.sheet_to_json(wb.Sheets[empSheetName], { defval: '' });
          empRows.forEach(r => {
            const emp = String(r.Name || r.Employee || r['الموظف'] || r['الاسم'] || r['اسم'] || '').trim();
            if (!emp) return;
            let bal = 0;
            for (const k of Object.keys(r)) {
              if (/balance|رصيد|عهدة|افتتاح/i.test(k)) {
                const v = parseFloat(String(r[k]).replace(/,/g, ''));
                if (!isNaN(v)) { bal = v; break; }
              }
            }
            if (!bal && r.Balance != null) bal = parseFloat(r.Balance) || 0;
            bMap[emp] = bal;
          });
          setUploadedOpeningBalances(bMap);
        }

        // Transactions sheet
        let transSheetName = wb.SheetNames.find(n => /trans|حرك|قيود|تفاصيل/i.test(n)) || wb.SheetNames[0];
        const rows: any[] = XLSX.utils.sheet_to_json(wb.Sheets[transSheetName], { defval: '' });

        const mapped: PLTransaction[] = rows.map((r, i) => {
          const typeRaw = r.Type || r['النوع'] || r['نوع الحركة'] || r['نوع_الحركة'] || '';
          const type = normalizeType(typeRaw);
          const cat = String(r.Category || r['التصنيف'] || r['الفئة'] || '').trim();
          const desc = String(r.Description || r['الوصف'] || r['البيان'] || '').trim();
          const isExcludedOp =
            type === 'Transfer-In' ||
            type === 'Transfer-Out' ||
            isExcludedFromOperatingExpense(String(typeRaw), cat, desc);
          const isAccrualOp = isAccrualType(String(typeRaw), cat, desc);
          const dateObj = pickDate(r);
          return {
            _uid: i + 1,
            ID: r.ID || r['رقم القيد الأصلي'] || r['م'] || (i + 1),
            Date: dateObj,
            DateStr: dateObj ? isoDate(dateObj) : '',
            Employee: String(r.Employee || r['الموظف'] || '').trim(),
            Branch: String(r.Branch || r['الفرع'] || '').trim(),
            Type: type,
            Category: cat || (isTransferType(String(typeRaw), cat, desc) ? 'Transfer' : ''),
            Amount: toKWD(toFils(pickAmount(r))),
            Description: desc,
            Related_ID: r.Related_ID || r['رقم الربط'] || '',
            isExcluded: isExcludedOp ? 1 : 0,
            isAccrual: isAccrualOp ? 1 : 0
          };
        }).filter(r => r.Type || r.Category || r.Amount > 0);

        setAllData(mapped);
        setLoadError(null);
        toast(`تم تحميل ${mapped.length.toLocaleString('en-US')} حركة بنجاح من ورقة (${transSheetName})`);
        const latest = mapped.filter(r => r.Date && isPlausibleFiscalDate(r.DateStr)).sort((a, b) => (b.Date?.getTime() || 0) - (a.Date?.getTime() || 0))[0];
        if (latest && latest.Date) {
          setSelYear(latest.Date.getUTCFullYear());
          setSelMonth(latest.Date.getUTCMonth() + 1);
        }
      } catch (err: any) {
        console.error(err);
        toast('خطأ أثناء قراءة ملف الإكسيل: ' + err.message);
      } finally {
        setLoadingMsg(null);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    };
    reader.readAsArrayBuffer(file);
  };

  // Available unique years, branches, categories & employees (no 1970 epoch & no hardcoded fake staff)
  const availableYears = useMemo(() => {
    const setY = new Set<number>();
    allData.forEach(r => {
      if (r.DateStr && isPlausibleFiscalDate(r.DateStr)) {
        setY.add(parseInt(r.DateStr.slice(0, 4), 10));
      }
    });
    const kwYear = getKuwaitYear();
    const arr = Array.from(setY).filter(y => y >= 2000 && y <= 2099).sort((a, b) => b - a);
    return arr.length > 0 ? arr : [kwYear, kwYear - 1];
  }, [allData]);

  const availableBranches = useMemo(() => {
    return dedupeStringList([
      ...(Array.isArray(propBranches) ? propBranches : []),
      ...allData.map(r => r.Branch || '')
    ]).sort();
  }, [allData, propBranches]);

  const availableCategories = useMemo(() => {
    return dedupeStringList([
      ...(Array.isArray(categories) ? categories : []),
      ...allData.map(r => r.Category || '')
    ]).sort();
  }, [allData, categories]);

  const availableEmployees = useMemo(() => {
    return dedupeStringList([
      ...(Array.isArray(balances) ? balances : []).map(b => b.name || ''),
      ...allData.map(r => r.Employee || '')
    ]).sort();
  }, [allData, balances]);

  // Filtered dataset for selected Month & Year
  const monthData = useMemo(() => {
    const targetPrefix = `${selYear}-${String(selMonth).padStart(2, '0')}`;
    return allData.filter(r => {
      if (!r.DateStr || !isPlausibleFiscalDate(r.DateStr)) return false;
      return r.DateStr.startsWith(targetPrefix);
    });
  }, [allData, selYear, selMonth]);

  // Filtered dataset for selected Branch (ViewData)
  const viewData = useMemo(() => {
    if (selBranch === 'ALL') return monthData;
    return monthData.filter(r => (r.Branch || '').trim() === selBranch.trim());
  }, [monthData, selBranch]);

  // Scope manual accruals by active branch filter
  const branchMatchedAccruals = useMemo(() => {
    return accrualLines.filter(a => {
      if (selBranch === 'ALL') return true;
      const b = (a.branch || '').trim();
      return !b || b === selBranch.trim();
    });
  }, [accrualLines, selBranch]);

  // Financial Stats Calculation in integer Fils (prevents accrual + cash/settlement/transfer double-count)
  const stats = useMemo(
    () =>
      computeProfitLossStats({
        viewData,
        invOpening,
        invClosing,
        branchMatchedAccruals,
        accountingBasis,
        avoidAccrualCashOverlap
      }),
    [viewData, invOpening, invClosing, branchMatchedAccruals, accountingBasis, avoidAccrualCashOverlap]
  );

  const fmt = (n: number | string | undefined | null) => {
    const v = Number(n) || 0;
    return v.toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  };

  const fmtC = (n: number | string | undefined | null) => {
    const s = fmt(n);
    return `${s} ${selCurrency}`;
  };

  const pct = (part: number, whole: number) => {
    return formatSafePercentage(part, whole, 1);
  };

  // Save current month state to localStorage & Server Store
  const saveCurrentMonthState = (showToast: boolean = true, customData?: PLTransaction[]) => {
    try {
      const dataToSave = customData || allData;
      const payload = {
        data: dataToSave,
        inv: { op: invOpening, cl: invClosing },
        accruals: accrualLines,
        header: headerConfig,
        period: periodKey,
        branch: selBranch,
        savedAt: new Date().toISOString()
      };
      localStorage.setItem('pl_audit_v2', JSON.stringify(payload));
      localStorage.setItem('pl_period_' + periodKey, JSON.stringify({
        inv: payload.inv,
        accruals: payload.accruals,
        branch: payload.branch,
        savedAt: payload.savedAt
      }));
      localStorage.setItem('pl_header_v1', JSON.stringify(headerConfig));

      // Asynchronously backup and sync to server filesystem store
      try {
        apiService.syncAll({
          transactions: dataToSave.map(r => ({
            id: r.ID || r._uid,
            rowId: r.ID || r._uid,
            date: r.DateStr,
            employee: r.Employee,
            branch: r.Branch,
            type: r.Type,
            category: r.Category,
            amount: r.Amount,
            description: r.Description,
            isExcluded: r.isExcluded,
            targetMonth: periodKey
          }))
        }).catch(() => {});
      } catch (e) {}

      // Asynchronously backup to Google Sheets ProfitLoss_Reports sheet
      try {
        const [pYear, pMonth] = periodKey.split('-');
        gasService.saveProfitLoss({
          id: `PNL-${periodKey}-${selBranch || 'ALL'}`,
          year: pYear || String(getKuwaitYear()),
          month: pMonth || String(getKuwaitMonth()),
          branch: selBranch === 'ALL' ? 'الكل' : (selBranch || 'الكل'),
          date: getKuwaitTodayISO(),
          income: stats.income,
          totalRevenue: stats.income,
          openingStock: stats.op,
          openingInventory: stats.op,
          purchases: stats.purchases,
          closingStock: stats.cl,
          endingInventory: stats.cl,
          cogs: stats.cogs,
          grossProfit: stats.gross,
          opex: stats.opex,
          operatingExpenses: stats.opex,
          accrued: stats.accrued,
          accruedExpenses: stats.accrued,
          netProfit: stats.net,
          notes: `إغلاق واعتماد شهر ${periodKey} فرع ${selBranch === 'ALL' ? 'الكل' : selBranch}`
        }).catch(err => console.warn('GAS PnL save warning:', err));
      } catch (e) {}

      if (showToast) toast(`تم حفظ وتحديث بيانات شهر ${periodKey} بنجاح في النظام وشيت Google`);
    } catch (e: any) {
      toast('فشل الحفظ: ' + (e.message || ''));
    }
  };

  // Header management
  const handleSaveHeader = () => {
    localStorage.setItem('pl_header_v1', JSON.stringify(headerConfig));
    toast('تم حفظ ترويسة التقرير المعتمدة');
  };

  const handleClearHeader = () => {
    setHeaderConfig({
      company: '',
      subtitle: '',
      address: '',
      phone: '',
      email: '',
      license: '',
      note: ''
    });
    localStorage.removeItem('pl_header_v1');
    toast('تم مسح حقول الترويسة');
  };

  // Accruals handlers
  const handleAddAccrual = () => {
    const raw = String(newAccAmt || '').trim();
    const amt = parseFloat(raw);
    if (isNaN(amt) || amt <= 0) {
      toast('يرجى إدخال مبلغ صحيح للبند المستحق');
      return;
    }
    if (!hasMaxThreeDecimals(raw)) {
      toast('المبلغ يجب أن لا يتجاوز 3 خانات عشرية (فلس كويتي)');
      return;
    }
    const cleanAmt = toKWD(toFils(amt));
    const newItem: AccrualItem = {
      id: nextAccId,
      type: newAccType,
      employee: newAccEmp.trim(),
      branch: newAccBranch.trim() || (selBranch === 'ALL' ? '' : selBranch),
      amount: cleanAmt,
      description: newAccDesc.trim() || `${newAccType} مستحق ${newAccEmp ? '— ' + newAccEmp : ''}`
    };
    setNextAccId(prev => prev + 1);
    setAccrualLines(prev => [...prev, newItem]);
    setNewAccAmt('');
    setNewAccDesc('');
    setNewAccEmp('');
    toast('تمت إضافة البند المستحق بنجاح');
  };

  const handleDeleteAccrual = (id: number) => {
    setAccrualLines(prev => prev.filter(a => a.id !== id));
    toast('تم حذف البند المستحق');
  };

  // Reclassification handler
  const handleApplyClassify = () => {
    let from = clsFrom.trim();
    let to = clsTo.trim();
    if (to === '__new__' || clsNew.trim()) {
      if (!clsNew.trim()) {
        toast('يرجى كتابة اسم التصنيف الجديد');
        return;
      }
      to = clsNew.trim();
    }
    if (!from || !to || from === to) {
      toast('يرجى تحديد تصنيفين مختلفين');
      return;
    }
    let count = 0;
    const prefix = `${selYear}-${String(selMonth).padStart(2, '0')}`;
    setAllData(prev => prev.map(r => {
      const inPeriod = r.DateStr ? r.DateStr.startsWith(prefix) : false;
      const inBranch = selBranch === 'ALL' || (r.Branch || '').trim() === selBranch.trim();
      if (inPeriod && inBranch && r.Category === from) {
        count++;
        return { ...r, Category: to };
      }
      return r;
    }));
    toast(`تمت إعادة تصنيف ${count} حركة بنجاح إلى "${to}"`);
    setClsNew('');
  };

  // Drilldown items getter
  const getDetailRows = (key: string): PLTransaction[] => {
    const accSRaw = accountingBasis === 'accrual'
      ? branchMatchedAccruals.some(a => a.type === 'رواتب' && toFils(a.amount || 0) > 0)
      : false;
    const accRRaw = accountingBasis === 'accrual'
      ? branchMatchedAccruals.some(a => a.type === 'إيجار' && toFils(a.amount || 0) > 0)
      : false;

    const included = viewData.filter(r => {
      if (r.isExcluded !== 0) return false;
      const rowIsAccrual = r.isAccrual === 1 || isAccrualType(r.Type, r.Category, r.Description);
      if (accountingBasis === 'cash' && rowIsAccrual) return false;
      if (r.Type === 'Expense' && !COGS_CATS.has(r.Category) && accountingBasis === 'accrual' && !rowIsAccrual && avoidAccrualCashOverlap) {
        const isSalaryCat = /رواتب|أجور|راتب/i.test(`${r.Category || ''} ${r.Description || ''}`);
        const isRentCat = /إيجار|ايجار/i.test(`${r.Category || ''} ${r.Description || ''}`);
        if ((isSalaryCat && accSRaw) || (isRentCat && accRRaw)) return false;
      }
      return true;
    });
    if (key === 'income') return included.filter(r => r.Type === 'Income');
    if (key === 'purchases') return included.filter(r => r.Type === 'Expense' && COGS_CATS.has(r.Category));
    if (key === 'opex') return included.filter(r => r.Type === 'Expense' && !COGS_CATS.has(r.Category));
    if (key.startsWith('cat:')) {
      const cat = key.slice(4);
      return included.filter(r => r.Type === 'Expense' && r.Category === cat);
    }
    if (key === 'accrued' || key.startsWith('accrued:')) {
      if (accountingBasis === 'cash') return [];
      let lines = branchMatchedAccruals;
      if (key.startsWith('accrued:') && key !== 'accrued:') {
        const t = key.slice(8);
        lines = branchMatchedAccruals.filter(a => a.type === t);
      }
      return lines.map(a => ({
        _uid: -a.id,
        ID: `مستحق-${a.id}`,
        Date: null,
        DateStr: '—',
        Employee: a.employee || '—',
        Branch: a.branch || '—',
        Type: 'مستحق',
        Category: a.type,
        Amount: a.amount || 0,
        Description: a.description || `${a.type} مستحق`,
        isExcluded: 0
      }));
    }
    return [];
  };

  // Funds calculation & Ledgers (integer Fils math, Kuwait date bounds)
  const periodBounds = useMemo(() => {
    return getKuwaitMonthBounds(selYear, selMonth);
  }, [selYear, selMonth]);

  const fundGroupKey = (r: PLTransaction): string => {
    const emp = (r.Employee || '').trim() || 'بدون اسم';
    const br = (r.Branch || '').trim() || 'غير محدد';
    if (fundGroupBy === 'branch') return br;
    if (fundGroupBy === 'emp_branch') return `${emp} — ${br}`;
    return emp;
  };

  const fundMoveDeltaFils = (r: PLTransaction): number => {
    if (r.isAccrual === 1 || isAccrualType(r.Type, r.Category, r.Description)) return 0;
    const amtFils = toFils(r.Amount || 0);
    if (r.Type === 'Income' || r.Type === 'Transfer-In') return amtFils;
    return -amtFils;
  };

  const fundAllLines = (selName: string): PLTransaction[] => {
    return allData.filter(r => {
      if (!r.DateStr || !isPlausibleFiscalDate(r.DateStr)) return false;
      if (selName === 'ALL') return true;
      const emp = (r.Employee || '').trim() || 'بدون اسم';
      const br = (r.Branch || '').trim() || 'غير محدد';
      if (fundGroupBy === 'branch') return br === selName;
      if (fundGroupBy === 'emp_branch') return `${emp} — ${br}` === selName;
      return emp === selName;
    });
  };

  const getEmployeeOpeningBalance = (empName: string): number => {
    const { startIso } = periodBounds;
    let baseFils = 0;
    if (fundGroupBy === 'employee' || fundGroupBy === 'emp_branch') {
      const empOnly = (empName || '').split(' — ')[0].trim();
      if (uploadedOpeningBalances[empOnly] != null) baseFils = toFils(uploadedOpeningBalances[empOnly]);
      else if (uploadedOpeningBalances[empName] != null) baseFils = toFils(uploadedOpeningBalances[empName]);
      else {
        const key = Object.keys(uploadedOpeningBalances).find(k => k.includes(empOnly) || empOnly.includes(k));
        if (key) baseFils = toFils(uploadedOpeningBalances[key]);
      }
    }
    const priorLines = fundAllLines(empName).filter(r => r.DateStr && r.DateStr < startIso);
    priorLines.forEach(r => { baseFils += fundMoveDeltaFils(r); });
    return toKWD(baseFils);
  };

  const fundsMap = useMemo<Record<string, FundSummary>>(() => {
    const map: Record<string, FundSummary> = {};
    const filsAcc: Record<string, { receipts: number; payments: number; tin: number; tout: number }> = {};

    const ensure = (name: string): FundSummary => {
      const k = (name || '').trim() || 'بدون اسم';
      if (!map[k]) {
        map[k] = {
          name: k,
          opening: 0,
          receipts: 0,
          payments: 0,
          tin: 0,
          tout: 0,
          closing: 0,
          count: 0,
          lines: []
        };
        filsAcc[k] = { receipts: 0, payments: 0, tin: 0, tout: 0 };
      }
      return map[k];
    };

    viewData.forEach(r => {
      const k = fundGroupKey(r);
      const f = ensure(k);
      const acc = filsAcc[f.name];
      const amtFils = toFils(r.Amount || 0);
      const isTransfer = r.Type === 'Transfer-In' || r.Type === 'Transfer-Out' || isTransferType(r.Type, r.Category, r.Description);
      f.count++;
      f.lines.push(r);

      if (isTransfer) {
        if (r.Type === 'Transfer-In') acc.tin += amtFils;
        else acc.tout += amtFils;
        return;
      }
      // Unpaid accruals do not move physical cash in custody funds
      if (r.isAccrual === 1 || isAccrualType(r.Type, r.Category, r.Description)) return;
      // Settlements reduce physical fund cash while staying excluded from P&L
      if (r.isExcluded === 1 && !isSettlementTransactionType(r.Type, r.Category, r.Description)) return;
      if (r.Type === 'Income') acc.receipts += amtFils;
      else if (r.Type === 'Expense') acc.payments += amtFils;
    });

    Object.values(map).forEach(f => {
      const acc = filsAcc[f.name];
      const openFils = toFils(getEmployeeOpeningBalance(f.name));
      f.opening = toKWD(openFils);
      f.receipts = toKWD(acc.receipts);
      f.payments = toKWD(acc.payments);
      f.tin = toKWD(acc.tin);
      f.tout = toKWD(acc.tout);
      f.closing = toKWD(openFils + acc.receipts + acc.tin - acc.payments - acc.tout);
    });

    return map;
  }, [viewData, allData, fundGroupBy, uploadedOpeningBalances, selYear, selMonth, periodBounds]);

  const fundsList = useMemo<FundSummary[]>(() => {
    return (Object.values(fundsMap) as FundSummary[]).sort((a: FundSummary, b: FundSummary) =>
      (toFils(b.receipts) + toFils(b.payments) + toFils(b.tin) + toFils(b.tout)) -
      (toFils(a.receipts) + toFils(a.payments) + toFils(a.tin) + toFils(a.tout))
    );
  }, [fundsMap]);

  // Fund ledger lines for current selected fund
  const currentFundLedger = useMemo(() => {
    const { startIso, endIso } = periodBounds;
    const allLines = [...fundAllLines(fundSelect)].sort((a, b) =>
      a.DateStr.localeCompare(b.DateStr) || (Number(a.ID || 0) - Number(b.ID || 0))
    );

    const prior = allLines.filter(r => r.DateStr && r.DateStr < startIso);
    const periodRows = allLines.filter(r => r.DateStr && r.DateStr >= startIso && r.DateStr <= endIso);

    let openingFils = 0;
    if (fundSelect === 'ALL') {
      const seen = new Set<string>();
      allData.forEach(r => {
        const emp = (r.Employee || '').trim();
        if (emp && !seen.has(emp)) {
          seen.add(emp);
          if (uploadedOpeningBalances[emp] != null) openingFils += toFils(uploadedOpeningBalances[emp]);
        }
      });
      prior.forEach(r => { openingFils += fundMoveDeltaFils(r); });
    } else {
      openingFils = toFils(getEmployeeOpeningBalance(fundSelect));
    }

    // Precompute exact running balance & summary totals across all periodRows in Fils
    let runningFils = openingFils;
    let sumOutFils = 0;
    let sumInFils = 0;
    let sumInclOutFils = 0;
    let sumInclInFils = 0;
    let sumExclOutFils = 0;
    let sumExclInFils = 0;

    const computedRows = periodRows.map((r, i) => {
      const amtFils = toFils(r.Amount || 0);
      const rowIsUnpaidAccrual = r.isAccrual === 1 || isAccrualType(r.Type, r.Category, r.Description);
      const isIn = r.Type === 'Income' || r.Type === 'Transfer-In';
      const isOut = !isIn;
      const debitFils = isOut && !rowIsUnpaidAccrual ? amtFils : 0;
      const creditFils = isIn && !rowIsUnpaidAccrual ? amtFils : 0;
      if (!rowIsUnpaidAccrual) {
        if (isOut) {
          runningFils -= amtFils;
          sumOutFils += amtFils;
        } else {
          runningFils += amtFils;
          sumInFils += amtFils;
        }
      }
      const isExcl = r.Type === 'Transfer-In' || r.Type === 'Transfer-Out' || r.isExcluded === 1;
      if (isExcl) {
        if (isOut) sumExclOutFils += debitFils; else sumExclInFils += creditFils;
      } else {
        if (isOut) sumInclOutFils += debitFils; else sumInclInFils += creditFils;
      }
      return {
        row: r,
        index: i + 1,
        debit: toKWD(debitFils),
        credit: toKWD(creditFils),
        running: toKWD(runningFils),
        isExcluded: isExcl
      };
    });

    return {
      prior,
      periodRows,
      computedRows,
      opening: toKWD(openingFils),
      closing: toKWD(runningFils),
      sumOut: toKWD(sumOutFils),
      sumIn: toKWD(sumInFils),
      sumInclOut: toKWD(sumInclOutFils),
      sumInclIn: toKWD(sumInclInFils),
      sumExclOut: toKWD(sumExclOutFils),
      sumExclIn: toKWD(sumExclInFils)
    };
  }, [fundSelect, allData, fundGroupBy, uploadedOpeningBalances, selYear, selMonth, periodBounds]);

  // In-app Printable Fund Ledger (no window.open popup blocker)
  const handlePrintFundLedger = () => {
    setInAppPrintModal({ isOpen: true, mode: 'fund' });
  };

  // In-app Printable P&L with details (no window.open popup blocker)
  const handlePrintPnlWithDetails = () => {
    setInAppPrintModal({ isOpen: true, mode: 'pnl' });
  };

  // Export full multi-sheet Excel Workbook (8 detailed sheets)
  const handleExportWorkbook = () => {
    if (!viewData.length) {
      toast('لا توجد بيانات متاحة في هذه الفترة لتصدير الإكسيل');
      return;
    }
    saveCurrentMonthState(false);

    const included = viewData.filter(r => r.isExcluded === 0 && !isExcludedFromOperatingExpense(r.Type, r.Category, r.Description));
    const excluded = viewData.filter(r => r.isExcluded === 1 || isExcludedFromOperatingExpense(r.Type, r.Category, r.Description));
    const incomeRows = included.filter(r => r.Type === 'Income');
    const expenseRows = included.filter(r => r.Type === 'Expense');
    const purchaseRows = expenseRows.filter(r => COGS_CATS.has(r.Category));
    const opexRows = expenseRows.filter(r => !COGS_CATS.has(r.Category));

    const mapRow = (r: PLTransaction) => ({
      'ID': r.ID,
      'التاريخ': r.DateStr,
      'الموظف': r.Employee,
      'الفرع': r.Branch,
      'النوع': r.Type,
      'التصنيف': r.Category,
      'المبلغ': r.Amount,
      'البيان والتفاصيل': r.Description,
      'رقم الربط': r.Related_ID || '',
      'الحالة في P&L': r.isExcluded === 1 ? 'مستبعد' : 'محتسب'
    });

    // Sheet 1: P&L Statement
    const monthName = `${MONTH_AR[selMonth]} ${selYear}`;
    const basisLabelAr = accountingBasis === 'accrual' ? 'أساس الاستحقاق (Accrual Basis)' : 'الأساس النقدي (Cash Basis)';
    const pnlSheet: any[] = [
      { 'البند المحاسبي': headerConfig.company || companyProfile.companyNameAr || 'نظام التدقيق المالي', 'المبلغ': '', 'النسبة %': '', 'ملاحظات': 'ترويسة التقرير' },
      { 'البند المحاسبي': headerConfig.subtitle || '', 'المبلغ': '', 'النسبة %': '', 'ملاحظات': '' },
      { 'البند المحاسبي': `الفترة: ${monthName}`, 'المبلغ': '', 'النسبة %': '', 'ملاحظات': '' },
      { 'البند المحاسبي': `الفرع: ${selBranch === 'ALL' ? 'جميع الفروع (مجمّع)' : selBranch}`, 'المبلغ': '', 'النسبة %': '', 'ملاحظات': '' },
      { 'البند المحاسبي': `الأساس المحاسبي: ${basisLabelAr}`, 'المبلغ': '', 'النسبة %': '', 'ملاحظات': '' },
      { 'البند المحاسبي': `العملة: ${selCurrency}`, 'المبلغ': '', 'النسبة %': '', 'ملاحظات': '' },
      { 'البند المحاسبي': '', 'المبلغ': '', 'النسبة %': '', 'ملاحظات': '' },
      { 'البند المحاسبي': '1. الإيرادات والمبيعات المحققة', 'المبلغ': '', 'النسبة %': '', 'ملاحظات': '' },
      { 'البند المحاسبي': 'إجمالي الإيرادات التشغيلية', 'المبلغ': stats.income, 'النسبة %': stats.income > 0 ? '100.0%' : '—', 'ملاحظات': `${incomeRows.length} حركة إيراد` },
      { 'البند المحاسبي': '', 'المبلغ': '', 'النسبة %': '', 'ملاحظات': '' },
      {
        'البند المحاسبي':
          accountingBasis === 'accrual'
            ? '2. تكلفة البضاعة المباعة (COGS)'
            : '2. المشتريات وتكلفة المبيعات النقدية (الأساس النقدي)',
        'المبلغ': '',
        'النسبة %': '',
        'ملاحظات': ''
      },
      ...(accountingBasis === 'accrual'
        ? [
            { 'البند المحاسبي': 'مخزون أول المدة', 'المبلغ': stats.op, 'النسبة %': '', 'ملاحظات': 'إدخال دفتري معتمد' },
            { 'البند المحاسبي': '(+) مشتريات الفترة', 'المبلغ': stats.purchases, 'النسبة %': '', 'ملاحظات': `${purchaseRows.length} حركة مشتريات` },
            { 'البند المحاسبي': '(−) مخزون آخر المدة', 'المبلغ': stats.cl, 'النسبة %': '', 'ملاحظات': 'جرد فعلي معتمد' },
            { 'البند المحاسبي': 'تكلفة البضاعة المباعة الإجمالية', 'المبلغ': stats.cogs, 'النسبة %': pct(stats.cogs, stats.income), 'ملاحظات': 'أول + مشتريات - آخر' }
          ]
        : [
            { 'البند المحاسبي': '(+) المشتريات المسددة نقداً', 'المبلغ': stats.purchases, 'النسبة %': pct(stats.purchases, stats.income), 'ملاحظات': `${purchaseRows.length} حركة مشتريات نقدية` },
            { 'البند المحاسبي': 'تكلفة المبيعات النقدية (مستبعد بها تقييم المخزون الدفتري)', 'المبلغ': stats.cogs, 'النسبة %': pct(stats.cogs, stats.income), 'ملاحظات': 'الأساس النقدي يستبعد مخزون أول وآخر المدة' }
          ]),
      { 'البند المحاسبي': '', 'المبلغ': '', 'النسبة %': '', 'ملاحظات': '' },
      { 'البند المحاسبي': 'مجمل الربح التجاري', 'المبلغ': stats.gross, 'النسبة %': pct(stats.gross, stats.income), 'ملاحظات': 'الإيرادات - التكلفة' },
      { 'البند المحاسبي': '', 'المبلغ': '', 'النسبة %': '', 'ملاحظات': '' },
      {
        'البند المحاسبي': accountingBasis === 'accrual' ? '3. المصروفات التشغيلية والمستحقة' : '3. المصروفات التشغيلية النقدية',
        'المبلغ': '',
        'النسبة %': '',
        'ملاحظات': ''
      }
    ];

    Object.entries(stats.byCat).sort((a, b) => Number(b[1]) - Number(a[1])).forEach(([cat, val]) => {
      pnlSheet.push({
        'البند المحاسبي': '— ' + cat,
        'المبلغ': Number(val),
        'النسبة %': pct(Number(val), stats.income),
        'ملاحظات': ''
      });
    });

    if (accountingBasis === 'accrual' && stats.accrued > 0) {
      pnlSheet.push({
        'البند المحاسبي': 'مصروفات مستحقة (أساس الاستحقاق)',
        'المبلغ': stats.accrued,
        'النسبة %': pct(stats.accrued, stats.income),
        'ملاحظات': `رواتب (${stats.accS}) | إيجار (${stats.accR}) | أخرى (${stats.accO})`
      });
    }

    pnlSheet.push(
      {
        'البند المحاسبي': accountingBasis === 'accrual' ? 'إجمالي المصروفات التشغيلية والمستحقة' : 'إجمالي المصروفات التشغيلية النقدية',
        'المبلغ': stats.opex + stats.accrued,
        'النسبة %': pct(stats.opex + stats.accrued, stats.income),
        'ملاحظات': ''
      },
      { 'البند المحاسبي': '', 'المبلغ': '', 'النسبة %': '', 'ملاحظات': '' },
      { 'البند المحاسبي': 'صافي الربح / (الخسارة) النهائي المعتمد', 'المبلغ': stats.net, 'النسبة %': pct(stats.net, stats.income), 'ملاحظات': stats.net >= 0 ? 'صافي ربح' : 'صافي خسارة' },
      ...(accountingBasis === 'cash' && (stats.excludedAccrualsTotal > 0 || stats.cashSettlements > 0)
        ? [
            { 'البند المحاسبي': 'إيضاح الأساس النقدي: مستحقات آجلة مستبعدة (غير مسددة)', 'المبلغ': stats.excludedAccrualsTotal, 'النسبة %': '', 'ملاحظات': 'مستبعدة خارج صافي الربح النقدي' },
            { 'البند المحاسبي': 'إيضاح الأساس النقدي: مدفوعات سداد مستحقات سابقة', 'المبلغ': stats.cashSettlements, 'النسبة %': '', 'ملاحظات': 'تخفيض ذمم دائنة وليست مصروفاً تشغيلياً' }
          ]
        : []),
      { 'البند المحاسبي': '', 'المبلغ': '', 'النسبة %': '', 'ملاحظات': '' },
      { 'البند المحاسبي': 'ملخص تدقيق الحركات', 'المبلغ': '', 'النسبة %': '', 'ملاحظات': '' },
      { 'البند المحاسبي': 'إجمالي حركات الفترة', 'المبلغ': viewData.length, 'النسبة %': '', 'ملاحظات': '' },
      { 'البند المحاسبي': 'حركات محتسبة في الأرباح والخسائر', 'المبلغ': included.length, 'النسبة %': '', 'ملاحظات': '' },
      { 'البند المحاسبي': 'حركات مستبعدة (تحويلات/تسويات عهد)', 'المبلغ': excluded.length, 'النسبة %': '', 'ملاحظات': 'عزل محاسبي لمنع الازدواج' }
    );

    // Sheet 8: Funds export rows
    const fundsExportRows: any[] = [];
    const fundsListExport = Object.values(fundsMap) as FundSummary[];
    fundsListExport.forEach(f => {
      const netPL = f.receipts - f.payments;
      fundsExportRows.push({
        'النوع': 'ملخص الصندوق',
        'الصندوق': f.name,
        'رصيد أول': f.opening,
        'مقبوضات': f.receipts,
        'مدفوعات': f.payments,
        'تحويل وارد': f.tin,
        'تحويل صادر': f.tout,
        'صافي يخص P&L': netPL,
        'رصيد آخر': f.closing,
        'عدد الحركات': f.count,
        'الإيضاح': `صندوق ${f.name}: رصيد أول ${fmt(f.opening)} | مقبوضات ${fmt(f.receipts)} | مدفوعات ${fmt(f.payments)} | تحويلات ${fmt(f.tin - f.tout)} | رصيد آخر ${fmt(f.closing)}`
      });
      f.lines.forEach((r, i) => {
        const isT = r.Type === 'Transfer-In' || r.Type === 'Transfer-Out';
        fundsExportRows.push({
          'النوع': 'حركة تفصيلية',
          'الصندوق': f.name,
          'رقم': i + 1,
          'التاريخ': r.DateStr || '',
          'الموظف': r.Employee || '',
          'الفرع': r.Branch || '',
          'النوع المالي': r.Type || '',
          'التصنيف': r.Category || '',
          'البيان': r.Description || '',
          'المبلغ': r.Amount || 0,
          'الحالة في P&L': isT || r.isExcluded === 1 ? 'مستبعد' : 'محتسب'
        });
      });
    });

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(pnlSheet), 'قائمة_الأرباح_والخسائر');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(included.map(mapRow)), 'الحركات_المحتسبة');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(excluded.map(r => ({
      ...mapRow(r),
      'سبب الاستبعاد': 'تحويل عهدة / تسوية نقدية بين موظفين أو فروع — لا يحسب إيراد أو مصروف'
    }))), 'الحركات_المستبعدة');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(incomeRows.map(mapRow)), 'تفاصيل_الإيرادات');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(purchaseRows.map(mapRow)), 'تفاصيل_المشتريات');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(opexRows.map(mapRow)), 'تفاصيل_المصروفات');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(accrualLines.map(a => ({
      '#': a.id,
      'النوع': a.type,
      'الموظف / الجهة': a.employee,
      'الفرع': a.branch,
      'المبلغ': a.amount,
      'البيان': a.description
    }))), 'المستحقات_التفصيلية');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(fundsExportRows.length ? fundsExportRows : [{ 'ملاحظة': 'لا توجد بيانات' }]), 'إيضاحات_الصناديق');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(viewData.map(mapRow)), 'كل_الحركات');

    const fileName = `قائمة_الأرباح_والخسائر_${MONTH_AR[selMonth]}_${selYear}_${selBranch === 'ALL' ? 'مجمع' : selBranch}.xlsx`;
    const wbOut = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    const blob = new Blob([wbOut], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(a.href);
    toast(`تم تصدير ملف الإكسيل الشامل (8 ورقات عمل): ${fileName}`);
  };

  // Export CSV
  const handleExportCSV = () => {
    if (!viewData.length) {
      toast('لا توجد بيانات للتصدير');
      return;
    }
    const rows = viewData.map(r => ({
      'ID': r.ID,
      'التاريخ': r.DateStr,
      'الموظف': r.Employee,
      'الفرع': r.Branch,
      'النوع': r.Type,
      'التصنيف': r.Category,
      'المبلغ': r.Amount,
      'البيان': r.Description,
      'الحالة': r.isExcluded === 1 ? 'مستبعد' : 'محتسب'
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const csv = XLSX.utils.sheet_to_csv(ws);
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `حركات_الأرباح_والخسائر_${MONTH_AR[selMonth]}_${selYear}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast('تم تصدير ملف CSV');
  };

  // Export PDF with jsPDF
  const handleExportPDF = () => {
    if (!viewData.length) {
      toast('لا توجد بيانات');
      return;
    }
    try {
      const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      const pageW = doc.internal.pageSize.getWidth();
      const monthName = `${MONTH_AR[selMonth]} ${selYear}`;
      const title = headerConfig.company || 'Financial Audit & P&L Statement';

      doc.setFontSize(14);
      doc.text(title, pageW / 2, 15, { align: 'center' });
      doc.setFontSize(10);
      doc.text(`P&L Statement - ${monthName} | Branch: ${selBranch === 'ALL' ? 'All' : selBranch} | Basis: ${accountingBasis === 'accrual' ? 'Accrual' : 'Cash'}`, pageW / 2, 22, { align: 'center' });
      doc.text(`Date: ${getKuwaitTodayISO()}`, pageW / 2, 28, { align: 'center' });

      const pnlBody = [
        ['1. Revenue / Sales', fmt(stats.income), stats.income > 0 ? '100.0%' : '—'],
        ...(accountingBasis === 'accrual'
          ? [
              ['Opening Inventory', fmt(stats.op), ''],
              ['(+) Purchases', fmt(stats.purchases), ''],
              ['(-) Closing Inventory', fmt(stats.cl), ''],
              ['2. Cost of Goods Sold (COGS)', fmt(stats.cogs), pct(stats.cogs, stats.income)]
            ]
          : [
              ['(+) Cash Purchases (Non-Cash Inventory Excluded)', fmt(stats.purchases), pct(stats.purchases, stats.income)],
              ['2. Cost of Goods Sold (Cash Basis)', fmt(stats.cogs), pct(stats.cogs, stats.income)]
            ]),
        ['Gross Profit', fmt(stats.gross), pct(stats.gross, stats.income)],
        ['3. Operating Expenses (OPEX)', fmt(stats.opex), pct(stats.opex, stats.income)],
        ...(accountingBasis === 'accrual'
          ? [['Accruals (Salaries/Rent/Other)', fmt(stats.accrued), pct(stats.accrued, stats.income)]]
          : []),
        ['Total Operating Expenses', fmt(stats.opex + stats.accrued), pct(stats.opex + stats.accrued, stats.income)],
        ['Net Profit / (Loss)', fmt(stats.net), pct(stats.net, stats.income)]
      ];

      (doc as any).autoTable({
        startY: 34,
        head: [['P&L Accounting Item', 'Amount (KWD)', '% of Revenue']],
        body: pnlBody,
        styles: { fontSize: 9, halign: 'right' },
        headStyles: { fillColor: [11, 29, 54] },
        margin: { left: 14, right: 14 }
      });

      const fileName = `قائمة_الأرباح_والخسائر_${MONTH_AR[selMonth]}_${selYear}.pdf`;
      doc.save(fileName);
      toast(`تم تصدير ملف PDF: ${fileName}`);
    } catch (e) {
      console.error(e);
      toast('تعذر إنشاء PDF — جاري فتح نافذة الطباعة كبديل');
      handlePrintPnlWithDetails();
    }
  };

  // Row modal operations (no forced hardcoded branch or fake staff fallback)
  const handleOpenEditModal = (idx: number, defaultType: string = 'Expense') => {
    if (idx >= 0 && monthData[idx]) {
      const r = monthData[idx];
      setEditModalData({
        isOpen: true,
        idx,
        targetUid: r._uid,
        targetId: r.ID || r._uid,
        DateStr: r.DateStr || getKuwaitTodayISO(),
        Branch: r.Branch || '',
        Employee: r.Employee || '',
        Type: r.Type || defaultType,
        Category: r.Category || (defaultType === 'Income' ? 'مبيعات' : 'نثريات'),
        Amount: r.Amount || 0,
        isExcluded: r.isExcluded || 0,
        Description: r.Description || ''
      });
    } else {
      setEditModalData({
        isOpen: true,
        idx: -1,
        targetUid: undefined,
        targetId: undefined,
        DateStr: getKuwaitTodayISO(),
        Branch: selBranch === 'ALL' ? '' : selBranch,
        Employee: '',
        Type: defaultType,
        Category: defaultType === 'Income' ? 'مبيعات' : '',
        Amount: '',
        isExcluded: 0,
        Description: ''
      });
    }
  };

  const handleSaveModalRow = async () => {
    if (!editModalData) return;
    const rawAmt = String(editModalData.Amount ?? '').trim();
    const amt = parseFloat(rawAmt);
    if (isNaN(amt) || amt <= 0) {
      toast('يرجى إدخال مبلغ صحيح أكبر من الصفر');
      return;
    }
    if (!hasMaxThreeDecimals(rawAmt)) {
      toast('المبلغ يجب أن لا يتجاوز 3 خانات عشرية (فلس كويتي)');
      return;
    }
    const dateVal = editModalData.DateStr || getKuwaitTodayISO();
    if (!isPlausibleFiscalDate(dateVal)) {
      toast('يرجى اختيار تاريخ صحيح ضمن السنوات المالية');
      return;
    }
    const branchVal = editModalData.Branch.trim();
    if (!branchVal) {
      toast('يرجى تحديد الفرع أولاً');
      return;
    }
    const empVal = editModalData.Employee.trim();
    if (!empVal) {
      toast('يرجى تحديد الموظف / المحصل أولاً');
      return;
    }

    const cleanAmt = toKWD(toFils(amt));
    const dateObj = new Date(dateVal + 'T12:00:00Z');
    const typeVal = editModalData.Type || 'Income';
    const catVal = editModalData.Category.trim() || (typeVal === 'Income' ? 'مبيعات' : 'نثريات');
    const descVal = editModalData.Description.trim() || (typeVal === 'Income' ? `مبيعات فرع ${branchVal}` : `مصروف ${catVal}`);
    const isExclVal = editModalData.isExcluded || 0;

    setSavingRow(true);
    try {
      if (editModalData.targetUid !== undefined || (editModalData.idx >= 0 && monthData[editModalData.idx])) {
        const targetRow = editModalData.targetUid !== undefined
          ? allData.find(r => r._uid === editModalData.targetUid)
          : monthData[editModalData.idx];
        const targetId = String(editModalData.targetId || targetRow?.ID || targetRow?._uid || '');

        const updatePayload = {
          id: targetId,
          hasExplicitId: Boolean(targetRow?.ID !== undefined && targetRow?.ID !== null && String(targetRow.ID).trim() !== '' && !/^row_\d+$/i.test(String(targetRow.ID).trim())),
          previousEmployee: targetRow?.Employee,
          previousDate: targetRow?.DateStr,
          previousAmount: targetRow?.Amount,
          previousDescription: targetRow?.Description,
          previousCategory: targetRow?.Category,
          previousBranch: targetRow?.Branch,
          previousType: targetRow?.Type,
          date: dateVal,
          branch: branchVal,
          employee: empVal,
          type: (typeVal === 'Income' || typeVal === 'Expense' || typeVal === 'Transfer-Out' || typeVal === 'Transfer-In')
            ? typeVal
            : (String(typeVal).includes('ايراد') || String(typeVal).includes('إيراد') ? 'Income' : 'Expense'),
          category: catVal,
          amount: cleanAmt,
          description: descVal,
          related_id: String((targetRow as any)?.Related_ID ?? (targetRow as any)?.related_id ?? (targetRow as any)?.relatedId ?? (targetRow as any)?.ref ?? ''),
          targetMonth: periodKey,
          isExcluded: isExclVal
        };

        const gasRes = await gasService.updateTransaction(targetId, updatePayload);
        if (!gasRes || gasRes.success !== true || gasRes.updated === false) {
          toast(`❌ ${gasRes?.error || 'تعذر حفظ التعديل في المصدر الرئيسي — لم يتم تغيير السجل.'}`);
          return;
        }

        const updatedList = allData.map(r => {
          if (r._uid === (editModalData.targetUid ?? targetRow?._uid)) {
            return {
              ...r,
              Date: dateObj,
              DateStr: dateVal,
              Branch: branchVal,
              Employee: empVal,
              Type: typeVal,
              Category: catVal,
              Amount: cleanAmt,
              isExcluded: isExclVal,
              Description: descVal
            };
          }
          return r;
        });
        setAllData(updatedList);
        saveCurrentMonthState(false, updatedList);
        invalidateCanonicalData();
        toast(`✅ تم تحديث وحفظ ${typeVal === 'Income' ? 'حركة المبيعات / الإيراد' : 'المعاملة'} بنجاح`);
      } else {
        const gasRes = await gasService.addTransaction({
          date: dateVal,
          employee: empVal,
          branch: branchVal,
          type: (typeVal === 'Income' || typeVal === 'Expense' || typeVal === 'Transfer-Out' || typeVal === 'Transfer-In')
            ? typeVal
            : (String(typeVal).includes('ايراد') || String(typeVal).includes('إيراد') ? 'Income' : 'Expense'),
          category: catVal,
          amount: cleanAmt,
          description: descVal,
          related_id: ''
        });
        if (!gasRes || gasRes.success !== true || gasRes.id === undefined || gasRes.id === null || String(gasRes.id).trim() === '') {
          toast(`❌ ${gasRes?.error || 'تعذر حفظ الحركة في Google Sheets — لم يتم اعتماد العملية.'}`);
          return;
        }

        const serverIdStr = String(gasRes.id).trim();
        const serverIdNum = /^\d+$/.test(serverIdStr) ? parseInt(serverIdStr, 10) : 0;
        const newTxn: PLTransaction = {
          _uid: serverIdNum || allData.length + 1,
          ID: serverIdNum || serverIdStr,
          Date: dateObj,
          DateStr: dateVal,
          Branch: branchVal,
          Employee: empVal,
          Type: typeVal,
          Category: catVal,
          Amount: cleanAmt,
          isExcluded: isExclVal,
          Description: descVal
        };

        const alreadyExists = allData.some(r => String(r.ID ?? '').trim() === serverIdStr);
        const updatedList = alreadyExists ? allData : [newTxn, ...allData];
        setAllData(updatedList);
        saveCurrentMonthState(false, updatedList);
        invalidateCanonicalData();
        toast(`✅ تم حفظ وتسجيل ${typeVal === 'Income' ? 'المبيعات / الإيراد المحقق' : 'المعاملة'} برقم #${serverIdStr} بنجاح`);
      }

      onRefresh?.();
      setEditModalData(null);
    } catch (err: any) {
      console.error('Error saving transaction in P&L:', err);
      toast('حدث خطأ أثناء الحفظ: ' + (err.message || 'خطأ غير معروف'));
    } finally {
      setSavingRow(false);
    }
  };

  const handleToggleExclusion = (targetUid: number) => {
    const updated = allData.map(r => {
      if (r._uid === targetUid) {
        const nextState = r.isExcluded === 1 ? 0 : 1;
        toast(nextState === 1 ? 'تم استبعاد الحركة من P&L' : 'تم تفعيل الحركة في P&L');
        return { ...r, isExcluded: nextState };
      }
      return r;
    });
    setAllData(updated);
    saveCurrentMonthState(false, updated);
  };

  const confirmDeleteTransaction = async () => {
    if (pendingDeleteUid === null) return;
    const row = allData.find(r => r._uid === pendingDeleteUid);
    if (!row) {
      setPendingDeleteUid(null);
      return;
    }
    try {
      const idToDelete = String(row.ID || row._uid);
      const gasRes = await gasService.deleteTransaction(idToDelete, {
        id: idToDelete,
        employee: row.Employee
      });
      if (!gasRes || gasRes.success !== true || gasRes.deleted === false) {
        toast(`❌ ${gasRes?.error || 'تعذر حذف المعاملة في Google Sheets — لم يتم تغيير السجل.'}`);
        return;
      }
      const updated = allData.filter(r => r._uid !== pendingDeleteUid);
      setAllData(updated);
      saveCurrentMonthState(false, updated);
      invalidateCanonicalData();
      toast('تم حذف المعاملة وتحديث السجلات بنجاح');
      onRefresh?.();
    } catch (e: any) {
      toast('تعذر الحذف: ' + e.message);
    } finally {
      setPendingDeleteUid(null);
    }
  };

  const requestDeleteTransaction = (targetUid: number) => {
    setPendingDeleteUid(targetUid);
  };

  // Quick Direct Sale Form submission in Tab 2
  const handleQuickAddSale = async (e: React.FormEvent) => {
    e.preventDefault();
    const rawAmt = String(quickSaleAmount || '').trim();
    const amt = parseFloat(rawAmt);
    if (isNaN(amt) || amt <= 0) {
      toast('يرجى كتابة مبلغ إيراد صحيح أكبر من الصفر');
      return;
    }
    if (!hasMaxThreeDecimals(rawAmt)) {
      toast('المبلغ يجب أن لا يتجاوز 3 خانات عشرية (فلس كويتي)');
      return;
    }
    const branchVal = quickSaleBranch.trim() || (selBranch !== 'ALL' ? selBranch : '');
    if (!branchVal) {
      toast('يرجى اختيار الفرع قبل تسجيل الإيراد');
      return;
    }
    const empVal = quickSaleEmployee.trim();
    if (!empVal) {
      toast('يرجى اختيار الموظف / المحصل قبل تسجيل الإيراد');
      return;
    }
    const dateVal = quickSaleDate || getKuwaitTodayISO();
    if (!isPlausibleFiscalDate(dateVal)) {
      toast('يرجى اختيار تاريخ صحيح');
      return;
    }

    const cleanAmt = toKWD(toFils(amt));
    const dateObj = new Date(dateVal + 'T12:00:00Z');
    const catVal = quickSaleCategory.trim() || 'مبيعات';
    const descVal = quickSaleDesc.trim() || `مبيعات وإيرادات فرع ${branchVal}`;

    setQuickSaleSubmitting(true);
    try {
      const gasRes = await gasService.addTransaction({
        date: dateVal,
        employee: empVal,
        branch: branchVal,
        type: 'Income',
        category: catVal,
        amount: cleanAmt,
        description: descVal,
        related_id: ''
      });
      if (!gasRes || gasRes.success !== true || gasRes.id === undefined || gasRes.id === null || String(gasRes.id).trim() === '') {
        toast(`❌ ${gasRes?.error || 'تعذر حفظ الإيراد في Google Sheets — لم يتم اعتماد العملية.'}`);
        return;
      }

      const serverIdStr = String(gasRes.id).trim();
      const serverIdNum = /^\d+$/.test(serverIdStr) ? parseInt(serverIdStr, 10) : 0;
      const newTxn: PLTransaction = {
        _uid: serverIdNum || allData.length + 1,
        ID: serverIdNum || serverIdStr,
        Date: dateObj,
        DateStr: dateVal,
        Branch: branchVal,
        Employee: empVal,
        Type: 'Income',
        Category: catVal,
        Amount: cleanAmt,
        isExcluded: 0,
        Description: descVal
      };

      const alreadyExists = allData.some(r => String(r.ID ?? '').trim() === serverIdStr);
      const updatedList = alreadyExists ? allData : [newTxn, ...allData];
      setAllData(updatedList);
      saveCurrentMonthState(false, updatedList);
      invalidateCanonicalData();

      setQuickSaleAmount('');
      setQuickSaleDesc('');
      toast(`✅ تم حفظ وتثبيت إيراد (${descVal}) بمبلغ ${fmtC(cleanAmt)} برقم #${serverIdStr} بنجاح`);
      onRefresh?.();
    } catch (err: any) {
      console.error('Failed to quick add sale:', err);
      toast('خطأ أثناء حفظ الإيراد: ' + (err.message || 'فشل الاتصال'));
    } finally {
      setQuickSaleSubmitting(false);
    }
  };

  const auditFilteredRows = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    if (!q) return viewData;
    return viewData.filter(r =>
      `${r.Description} ${r.Category} ${r.Employee} ${r.Branch} ${r.Amount} ${r.Type} ${r.DateStr}`.toLowerCase().includes(q)
    );
  }, [viewData, auditSearch]);

  const PAGE_SIZE = 50;
  const auditTotalPages = Math.max(1, Math.ceil(auditFilteredRows.length / PAGE_SIZE));
  const pagedAuditRows = useMemo(() => {
    const start = (auditPage - 1) * PAGE_SIZE;
    return auditFilteredRows.slice(start, start + PAGE_SIZE);
  }, [auditFilteredRows, auditPage]);

  const fundTotalPages = Math.max(1, Math.ceil(currentFundLedger.computedRows.length / PAGE_SIZE));
  const pagedFundRows = useMemo(() => {
    const start = (fundLedgerPage - 1) * PAGE_SIZE;
    return currentFundLedger.computedRows.slice(start, start + PAGE_SIZE);
  }, [currentFundLedger.computedRows, fundLedgerPage]);

  const isUnavailableEmpty = !isLoadingLive && allData.length === 0 && (Boolean(loadError) || dataMeta?.source === 'unavailable');
  const actionsDisabled = isLoadingLive || isUnavailableEmpty;

  return (
    <div className="min-w-0 max-w-full overflow-x-hidden space-y-4 pb-12 font-sans" dir="rtl">
      <div className={inAppPrintModal?.isOpen ? 'no-print space-y-4' : 'space-y-4'}>
      {/* Hidden file input for Excel upload */}
      <input
        type="file"
        ref={fileInputRef}
        accept=".xlsx,.xls,.csv"
        className="hidden"
        onChange={handleFileUpload}
      />

      {/* Toast Notification */}
      {toastMsg && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 bg-slate-900 text-white px-6 py-3 rounded-xl shadow-2xl font-bold flex items-center gap-2 border border-slate-700 animate-in fade-in slide-in-from-bottom-5 max-w-[92vw]">
          <CheckCircle2 size={18} className="text-emerald-400 shrink-0" />
          <span className="break-words">{toastMsg}</span>
        </div>
      )}

      {/* Loading Overlay */}
      {loadingMsg && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full text-center space-y-4 shadow-2xl">
            <RefreshCw size={36} className="animate-spin text-blue-600 mx-auto" />
            <h3 className="font-black text-slate-900 text-lg">جاري معالجة البيانات المحاسبية</h3>
            <p className="text-sm text-slate-600">{loadingMsg}</p>
          </div>
        </div>
      )}

      {/* TOP BAR */}
      <div className="bg-gradient-to-r from-slate-950 via-slate-900 to-indigo-950 text-white p-4 sm:p-5 rounded-2xl shadow-xl flex flex-wrap items-center justify-between gap-4 border border-slate-800">
        <div className="flex items-center gap-3 min-w-0">
          <div className="p-2.5 bg-amber-400/20 text-amber-300 rounded-xl border border-amber-400/30 shrink-0">
            <Scale size={24} />
          </div>
          <div className="min-w-0">
            <h1 className="fluid-section-title font-black text-white flex flex-wrap items-center gap-2">
              <span>نظام التدقيق المالي المعتمد</span>
              <span className="text-amber-400 font-bold">— قائمة الأرباح والخسائر</span>
            </h1>
            <p className="text-xs text-slate-300">
              تدقيق محايد كامل · عزل التحويلات لمنع الازدواج ·{' '}
              {accountingBasis === 'accrual' ? 'أساس الاستحقاق (Accrual Basis)' : 'الأساس النقدي (Cash Basis)'}
              {' '}· توقيت الكويت (<span className="bidi-ltr">Asia/Kuwait</span>)
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[40px] px-3 py-2 bg-white/10 hover:bg-white/20 active:bg-white/30 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer border border-white/20 whitespace-nowrap"
            title="رفع ملف Excel به حركات وأرصدة"
          >
            <FileSpreadsheet size={15} className="text-emerald-400" />
            <span>رفع Excel</span>
          </button>

          <button
            type="button"
            onClick={() => loadLiveData(true)}
            disabled={isLoadingLive}
            className="min-h-[40px] px-3 py-2 bg-white/10 hover:bg-white/20 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer border border-white/20 whitespace-nowrap"
            title="مزامنة حية من Google Sheets"
          >
            <RefreshCw size={15} className={`text-blue-400 ${isLoadingLive ? 'animate-spin' : ''}`} />
            <span>مزامنة سحابية</span>
          </button>

          <button
            type="button"
            onClick={() => saveCurrentMonthState(true)}
            disabled={actionsDisabled}
            className="min-h-[40px] px-3 py-2 bg-white/10 hover:bg-white/20 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer border border-white/20 whitespace-nowrap"
            title="حفظ بيانات الشهر والمخزون والمستحقات"
          >
            <Save size={15} className="text-amber-400" />
            <span>حفظ الشهر</span>
          </button>

          <button
            type="button"
            onClick={handleExportWorkbook}
            disabled={actionsDisabled}
            className="min-h-[40px] px-3 py-2 bg-white/10 hover:bg-white/20 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer border border-white/20 whitespace-nowrap"
            title="تصدير تقرير Excel بـ 8 ورقات عمل شاملة"
          >
            <FileDown size={15} className="text-emerald-300" />
            <span>تقرير Excel شامل</span>
          </button>

          <button
            type="button"
            onClick={handleExportPDF}
            disabled={actionsDisabled}
            className="min-h-[40px] px-3 py-2 bg-white/10 hover:bg-white/20 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer border border-white/20 whitespace-nowrap"
            title="تصدير تقرير PDF معتمد"
          >
            <FileText size={15} className="text-rose-400" />
            <span>تقرير PDF</span>
          </button>

          <button
            type="button"
            onClick={handleExportCSV}
            disabled={actionsDisabled}
            className="min-h-[40px] px-3 py-2 bg-white/10 hover:bg-white/20 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer border border-white/20 whitespace-nowrap"
          >
            <span>CSV</span>
          </button>

          <button
            type="button"
            onClick={handlePrintPnlWithDetails}
            disabled={actionsDisabled}
            className="min-h-[40px] px-4 py-2 bg-amber-400 hover:bg-amber-300 disabled:opacity-50 text-slate-950 rounded-xl text-xs font-black flex items-center gap-1.5 transition-all shadow-md cursor-pointer whitespace-nowrap"
          >
            <Printer size={15} />
            <span>طباعة القائمة</span>
          </button>
        </div>
      </div>

      {/* DATA PROVENANCE & ERROR BANNER */}
      {dataMeta && (
        <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-slate-700 font-bold">
            <span>المصدر: <strong className="text-slate-950">{dataMeta.sourceLabelAr || 'السجل الموحد'}</strong></span>
            <span>·</span>
            <span>إجمالي الحركات: <strong className="bidi-ltr font-mono">{(dataMeta.rowCount ?? 0).toLocaleString('en-US')}</strong></span>
            <span>·</span>
            <span>آخر تحديث: <strong className="bidi-ltr font-mono">{formatSafeKuwaitLastUpdated(dataMeta.asOfIso, dataMeta.asOf)}</strong></span>
          </div>
          {isLoadingLive && (
            <span className="inline-flex items-center gap-1.5 text-blue-700 font-bold">
              <Loader2 size={14} className="animate-spin" />
              <span>جاري التحميل...</span>
            </span>
          )}
        </div>
      )}

      {loadError && (
        <div className="bg-rose-50 border border-rose-300 text-rose-900 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs sm:text-sm font-bold">
            <AlertCircle size={18} className="text-rose-600 shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => loadLiveData(true)}
            className="min-h-[40px] px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-black cursor-pointer"
          >
            إعادة المحاولة
          </button>
        </div>
      )}

      {/* ACCORDION: REPORT HEADER CUSTOMIZATION */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <button
          type="button"
          onClick={() => setIsHeaderOpen(!isHeaderOpen)}
          className="w-full px-5 py-3.5 bg-gradient-to-l from-slate-900 to-indigo-950 text-white font-bold text-sm flex items-center justify-between transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2">
            <Building size={16} className="text-amber-400" />
            <span>ترويسة التقرير المعتمدة — اضغط لفتح أو إغلاق الحقول</span>
          </div>
          {isHeaderOpen ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
        </button>

        {isHeaderOpen && (
          <div className="p-4 sm:p-5 space-y-4 bg-slate-50/70 border-t border-slate-200">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">اسم المكتب / الشركة</label>
                <input
                  type="text"
                  value={headerConfig.company}
                  onChange={e => setHeaderConfig({ ...headerConfig, company: e.target.value })}
                  placeholder="مثال: مكتب التدقيق والاستشارات المحاسبية"
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">العنوان الفرعي / النشاط</label>
                <input
                  type="text"
                  value={headerConfig.subtitle}
                  onChange={e => setHeaderConfig({ ...headerConfig, subtitle: e.target.value })}
                  placeholder="محاسبة · تدقيق · استشارات"
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">العنوان الكامل</label>
                <input
                  type="text"
                  value={headerConfig.address}
                  onChange={e => setHeaderConfig({ ...headerConfig, address: e.target.value })}
                  placeholder="دولة الكويت — الشرق — مجمع..."
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">الهاتف</label>
                <input
                  type="text"
                  value={headerConfig.phone}
                  onChange={e => setHeaderConfig({ ...headerConfig, phone: e.target.value })}
                  placeholder="هاتف / جوال"
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">البريد الإلكتروني</label>
                <input
                  type="email"
                  value={headerConfig.email}
                  onChange={e => setHeaderConfig({ ...headerConfig, email: e.target.value })}
                  placeholder="audit@example.com"
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">الترخيص / السجل التجاري</label>
                <input
                  type="text"
                  value={headerConfig.license}
                  onChange={e => setHeaderConfig({ ...headerConfig, license: e.target.value })}
                  placeholder="رقم الترخيص أو السجل"
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSaveHeader}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white rounded-xl text-xs font-black transition-all cursor-pointer shadow-xs"
                >
                  حفظ الترويسة
                </button>
                <button
                  type="button"
                  onClick={handleClearHeader}
                  className="px-3 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl text-xs font-bold transition-all cursor-pointer"
                >
                  مسح الحقول
                </button>
              </div>
              <span className="text-[11px] text-slate-500">تُحفظ في المتصفح وتظهر رسمياً في الطباعة وتصدير الإكسيل والـ PDF</span>
            </div>
          </div>
        )}
      </div>

      {/* FILTER BAR */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs border-r-4 border-r-amber-500">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">السنة</label>
            <select
              value={selYear}
              onChange={e => setSelYear(parseInt(e.target.value, 10))}
              className="w-full min-h-[40px] px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-black text-slate-900"
            >
              {availableYears.map(y => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">الشهر</label>
            <select
              value={selMonth}
              onChange={e => setSelMonth(parseInt(e.target.value, 10))}
              className="w-full min-h-[40px] px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-black text-slate-900"
            >
              {MONTH_AR.map((m, idx) => idx > 0 ? (
                <option key={idx} value={idx}>{m} ({idx})</option>
              ) : null)}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">الفرع</label>
            <select
              value={selBranch}
              onChange={e => setSelBranch(e.target.value)}
              className="w-full min-h-[40px] px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold text-slate-900"
            >
              <option value="ALL">جميع الفروع (مجمّع)</option>
              {availableBranches.map(b => (
                <option key={b} value={b}>{b}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">الأساس المحاسبي</label>
            <select
              aria-label="الأساس المحاسبي لقائمة الأرباح والخسائر"
              value={accountingBasis}
              onChange={e => setAccountingBasis(e.target.value as 'accrual' | 'cash')}
              className="w-full min-h-[40px] px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-black text-slate-900"
            >
              <option value="accrual">أساس الاستحقاق (Accrual Basis)</option>
              <option value="cash">الأساس النقدي (Cash Basis)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">عملة القياس المعتمدة</label>
            <div className="min-h-[40px] px-3 py-2 bg-slate-100 border border-slate-200 rounded-xl text-xs font-black text-slate-800 flex items-center gap-1.5">
              <Coins size={14} className="text-amber-600 shrink-0" />
              <span>دينار كويتي (<span className="bidi-ltr">KWD / د.ك</span>)</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            {selBranch !== 'ALL' && (
              <button
                type="button"
                onClick={() => setSelBranch('ALL')}
                className="min-h-[40px] px-3 py-2 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 rounded-xl text-xs font-bold cursor-pointer"
              >
                إلغاء فلتر الفرع
              </button>
            )}
            <span className="min-h-[40px] px-3 py-2 bg-emerald-50 text-emerald-900 border border-emerald-200 rounded-xl text-xs font-black flex items-center">
              {isLoadingLive ? (
                <span>جاري التحميل...</span>
              ) : isUnavailableEmpty ? (
                <span>غير متاح</span>
              ) : (
                <>
                  <span className="bidi-ltr">
                    {viewData
                      .filter(r => {
                        if (r.isExcluded === 1 || isExcludedFromOperatingExpense(r.Type, r.Category, r.Description)) return false;
                        const rowIsAccrual = r.isAccrual === 1 || isAccrualType(r.Type, r.Category, r.Description);
                        return accountingBasis === 'accrual' || !rowIsAccrual;
                      })
                      .length.toLocaleString('en-US')}
                  </span>
                  <span className="mr-1">حركة معتمدة</span>
                </>
              )}
            </span>
            <button
              type="button"
              onClick={() => handleOpenEditModal(-1)}
              className="min-h-[40px] px-3.5 py-2 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white rounded-xl text-xs font-black flex items-center gap-1 shadow-xs transition-all cursor-pointer"
            >
              <Plus size={14} className="stroke-[3]" />
              <span>إضافة حركة</span>
            </button>
          </div>
        </div>

        {/* Accounting Basis & Double-Count Safeguard Strip */}
        <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`px-2.5 py-1 rounded-lg font-black border ${
              accountingBasis === 'accrual'
                ? 'bg-indigo-50 text-indigo-900 border-indigo-200'
                : 'bg-teal-50 text-teal-900 border-teal-200'
            }`}>
              {accountingBasis === 'accrual'
                ? 'الأساس المعتمد: أساس الاستحقاق (Accrual Basis) — يعتمد الإيرادات والمصروفات المستحقة دون تكرار السداد'
                : 'الأساس المعتمد: الأساس النقدي (Cash Basis) — يعتمد النقد المقبوض والمدفوع فعلياً ويستبعد المستحقات غير المسددة وتقييم المخزون غير النقدي'}
            </span>
            {stats.overlapExcludedCash > 0 && (
              <span className="px-2.5 py-1 rounded-lg font-bold bg-amber-50 text-amber-900 border border-amber-200">
                منع الازدواج: تم عزل <span className="bidi-ltr font-mono">{fmtC(stats.overlapExcludedCash)}</span> مدفوعات نقدية ({stats.overlapMatchedCategories.join('، ')}) لوجود قيد استحقاق مناظر
              </span>
            )}
          </div>
          {accountingBasis === 'accrual' && (
            <label className="inline-flex items-center gap-2 font-bold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={avoidAccrualCashOverlap}
                onChange={e => setAvoidAccrualCashOverlap(e.target.checked)}
                className="w-4 h-4 accent-indigo-600 rounded cursor-pointer"
              />
              <span>منع ازدواج قيد الاستحقاق والمدفوع النقدي (الرواتب/الإيجار)</span>
            </label>
          )}
        </div>
      </div>

      {/* KPI CARDS */}
      {isLoadingLive ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {[1, 2, 3, 4].map(n => (
            <div key={n} className="bg-white rounded-2xl p-4 sm:p-5 border border-slate-200 shadow-xs animate-pulse space-y-2.5">
              <div className="h-3.5 w-28 bg-slate-200 rounded" />
              <div className="h-7 w-36 bg-slate-300 rounded" />
            </div>
          ))}
        </div>
      ) : isUnavailableEmpty ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {['إجمالي الإيرادات', accountingBasis === 'accrual' ? 'تكلفة البضاعة المباعة (COGS)' : 'تكلفة المشتريات النقدية', accountingBasis === 'accrual' ? 'المصروفات التشغيلية + المستحقات' : 'المصروفات التشغيلية النقدية', 'صافي الربح / (الخسارة)'].map((lbl, idx) => (
            <div key={idx} className="bg-white rounded-2xl p-4 sm:p-5 border border-slate-200 shadow-xs min-w-0">
              <div className="text-xs font-bold text-slate-500 mb-1">{lbl}</div>
              <div className="fluid-kpi font-black font-mono text-slate-400 bidi-ltr">—</div>
              <div className="text-[11px] font-bold text-rose-600 mt-1">غير متاح حالياً</div>
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <div className="bg-white rounded-2xl p-4 sm:p-5 border border-slate-200 shadow-xs border-r-4 border-r-emerald-500 min-w-0">
            <div className="text-xs font-bold text-slate-500 mb-1">
              {accountingBasis === 'accrual' ? 'إجمالي الإيرادات' : 'إجمالي المقبوضات التشغيلية'}
            </div>
            <div className="fluid-kpi font-black font-mono text-emerald-700 bidi-ltr">{fmtC(stats.income)}</div>
          </div>

          <div className="bg-white rounded-2xl p-4 sm:p-5 border border-slate-200 shadow-xs border-r-4 border-r-amber-500 min-w-0">
            <div className="text-xs font-bold text-slate-500 mb-1">
              {accountingBasis === 'accrual' ? 'تكلفة البضاعة المباعة (COGS)' : 'تكلفة المشتريات النقدية'}
            </div>
            <div className="fluid-kpi font-black font-mono text-amber-700 bidi-ltr">{fmtC(stats.cogs)}</div>
          </div>

          <div className="bg-white rounded-2xl p-4 sm:p-5 border border-slate-200 shadow-xs border-r-4 border-r-rose-500 min-w-0">
            <div className="text-xs font-bold text-slate-500 mb-1">
              {accountingBasis === 'accrual' ? 'المصروفات التشغيلية + المستحقات' : 'المصروفات التشغيلية النقدية'}
            </div>
            <div className="fluid-kpi font-black font-mono text-rose-700 bidi-ltr">{fmtC(stats.opex + stats.accrued)}</div>
          </div>

          <div className={`bg-white rounded-2xl p-4 sm:p-5 border border-slate-200 shadow-xs border-r-4 min-w-0 ${stats.net >= 0 ? 'border-r-blue-600' : 'border-r-red-600'}`}>
            <div className="text-xs font-bold text-slate-500 mb-1">
              {accountingBasis === 'accrual' ? 'صافي الربح / (الخسارة)' : 'صافي الفائض / (العجز) النقدي'}
            </div>
            <div className={`fluid-kpi font-black font-mono bidi-ltr ${stats.net >= 0 ? 'text-blue-700' : 'text-red-700'}`}>
              {stats.net < 0 ? `(${fmtC(Math.abs(stats.net))})` : fmtC(stats.net)}
            </div>
          </div>
        </div>
      )}

      {/* NAVIGATION TABS */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        <button
          type="button"
          onClick={() => setActiveTab('pnl')}
          className={`px-4 py-2.5 rounded-xl text-xs font-black flex items-center gap-2 transition-all cursor-pointer ${
            activeTab === 'pnl' ? 'bg-slate-900 text-white shadow-sm' : 'bg-white text-slate-700 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          <FileText size={15} />
          <span>قائمة الأرباح والخسائر</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('sales')}
          className={`px-4 py-2.5 rounded-xl text-xs font-black flex items-center gap-2 transition-all cursor-pointer ${
            activeTab === 'sales' ? 'bg-slate-900 text-white shadow-sm' : 'bg-white text-slate-700 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          <Wallet size={15} />
          <span>المبيعات والإيرادات</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('inv')}
          className={`px-4 py-2.5 rounded-xl text-xs font-black flex items-center gap-2 transition-all cursor-pointer ${
            activeTab === 'inv' ? 'bg-slate-900 text-white shadow-sm' : 'bg-white text-slate-700 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          <Boxes size={15} />
          <span>{accountingBasis === 'accrual' ? 'المخزون والاستحقاق' : 'المخزون والمستحقات (إرشادي للأساس النقدي)'}</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('trans')}
          className={`px-4 py-2.5 rounded-xl text-xs font-black flex items-center gap-2 transition-all cursor-pointer ${
            activeTab === 'trans' ? 'bg-slate-900 text-white shadow-sm' : 'bg-white text-slate-700 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          <ArrowRightLeft size={15} />
          <span>
            {isLoadingLive || isUnavailableEmpty
              ? 'التحويلات المستبعدة'
              : `التحويلات المستبعدة (${viewData.filter(r => r.isExcluded === 1).length})`}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('audit')}
          className={`px-4 py-2.5 rounded-xl text-xs font-black flex items-center gap-2 transition-all cursor-pointer ${
            activeTab === 'audit' ? 'bg-slate-900 text-white shadow-sm' : 'bg-white text-slate-700 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          <ListChecks size={15} />
          <span>سجل الحركات والتعديل</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('classify')}
          className={`px-4 py-2.5 rounded-xl text-xs font-black flex items-center gap-2 transition-all cursor-pointer ${
            activeTab === 'classify' ? 'bg-slate-900 text-white shadow-sm' : 'bg-white text-slate-700 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          <Tags size={15} />
          <span>إعادة التصنيف</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('funds')}
          className={`px-4 py-2.5 rounded-xl text-xs font-black flex items-center gap-2 transition-all cursor-pointer ${
            activeTab === 'funds' ? 'bg-slate-900 text-white shadow-sm' : 'bg-white text-slate-700 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          <Wallet size={15} />
          <span>إيضاحات الصناديق</span>
        </button>
      </div>

      {/* ========================================================================= */}
      {/* TAB 1: P&L OFFICIAL STATEMENT                                             */}
      {/* ========================================================================= */}
      {activeTab === 'pnl' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="p-4 bg-gradient-to-l from-slate-900 to-indigo-950 text-white flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Scale size={18} className="text-amber-400" />
              <span className="font-extrabold text-sm sm:text-base">قائمة الأرباح والخسائر الرسمية</span>
              <span className="px-2 py-0.5 bg-white/10 border border-white/20 rounded-md text-[11px] font-black text-amber-300">
                {accountingBasis === 'accrual' ? 'أساس الاستحقاق' : 'الأساس النقدي'}
              </span>
              <span className="text-xs text-slate-400 font-normal">(انقر على أي بند لعرض التفاصيل وتدقيق الحركات)</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handlePrintPnlWithDetails}
                disabled={actionsDisabled}
                className="px-3 py-1.5 bg-white/10 hover:bg-white/20 active:bg-white/30 disabled:opacity-40 disabled:cursor-not-allowed text-white rounded-xl text-xs font-bold transition-all border border-white/20 cursor-pointer"
              >
                <Printer size={13} className="inline ml-1" />
                <span>طباعة القائمة + التفاصيل</span>
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                disabled={actionsDisabled}
                className="px-3 py-1.5 bg-white/10 hover:bg-white/20 active:bg-white/30 disabled:opacity-40 disabled:cursor-not-allowed text-white rounded-xl text-xs font-bold transition-all border border-white/20 cursor-pointer"
              >
                <span>طباعة الشاشة</span>
              </button>
            </div>
          </div>

          {isLoadingLive ? (
            <div className="p-6 space-y-3 animate-pulse">
              {[1, 2, 3, 4, 5, 6].map(rowIdx => (
                <div key={rowIdx} className="h-9 bg-slate-100 rounded-xl w-full" />
              ))}
            </div>
          ) : isUnavailableEmpty ? (
            <div className="p-8 text-center space-y-2">
              <p className="text-sm font-black text-slate-800">تعذر عرض قائمة الأرباح والخسائر لعدم توفر اتصال بالبيانات</p>
              <p className="text-xs font-bold text-slate-500">تجنباً لعرض أصفار مضللة، اضغط "إعادة المحاولة" أو "مزامنة سحابية" لجلب البيانات الحية.</p>
            </div>
          ) : (
          <div className="overflow-x-auto p-2">
            <table className="w-full text-right border-collapse" id="pnl-main-table">
              <thead>
                <tr className="bg-slate-900 text-white text-xs">
                  <th className="py-3 px-4 font-bold border-b border-slate-800 text-right w-1/2">البند المحاسبي</th>
                  <th className="py-3 px-4 font-bold border-b border-slate-800 text-left w-1/4">المبلغ</th>
                  <th className="py-3 px-4 font-bold border-b border-slate-800 text-left w-1/4">% من الإيراد</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs sm:text-sm">
                {/* 1. REVENUE */}
                <tr className="bg-slate-100 font-bold text-slate-900">
                  <td colSpan={3} className="py-2.5 px-4 text-xs font-black text-slate-800">
                    {accountingBasis === 'accrual' ? '1. الإيرادات والمبيعات المحققة' : '1. المقبوضات والإيرادات النقدية'}
                  </td>
                </tr>
                <tr
                  onClick={() => setDetailModal({ isOpen: true, key: 'income', label: accountingBasis === 'accrual' ? 'إجمالي الإيرادات التشغيلية' : 'إجمالي المقبوضات التشغيلية النقدية' })}
                  className="hover:bg-blue-50/70 cursor-pointer transition-colors group"
                >
                  <td className="py-2.5 px-4 font-bold text-slate-900 flex items-center justify-between">
                    <span>{accountingBasis === 'accrual' ? 'إجمالي الإيرادات التشغيلية' : 'إجمالي المقبوضات التشغيلية النقدية'}</span>
                    <span className="text-[11px] text-blue-600 opacity-0 group-hover:opacity-100 font-semibold transition-opacity">◀ تفاصيل الحركات</span>
                  </td>
                  <td className="py-2.5 px-4 text-left font-mono font-bold text-emerald-700"><span className="bidi-ltr">{fmtC(stats.income)}</span></td>
                  <td className="py-2.5 px-4 text-left font-mono text-slate-600"><span className="bidi-ltr">{stats.income > 0 ? '100.0%' : '—'}</span></td>
                </tr>
                <tr className="bg-slate-50 font-bold border-t border-slate-300">
                  <td className="py-2.5 px-4 text-slate-800 font-black">{accountingBasis === 'accrual' ? 'إجمالي الإيرادات' : 'إجمالي المقبوضات التشغيلية'}</td>
                  <td className="py-2.5 px-4 text-left font-mono font-black text-emerald-700"><span className="bidi-ltr">{fmtC(stats.income)}</span></td>
                  <td className="py-2.5 px-4 text-left font-mono font-bold text-slate-700"><span className="bidi-ltr">{stats.income > 0 ? '100.0%' : '—'}</span></td>
                </tr>

                {/* 2. COGS */}
                <tr className="bg-slate-100 font-bold text-slate-900">
                  <td colSpan={3} className="py-2.5 px-4 text-xs font-black text-slate-800">
                    {accountingBasis === 'accrual' ? '2. تكلفة البضاعة المباعة (COGS)' : '2. المشتريات وتكلفة المبيعات النقدية (الأساس النقدي)'}
                  </td>
                </tr>
                {accountingBasis === 'accrual' && (
                  <tr>
                    <td className="py-2.5 px-4 text-slate-700 pr-8">مخزون أول المدة</td>
                    <td className="py-2.5 px-4 text-left font-mono font-bold text-amber-700">{fmtC(stats.op)}</td>
                    <td className="py-2.5 px-4 text-left font-mono text-slate-500">{pct(stats.op, stats.income)}</td>
                  </tr>
                )}
                <tr
                  onClick={() => setDetailModal({ isOpen: true, key: 'purchases', label: accountingBasis === 'accrual' ? 'مشتريات الفترة' : 'المشتريات المسددة نقداً' })}
                  className="hover:bg-blue-50/70 cursor-pointer transition-colors group"
                >
                  <td className="py-2.5 px-4 text-slate-900 font-bold pr-8 flex items-center justify-between">
                    <span>{accountingBasis === 'accrual' ? '(+) مشتريات الفترة' : '(+) المشتريات المسددة نقداً'}</span>
                    <span className="text-[11px] text-blue-600 opacity-0 group-hover:opacity-100 font-semibold transition-opacity">◀ تفاصيل الفواتير</span>
                  </td>
                  <td className="py-2.5 px-4 text-left font-mono font-bold text-amber-700">{fmtC(stats.purchases)}</td>
                  <td className="py-2.5 px-4 text-left font-mono text-slate-500">{pct(stats.purchases, stats.income)}</td>
                </tr>
                {accountingBasis === 'accrual' ? (
                  <tr>
                    <td className="py-2.5 px-4 text-slate-700 pr-8">(−) مخزون آخر المدة (الجرد الفعلي)</td>
                    <td className="py-2.5 px-4 text-left font-mono font-bold text-emerald-700">({fmtC(stats.cl)})</td>
                    <td className="py-2.5 px-4 text-left font-mono text-slate-500">{pct(stats.cl, stats.income)}</td>
                  </tr>
                ) : (
                  <tr className="bg-teal-50/40 text-xs">
                    <td colSpan={3} className="py-2 px-4 pr-8 text-teal-900 font-semibold">
                      ملاحظة الأساس النقدي: يتم استبعاد تقييم مخزون أول وآخر المدة (بنود دفترية غير نقدية)، وتُحتسب المشتريات النقدية الفعلية فقط.
                    </td>
                  </tr>
                )}
                <tr className="bg-slate-50 font-bold border-t border-slate-300">
                  <td className="py-2.5 px-4 text-slate-800 font-black">
                    {accountingBasis === 'accrual' ? 'تكلفة البضاعة المباعة' : 'إجمالي تكلفة المشتريات النقدية'}
                  </td>
                  <td className="py-2.5 px-4 text-left font-mono font-black text-amber-700">{fmtC(stats.cogs)}</td>
                  <td className="py-2.5 px-4 text-left font-mono font-bold text-slate-700">{pct(stats.cogs, stats.income)}</td>
                </tr>

                {/* GROSS PROFIT */}
                <tr className="bg-teal-50/80 font-black border-t-2 border-b-2 border-teal-200">
                  <td className="py-3 px-4 text-teal-950 font-black text-sm">مجمل الربح التجاري</td>
                  <td className={`py-3 px-4 text-left font-mono font-black text-base ${stats.gross >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>
                    {fmtC(stats.gross)}
                  </td>
                  <td className="py-3 px-4 text-left font-mono font-black text-teal-900">{pct(stats.gross, stats.income)}</td>
                </tr>

                {/* 3. OPEX */}
                <tr className="bg-slate-100 font-bold text-slate-900">
                  <td colSpan={3} className="py-2.5 px-4 text-xs font-black text-slate-800">
                    {accountingBasis === 'accrual' ? '3. المصروفات التشغيلية والمستحقة' : '3. المصروفات التشغيلية النقدية'}
                  </td>
                </tr>
                {Object.entries(stats.byCat).sort((a, b) => Number(b[1]) - Number(a[1])).map(([cat, val]) => (
                  <tr
                    key={cat}
                    onClick={() => setDetailModal({ isOpen: true, key: 'cat:' + cat, label: 'مصروف: ' + cat })}
                    className="hover:bg-blue-50/70 cursor-pointer transition-colors group"
                  >
                    <td className="py-2.5 px-4 text-slate-800 font-semibold pr-8 flex items-center justify-between">
                      <span>— {cat}</span>
                      <span className="text-[11px] text-blue-600 opacity-0 group-hover:opacity-100 font-semibold transition-opacity">◀ تفاصيل</span>
                    </td>
                    <td className="py-2.5 px-4 text-left font-mono font-bold text-rose-700">{fmtC(Number(val))}</td>
                    <td className="py-2.5 px-4 text-left font-mono text-slate-500">{pct(Number(val), stats.income)}</td>
                  </tr>
                ))}

                {/* Accruals (Accrual Basis only) */}
                {accountingBasis === 'accrual' && stats.accrued > 0 && (
                  <>
                    <tr
                      onClick={() => setDetailModal({ isOpen: true, key: 'accrued', label: 'المصروفات المستحقة' })}
                      className="hover:bg-amber-50 cursor-pointer transition-colors group bg-amber-50/40"
                    >
                      <td className="py-2.5 px-4 text-amber-950 font-bold pr-8 flex items-center justify-between">
                        <span>المصروفات المستحقة (أساس الاستحقاق)</span>
                        <span className="text-[11px] text-amber-700 opacity-0 group-hover:opacity-100 font-semibold transition-opacity">◀ تفاصيل المستحقات</span>
                      </td>
                      <td className="py-2.5 px-4 text-left font-mono font-bold text-rose-700">{fmtC(stats.accrued)}</td>
                      <td className="py-2.5 px-4 text-left font-mono text-slate-500">{pct(stats.accrued, stats.income)}</td>
                    </tr>
                    {stats.accS > 0 && (
                      <tr
                        onClick={() => setDetailModal({ isOpen: true, key: 'accrued:رواتب', label: 'رواتب مستحقة' })}
                        className="hover:bg-amber-50/60 cursor-pointer text-slate-600"
                      >
                        <td className="py-2 px-4 pr-12 text-xs font-semibold text-slate-700">— رواتب مستحقة غير مدفوعة</td>
                        <td className="py-2 px-4 text-left font-mono text-rose-600">{fmtC(stats.accS)}</td>
                        <td className="py-2 px-4 text-left font-mono text-slate-400">{pct(stats.accS, stats.income)}</td>
                      </tr>
                    )}
                    {stats.accR > 0 && (
                      <tr
                        onClick={() => setDetailModal({ isOpen: true, key: 'accrued:إيجار', label: 'إيجار مستحق' })}
                        className="hover:bg-amber-50/60 cursor-pointer text-slate-600"
                      >
                        <td className="py-2 px-4 pr-12 text-xs font-semibold text-slate-700">— إيجار مستحق</td>
                        <td className="py-2 px-4 text-left font-mono text-rose-600">{fmtC(stats.accR)}</td>
                        <td className="py-2 px-4 text-left font-mono text-slate-400">{pct(stats.accR, stats.income)}</td>
                      </tr>
                    )}
                    {stats.accO > 0 && (
                      <tr
                        onClick={() => setDetailModal({ isOpen: true, key: 'accrued:أخرى', label: 'مصروفات أخرى مستحقة' })}
                        className="hover:bg-amber-50/60 cursor-pointer text-slate-600"
                      >
                        <td className="py-2 px-4 pr-12 text-xs font-semibold text-slate-700">— مصروفات أخرى مستحقة</td>
                        <td className="py-2 px-4 text-left font-mono text-rose-600">{fmtC(stats.accO)}</td>
                        <td className="py-2 px-4 text-left font-mono text-slate-400">{pct(stats.accO, stats.income)}</td>
                      </tr>
                    )}
                  </>
                )}

                <tr
                  onClick={() => setDetailModal({ isOpen: true, key: 'opex', label: accountingBasis === 'accrual' ? 'إجمالي المصروفات التشغيلية' : 'إجمالي المصروفات التشغيلية النقدية' })}
                  className="bg-slate-50 font-bold border-t border-slate-300 hover:bg-slate-100 cursor-pointer"
                >
                  <td className="py-2.5 px-4 text-slate-800 font-black">
                    {accountingBasis === 'accrual' ? 'إجمالي المصروفات التشغيلية والمستحقة' : 'إجمالي المصروفات التشغيلية النقدية'}
                  </td>
                  <td className="py-2.5 px-4 text-left font-mono font-black text-rose-700">{fmtC(stats.opex + stats.accrued)}</td>
                  <td className="py-2.5 px-4 text-left font-mono font-bold text-slate-700">{pct(stats.opex + stats.accrued, stats.income)}</td>
                </tr>

                {/* NET PROFIT / LOSS ROW */}
                <tr className="bg-slate-900 text-white font-black text-sm sm:text-base border-t-4 border-amber-400">
                  <td className="py-4 px-4 font-black">
                    {accountingBasis === 'accrual' ? 'صافي الربح / (الخسارة) النهائي المعتمد' : 'صافي الفائض / (العجز) النقدي للفترة'}
                  </td>
                  <td className={`py-4 px-4 text-left font-mono font-black text-base sm:text-lg ${stats.net >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {stats.net < 0 ? `(${fmtC(Math.abs(stats.net))})` : fmtC(stats.net)}
                  </td>
                  <td className="py-4 px-4 text-left font-mono font-black text-amber-300">{pct(stats.net, stats.income)}</td>
                </tr>

                {accountingBasis === 'cash' && (stats.excludedAccrualsTotal > 0 || stats.cashSettlements > 0) && (
                  <tr className="bg-slate-50 text-xs text-slate-700 border-t border-slate-200">
                    <td colSpan={3} className="py-2.5 px-4 font-bold">
                      <span className="text-teal-800 font-black">إيضاح تسوية الأساس النقدي (خارج صافي النقدي): </span>
                      {stats.excludedAccrualsTotal > 0 && (
                        <span>
                          مستحقات آجلة غير مسددة مستبعدة = <span className="font-mono bidi-ltr">{fmtC(stats.excludedAccrualsTotal)}</span>
                        </span>
                      )}
                      {stats.excludedAccrualsTotal > 0 && stats.cashSettlements > 0 && ' · '}
                      {stats.cashSettlements > 0 && (
                        <span>
                          مدفوعات سداد مستحقات سابقة (تخفيض التزامات وليست مصروفاً تشغيلياً) = <span className="font-mono bidi-ltr">{fmtC(stats.cashSettlements)}</span>
                        </span>
                      )}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 2: SALES & REVENUES (تفاصيل المبيعات والإيرادات المحققة)               */}
      {/* ========================================================================= */}
      {activeTab === 'sales' && (
        <div className="space-y-4">
          {/* Executive KPIs Banner */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
              <div className="flex items-center justify-between text-slate-500 text-xs font-bold mb-1">
                <span>إجمالي المبيعات المحققة</span>
                <Wallet size={16} className="text-emerald-500" />
              </div>
              <div className="text-lg md:text-xl font-black font-mono text-emerald-600">
                {isLoadingLive ? 'جاري التحميل...' : isUnavailableEmpty ? 'غير متاح' : fmtC(stats.income)}
              </div>
              <div className="text-[10px] text-slate-400 mt-0.5">
                الفترة: {MONTH_AR[selMonth]} {selYear}
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
              <div className="flex items-center justify-between text-slate-500 text-xs font-bold mb-1">
                <span>عدد حركات المبيعات</span>
                <CheckCircle2 size={16} className="text-blue-500" />
              </div>
              <div className="text-lg md:text-xl font-black font-mono text-slate-800">
                {isLoadingLive ? 'جاري التحميل...' : isUnavailableEmpty ? 'غير متاح' : `${viewData.filter(r => r.Type === 'Income' && r.isExcluded === 0).length} حركة`}
              </div>
              <div className="text-[10px] text-slate-400 mt-0.5">
                معتمدة في قائمة الأرباح والخسائر
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
              <div className="flex items-center justify-between text-slate-500 text-xs font-bold mb-1">
                <span>متوسط الحركة الواحدة</span>
                <TrendingUp size={16} className="text-indigo-500" />
              </div>
              <div className="text-lg md:text-xl font-black font-mono text-indigo-600">
                {isLoadingLive ? 'جاري التحميل...' : isUnavailableEmpty ? 'غير متاح' : (() => {
                  const incRows = viewData.filter(r => r.Type === 'Income' && r.isExcluded === 0);
                  const count = incRows.length;
                  return count > 0 ? fmtC(stats.income / count) : '—';
                })()}
              </div>
              <div className="text-[10px] text-slate-400 mt-0.5">
                معدل الإيراد لكل عملية
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
              <div className="flex items-center justify-between text-slate-500 text-xs font-bold mb-1">
                <span>الفرع النشط</span>
                <Building size={16} className="text-amber-500" />
              </div>
              <div className="text-sm md:text-base font-black text-slate-800 truncate">
                {selBranch === 'ALL' ? 'كافة الفروع (مجمّع)' : selBranch}
              </div>
              <div className="text-[10px] text-emerald-600 font-bold mt-0.5">
                حفظ فوري وسحابي دائم
              </div>
            </div>
          </div>

          {/* Quick Direct Sales Entry Card */}
          <div className="bg-gradient-to-l from-emerald-950 via-slate-900 to-indigo-950 rounded-2xl p-4 sm:p-5 text-white shadow-md border border-emerald-500/20">
            <div className="flex items-center justify-between pb-3 mb-3 border-b border-white/10">
              <div className="flex items-center gap-2">
                <div className="p-2 bg-emerald-500/20 rounded-xl text-emerald-400">
                  <Sparkles size={18} />
                </div>
                <div>
                  <h3 className="font-black text-sm sm:text-base text-white">تسجيل وتثبيت إيراد / مبيعات جديدة مباشرة</h3>
                  <p className="text-[11px] text-emerald-300">يتم حفظ وتثبيت الحركة فوراً في السيرفر وشيت جوجل وقاعدة البيانات دون فقدان</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleOpenEditModal(-1, 'Income')}
                className="px-3 py-1.5 bg-white/10 hover:bg-white/20 text-white rounded-xl text-xs font-bold transition-all cursor-pointer border border-white/20 flex items-center gap-1"
              >
                <Plus size={13} />
                <span>إضافة عبر نافذة مفصلة</span>
              </button>
            </div>

            <form onSubmit={handleQuickAddSale} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 text-xs text-slate-900">
                <div>
                  <label className="block text-[11px] font-bold text-slate-300 mb-1">التاريخ</label>
                  <input
                    type="date"
                    dir="ltr"
                    value={quickSaleDate}
                    onChange={e => setQuickSaleDate(e.target.value)}
                    required
                    className="w-full min-h-[40px] px-3 py-2 bg-white rounded-xl font-bold border border-slate-300 text-slate-900 focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-300 mb-1">الفرع</label>
                  <select
                    value={quickSaleBranch}
                    onChange={e => setQuickSaleBranch(e.target.value)}
                    required
                    className="w-full min-h-[40px] px-3 py-2 bg-white rounded-xl font-bold border border-slate-300 text-slate-900 focus:ring-2 focus:ring-emerald-500"
                  >
                    <option value="">-- اختر الفرع --</option>
                    {availableBranches.map(b => (
                      <option key={b} value={b}>{b}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-300 mb-1">الموظف / المحصل</label>
                  <select
                    value={quickSaleEmployee}
                    onChange={e => setQuickSaleEmployee(e.target.value)}
                    required
                    className="w-full min-h-[40px] px-3 py-2 bg-white rounded-xl font-bold border border-slate-300 text-slate-900 focus:ring-2 focus:ring-emerald-500"
                  >
                    <option value="">-- اختر الموظف / المحصل --</option>
                    {availableEmployees.map(e => (
                      <option key={e} value={e}>{e}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-300 mb-1">نوع الإيراد / التصنيف</label>
                  <select
                    value={quickSaleCategory}
                    onChange={e => setQuickSaleCategory(e.target.value)}
                    className="w-full min-h-[40px] px-3 py-2 bg-white rounded-xl font-bold border border-slate-300 text-slate-900 focus:ring-2 focus:ring-emerald-500"
                  >
                    <option value="مبيعات">مبيعات نقدية</option>
                    <option value="مبيعات فرع">مبيعات فرع</option>
                    <option value="مبيعات نقاط بيع (POS)">مبيعات نقاط بيع (POS)</option>
                    <option value="إيراد خدمات">إيراد خدمات</option>
                    <option value="إيرادات تشغيلية">إيرادات تشغيلية</option>
                    <option value="إيرادات أخرى">إيرادات أخرى</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-300 mb-1">المبلغ (د.ك)</label>
                  <input
                    type="number"
                    dir="ltr"
                    step="0.001"
                    min="0.001"
                    placeholder="0.000"
                    value={quickSaleAmount}
                    onChange={e => setQuickSaleAmount(e.target.value)}
                    required
                    className="w-full min-h-[40px] px-3 py-2 bg-white rounded-xl font-mono font-black text-slate-900 border border-slate-300 focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-300 mb-1">البيان / ملاحظات</label>
                  <input
                    type="text"
                    placeholder="مثال: مبيعات كاش فرع..."
                    value={quickSaleDesc}
                    onChange={e => setQuickSaleDesc(e.target.value)}
                    className="w-full px-3 py-2 bg-white rounded-xl font-bold text-slate-900 border border-slate-300 focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="submit"
                  disabled={quickSaleSubmitting}
                  className="px-5 py-2.5 bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 text-slate-950 font-black rounded-xl text-xs flex items-center gap-2 shadow-lg transition-all cursor-pointer"
                >
                  {quickSaleSubmitting ? (
                    <>
                      <Loader2 size={15} className="animate-spin" />
                      <span>جاري الحفظ والتثبيت...</span>
                    </>
                  ) : (
                    <>
                      <Save size={15} />
                      <span>حفظ وتثبيت الإيراد في النظام وشيت جوجل</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>

          {/* Sales Table Card */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-4 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Wallet size={18} className="text-emerald-400" />
                <span className="font-extrabold text-sm sm:text-base">سجل تفاصيل المبيعات والإيرادات المحققة</span>
                <span className="text-xs bg-emerald-500/20 text-emerald-400 px-2 py-0.5 rounded-full font-mono font-bold">
                  {viewData.filter(r => r.Type === 'Income' && r.isExcluded === 0).length} حركة
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleOpenEditModal(-1, 'Income')}
                  className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1"
                >
                  <Plus size={13} />
                  <span>إضافة حركة إيراد</span>
                </button>
              </div>
            </div>

            <div className="overflow-x-auto max-h-[550px]">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-100 sticky top-0 border-b border-slate-200 text-slate-700 font-bold z-10">
                  <tr>
                    <th className="py-3 px-4 text-center w-12">#</th>
                    <th className="py-3 px-4">التاريخ</th>
                    <th className="py-3 px-4">البيان / العميل والتفاصيل</th>
                    <th className="py-3 px-4">الموظف / المحصل</th>
                    <th className="py-3 px-4">الفرع</th>
                    <th className="py-3 px-4">التصنيف</th>
                    <th className="py-3 px-4 text-left">المبلغ</th>
                    <th className="py-3 px-4 text-center w-24">إجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(() => {
                    const incomeRows = viewData.filter(r => r.Type === 'Income' && r.isExcluded === 0);
                    if (incomeRows.length === 0) {
                      return (
                        <tr>
                          <td colSpan={8} className="py-12 text-center text-slate-400">
                            <div className="flex flex-col items-center justify-center gap-2">
                              <Wallet size={36} className="text-slate-300" />
                              <p className="font-bold text-sm text-slate-600">لا توجد حركات مبيعات أو إيرادات مسجلة لهذا الشهر حتى الآن</p>
                              <p className="text-xs text-slate-400">يمكنك تسجيل أول حركة مبيعات باستخدام نموذج الإدخال السريع أعلاه</p>
                            </div>
                          </td>
                        </tr>
                      );
                    }
                    return incomeRows.map((r, i) => {
                      const idx = monthData.indexOf(r);
                      return (
                        <tr key={r._uid || i} className="hover:bg-slate-50 transition-colors">
                          <td className="py-2.5 px-4 text-center font-mono text-slate-400 font-bold">{i + 1}</td>
                          <td className="py-2.5 px-4 font-mono font-bold text-slate-700 whitespace-nowrap">{r.DateStr || '—'}</td>
                          <td className="py-2.5 px-4 font-bold text-slate-900">
                            <div>{r.Description || r.Category}</div>
                          </td>
                          <td className="py-2.5 px-4 font-semibold text-slate-700">
                            <span className="inline-block px-2 py-0.5 bg-slate-100 text-slate-700 rounded-md text-[11px]">
                              {r.Employee || '—'}
                            </span>
                          </td>
                          <td className="py-2.5 px-4 font-semibold text-slate-700">
                            <span className="inline-block px-2 py-0.5 bg-blue-50 text-blue-700 rounded-md text-[11px] font-bold">
                              {r.Branch || '—'}
                            </span>
                          </td>
                          <td className="py-2.5 px-4 font-semibold text-slate-700">
                            <span className="inline-block px-2 py-0.5 bg-emerald-50 text-emerald-800 rounded-md text-[11px] font-bold">
                              {r.Category || 'مبيعات'}
                            </span>
                          </td>
                          <td className="py-2.5 px-4 text-left font-mono font-black text-emerald-600 text-sm whitespace-nowrap">
                            {fmtC(r.Amount)}
                          </td>
                          <td className="py-2.5 px-4 text-center">
                            <div className="flex items-center justify-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleOpenEditModal(idx, 'Income')}
                                className="p-1.5 text-blue-600 hover:bg-blue-50 rounded-lg cursor-pointer transition-colors"
                                title="تعديل الإيراد"
                              >
                                <PenSquare size={14} />
                              </button>
                              <button
                                type="button"
                                onClick={() => requestDeleteTransaction(r._uid)}
                                className="min-h-[40px] min-w-[40px] p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer transition-colors flex items-center justify-center"
                                title="حذف الإيراد"
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    });
                  })()}
                </tbody>
                {viewData.filter(r => r.Type === 'Income' && r.isExcluded === 0).length > 0 && (
                  <tfoot className="bg-slate-100 border-t-2 border-slate-300 font-bold">
                    <tr>
                      <td colSpan={6} className="py-3 px-4 font-black text-slate-900 text-right">
                        إجمالي المبيعات والإيرادات المحققة في الفترة:
                      </td>
                      <td className="py-3 px-4 text-left font-mono font-black text-emerald-700 text-base">
                        {fmtC(stats.income)}
                      </td>
                      <td></td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 3: INVENTORY VALUATION & ACCRUALS (COGS + ACCRUED)                    */}
      {/* ========================================================================= */}
      {activeTab === 'inv' && (
        <div className="space-y-4">
          {accountingBasis === 'cash' && (
            <div className="p-4 bg-teal-50 border border-teal-300 rounded-2xl text-xs text-teal-950 font-bold flex flex-wrap items-center justify-between gap-2">
              <span>
                تنبيه الأساس النقدي (Cash Basis): تقييم مخزون أول وآخر المدة والمستحقات غير المدفوعة تُحفظ هنا للرجوع إليها عند التحويل إلى نظام الاستحقاق فقط، ولا تدخل ضمن حساب صافي الفائض النقدي الحالي.
              </span>
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Inventory Card */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
              <div className="flex items-center gap-2 border-b border-slate-100 pb-3 font-black text-slate-900">
                <Boxes size={18} className="text-amber-500" />
                <span>
                  {accountingBasis === 'accrual'
                    ? 'تقييم المخزون وحساب تكلفة المبيعات (COGS)'
                    : 'بيانات المخزون (مستبعدة في الأساس النقدي)'}
                </span>
              </div>
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">مخزون أول المدة (بداية الشهر)</label>
                  <input
                    type="number"
                    step="0.001"
                    value={invOpening || ''}
                    onChange={e => setInvOpening(parseFloat(e.target.value) || 0)}
                    className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-sm font-black font-mono text-slate-900 focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">مشتريات الفترة (محسوبة دفترياً تلقائياً)</label>
                  <input
                    type="text"
                    readOnly
                    value={fmtC(stats.purchases)}
                    className="w-full px-3 py-2.5 bg-slate-100 border border-slate-200 rounded-xl text-sm font-black font-mono text-slate-700"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">مخزون آخر المدة (الجرد الفعلي)</label>
                  <input
                    type="number"
                    step="0.001"
                    value={invClosing || ''}
                    onChange={e => setInvClosing(parseFloat(e.target.value) || 0)}
                    className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-sm font-black font-mono text-slate-900 focus:bg-white"
                  />
                </div>
                <div className="p-3 bg-amber-50 rounded-xl text-xs text-amber-950 font-bold border border-amber-200">
                  {accountingBasis === 'accrual' ? (
                    <>
                      معادلة المخزون: تكلفة البضاعة المباعة = مخزون أول ({fmt(stats.op)}) + المشتريات ({fmt(stats.purchases)}) − مخزون آخر ({fmt(stats.cl)}) = <strong>{fmtC(stats.cogs)}</strong>
                    </>
                  ) : (
                    <>
                      وفق الأساس النقدي: يتم استبعاد فروق تقييم مخزون أول وآخر المدة (غير نقدية)، وتُحتسب المشتريات النقدية الفعلية فقط = <strong>{fmtC(stats.cogs)}</strong>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Accruals Card */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
              <div className="flex items-center gap-2 border-b border-slate-100 pb-3 font-black text-slate-900">
                <Calculator size={18} className="text-rose-500" />
                <span>
                  {accountingBasis === 'accrual'
                    ? 'ملخص المصروفات المستحقة (أساس الاستحقاق)'
                    : 'سجل الالتزامات والمستحقات (مستبعد في الأساس النقدي)'}
                </span>
              </div>
              <div className="space-y-3">
                <div className="flex justify-between items-center py-1.5 border-b border-slate-100 text-xs">
                  <span className="font-bold text-slate-700">رواتب مستحقة</span>
                  <strong className="font-mono text-rose-600 font-black">{fmtC(stats.accS)}</strong>
                </div>
                <div className="flex justify-between items-center py-1.5 border-b border-slate-100 text-xs">
                  <span className="font-bold text-slate-700">إيجار مستحق</span>
                  <strong className="font-mono text-rose-600 font-black">{fmtC(stats.accR)}</strong>
                </div>
                <div className="flex justify-between items-center py-1.5 border-b border-slate-100 text-xs">
                  <span className="font-bold text-slate-700">مصروفات أخرى مستحقة</span>
                  <strong className="font-mono text-rose-600 font-black">{fmtC(stats.accO)}</strong>
                </div>
                <div className="flex justify-between items-center pt-2 text-sm">
                  <span className="font-black text-slate-900">
                    {accountingBasis === 'accrual' ? 'إجمالي الالتزامات المستحقة المحتسبة' : 'إجمالي المستحقات المحتسبة بالأساس النقدي (صفر)'}
                  </span>
                  <strong className="font-mono text-rose-700 font-black text-base">{fmtC(stats.accrued)}</strong>
                </div>
                <div className={`p-3 rounded-xl text-xs font-medium border ${
                  accountingBasis === 'accrual'
                    ? 'bg-rose-50 text-rose-950 border-rose-200'
                    : 'bg-teal-50 text-teal-950 border-teal-200'
                }`}>
                  {accountingBasis === 'accrual'
                    ? 'تُحمل على أرباح وخسائر الشهر فوراً لتحديد النتيجة الحقيقية للنشاط دون اشتراط السداد النقدي، وتوثق كالتزامات دائنة.'
                    : 'وفق الأساس النقدي المعتمد حالياً: لا تُحمّل هذه المستحقات غير المدفوعة على القائمة (تُسجّل فقط عند السداد الفعلي أو عند التبديل إلى طريقة الاستحقاق).'}
                </div>
              </div>
            </div>
          </div>

          {/* Add Accrual row form & table */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-4 bg-slate-900 text-white font-bold text-sm flex items-center justify-between">
              <span>تفاصيل الرواتب والمصروفات المستحقة المضافة</span>
              <span className="text-xs text-slate-400">إجمالي: {accrualLines.length} بند</span>
            </div>
            <div className="p-4 bg-slate-50 border-b border-slate-200">
              <div className="grid grid-cols-1 sm:grid-cols-6 gap-2 items-end">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">النوع</label>
                  <select
                    value={newAccType}
                    onChange={e => setNewAccType(e.target.value as any)}
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-xl text-xs font-bold"
                  >
                    <option value="رواتب">رواتب مستحقة</option>
                    <option value="إيجار">إيجار مستحق</option>
                    <option value="أخرى">مصروف مستحق آخر</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">الموظف / الجهة</label>
                  <input
                    type="text"
                    value={newAccEmp}
                    onChange={e => setNewAccEmp(e.target.value)}
                    placeholder="الاسم"
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-xl text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">الفرع</label>
                  <input
                    type="text"
                    value={newAccBranch}
                    onChange={e => setNewAccBranch(e.target.value)}
                    placeholder="الفرع"
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-xl text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">المبلغ</label>
                  <input
                    type="number"
                    step="0.001"
                    value={newAccAmt}
                    onChange={e => setNewAccAmt(e.target.value)}
                    placeholder="0.000"
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-xl text-xs font-bold font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">البيان / الملاحظات</label>
                  <input
                    type="text"
                    value={newAccDesc}
                    onChange={e => setNewAccDesc(e.target.value)}
                    placeholder="مثال: راتب غير مدفوع"
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-xl text-xs font-bold"
                  />
                </div>
                <div>
                  <button
                    type="button"
                    onClick={handleAddAccrual}
                    className="w-full py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold cursor-pointer"
                  >
                    إضافة بند
                  </button>
                </div>
              </div>
            </div>
            <div className="overflow-x-auto max-h-[400px]">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-100 sticky top-0 border-b border-slate-200 text-slate-700 font-bold">
                  <tr>
                    <th className="py-2.5 px-4">#</th>
                    <th className="py-2.5 px-4">النوع</th>
                    <th className="py-2.5 px-4">الموظف / الجهة</th>
                    <th className="py-2.5 px-4">الفرع</th>
                    <th className="py-2.5 px-4">البيان والتفاصيل</th>
                    <th className="py-2.5 px-4 text-left">المبلغ</th>
                    <th className="py-2.5 px-4 text-center">إجراء</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {accrualLines.map((a, i) => (
                    <tr key={a.id} className="hover:bg-slate-50 transition-colors">
                      <td className="py-2.5 px-4 font-mono">{i + 1}</td>
                      <td className="py-2.5 px-4">
                        <span className="px-2 py-0.5 rounded text-[10px] font-black bg-rose-100 text-rose-900 border border-rose-200">
                          {a.type}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 font-bold text-slate-900">{a.employee || '—'}</td>
                      <td className="py-2.5 px-4 text-slate-700">{a.branch || '—'}</td>
                      <td className="py-2.5 px-4 text-slate-800">{a.description}</td>
                      <td className="py-2.5 px-4 text-left font-mono font-black text-rose-700">{fmtC(a.amount)}</td>
                      <td className="py-2.5 px-4 text-center">
                        <button
                          type="button"
                          onClick={() => handleDeleteAccrual(a.id)}
                          className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
                          title="حذف"
                        >
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 4: TRANSFERS EXCLUDED FROM P&L                                        */}
      {/* ========================================================================= */}
      {activeTab === 'trans' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="p-4 bg-slate-900 text-white flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ArrowRightLeft size={18} className="text-amber-400" />
              <span className="font-extrabold text-sm sm:text-base">تحويلات العُهد والنقدية (مستبعدة نهائياً من P&L)</span>
            </div>
            <span className="text-xs bg-amber-400/20 text-amber-300 border border-amber-400/30 px-3 py-1 rounded-lg font-bold">
              عزل لمنع الازدواج المالي
            </span>
          </div>
          <div className="p-3 bg-amber-50/50 text-xs text-amber-950 font-bold border-b border-amber-100">
            جميع التحويلات بين الموظفين والفروع تُستبعد تلقائياً من قائمة الأرباح والخسائر، حتى لا تُحسب كإيراد أو مصروف مزدوج. وتظهر فقط في إيضاحات الصناديق.
          </div>
          <div className="overflow-x-auto max-h-[550px]">
            <table className="w-full text-right text-xs">
              <thead className="bg-slate-100 sticky top-0 border-b border-slate-200 text-slate-700 font-bold">
                <tr>
                  <th className="py-3 px-4">ID</th>
                  <th className="py-3 px-4">التاريخ</th>
                  <th className="py-3 px-4">الموظف</th>
                  <th className="py-3 px-4">الفرع</th>
                  <th className="py-3 px-4">نوع التحويل</th>
                  <th className="py-3 px-4 text-left">المبلغ</th>
                  <th className="py-3 px-4">البيان</th>
                  <th className="py-3 px-4">سبب الاستبعاد المحاسبي</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {viewData.filter(r => r.isExcluded === 1).map(r => (
                  <tr key={r._uid} className="hover:bg-slate-50 transition-colors">
                    <td className="py-2.5 px-4 font-mono font-bold text-slate-500">{r.ID}</td>
                    <td className="py-2.5 px-4 font-mono">{r.DateStr || '—'}</td>
                    <td className="py-2.5 px-4 font-bold text-slate-800">{r.Employee || '—'}</td>
                    <td className="py-2.5 px-4 text-slate-700">{r.Branch || '—'}</td>
                    <td className="py-2.5 px-4">
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-blue-100 text-blue-900 border border-blue-200">
                        {r.Type}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-left font-mono font-bold text-slate-900">{fmtC(r.Amount)}</td>
                    <td className="py-2.5 px-4 text-slate-600">{r.Description}</td>
                    <td className="py-2.5 px-4 text-rose-600 font-bold flex items-center gap-1">
                      <Ban size={12} />
                      <span>تحويل عُهدة / تسوية نقدية</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 5: AUDIT LOG (ALL MOVEMENTS)                                          */}
      {/* ========================================================================= */}
      {activeTab === 'audit' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="p-4 bg-slate-900 text-white flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <ListChecks size={18} className="text-blue-400" />
              <span className="font-extrabold text-sm sm:text-base">سجل الحركات — تعديل وتصنيف كامل</span>
              <span className="text-xs text-slate-300 font-mono">
                (<span className="bidi-ltr">{auditFilteredRows.length.toLocaleString('en-US')}</span>)
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={auditSearch}
                  onChange={e => setAuditSearch(e.target.value)}
                  placeholder="بحث في الحركات..."
                  className="min-h-[40px] pr-8 pl-3 py-1.5 bg-slate-800 text-white rounded-xl text-xs border border-slate-700 focus:outline-hidden w-48 sm:w-64"
                />
              </div>
              {auditSearch.trim() && (
                <button
                  type="button"
                  onClick={() => setAuditSearch('')}
                  className="min-h-[40px] px-3 py-1.5 bg-slate-700 hover:bg-slate-600 text-white rounded-xl text-xs font-bold cursor-pointer"
                >
                  إعادة ضبط البحث
                </button>
              )}
              <button
                type="button"
                onClick={() => handleOpenEditModal(-1)}
                className="min-h-[40px] px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold cursor-pointer flex items-center gap-1"
              >
                <Plus size={13} />
                <span>إضافة حركة</span>
              </button>
            </div>
          </div>
          <div className="overflow-x-auto max-h-[580px]">
            <table className="w-full text-right text-xs">
              <thead className="bg-slate-100 sticky top-0 border-b border-slate-200 text-slate-700 font-bold z-10">
                <tr>
                  <th className="py-3 px-4">ID</th>
                  <th className="py-3 px-4">التاريخ</th>
                  <th className="py-3 px-4">الفرع</th>
                  <th className="py-3 px-4">الموظف</th>
                  <th className="py-3 px-4">النوع</th>
                  <th className="py-3 px-4">التصنيف</th>
                  <th className="py-3 px-4 text-left">المبلغ</th>
                  <th className="py-3 px-4">البيان</th>
                  <th className="py-3 px-4 text-center">الحالة</th>
                  <th className="py-3 px-4 text-center">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pagedAuditRows.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="py-12 text-center text-slate-500 font-bold">
                      {viewData.length === 0
                        ? 'لا توجد حركات مسجلة في هذه الفترة أو الفرع المحدد'
                        : 'لا توجد نتائج مطابقة لعبارة البحث الحالية'}
                    </td>
                  </tr>
                ) : (
                  pagedAuditRows.map(r => {
                    const idx = monthData.indexOf(r);
                    const isEx = r.isExcluded === 1;
                    return (
                      <tr key={r._uid} className={`hover:bg-slate-50 transition-colors ${isEx ? 'bg-amber-50/30' : ''}`}>
                        <td className="py-2.5 px-4 font-mono font-bold text-slate-500"><span className="bidi-ltr">{r.ID}</span></td>
                        <td className="py-2.5 px-4 font-mono whitespace-nowrap"><span className="bidi-ltr">{r.DateStr || '—'}</span></td>
                        <td className="py-2.5 px-4 text-slate-700">{r.Branch || '—'}</td>
                        <td className="py-2.5 px-4 font-bold text-slate-800">{r.Employee || '—'}</td>
                        <td className="py-2.5 px-4 font-semibold text-slate-700">{r.Type}</td>
                        <td className="py-2.5 px-4 font-bold text-slate-900">{r.Category || '—'}</td>
                        <td className="py-2.5 px-4 text-left font-mono font-black text-slate-900"><span className="bidi-ltr">{fmtC(r.Amount)}</span></td>
                        <td className="py-2.5 px-4 text-slate-700 max-w-[280px] break-words">{r.Description || '—'}</td>
                        <td className="py-2.5 px-4 text-center">
                          {isEx ? (
                            <span className="px-2 py-0.5 bg-rose-50 text-rose-700 border border-rose-200 rounded text-[10px] font-bold">
                              مستبعد
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded text-[10px] font-bold">
                              مُحتسب
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-center whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => handleOpenEditModal(idx)}
                            className="p-2 text-blue-600 hover:bg-blue-50 rounded-lg cursor-pointer"
                            title="تعديل"
                          >
                            <PenSquare size={14} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleExclusion(r._uid)}
                            className="px-2.5 py-1.5 mx-1 text-[11px] font-bold border rounded-lg cursor-pointer hover:bg-slate-100"
                            title="تبديل الاحتساب"
                          >
                            {isEx ? 'تفعيل' : 'استبعاد'}
                          </button>
                          <button
                            type="button"
                            onClick={() => requestDeleteTransaction(r._uid)}
                            className="p-2 text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
                            title="حذف"
                          >
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          {auditTotalPages > 1 && (
            <div className="p-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
              <span className="text-slate-600">
                صفحة <span className="bidi-ltr">{auditPage}</span> من <span className="bidi-ltr">{auditTotalPages}</span> ({auditFilteredRows.length.toLocaleString('en-US')} حركة)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={auditPage <= 1}
                  onClick={() => setAuditPage(p => Math.max(1, p - 1))}
                  className="min-h-[40px] px-3 py-1.5 bg-white border border-slate-300 rounded-xl disabled:opacity-40 cursor-pointer"
                >
                  السابق
                </button>
                <button
                  type="button"
                  disabled={auditPage >= auditTotalPages}
                  onClick={() => setAuditPage(p => Math.min(auditTotalPages, p + 1))}
                  className="min-h-[40px] px-3 py-1.5 bg-white border border-slate-300 rounded-xl disabled:opacity-40 cursor-pointer"
                >
                  التالي
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 6: BULK RECLASSIFICATION                                              */}
      {/* ========================================================================= */}
      {activeTab === 'classify' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 space-y-6">
          <div className="flex items-center gap-2 border-b border-slate-100 pb-3 font-black text-slate-900 text-base">
            <Tags size={18} className="text-blue-600" />
            <span>إعادة التصنيف المحاسبي الجماعي</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">التصنيف الحالي</label>
              <select
                value={clsFrom}
                onChange={e => setClsFrom(e.target.value)}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold"
              >
                <option value="">— اختر التصنيف المراد تغييره —</option>
                {availableCategories.map(c => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">التصنيف الجديد المقترح</label>
              <select
                value={clsTo}
                onChange={e => setClsTo(e.target.value)}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold"
              >
                <option value="">— اختر تصنيف قائم —</option>
                {availableCategories.map(c => (
                  <option key={c} value={c}>{c}</option>
                ))}
                <option value="__new__">— كتابة تصنيف جديد —</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">أو اكتب اسماً لتصنيف جديد</label>
              <input
                type="text"
                value={clsNew}
                onChange={e => setClsNew(e.target.value)}
                placeholder="اسم التصنيف الجديد"
                className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold"
              />
            </div>

            <div className="md:col-span-3 flex items-center gap-3">
              <button
                type="button"
                onClick={handleApplyClassify}
                className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white rounded-xl text-xs font-black shadow-xs transition-all cursor-pointer"
              >
                <Check size={14} className="inline ml-1" />
                <span>تطبيق على كافة الحركات المعروضة بالفترة</span>
              </button>
              <span className="text-xs text-slate-500">يُطبق على الفترة والفرع المحددين فقط دون المساس ببيانات الفترات الأخرى.</span>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-100">
            <h4 className="text-xs font-black text-slate-700 uppercase tracking-wider mb-2">خريطة التصنيفات المحاسبية المعتمدة</h4>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="p-3 bg-emerald-50 rounded-xl border border-emerald-200 text-emerald-950 font-bold">
                <span className="block font-black text-emerald-800 mb-1">إيرادات ومبيعات:</span>
                مبيعات، مقبوضات عامة، إيرادات تشغيلية، مرتجعات مشتريات
              </div>
              <div className="p-3 bg-amber-50 rounded-xl border border-amber-200 text-amber-950 font-bold">
                <span className="block font-black text-amber-800 mb-1">تكلفة البضاعة المباعة (COGS):</span>
                مشتريات بضاعة، مشتريات آجلة، مواد خام وتغليف
              </div>
              <div className="p-3 bg-rose-50 rounded-xl border border-rose-200 text-rose-950 font-bold">
                <span className="block font-black text-rose-800 mb-1">مصروفات تشغيلية (OPEX):</span>
                رواتب، إيجار، نثريات، كهرباء، صيانة، تسويق، رسوم
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 7: CASH & FUND LEDGERS (إيضاحات الصناديق)                             */}
      {/* ========================================================================= */}
      {activeTab === 'funds' && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 space-y-4">
            <div className="flex items-center gap-2 border-b border-slate-100 pb-3 font-black text-slate-900 text-base">
              <Wallet size={18} className="text-blue-600" />
              <span>إيضاحات الصناديق — مقبوضات · مدفوعات · تحويلات</span>
            </div>

            <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 leading-relaxed font-bold">
              <strong>القاعدة المحاسبية الحاكمة:</strong> التحويلات بين الموظفين والفروع تظهر هنا في كشوف الصناديق لتتبع العهد وحركتها، لكنها لا تدخل إطلاقاً في قائمة الأرباح والخسائر لأنها مقابل تغذية عهدة أو نقل سيولة. ما يدخل قائمة P&L فقط: المقبوضات والإيرادات والمصروفات الحقيقية.
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">عرض كشف حساب الصندوق</label>
                <select
                  value={fundSelect}
                  onChange={e => setFundSelect(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold"
                >
                  <option value="ALL">جميع الصناديق (مجمّع)</option>
                  {fundsList.map(f => (
                    <option key={f.name} value={f.name}>{f.name} ({f.count} حركة)</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">تجميع حسب</label>
                <select
                  value={fundGroupBy}
                  onChange={e => setFundGroupBy(e.target.value as any)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold"
                >
                  <option value="employee">الموظف / الصندوق</option>
                  <option value="branch">الفرع</option>
                  <option value="emp_branch">الموظف + الفرع</option>
                </select>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePrintFundLedger}
                  className="w-full py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                >
                  <Printer size={14} />
                  <span>طباعة الكشف المعتمد (كامل)</span>
                </button>
              </div>
            </div>
          </div>

          {/* Summary table of all funds */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-4 bg-slate-900 text-white font-bold text-sm flex items-center justify-between">
              <span>ملخص الصناديق (يشمل التحويلات للتدقيق والمطابقة)</span>
              <span className="text-xs text-slate-400">إجمالي {fundsList.length} صندوق</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-100 border-b border-slate-200 text-slate-700 font-bold">
                  <tr>
                    <th className="py-3 px-4">الصندوق</th>
                    <th className="py-3 px-4 text-left">رصيد أول</th>
                    <th className="py-3 px-4 text-left text-emerald-700">مقبوضات</th>
                    <th className="py-3 px-4 text-left text-rose-700">مدفوعات</th>
                    <th className="py-3 px-4 text-left text-blue-700">تحويل وارد</th>
                    <th className="py-3 px-4 text-left text-amber-700">تحويل صادر</th>
                    <th className="py-3 px-4 text-left">صافي يخص P&L</th>
                    <th className="py-3 px-4 text-left">رصيد آخر</th>
                    <th className="py-3 px-4 text-center">الحركات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {fundsList.map(f => {
                    const netPL = f.receipts - f.payments;
                    return (
                      <tr
                        key={f.name}
                        onClick={() => setFundSelect(f.name)}
                        className={`hover:bg-blue-50/60 cursor-pointer transition-colors ${fundSelect === f.name ? 'bg-blue-50/80 font-bold' : ''}`}
                      >
                        <td className="py-2.5 px-4 font-bold text-slate-900">{f.name}</td>
                        <td className="py-2.5 px-4 text-left font-mono font-bold text-slate-800">{fmtC(f.opening)}</td>
                        <td className="py-2.5 px-4 text-left font-mono font-bold text-emerald-700">{fmtC(f.receipts)}</td>
                        <td className="py-2.5 px-4 text-left font-mono font-bold text-rose-700">{fmtC(f.payments)}</td>
                        <td className="py-2.5 px-4 text-left font-mono font-bold text-blue-700">{fmtC(f.tin)}</td>
                        <td className="py-2.5 px-4 text-left font-mono font-bold text-amber-700">{fmtC(f.tout)}</td>
                        <td className={`py-2.5 px-4 text-left font-mono font-black ${netPL >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>{fmtC(netPL)}</td>
                        <td className="py-2.5 px-4 text-left font-mono font-black text-slate-900">{fmtC(f.closing)}</td>
                        <td className="py-2.5 px-4 text-center font-mono">{f.count}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Full ledger of current fund */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-4 bg-slate-900 text-white font-bold text-sm flex items-center justify-between">
              <span>كشف حساب: {fundSelect === 'ALL' ? 'جميع الصناديق' : fundSelect} — كامل دون اختصار</span>
              <button
                type="button"
                onClick={handlePrintFundLedger}
                className="px-3 py-1 bg-amber-400 text-slate-950 rounded-lg text-xs font-black cursor-pointer"
              >
                طباعة الكشف
              </button>
            </div>
            <div className="overflow-x-auto max-h-[600px]">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-100 sticky top-0 border-b border-slate-200 text-slate-700 font-bold">
                  <tr>
                    <th className="py-3 px-3 text-center">#</th>
                    <th className="py-3 px-3">التاريخ</th>
                    <th className="py-3 px-3">الموظف</th>
                    <th className="py-3 px-3">الفرع</th>
                    <th className="py-3 px-3">النوع</th>
                    <th className="py-3 px-3">التصنيف</th>
                    <th className="py-3 px-3 w-1/3 min-w-[260px]">البيان والتفاصيل (كامل)</th>
                    <th className="py-3 px-3 text-left">مدين</th>
                    <th className="py-3 px-3 text-left">دائن</th>
                    <th className="py-3 px-3 text-left">الرصيد التراكمي</th>
                    <th className="py-3 px-3 text-center">الحالة في P&L</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {/* Opening Balance Row */}
                  <tr className="bg-amber-50/60 font-bold border-b border-amber-200">
                    <td className="py-2.5 px-3 text-center text-slate-400 font-mono">—</td>
                    <td className="py-2.5 px-3 font-mono"><span className="bidi-ltr">{periodBounds.startIso}</span></td>
                    <td colSpan={2} className="py-2.5 px-3">{fundSelect === 'ALL' ? 'جميع الصناديق' : fundSelect}</td>
                    <td className="py-2.5 px-3"><span className="px-2 py-0.5 bg-slate-200 text-slate-800 rounded text-[10px] font-black">رصيد سابق</span></td>
                    <td className="py-2.5 px-3">افتتاحي</td>
                    <td className="py-2.5 px-3 font-bold text-slate-800">الرصيد الافتتاحي المرحل لما قبل بداية الفترة</td>
                    <td className="py-2.5 px-3 text-left font-mono"><span className="bidi-ltr">{currentFundLedger.opening < 0 ? fmtC(Math.abs(currentFundLedger.opening)) : ''}</span></td>
                    <td className="py-2.5 px-3 text-left font-mono"><span className="bidi-ltr">{currentFundLedger.opening >= 0 ? fmtC(currentFundLedger.opening) : ''}</span></td>
                    <td className="py-2.5 px-3 text-left font-mono font-black text-slate-900"><span className="bidi-ltr">{fmtC(currentFundLedger.opening)}</span></td>
                    <td className="py-2.5 px-3 text-center"><span className="px-2 py-0.5 bg-slate-200 text-slate-800 rounded text-[10px] font-bold">رصيد سابق</span></td>
                  </tr>

                  {/* Period Transactions (Precomputed exact running balances in Fils, paginated for performance) */}
                  {pagedFundRows.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="py-10 text-center text-slate-500 font-bold">
                        لا توجد حركات مسجلة لهذا الصندوق خلال الفترة المحددة
                      </td>
                    </tr>
                  ) : (
                    pagedFundRows.map(item => {
                      const r = item.row;
                      return (
                        <tr key={r._uid} className="hover:bg-slate-50 transition-colors">
                          <td className="py-2.5 px-3 text-center font-mono text-slate-500">{item.index}</td>
                          <td className="py-2.5 px-3 font-mono whitespace-nowrap"><span className="bidi-ltr">{r.DateStr || '—'}</span></td>
                          <td className="py-2.5 px-3 font-bold text-slate-800">{r.Employee || '—'}</td>
                          <td className="py-2.5 px-3 text-slate-700">{r.Branch || '—'}</td>
                          <td className="py-2.5 px-3"><span className="px-2 py-0.5 bg-slate-100 text-slate-800 rounded text-[10px] font-bold">{r.Type}</span></td>
                          <td className="py-2.5 px-3 font-semibold text-slate-700">{r.Category || '—'}</td>
                          <td className="py-2.5 px-3 font-bold text-slate-950 break-words leading-relaxed">{r.Description || '—'}</td>
                          <td className="py-2.5 px-3 text-left font-mono font-bold text-rose-600"><span className="bidi-ltr">{item.debit ? fmtC(item.debit) : ''}</span></td>
                          <td className="py-2.5 px-3 text-left font-mono font-bold text-emerald-600"><span className="bidi-ltr">{item.credit ? fmtC(item.credit) : ''}</span></td>
                          <td className="py-2.5 px-3 text-left font-mono font-black text-slate-900"><span className="bidi-ltr">{fmtC(item.running)}</span></td>
                          <td className="py-2.5 px-3 text-center">
                            {item.isExcluded ? (
                              <span className="px-2 py-0.5 bg-rose-50 text-rose-700 rounded text-[10px] font-bold border border-rose-200">مستبعد</span>
                            ) : (
                              <span className="px-2 py-0.5 bg-emerald-50 text-emerald-700 rounded text-[10px] font-bold border border-emerald-200">محتسب</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
                <tfoot className="bg-slate-100 border-t-2 border-slate-300 font-black">
                  <tr>
                    <td colSpan={7} className="py-3 px-4 text-right text-slate-900">الإجماليات والرصيد الختامي الفعلي ({currentFundLedger.computedRows.length} حركة):</td>
                    <td className="py-3 px-3 text-left font-mono text-rose-700"><span className="bidi-ltr">{fmtC(currentFundLedger.sumOut)}</span></td>
                    <td className="py-3 px-3 text-left font-mono text-emerald-700"><span className="bidi-ltr">{fmtC(currentFundLedger.sumIn)}</span></td>
                    <td className="py-3 px-3 text-left font-mono text-slate-950"><span className="bidi-ltr">{fmtC(currentFundLedger.closing)}</span></td>
                    <td></td>
                  </tr>
                </tfoot>
              </table>
            </div>
            {fundTotalPages > 1 && (
              <div className="p-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
                <span className="text-slate-600">
                  صفحة <span className="bidi-ltr">{fundLedgerPage}</span> من <span className="bidi-ltr">{fundTotalPages}</span> ({currentFundLedger.computedRows.length.toLocaleString('en-US')} حركة)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={fundLedgerPage <= 1}
                    onClick={() => setFundLedgerPage(p => Math.max(1, p - 1))}
                    className="min-h-[40px] px-3 py-1.5 bg-white border border-slate-300 rounded-xl disabled:opacity-40 cursor-pointer"
                  >
                    السابق
                  </button>
                  <button
                    type="button"
                    disabled={fundLedgerPage >= fundTotalPages}
                    onClick={() => setFundLedgerPage(p => Math.min(fundTotalPages, p + 1))}
                    className="min-h-[40px] px-3 py-1.5 bg-white border border-slate-300 rounded-xl disabled:opacity-40 cursor-pointer"
                  >
                    التالي
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: EDIT / ADD TRANSACTION                                             */}
      {/* ========================================================================= */}
      {editModalData?.isOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-xl w-full max-h-[90vh] overflow-y-auto p-6 shadow-2xl border border-slate-200 space-y-4 animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="font-black text-slate-900 text-base">
                {editModalData.idx >= 0 ? `تعديل حركة #${editModalData.idx + 1}` : 'إضافة حركة جديدة'}
              </h3>
              <button
                type="button"
                onClick={() => setEditModalData(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">التاريخ</label>
                <input
                  type="date"
                  dir="ltr"
                  value={editModalData.DateStr}
                  onChange={e => setEditModalData({ ...editModalData, DateStr: e.target.value })}
                  className="w-full min-h-[40px] px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-bold"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">الفرع</label>
                <select
                  value={editModalData.Branch}
                  onChange={e => setEditModalData({ ...editModalData, Branch: e.target.value })}
                  className="w-full min-h-[40px] px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-bold"
                >
                  <option value="">-- اختر الفرع --</option>
                  {availableBranches.map(b => (
                    <option key={b} value={b}>{b}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">الموظف / المحصل</label>
                <select
                  value={editModalData.Employee}
                  onChange={e => setEditModalData({ ...editModalData, Employee: e.target.value })}
                  className="w-full min-h-[40px] px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-bold"
                >
                  <option value="">-- اختر الموظف / المحصل --</option>
                  {availableEmployees.map(e => (
                    <option key={e} value={e}>{e}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">نوع الحركة</label>
                <select
                  value={editModalData.Type}
                  onChange={e => setEditModalData({ ...editModalData, Type: e.target.value })}
                  className="w-full min-h-[40px] px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-bold"
                >
                  <option value="Income">إيراد / مبيعات (Income)</option>
                  <option value="Expense">مصروف (Expense)</option>
                  <option value="Transfer-Out">تحويل صادر</option>
                  <option value="Transfer-In">تحويل وارد</option>
                </select>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">التصنيف</label>
                <input
                  type="text"
                  list="modal-categories-list"
                  value={editModalData.Category}
                  onChange={e => setEditModalData({ ...editModalData, Category: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-bold"
                />
                <datalist id="modal-categories-list">
                  <option value="مبيعات" />
                  <option value="مبيعات نقدية" />
                  <option value="مبيعات نقاط بيع (POS)" />
                  <option value="إيراد خدمات" />
                  <option value="إيرادات تشغيلية" />
                  <option value="مشتريات" />
                  <option value="رواتب" />
                  <option value="إيجار" />
                  <option value="نثريات" />
                </datalist>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">المبلغ (د.ك)</label>
                <input
                  type="number"
                  step="0.001"
                  value={editModalData.Amount}
                  onChange={e => setEditModalData({ ...editModalData, Amount: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-bold font-mono"
                />
              </div>

              <div className="col-span-2">
                <label className="block font-bold text-rose-700 mb-1">حالة الاحتساب في قائمة الأرباح والخسائر</label>
                <select
                  value={editModalData.isExcluded}
                  onChange={e => setEditModalData({ ...editModalData, isExcluded: parseInt(e.target.value) })}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-bold"
                >
                  <option value="0">مُحتسب في قائمة الأرباح والخسائر</option>
                  <option value="1">مستبعد نهائياً (تحويل عهدة / تسوية)</option>
                </select>
              </div>

              <div className="col-span-2">
                <label className="block font-bold text-slate-700 mb-1">البيان والتفاصيل</label>
                <textarea
                  rows={2}
                  value={editModalData.Description}
                  onChange={e => setEditModalData({ ...editModalData, Description: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-bold text-xs"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setEditModalData(null)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={handleSaveModalRow}
                disabled={savingRow}
                className="px-5 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl text-xs font-black shadow-xs cursor-pointer flex items-center gap-1.5"
              >
                {savingRow && <Loader2 size={14} className="animate-spin" />}
                <span>{savingRow ? 'جاري الحفظ والتثبيت...' : 'حفظ وتثبيت الحركة'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: ITEM DRILLDOWN DETAILS                                              */}
      {/* ========================================================================= */}
      {detailModal?.isOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-4xl w-full p-6 shadow-2xl border border-slate-200 space-y-4 max-h-[90vh] flex flex-col animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="font-black text-slate-900 text-base">{detailModal.label}</h3>
                <span className="text-xs text-slate-500 font-bold">
                  {getDetailRows(detailModal.key).length} حركة مسجلة · الإجمالي:{' '}
                  {fmtC(getDetailRows(detailModal.key).reduce((s, r) => s + (r.Amount || 0), 0))}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setDetailModal(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="overflow-x-auto flex-1 max-h-[500px]">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-100 sticky top-0 border-b border-slate-200 font-bold text-slate-700">
                  <tr>
                    <th className="py-2.5 px-3">#</th>
                    <th className="py-2.5 px-3">التاريخ</th>
                    <th className="py-2.5 px-3">البيان</th>
                    <th className="py-2.5 px-3">الموظف</th>
                    <th className="py-2.5 px-3">الفرع</th>
                    <th className="py-2.5 px-3">التصنيف</th>
                    <th className="py-2.5 px-3 text-left">المبلغ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {getDetailRows(detailModal.key).map((r, i) => (
                    <tr key={i} className="hover:bg-slate-50">
                      <td className="py-2.5 px-3 font-mono text-slate-500">{i + 1}</td>
                      <td className="py-2.5 px-3 font-mono whitespace-nowrap">{r.DateStr || '—'}</td>
                      <td className="py-2.5 px-3 font-bold text-slate-900">{r.Description || '—'}</td>
                      <td className="py-2.5 px-3 text-slate-700">{r.Employee || '—'}</td>
                      <td className="py-2.5 px-3 text-slate-700">{r.Branch || '—'}</td>
                      <td className="py-2.5 px-3 text-slate-700">{r.Category || '—'}</td>
                      <td className="py-2.5 px-3 text-left font-mono font-black text-slate-900">{fmtC(r.Amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between pt-3 border-t border-slate-200">
              <span className="text-xs font-bold text-slate-600">
                إجمالي قيمة البند المعتمدة:{' '}
                <strong className="text-emerald-700 font-mono text-sm">
                  {fmtC(getDetailRows(detailModal.key).reduce((s, r) => s + (r.Amount || 0), 0))}
                </strong>
              </span>
              <button
                type="button"
                onClick={() => setDetailModal(null)}
                className="min-h-[40px] px-4 py-2 bg-slate-900 text-white rounded-xl text-xs font-bold cursor-pointer"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: GUARDED DELETE CONFIRMATION                                        */}
      {/* ========================================================================= */}
      {pendingDeleteUid !== null && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center gap-3 text-rose-700">
              <AlertCircle size={22} className="shrink-0" />
              <h3 className="font-black text-base text-slate-900">تأكيد حذف الحركة نهائياً</h3>
            </div>
            <p className="text-xs sm:text-sm text-slate-600 font-bold leading-relaxed">
              هل أنت متأكد من حذف هذه الحركة من السجل وقائمة الأرباح والخسائر؟ لا يمكن التراجع عن هذه العملية بعد التنفيذ.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPendingDeleteUid(null)}
                className="min-h-[40px] px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={confirmDeleteTransaction}
                className="min-h-[40px] px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-black cursor-pointer"
              >
                تأكيد الحذف النهائي
              </button>
            </div>
          </div>
        </div>
      )}
      </div>

      {/* ========================================================================= */}
      {/* MODAL: IN-APP PRINTABLE REPORT PREVIEW (NO window.open)                  */}
      {/* ========================================================================= */}
      {inAppPrintModal?.isOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs overflow-y-auto p-4 print:static print:inset-auto print:bg-white print:p-0">
          <div className="max-w-5xl mx-auto bg-white rounded-2xl shadow-2xl border border-slate-200 p-5 sm:p-8 space-y-5 print:shadow-none print:border-none print:p-0">
            <div className="no-print flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-200">
              <div>
                <h3 className="font-black text-slate-900 text-base">
                  {inAppPrintModal.mode === 'pnl'
                    ? 'معاينة طباعة قائمة الأرباح والخسائر المعتمد'
                    : `معاينة طباعة كشف حساب الصندوق: ${fundSelect === 'ALL' ? 'جميع الصناديق' : fundSelect}`}
                </h3>
                <p className="text-xs text-slate-500 font-bold">تُطبع الوثيقة كمسودة مراجعة حتى اعتمادها رسمياً</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="min-h-[40px] px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-black flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer size={15} />
                  <span>طباعة الآن</span>
                </button>
                <button
                  type="button"
                  onClick={() => setInAppPrintModal(null)}
                  className="min-h-[40px] px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
                >
                  إغلاق
                </button>
              </div>
            </div>

            <div id="printable-report" className="space-y-5 text-slate-900">
              <PrintHeader
                documentTitleAr={
                  inAppPrintModal.mode === 'pnl'
                    ? 'قائمة الأرباح والخسائر والتدقيق المالي'
                    : `كشف حساب الصندوق: ${fundSelect === 'ALL' ? 'جميع الصناديق' : fundSelect}`
                }
                documentTitleEn={inAppPrintModal.mode === 'pnl' ? 'PROFIT & LOSS STATEMENT' : 'CASH & CUSTODY LEDGER'}
                date={getKuwaitTodayISO()}
                profile={companyProfile}
                approvalStatus="draft"
                extraMeta={[
                  { label: 'الفترة المالية', value: `${MONTH_AR[selMonth]} ${selYear}` },
                  { label: 'الفرع', value: selBranch === 'ALL' ? 'جميع الفروع (مجمّع)' : selBranch },
                  { label: 'الأساس المحاسبي', value: accountingBasis === 'accrual' ? 'أساس الاستحقاق (Accrual)' : 'الأساس النقدي (Cash)' },
                  { label: 'المصدر', value: dataMeta?.sourceLabelAr || 'السجل الموحد' },
                  { label: 'تاريخ الطباعة', value: getKuwaitTodayISO() }
                ]}
              />

              {inAppPrintModal.mode === 'pnl' ? (
                <div className="space-y-4">
                  <table className="w-full text-right text-xs border-collapse border border-slate-300">
                    <thead className="bg-slate-900 text-white">
                      <tr>
                        <th className="py-2.5 px-3 border border-slate-700">البند المحاسبي</th>
                        <th className="py-2.5 px-3 border border-slate-700 text-left">المبلغ (د.ك)</th>
                        <th className="py-2.5 px-3 border border-slate-700 text-left">% من الإيراد</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      <tr className="bg-slate-100 font-black">
                        <td className="py-2 px-3">
                          {accountingBasis === 'accrual' ? '1. إجمالي الإيرادات التشغيلية' : '1. إجمالي المقبوضات التشغيلية النقدية'}
                        </td>
                        <td className="py-2 px-3 text-left font-mono"><span className="bidi-ltr">{fmtC(stats.income)}</span></td>
                        <td className="py-2 px-3 text-left font-mono"><span className="bidi-ltr">{stats.income > 0 ? '100.0%' : '—'}</span></td>
                      </tr>
                      {accountingBasis === 'accrual' && (
                        <tr>
                          <td className="py-2 px-3">مخزون أول المدة</td>
                          <td className="py-2 px-3 text-left font-mono"><span className="bidi-ltr">{fmtC(stats.op)}</span></td>
                          <td className="py-2 px-3 text-left font-mono"><span className="bidi-ltr">{pct(stats.op, stats.income)}</span></td>
                        </tr>
                      )}
                      <tr>
                        <td className="py-2 px-3">{accountingBasis === 'accrual' ? '(+) مشتريات الفترة' : '(+) المشتريات المسددة نقداً'}</td>
                        <td className="py-2 px-3 text-left font-mono"><span className="bidi-ltr">{fmtC(stats.purchases)}</span></td>
                        <td className="py-2 px-3 text-left font-mono"><span className="bidi-ltr">{pct(stats.purchases, stats.income)}</span></td>
                      </tr>
                      {accountingBasis === 'accrual' && (
                        <tr>
                          <td className="py-2 px-3">(−) مخزون آخر المدة</td>
                          <td className="py-2 px-3 text-left font-mono"><span className="bidi-ltr">({fmtC(stats.cl)})</span></td>
                          <td className="py-2 px-3 text-left font-mono"><span className="bidi-ltr">{pct(stats.cl, stats.income)}</span></td>
                        </tr>
                      )}
                      <tr className="bg-slate-50 font-bold">
                        <td className="py-2 px-3">
                          {accountingBasis === 'accrual' ? 'تكلفة البضاعة المباعة (COGS)' : 'إجمالي تكلفة المشتريات النقدية'}
                        </td>
                        <td className="py-2 px-3 text-left font-mono"><span className="bidi-ltr">{fmtC(stats.cogs)}</span></td>
                        <td className="py-2 px-3 text-left font-mono"><span className="bidi-ltr">{pct(stats.cogs, stats.income)}</span></td>
                      </tr>
                      <tr className="bg-teal-50 font-black">
                        <td className="py-2.5 px-3">مجمل الربح التجاري</td>
                        <td className="py-2.5 px-3 text-left font-mono"><span className="bidi-ltr">{fmtC(stats.gross)}</span></td>
                        <td className="py-2.5 px-3 text-left font-mono"><span className="bidi-ltr">{pct(stats.gross, stats.income)}</span></td>
                      </tr>
                      {Object.entries(stats.byCat).sort((a, b) => Number(b[1]) - Number(a[1])).map(([cat, val]) => (
                        <tr key={cat}>
                          <td className="py-1.5 px-3 pr-6">— {cat}</td>
                          <td className="py-1.5 px-3 text-left font-mono"><span className="bidi-ltr">{fmtC(Number(val))}</span></td>
                          <td className="py-1.5 px-3 text-left font-mono"><span className="bidi-ltr">{pct(Number(val), stats.income)}</span></td>
                        </tr>
                      ))}
                      {accountingBasis === 'accrual' && stats.accrued > 0 && (
                        <tr>
                          <td className="py-2 px-3 pr-6 font-bold">المصروفات المستحقة (أساس الاستحقاق)</td>
                          <td className="py-2 px-3 text-left font-mono"><span className="bidi-ltr">{fmtC(stats.accrued)}</span></td>
                          <td className="py-2 px-3 text-left font-mono"><span className="bidi-ltr">{pct(stats.accrued, stats.income)}</span></td>
                        </tr>
                      )}
                      <tr className="bg-slate-900 text-white font-black">
                        <td className="py-3 px-3">
                          {accountingBasis === 'accrual' ? 'صافي الربح / (الخسارة) النهائي' : 'صافي الفائض / (العجز) النقدي'}
                        </td>
                        <td className="py-3 px-3 text-left font-mono">
                          <span className="bidi-ltr">{stats.net < 0 ? `(${fmtC(Math.abs(stats.net))})` : fmtC(stats.net)}</span>
                        </td>
                        <td className="py-3 px-3 text-left font-mono"><span className="bidi-ltr">{pct(stats.net, stats.income)}</span></td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-xl">
                      <span className="block text-slate-500 font-bold">رصيد أول المدة</span>
                      <strong className="font-mono bidi-ltr">{fmtC(currentFundLedger.opening)}</strong>
                    </div>
                    <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-xl">
                      <span className="block text-emerald-700 font-bold">إجمالي الدائن (الوارد)</span>
                      <strong className="font-mono bidi-ltr text-emerald-900">{fmtC(currentFundLedger.sumIn)}</strong>
                    </div>
                    <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl">
                      <span className="block text-rose-700 font-bold">إجمالي المدين (الصادر)</span>
                      <strong className="font-mono bidi-ltr text-rose-900">{fmtC(currentFundLedger.sumOut)}</strong>
                    </div>
                    <div className="p-2.5 bg-slate-900 text-white rounded-xl">
                      <span className="block text-slate-300 font-bold">الرصيد الختامي</span>
                      <strong className="font-mono bidi-ltr">{fmtC(currentFundLedger.closing)}</strong>
                    </div>
                  </div>
                  <table className="w-full text-right text-xs border-collapse border border-slate-300">
                    <thead className="bg-slate-900 text-white">
                      <tr>
                        <th className="py-2 px-2">#</th>
                        <th className="py-2 px-2">التاريخ</th>
                        <th className="py-2 px-2">الفرع</th>
                        <th className="py-2 px-2">التصنيف</th>
                        <th className="py-2 px-2">البيان</th>
                        <th className="py-2 px-2 text-left">مدين</th>
                        <th className="py-2 px-2 text-left">دائن</th>
                        <th className="py-2 px-2 text-left">الرصيد</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {currentFundLedger.computedRows.map(item => (
                        <tr key={item.row._uid}>
                          <td className="py-1.5 px-2 font-mono">{item.index}</td>
                          <td className="py-1.5 px-2 font-mono"><span className="bidi-ltr">{item.row.DateStr || '—'}</span></td>
                          <td className="py-1.5 px-2">{item.row.Branch || '—'}</td>
                          <td className="py-1.5 px-2">{item.row.Category || '—'}</td>
                          <td className="py-1.5 px-2 break-words">{item.row.Description || '—'}</td>
                          <td className="py-1.5 px-2 text-left font-mono"><span className="bidi-ltr">{item.debit ? fmtC(item.debit) : ''}</span></td>
                          <td className="py-1.5 px-2 text-left font-mono"><span className="bidi-ltr">{item.credit ? fmtC(item.credit) : ''}</span></td>
                          <td className="py-1.5 px-2 text-left font-mono font-bold"><span className="bidi-ltr">{fmtC(item.running)}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <PrintSignatures
                profile={companyProfile}
                approvalStatus="draft"
                showStamp={false}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
