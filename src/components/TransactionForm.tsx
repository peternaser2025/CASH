import React, { useState, useEffect, useMemo, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  Save, 
  ArrowRightLeft, 
  TrendingUp, 
  TrendingDown, 
  CheckCheck, 
  AlertCircle, 
  CheckCircle2, 
  Calendar, 
  Building2, 
  User, 
  Tag, 
  Coins, 
  Layers, 
  Loader2,
  FileEdit,
  X,
  ChevronDown,
  ChevronUp,
  FileText,
  Clock,
  AlertTriangle,
  ShieldCheck
} from 'lucide-react';
import { gasService, isIgnoredSheetName } from '../services/gasService';
import { fetchCanonicalLedger, invalidateCanonicalData } from '../services/canonicalDataService';
import { normalizeEntityName } from '../utils/statementMath';
import { TransactionType, EmployeeBalance } from '../types';
import { CITY_DEPARTMENTS } from '../constants';
import { 
  isTransferType, 
  isIncomeType, 
  isAccrualType, 
  isSettlementTransactionType,
  normalizeExcelDate,
  formatKWD,
  parseReportRow,
  normalizeArabicSearch
} from '../utils/format';
import { toFils, toKWD } from '../utils/money';
import {
  getKuwaitTodayISO,
  getKuwaitYearMonth,
  hasMaxThreeDecimals,
  isFutureKuwaitDate,
  dedupeStringList
} from '../utils/kuwaitTime';

export type ExtendedTransactionType = 'Expense' | 'Income' | 'Transfer' | 'Settlement';

export interface TransactionFormProps {
  mode?: 'create' | 'edit';
  transaction?: any;
  onComplete: (data?: any) => Promise<any> | void;
  onCancel?: () => void;
  employees: string[];
  balances?: EmployeeBalance[];
  branches: string[];
  categories: string[];
  initialEmployee?: string;
  initialType?: TransactionType;
  isUpdating?: boolean;
}

interface PendingAccrualOption {
  id: string;
  date: string;
  branch: string;
  employee: string;
  category: string;
  description: string;
  amount: number;
  paidAmount: number;
  remainingAmount: number;
  vendorName: string;
  targetMonth: string;
}

interface PreSubmitSummary {
  payload: any;
  isTransferCreate?: boolean;
  transferSender?: string;
  transferReceiver?: string;
  parsedAmount: number;
  effectiveType: string;
  opLabel: string;
  accountingEffectAr: string;
  custodianName: string;
  currentBalanceKWD: number | null;
  projectedBalanceKWD: number | null;
  insufficientWarning: string | null;
  duplicateWarning: string | null;
}

function cleanDescriptionText(raw: string): string {
  if (!raw) return '';
  return String(raw)
    .replace(/\[(?:مستحق\/آجل|آجل|اجل|التزام آجل|فاتورة آجلة|غير مدفوع|غير مسدد|شراء آجل|سداد مستحقات[^\]]*)\]/gi, '')
    .replace(/\[تخص شهر\s*[^\]]+\]/gi, '')
    .replace(/\[ACCRUAL_REF:[^\]]+\]/gi, '')
    .replace(/(?:-?\s*المورد:\s*|المورد\s*:\s*)([^-\]]+)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractVendorName(rawDesc: string, vendorNameProp?: string): string {
  if (vendorNameProp && vendorNameProp.trim()) return vendorNameProp.trim();
  const match = (rawDesc || '').match(/(?:-?\s*المورد:\s*|المورد\s*:\s*)([^-\]]+)/i);
  return match ? match[1].trim() : '';
}

function extractTargetMonthVal(rawDesc: string, targetMonthProp?: string): string {
  if (targetMonthProp && targetMonthProp.trim()) return targetMonthProp.trim();
  const match = (rawDesc || '').match(/\[تخص شهر\s*([^\]]+)\]/i);
  return match ? match[1].trim() : '';
}

function resolveType(tx: any, initialType?: TransactionType): ExtendedTransactionType {
  if (!tx) {
    if (initialType === 'Transfer') return 'Transfer';
    if (initialType === 'Income') return 'Income';
    return 'Expense';
  }
  const typeStr = String(tx.type || '');
  const catStr = String(tx.category || '');
  const descStr = String(tx.description || '');

  if (/سداد.*(مستحق|آجل|دين|دائن|مورد)|تسوية التزام/i.test(`${catStr} ${descStr}`) || catStr.includes('سداد مشتريات') || /ACCRUAL_REF:/i.test(descStr)) {
    return 'Settlement';
  }
  if (typeStr === 'Transfer' || typeStr === 'Transfer-In' || typeStr === 'Transfer-Out' || isTransferType(typeStr, catStr, descStr)) {
    return 'Transfer';
  }
  if (typeStr === 'Income' || typeStr === 'إيراد' || (Number(tx.income) > 0 && !Number(tx.expense)) || isIncomeType(typeStr, catStr, descStr)) {
    return 'Income';
  }
  return 'Expense';
}

export default function TransactionForm({
  mode = 'create',
  transaction,
  onComplete,
  onCancel,
  employees,
  balances = [],
  branches,
  categories,
  initialEmployee,
  initialType,
  isUpdating = false
}: TransactionFormProps) {
  const isEditMode = mode === 'edit';
  const [type, setType] = useState<ExtendedTransactionType>(() => resolveType(transaction, initialType));
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<{ type: 'success' | 'error', message: string } | null>(null);
  const [confirmSummary, setConfirmSummary] = useState<PreSubmitSummary | null>(null);
  const saveInFlightRef = useRef(false);

  // Advanced Options Collapsible (UX Cleanup - Hides clutter for everyday transactions)
  const [showAdvancedOptions, setShowAdvancedOptions] = useState(false);

  // Pending Accruals & Recent Rows (for strict settlement linking & duplicate check)
  const [pendingAccruals, setPendingAccruals] = useState<PendingAccrualOption[]>([]);
  const [cachedLedgerRows, setCachedLedgerRows] = useState<any[]>([]);
  const [loadingAccruals, setLoadingAccruals] = useState(false);
  const [accrualLoadError, setAccrualLoadError] = useState<string | null>(null);
  const [selectedAccrualId, setSelectedAccrualId] = useState<string>('');
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [touchedFields, setTouchedFields] = useState<Record<string, boolean>>({});

  const [formData, setFormData] = useState({
    date: getKuwaitTodayISO(),
    employee: initialEmployee || '',
    branch: '',
    department: '',
    category: '',
    amount: '',
    description: initialEmployee ? `تغذية وتزويد عهدة الموظف ${initialEmployee}` : '',
    sender: '',
    receiver: initialEmployee || '',
    hasTargetMonth: false,
    targetMonth: getKuwaitYearMonth(), // YYYY-MM (Asia/Kuwait)
    isAccrual: false,
    vendorName: '',
    linkedAccrualId: ''
  });

  // Dynamic Lookups loaded from Centralized Settings Sheet (deduplicated cleanly for UI)
  const [activeBranchesList, setActiveBranchesList] = useState<string[]>(() => dedupeStringList(branches));
  const [activeCategoriesList, setActiveCategoriesList] = useState<{ name: string; parentCategory?: string }[]>(() => {
    const uniqueCats = dedupeStringList(categories);
    return uniqueCats.map(c => ({ name: c, parentCategory: 'عام' }));
  });
  const [activeVendorsList, setActiveVendorsList] = useState<string[]>([]);
  const [settingsEmployeesList, setSettingsEmployeesList] = useState<string[]>([]);

  const activeEmployeesList = useMemo(() => {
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
    settingsEmployeesList.forEach(pushName);
    cachedLedgerRows.forEach(rawRow => {
      const parsed = parseReportRow(rawRow);
      pushName(parsed.employee);
    });
    return dedupeStringList(Array.from(byNorm.values()));
  }, [employees, settingsEmployeesList, cachedLedgerRows]);

  const editableEmployeesList = useMemo(() => {
    const base = [...activeEmployeesList];
    const currentEmp = String(formData.employee || '').trim();
    if (isEditMode && currentEmp && !isIgnoredSheetName(currentEmp)) {
      const exists = base.some(e => normalizeEntityName(e) === normalizeEntityName(currentEmp));
      if (!exists) base.unshift(currentEmp);
    }
    return base;
  }, [activeEmployeesList, formData.employee, isEditMode]);

  const editableSenderList = useMemo(() => {
    const base = [...activeEmployeesList];
    const cur = String(formData.sender || '').trim();
    if (isEditMode && cur && !isIgnoredSheetName(cur)) {
      const exists = base.some(e => normalizeEntityName(e) === normalizeEntityName(cur));
      if (!exists) base.unshift(cur);
    }
    return base;
  }, [activeEmployeesList, formData.sender, isEditMode]);

  const editableReceiverList = useMemo(() => {
    const base = [...activeEmployeesList];
    const cur = String(formData.receiver || '').trim();
    if (isEditMode && cur && !isIgnoredSheetName(cur)) {
      const exists = base.some(e => normalizeEntityName(e) === normalizeEntityName(cur));
      if (!exists) base.unshift(cur);
    }
    return base;
  }, [activeEmployeesList, formData.receiver, isEditMode]);

  useEffect(() => {
    gasService.getSettings()
      .then(res => {
        if (res && res.settings) {
          const s = res.settings;
          if (Array.isArray(s.branches)) {
            const b = dedupeStringList(s.branches.filter((x: any) => x.isActive).map((x: any) => x.name));
            if (b.length > 0) setActiveBranchesList(b);
          }
          if (Array.isArray(s.categories)) {
            const rawCats = s.categories.filter((x: any) => x.isActive);
            const seenNames = new Set<string>();
            const dedupedCats: { name: string; parentCategory?: string }[] = [];
            for (const x of rawCats) {
              const norm = normalizeArabicSearch(x.name);
              if (norm && !seenNames.has(norm)) {
                seenNames.add(norm);
                dedupedCats.push({ name: String(x.name).trim(), parentCategory: x.parentCategory || 'عام' });
              }
            }
            if (dedupedCats.length > 0) setActiveCategoriesList(dedupedCats);
          }
          if (Array.isArray(s.vendors)) {
            const v = dedupeStringList(s.vendors.filter((x: any) => x.isActive).map((x: any) => x.name));
            if (v.length > 0) setActiveVendorsList(v);
          }
          if (Array.isArray(s.employees)) {
            const e = dedupeStringList(
              s.employees
                .filter((x: any) => x.isActive && !isIgnoredSheetName(x.name))
                .map((x: any) => x.name)
            );
            if (e.length > 0) setSettingsEmployeesList(e);
          }
        } else if (res) {
          if (Array.isArray(res.branches) && res.branches.length > 0) setActiveBranchesList(dedupeStringList(res.branches));
          if (Array.isArray(res.categories) && res.categories.length > 0) {
            setActiveCategoriesList(dedupeStringList(res.categories).map((c: string) => ({ name: c, parentCategory: 'عام' })));
          }
          if (Array.isArray(res.vendors) && res.vendors.length > 0) setActiveVendorsList(dedupeStringList(res.vendors));
          if (Array.isArray(res.employees) && res.employees.length > 0) {
            const e = dedupeStringList(res.employees.filter((x: string) => !isIgnoredSheetName(x)));
            if (e.length > 0) setSettingsEmployeesList(e);
          }
        }
      })
      .catch(err => console.warn('Could not load dynamic settings for form dropdowns:', err));

    // Read-only fetch of ledger rows for duplicate detection & settlement linking via canonical layer
    fetchCanonicalLedger({}, false)
      .then(res => {
        if (res && Array.isArray(res.rawRows)) {
          setCachedLedgerRows(res.rawRows);
        }
      })
      .catch(() => {});
  }, []);

  // Pre-load pending accruals with exact remaining balances when Settlement is chosen
  useEffect(() => {
    if (type === 'Settlement') {
      setShowAdvancedOptions(true);
      setLoadingAccruals(true);
      setAccrualLoadError(null);
      fetchCanonicalLedger({}, false)
        .then(res => {
          if (res.meta.source === 'unavailable' || res.meta.error) {
            setAccrualLoadError(res.meta.error || 'تعذر تحميل الفواتير المستحقة');
            setPendingAccruals([]);
            return;
          }
          const rawRows = res.rawRows || [];
          setCachedLedgerRows(rawRows);

          let localSettled: Record<string, number> = {};
          try {
            const rawLocal = localStorage.getItem('kwd_accrual_settlements');
            if (rawLocal) localSettled = JSON.parse(rawLocal) || {};
          } catch {}

          // Pass 1: Aggregate already-posted settlements by invoice reference
          const settledByRefFils: Record<string, number> = {};
          rawRows.forEach((r: any) => {
            const p = parseReportRow(r);
            const isSettle =
              isSettlementTransactionType(p.type, p.category, p.description) ||
              /سداد|تسوية|تسديد/i.test(`${p.category} ${p.description}`);
            if (isSettle && p.expense > 0) {
              const expFils = toFils(p.expense);
              const refMatch =
                p.description.match(/ACCRUAL_REF:([^\s\]]+)/i) ||
                p.description.match(/REF:([^\s\]]+)/i);
              if (refMatch && refMatch[1]) {
                settledByRefFils[refMatch[1]] = (settledByRefFils[refMatch[1]] || 0) + expFils;
              }
              if (r && r.linkedAccrualId) {
                const k = String(r.linkedAccrualId);
                settledByRefFils[k] = (settledByRefFils[k] || 0) + expFils;
              }
            }
          });

          // Pass 2: Build pending accrual list with exact remaining balances (> 0)
          const list: PendingAccrualOption[] = [];
          rawRows.forEach((r: any, idx: number) => {
            const p = parseReportRow(r);
            const isAccrual = isAccrualType(p.type, p.category, p.description) || Boolean(r && r.isAccrual);
            const isSettlementRow = isSettlementTransactionType(p.type, p.category, p.description);
            if (!isAccrual || isSettlementRow || p.expense <= 0) return;

            const combinedText = `${p.category} ${p.description}`;
            const isExplicitlyPaid = /تم السداد|مسدد|تم الدفع|مدفوع بالكامل|نقداً بالكامل|كاش مدفوع|مسددة/i.test(combinedText);
            if (isExplicitlyPaid) return;

            const itemId = p.id ? `id_${p.id}` : `row_${idx}_${p.date}_${p.expense}`;
            const origFils = toFils(p.expense);
            const sheetsFils =
              (settledByRefFils[itemId] || 0) +
              (p.id && itemId !== String(p.id) ? (settledByRefFils[String(p.id)] || 0) : 0);
            const localFils = toFils(localSettled[itemId] || (p.id ? localSettled[`row_${idx}_${p.date}_${p.expense}`] : 0) || 0);
            const paidFils = Math.min(origFils, Math.max(sheetsFils, localFils));
            const remainingFils = Math.max(0, origFils - paidFils);
            if (remainingFils <= 0) return;

            const targetMatch = p.description.match(/\[تخص شهر\s*([^\]]+)\]/i);
            const vendorMatch = p.description.match(/(?:-?\s*المورد:\s*|المورد\s*:\s*)([^-\]]+)/i);
            list.push({
              id: itemId,
              date: p.date,
              branch: p.branch,
              employee: p.employee,
              category: p.category,
              description: p.description,
              amount: toKWD(origFils),
              paidAmount: toKWD(paidFils),
              remainingAmount: toKWD(remainingFils),
              vendorName: (r && r.vendorName) || (vendorMatch ? vendorMatch[1].trim() : ''),
              targetMonth: p.targetMonth || (targetMatch ? targetMatch[1].trim() : p.date.slice(0, 7))
            });
          });
          setPendingAccruals(list);
        })
        .catch(err => {
          console.warn('Could not load pending accruals:', err);
          setAccrualLoadError('تعذر جلب الفواتير المستحقة الحالية');
        })
        .finally(() => setLoadingAccruals(false));
    }
  }, [type]);

  // Synchronize state when editing or switching modes
  useEffect(() => {
    if (isEditMode && transaction) {
      const txType = resolveType(transaction, initialType);
      setType(txType);
      setStatus(null);

      const rawDesc = String(transaction.description || '');
      const rawCat = String(transaction.category || '');
      const cleanDesc = cleanDescriptionText(rawDesc);
      const vendorNameVal = extractVendorName(rawDesc, transaction.vendorName);
      const targetMonthVal = extractTargetMonthVal(rawDesc, transaction.targetMonth);
      const isAccrualVal = Boolean(
        transaction.isAccrual || 
        transaction.isAccrued || 
        isAccrualType(transaction.type, rawCat, rawDesc)
      );

      let sender = transaction.sender || '';
      let receiver = transaction.receiver || '';

      if (txType === 'Transfer') {
        const transferMatch = rawDesc.match(/من\s+([^\s]+(?:\s+[^\s]+)?)\s+إلى\s+([^\s]+(?:\s+[^\s]+)?)/);
        if (transferMatch) {
          sender = sender || transferMatch[1].trim();
          receiver = receiver || transferMatch[2].trim();
        } else if (rawCat.includes('صادر إلى')) {
          const matchTo = rawCat.match(/صادر إلى\s+([^)]+)/);
          if (matchTo) receiver = receiver || matchTo[1].trim();
          sender = sender || transaction.employee;
        } else if (rawCat.includes('وارد من')) {
          const matchFrom = rawCat.match(/وارد من\s+([^)]+)/);
          if (matchFrom) sender = sender || matchFrom[1].trim();
          receiver = receiver || transaction.employee;
        } else {
          sender = sender || transaction.employee || '';
        }
      }

      let amountVal = '';
      if (transaction.amount !== undefined && transaction.amount !== null && transaction.amount !== '') {
        amountVal = String(transaction.amount);
      } else if (Number(transaction.income) > 0) {
        amountVal = String(transaction.income);
      } else if (Number(transaction.expense) > 0) {
        amountVal = String(transaction.expense);
      }

      const hasTargetMonth = Boolean(targetMonthVal);
      if (hasTargetMonth || isAccrualVal || vendorNameVal) {
        setShowAdvancedOptions(true);
      }

      setFormData({
        date: normalizeExcelDate(transaction.date) || getKuwaitTodayISO(),
        employee: String(transaction.employee || '').trim(),
        branch: transaction.branch || '',
        department: transaction.department || '',
        category: transaction.category || '',
        amount: amountVal,
        description: cleanDesc,
        sender: String(sender || transaction.employee || '').trim(),
        receiver: String(receiver || '').trim(),
        hasTargetMonth,
        targetMonth: targetMonthVal || getKuwaitYearMonth(),
        isAccrual: isAccrualVal,
        vendorName: vendorNameVal,
        linkedAccrualId: transaction.linkedAccrualId || ''
      });
    } else if (!isEditMode && initialEmployee) {
      setFormData(prev => ({
        ...prev,
        employee: initialEmployee,
        receiver: initialEmployee,
        description: `تغذية وتزويد عهدة الموظف ${initialEmployee}`
      }));
    }
  }, [transaction, isEditMode, initialEmployee, initialType]);

  // Snap edited employee/sender/receiver to the canonical option label when list loads
  useEffect(() => {
    if (!activeEmployeesList.length) return;
    setFormData(prev => {
      const snap = (val: string) => {
        const clean = String(val || '').trim();
        if (!clean) return val;
        const match = activeEmployeesList.find(e => normalizeEntityName(e) === normalizeEntityName(clean));
        return match || val;
      };
      const nextEmp = snap(prev.employee);
      const nextSender = snap(prev.sender);
      const nextReceiver = snap(prev.receiver);
      if (nextEmp === prev.employee && nextSender === prev.sender && nextReceiver === prev.receiver) {
        return prev;
      }
      return { ...prev, employee: nextEmp, sender: nextSender, receiver: nextReceiver };
    });
  }, [activeEmployeesList]);

  // When user selects a pending accrual in Settlement mode
  const handleSelectPendingAccrual = (accrualId: string) => {
    setSelectedAccrualId(accrualId);
    if (!accrualId) return;

    const accrual = pendingAccruals.find(a => a.id === accrualId);
    if (accrual) {
      setFormData(prev => ({
        ...prev,
        amount: String(accrual.remainingAmount),
        branch: accrual.branch || prev.branch,
        category: 'سداد مستحقات',
        vendorName: accrual.vendorName || '',
        hasTargetMonth: true,
        targetMonth: accrual.targetMonth || prev.targetMonth,
        linkedAccrualId: accrual.id,
        description: `سداد مستحقات فاتورة [${accrual.category}] للمورد ${accrual.vendorName || 'المورد'} - تخص شهر ${accrual.targetMonth || 'السابق'} [ACCRUAL_REF:${accrual.id}]`
      }));
      setShowAdvancedOptions(true);
    }
  };

  // Current live balance map for selected custodian
  const custodianBalanceMap = useMemo(() => {
    const map = new Map<string, number>();
    balances.forEach(b => {
      map.set(normalizeArabicSearch(b.name), b.balance);
    });
    return map;
  }, [balances]);

  const executeSave = async (summaryToSave: PreSubmitSummary) => {
    if (saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    setConfirmSummary(null);
    setLoading(true);
    setStatus(null);
    const { payload } = summaryToSave;

    if (isEditMode) {
      try {
        if (onComplete) {
          const res: any = await onComplete(payload);
          if (res && res.success === false) {
            setStatus({ type: 'error', message: res.error || 'تعذر حفظ وتحديث العملية في المصدر الرئيسي' });
            return;
          }
          invalidateCanonicalData();
          setStatus({ type: 'success', message: 'تم حفظ وتحديث العملية بنجاح' });
        } else {
          const res = await gasService.updateTransaction(transaction.id, payload);
          if (res.success) {
            invalidateCanonicalData();
            setStatus({ type: 'success', message: 'تم حفظ وتحديث العملية بنجاح' });
            setTimeout(() => onCancel && onCancel(), 600);
          } else {
            setStatus({ type: 'error', message: res.error || 'حدث خطأ أثناء تعديل العملية' });
          }
        }
      } catch (err: any) {
        setStatus({ type: 'error', message: err.message || 'حدث خطأ غير متوقع' });
      } finally {
        saveInFlightRef.current = false;
        setLoading(false);
      }
    } else {
      try {
        if (summaryToSave.isTransferCreate && summaryToSave.transferSender && summaryToSave.transferReceiver) {
          const transferResult = await gasService.addTransfer({
            date: payload.date,
            sender: summaryToSave.transferSender,
            receiver: summaryToSave.transferReceiver,
            branch: payload.branch,
            category: payload.category,
            amount: payload.amount,
            description: payload.description,
            related_id: payload.related_id
          });
          if (transferResult.success) {
            invalidateCanonicalData();
            const pairIds = Array.isArray(transferResult.rows) && transferResult.rows.length >= 2
              ? `${transferResult.rows[0].id} / ${transferResult.rows[1].id}`
              : String(transferResult.id || '');
            const refLabel = transferResult.related_id ? ` • مرجع: ${transferResult.related_id}` : '';
            setStatus({
              type: 'success',
              message: `تم تسجيل تحويل العهدة (صادر ووارد) بنجاح برقم: ${pairIds}${refLabel}`
            });
            setTimeout(() => onComplete(transferResult), 800);
          } else {
            setStatus({ type: 'error', message: transferResult.error || 'فشل حفظ تحويل العهدة في Google Sheets' });
          }
        } else {
          const result = await gasService.addTransaction(payload);
          if (result.success) {
            invalidateCanonicalData();
            const msg = result.duplicate
              ? `الحركة مسجلة مسبقاً في السجل برقم: ${result.id} (تم منع التكرار)`
              : `تم تسجيل العملية وحفظها في Google Sheets بنجاح برقم: ${result.id}`;
            setStatus({ type: 'success', message: msg });
            setTimeout(() => onComplete(result), 800);
          } else {
            setStatus({ type: 'error', message: result.error || 'فشل حفظ العملية في Google Sheets' });
          }
        }
      } catch (err: any) {
        setStatus({ type: 'error', message: err.message || 'حدث خطأ غير متوقع أثناء الحفظ' });
      } finally {
        saveInFlightRef.current = false;
        setLoading(false);
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitAttempted(true);
    setStatus(null);

    const rawAmountStr = String(formData.amount).replace(/,/g, '').trim();
    const parsedAmount = parseFloat(rawAmountStr);
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      setStatus({ type: 'error', message: 'يرجى إدخال مبلغ مالي صحيح أكبر من الصفر' });
      return;
    }

    if (!hasMaxThreeDecimals(rawAmountStr)) {
      setStatus({ type: 'error', message: 'يجب أن لا يتجاوز المبلغ 3 منازل عشرية (دقة الفلس الكويتي: 0.001 د.ك)' });
      return;
    }

    if (!formData.date || !/^\d{4}-\d{2}-\d{2}$/.test(formData.date)) {
      setStatus({ type: 'error', message: 'يرجى اختيار تاريخ عملية صحيح' });
      return;
    }

    if (isFutureKuwaitDate(formData.date)) {
      setStatus({ type: 'error', message: 'لا يمكن تسجيل عملية مالية بتاريخ مستقبلي يتجاوز تاريخ اليوم بتوقيت الكويت' });
      return;
    }

    let finalCategory = formData.category.trim();
    let finalDescription = formData.description.trim();
    let finalEmployee = formData.employee.trim();
    const effectiveType = type === 'Settlement' ? 'Expense' : type;

    if (type === 'Transfer') {
      if (!formData.sender || !formData.receiver) {
        setStatus({ type: 'error', message: 'يرجى اختيار الموظف المرسل والموظف المستلم لعملية التحويل' });
        return;
      }
      if (normalizeArabicSearch(formData.sender) === normalizeArabicSearch(formData.receiver)) {
        setStatus({ type: 'error', message: 'لا يمكن تحويل العهدة لنفس الموظف (المرسل والمستلم متطابقان)' });
        return;
      }
      finalCategory = 'تحويل عهدة نقدية';
      finalEmployee = formData.sender.trim();
      if (!finalDescription || finalDescription.startsWith('تحويل عهدة نقدية')) {
        finalDescription = `تحويل عهدة نقدية من ${formData.sender.trim()} إلى ${formData.receiver.trim()}`;
      }
    } else if (type === 'Settlement') {
      if (!finalEmployee || isIgnoredSheetName(finalEmployee)) {
        setStatus({ type: 'error', message: 'يرجى اختيار الموظف/الصندوق القائم بسداد الالتزام من القائمة' });
        return;
      }
      const linkedId = formData.linkedAccrualId || selectedAccrualId;
      if (linkedId) {
        const matchedAccrual = pendingAccruals.find(a => a.id === linkedId);
        if (matchedAccrual && toFils(parsedAmount) > toFils(matchedAccrual.remainingAmount)) {
          setStatus({
            type: 'error',
            message: `مبلغ السداد (${formatKWD(parsedAmount)} د.ك) يتجاوز الرصيد المتبقي للفاتورة المحددة (${formatKWD(matchedAccrual.remainingAmount)} د.ك)`
          });
          return;
        }
      }
      finalCategory = 'سداد مستحقات';
      if (!finalDescription.includes('سداد')) {
        finalDescription = `سداد مستحقات ${formData.vendorName ? `للمورد ${formData.vendorName}` : ''} ${finalDescription}`.trim();
      }
      if (linkedId && !finalDescription.includes(`ACCRUAL_REF:${linkedId}`)) {
        finalDescription = `${finalDescription} [ACCRUAL_REF:${linkedId}]`.trim();
      }
    } else {
      if (!finalEmployee || isIgnoredSheetName(finalEmployee)) {
        setStatus({ type: 'error', message: 'يرجى اختيار موظف أو صندوق صحيح من القائمة' });
        return;
      }
      if (!finalCategory) {
        setStatus({ type: 'error', message: 'يرجى اختيار تصنيف العملية' });
        return;
      }
      if (!finalDescription) {
        setStatus({ type: 'error', message: 'يرجى كتابة البيان أو الوصف التفصيلي للعملية' });
        return;
      }
    }

    // [ACCOUNTING FIX]: Accrual & Target Month tagging
    if (formData.isAccrual && type === 'Expense') {
      if (!finalCategory.includes('آجل') && !finalCategory.includes('مستحق')) {
        finalCategory = `${finalCategory} (آجل/مستحق)`;
      }
      const vendorTag = formData.vendorName.trim() ? `- المورد: ${formData.vendorName.trim()}` : '';
      if (!finalDescription.includes('[مستحق/آجل]')) {
        finalDescription = `[مستحق/آجل] ${finalDescription} ${vendorTag}`.trim();
      }
    } else if (type !== 'Settlement') {
      finalCategory = finalCategory.replace(/\s*\(آجل\/مستحق\)|\s*\(آجل\)|\s*\(مستحق\)/g, '').trim();
      finalDescription = finalDescription.replace(/\[(?:مستحق\/آجل|آجل|اجل|التزام آجل)\]\s*/gi, '').trim();
    }

    if (formData.hasTargetMonth && formData.targetMonth) {
      const targetTag = `[تخص شهر ${formData.targetMonth}]`;
      if (!finalDescription.includes(targetTag)) {
        finalDescription = `${targetTag} ${finalDescription}`.trim();
      }
    } else {
      finalDescription = finalDescription.replace(/\[تخص شهر\s*[^\]]+\]\s*/gi, '').trim();
    }

    // [ACCOUNTING FIX]: City branch department isolation
    const isCity = formData.branch.trim() === 'سيتي';
    const finalDepartment = isCity && formData.department ? formData.department.trim() : null;

    const canonicalType =
      effectiveType === 'Transfer'
        ? 'Transfer-Out'
        : effectiveType;
    const related_id = String(
      formData.linkedAccrualId ||
      selectedAccrualId ||
      (transaction as any)?.related_id ||
      (transaction as any)?.relatedId ||
      ''
    ).trim();

    const payload = isEditMode
      ? {
          ...(transaction || {}),
          id: transaction?.id,
          rowId: transaction?.id,
          hasExplicitId: (transaction as any)?.hasExplicitId,
          sheetRowIndex: (transaction as any)?.sheetRowIndex ?? transaction?.rowIndex,
          rowIndex: (transaction as any)?.sheetRowIndex ?? transaction?.rowIndex,
          originalRowIndex: (transaction as any)?.originalRowIndex,
          previousEmployee: transaction?.previousEmployee || transaction?.employee,
          previousDate: transaction?.previousDate || transaction?.date,
          previousAmount: transaction?.previousAmount ?? transaction?.amount,
          previousDescription: (transaction as any)?.previousDescription ?? transaction?.description,
          previousCategory: (transaction as any)?.previousCategory ?? transaction?.category,
          previousBranch: (transaction as any)?.previousBranch ?? transaction?.branch,
          previousType: (transaction as any)?.previousType ?? transaction?.type,
          date: formData.date,
          branch: formData.branch.trim() || 'عام',
          department: finalDepartment,
          employee: finalEmployee,
          category: finalCategory,
          description: finalDescription,
          type: canonicalType,
          amount: parsedAmount,
          related_id,
          targetMonth: formData.hasTargetMonth ? formData.targetMonth : '',
          isAccrual: type === 'Settlement' ? false : formData.isAccrual,
          isSettlement: type === 'Settlement',
          vendorName: formData.vendorName.trim(),
          linkedAccrualId: formData.linkedAccrualId || selectedAccrualId
        }
      : {
          date: formData.date,
          employee: finalEmployee,
          branch: formData.branch.trim() || 'عام',
          type: canonicalType,
          category: finalCategory,
          amount: parsedAmount,
          description: finalDescription,
          related_id
        };

    // Custody balance & duplicate validation for pre-submit summary
    const custodianName = type === 'Transfer' ? formData.sender.trim() : finalEmployee;
    const currentBal = custodianBalanceMap.has(normalizeArabicSearch(custodianName))
      ? custodianBalanceMap.get(normalizeArabicSearch(custodianName))!
      : null;

    const txFils = toFils(parsedAmount);
    const affectsCashOut =
      (type === 'Expense' && !formData.isAccrual) ||
      type === 'Settlement' ||
      type === 'Transfer';
    const affectsCashIn = type === 'Income';

    let projectedBalanceKWD: number | null = null;
    let insufficientWarning: string | null = null;

    if (currentBal !== null) {
      const curFils = toFils(currentBal);
      if (affectsCashOut) {
        const nextFils = curFils - txFils;
        projectedBalanceKWD = toKWD(nextFils);
        if (nextFils < 0 && !isEditMode) {
          insufficientWarning = `تنبيه رصيد العهدة: رصيد (${custodianName}) الحالي ${formatKWD(currentBal)} د.ك أقل من مبلغ العملية (${formatKWD(parsedAmount)} د.ك)، وسيؤدي الصرف إلى عجز قدره ${formatKWD(Math.abs(projectedBalanceKWD))} د.ك.`;
        }
      } else if (affectsCashIn) {
        projectedBalanceKWD = toKWD(curFils + txFils);
      } else {
        projectedBalanceKWD = currentBal;
      }
    }

    // Duplicate transaction check across loaded ledger rows
    let duplicateWarning: string | null = null;
    if (cachedLedgerRows.length > 0 && !isEditMode) {
      const normEmp = normalizeArabicSearch(finalEmployee);
      const normCat = normalizeArabicSearch(finalCategory);
      const hasDup = cachedLedgerRows.some(r => {
        const p = parseReportRow(r);
        return (
          p.date === formData.date &&
          normalizeArabicSearch(p.employee) === normEmp &&
          toFils(p.amount) === txFils &&
          normalizeArabicSearch(p.category) === normCat
        );
      });
      if (hasDup) {
        duplicateWarning = `تم العثور على حركة مطابقة مسجلة مسبقاً بنفس التاريخ (${formData.date})، والموظف (${finalEmployee})، والتصنيف (${finalCategory})، والمبلغ (${formatKWD(parsedAmount)} د.ك). يرجى التأكد من عدم التكرار.`;
      }
    }

    const opLabel =
      type === 'Income'
        ? 'توريد / مبيعات نقدية'
        : type === 'Transfer'
        ? 'تحويل عهدة نقدية (عهدة إلى عهدة)'
        : type === 'Settlement'
        ? 'سداد التزام ومستحقات سابقة'
        : formData.isAccrual
        ? 'مصروف / شراء آجل (التزام غير مدفوع)'
        : 'مصروف نقدي من العهدة';

    const accountingEffectAr =
      type === 'Income'
        ? 'يزيد رصيد العهدة النقدية ويُرحّل لإيرادات الفترة'
        : type === 'Transfer'
        ? 'تحويل عهدة-إلى-عهدة فقط (لا يُسجّل مصروفاً في P&L ولا يولّد مقبوضات بنكية وهمية)'
        : type === 'Settlement'
        ? 'يخصم من العهدة النقدية ويخفض رصيد الدائنين/الموردين دون تكرار المصروف في P&L'
        : formData.isAccrual
        ? 'يُثبت كمصروف والتزام آجل في شهر الاستحقاق دون خصم نقدي فوري'
        : 'يُخصم نقدياً من العهدة ويُرحّل كمصروف تشغيلي';

    // Always show pre-submit confirmation summary modal so operators verify accounting impact & balances
    setConfirmSummary({
      payload,
      isTransferCreate: !isEditMode && type === 'Transfer',
      transferSender: type === 'Transfer' ? formData.sender.trim() : undefined,
      transferReceiver: type === 'Transfer' ? formData.receiver.trim() : undefined,
      parsedAmount,
      effectiveType,
      opLabel,
      accountingEffectAr,
      custodianName,
      currentBalanceKWD: currentBal,
      projectedBalanceKWD,
      insufficientWarning,
      duplicateWarning
    });
  };

  const isBusy = loading || isUpdating;

  return (
    <div className={isEditMode ? "w-full min-w-0 bg-white rounded-3xl shadow-2xl overflow-hidden border border-slate-200" : "max-w-3xl w-full min-w-0 mx-auto pb-12"}>
      {/* Header Area */}
      {isEditMode ? (
        <div className="p-4 sm:p-6 bg-slate-50 border-b border-slate-200 flex items-start sm:items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
            <div className="p-2.5 bg-emerald-100 text-emerald-800 rounded-xl shadow-xs shrink-0">
              <FileEdit size={22} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="fluid-section-title font-black text-slate-900 tracking-tight">تعديل الحركة المالية</h3>
                <span className="px-2 py-0.5 bg-slate-200 text-slate-800 rounded-md text-xs font-mono font-bold bidi-ltr">
                  #{transaction?.id || transaction?.rowIndex || 'سجل'}
                </span>
              </div>
              <p className="text-xs font-medium text-slate-500 mt-0.5 leading-relaxed">
                تعديل موضعي في سجل العمليات دون إنشاء سجلات مكررة لضمان الدقة المحاسبية
              </p>
            </div>
          </div>
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="min-w-[40px] min-h-[40px] flex items-center justify-center p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-200 rounded-full transition-colors cursor-pointer shrink-0"
              title="إغلاق النافذة"
            >
              <X size={20} />
            </button>
          )}
        </div>
      ) : (
        <div className="mb-6 sm:mb-8 text-center">
          <motion.div 
            initial={{ opacity: 0, y: -15 }}
            animate={{ opacity: 1, y: 0 }}
            className="inline-block p-3 bg-emerald-50 text-emerald-600 rounded-2xl mb-3 shadow-xs"
          >
            <Coins size={32} />
          </motion.div>
          <h2 className="fluid-page-title font-black text-slate-900 tracking-tight">تسجيل عملية مالية</h2>
          <p className="text-slate-500 text-sm mt-1 font-medium">تسجيل دقيق للنقدية والالتزامات والتحويلات بالدينار الكويتي</p>
        </div>
      )}

      <div className={isEditMode ? "" : "bg-white rounded-3xl border border-slate-200 shadow-xl overflow-hidden"}>
        {/* 4 Distinct Transaction Types */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 p-2 bg-slate-50 border-b border-slate-200 gap-1.5">
          {[
            { 
              id: 'Expense', 
              label: 'مصروف نقدي', 
              icon: TrendingDown, 
              activeClasses: 'bg-white text-rose-600 shadow-xs border border-rose-200' 
            },
            { 
              id: 'Income', 
              label: 'توريد / مبيعات', 
              icon: TrendingUp, 
              activeClasses: 'bg-white text-emerald-600 shadow-xs border border-emerald-200' 
            },
            { 
              id: 'Transfer', 
              label: 'تحويل عهدة', 
              icon: ArrowRightLeft, 
              activeClasses: 'bg-white text-blue-600 shadow-xs border border-blue-200' 
            },
            { 
              id: 'Settlement', 
              label: 'سداد مستحقات', 
              icon: CheckCheck, 
              activeClasses: 'bg-white text-purple-600 shadow-xs border border-purple-200' 
            }
          ].map((item) => {
            const Icon = item.icon;
            const active = type === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setType(item.id as ExtendedTransactionType);
                  if (item.id === 'Settlement') {
                    setFormData(prev => ({ ...prev, isAccrual: false, category: 'سداد مستحقات' }));
                  }
                }}
                className={`min-h-[44px] py-2.5 px-3 flex items-center justify-center gap-2 rounded-xl transition-all font-black text-xs cursor-pointer whitespace-nowrap ${
                  active ? item.activeClasses : 'text-slate-500 hover:text-slate-800 hover:bg-slate-100'
                }`}
              >
                <Icon size={16} className="shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        <form noValidate onSubmit={handleSubmit} className={isEditMode ? "p-4 sm:p-6 space-y-5" : "p-4 sm:p-8 space-y-6"}>
          <AnimatePresence>
            {status && (
              <motion.div 
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                className={`p-4 rounded-xl flex items-center gap-3 border ${
                  status.type === 'success' 
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200' 
                    : 'bg-rose-50 text-rose-800 border-rose-200'
                }`}
              >
                {status.type === 'success' ? <CheckCircle2 size={18} className="shrink-0" /> : <AlertCircle size={18} className="shrink-0" />}
                <p className="text-xs font-bold leading-relaxed">{status.message}</p>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Settlement Selector - Link Payment to Pending Accrual */}
          {type === 'Settlement' && (
            <motion.div 
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              className="p-4 sm:p-5 bg-purple-50/80 border border-purple-200 rounded-2xl space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <CheckCheck size={18} className="text-purple-700 shrink-0" />
                  <label className="text-xs font-black text-purple-900">
                    ربط السداد بفاتورة / التزام آجل سابق (اختياري)
                  </label>
                </div>
                {loadingAccruals && <Loader2 size={14} className="animate-spin text-purple-600 shrink-0" />}
              </div>

              {accrualLoadError ? (
                <p className="text-xs text-rose-700 font-bold leading-relaxed">{accrualLoadError}</p>
              ) : pendingAccruals.length > 0 ? (
                <div className="space-y-2">
                  <select
                    value={selectedAccrualId}
                    onChange={(e) => handleSelectPendingAccrual(e.target.value)}
                    className="w-full min-h-[42px] px-3.5 py-2.5 bg-white border border-purple-300 rounded-xl text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-purple-400"
                  >
                    <option value="">-- اختر فاتورة مستحقة للتحميل التلقائي للمبلغ المتبقي والمورد وشهر الاستحقاق --</option>
                    {pendingAccruals.map(acc => (
                      <option key={acc.id} value={acc.id}>
                        {acc.date} | {acc.category} {acc.vendorName ? `(${acc.vendorName})` : ''} - متبقي {formatKWD(acc.remainingAmount)} د.ك من أصل {formatKWD(acc.amount)} د.ك [شهر {acc.targetMonth}]
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-purple-700 font-semibold leading-relaxed">
                    ⚖️ <strong>أثر محاسبي صفري على P&L:</strong> سداد الالتزام يخصم النقدية فوراً من الخزينة ويخفض رصيد الفاتورة المحددة، ولا يُسجل كمصروف جديد في شهر الدفع لمنع ازدواجية التكلفة.
                  </p>
                </div>
              ) : (
                <p className="text-xs text-purple-700 font-medium leading-relaxed">
                  لا توجد فواتير آجلة معلقة برصيد متبقٍ حالياً. يمكنك إدخال بيانات السداد يدوياً أدناه.
                </p>
              )}
            </motion.div>
          )}

          {/* Date and Branch Inputs */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="min-w-0">
              <label className="text-xs font-bold text-slate-700 mb-1.5 flex items-center gap-1.5">
                <Calendar size={14} className="text-slate-400 shrink-0" />
                <span>تاريخ العملية</span>
              </label>
              <input
                type="date"
                required
                dir="ltr"
                value={formData.date}
                onChange={(e) => setFormData({ ...formData, date: e.target.value })}
                className="w-full min-h-[42px] px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-900 text-right focus:bg-white focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none transition-all"
              />
            </div>

            <div className="min-w-0">
              <label className="text-xs font-bold text-slate-700 mb-1.5 flex items-center gap-1.5">
                <Building2 size={14} className="text-slate-400 shrink-0" />
                <span>الفرع المرتبط</span>
              </label>
              <select
                value={formData.branch}
                onChange={(e) => {
                  const newBranch = e.target.value;
                  setFormData({
                    ...formData,
                    branch: newBranch,
                    department: newBranch.trim() === 'سيتي' ? formData.department : ''
                  });
                }}
                className="w-full min-h-[42px] px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none transition-all"
              >
                <option value="">غير محدد / عام</option>
                {activeBranchesList.map(b => <option key={b} value={b}>{b}</option>)}
              </select>
            </div>
          </div>

          {/* City Branch Department Selection */}
          {formData.branch.trim() === 'سيتي' && (
            <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }}>
              <label className="text-xs font-bold text-emerald-800 mb-1.5 flex items-center gap-1.5">
                <Layers size={14} className="text-emerald-600 shrink-0" />
                <span>القسم التشغيلي (فرع سيتي فقط)</span>
              </label>
              <select
                value={formData.department}
                onChange={(e) => setFormData({ ...formData, department: e.target.value })}
                className="w-full min-h-[42px] px-3.5 py-2.5 bg-emerald-50/60 border border-emerald-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:border-emerald-500 outline-none transition-all"
              >
                <option value="">-- اختياري: حدد القسم التشغيلي --</option>
                {CITY_DEPARTMENTS.map(dept => (
                  <option key={dept} value={dept}>{dept}</option>
                ))}
              </select>
            </motion.div>
          )}

          {/* Transfer vs Normal Mode Fields */}
          {type === 'Transfer' ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="min-w-0">
                <label className="text-xs font-bold text-slate-700 mb-1.5 flex items-center gap-1.5">
                  <User size={14} className="text-blue-500 shrink-0" />
                  <span>المرسل (من عهدة)</span>
                </label>
                <select
                  required
                  value={formData.sender}
                  onChange={(e) => setFormData({ ...formData, sender: e.target.value })}
                  className="w-full min-h-[42px] px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:border-blue-500 outline-none transition-all"
                >
                  <option value="">اختر الموظف المرسل</option>
                  {editableSenderList.map(e => <option key={e} value={e}>{e}</option>)}
                </select>
              </div>
              <div className="min-w-0">
                <label className="text-xs font-bold text-slate-700 mb-1.5 flex items-center gap-1.5">
                  <User size={14} className="text-blue-500 shrink-0" />
                  <span>المستلم (إلى عهدة)</span>
                </label>
                <select
                  required
                  value={formData.receiver}
                  onChange={(e) => setFormData({ ...formData, receiver: e.target.value })}
                  className="w-full min-h-[42px] px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:border-blue-500 outline-none transition-all"
                >
                  <option value="">اختر الموظف المستلم</option>
                  {editableReceiverList.map(e => <option key={e} value={e}>{e}</option>)}
                </select>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="min-w-0">
                <label className="text-xs font-bold text-slate-700 mb-1.5 flex items-center gap-1.5">
                  <User size={14} className="text-slate-400 shrink-0" />
                  <span>الموظف المسؤول / الصندوق</span>
                </label>
                <select
                  required
                  value={formData.employee}
                  onBlur={() => setTouchedFields(prev => ({ ...prev, employee: true }))}
                  onChange={(e) => setFormData({ ...formData, employee: e.target.value })}
                  className={`w-full min-h-[42px] px-3.5 py-2.5 bg-slate-50 border rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:border-emerald-500 outline-none transition-all ${
                    (submitAttempted || touchedFields.employee) && (!formData.employee.trim() || isIgnoredSheetName(formData.employee))
                      ? 'border-rose-400 bg-rose-50/40'
                      : 'border-slate-200'
                  }`}
                >
                  <option value="">اختر الموظف</option>
                  {editableEmployeesList.map(e => <option key={e} value={e}>{e}</option>)}
                </select>
                {(submitAttempted || touchedFields.employee) && (!formData.employee.trim() || isIgnoredSheetName(formData.employee)) && (
                  <p className="text-[11px] font-bold text-rose-600 mt-1">يرجى اختيار الموظف المسؤول / الصندوق من القائمة</p>
                )}
              </div>

              <div className="min-w-0">
                <label className="text-xs font-bold text-slate-700 mb-1.5 flex items-center gap-1.5">
                  <Tag size={14} className="text-slate-400 shrink-0" />
                  <span>تصنيف العملية</span>
                </label>
                <select
                  required
                  value={formData.category}
                  onBlur={() => setTouchedFields(prev => ({ ...prev, category: true }))}
                  onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                  className={`w-full min-h-[42px] px-3.5 py-2.5 bg-slate-50 border rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:border-emerald-500 outline-none transition-all ${
                    (submitAttempted || touchedFields.category) && !formData.category.trim() && type !== 'Settlement'
                      ? 'border-rose-400 bg-rose-50/40'
                      : 'border-slate-200'
                  }`}
                >
                  <option value="">اختر التصنيف</option>
                  {type === 'Settlement' && <option value="سداد مستحقات">سداد مستحقات</option>}
                  {activeCategoriesList.map(c => (
                    <option key={c.name} value={c.name}>
                      {c.parentCategory && c.parentCategory !== 'عام' ? `[${c.parentCategory}] ${c.name}` : c.name}
                    </option>
                  ))}
                </select>
                {(submitAttempted || touchedFields.category) && !formData.category.trim() && type !== 'Settlement' && (
                  <p className="text-[11px] font-bold text-rose-600 mt-1">يرجى اختيار تصنيف العملية</p>
                )}
              </div>
            </div>
          )}

          {/* Amount Input */}
          <div>
            <label className="text-xs font-bold text-slate-700 mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5">
                <Coins size={14} className="text-amber-500 shrink-0" />
                <span>المبلغ الإجمالي (دينار كويتي)</span>
              </span>
              <span className="text-[11px] font-mono text-slate-500 font-bold bidi-ltr">1 KWD = 1000 Fils</span>
            </label>
            <div className="relative">
              <input
                type="number"
                step="0.001"
                required
                placeholder="0.000"
                value={formData.amount}
                onBlur={() => setTouchedFields(prev => ({ ...prev, amount: true }))}
                onChange={(e) => setFormData({ ...formData, amount: e.target.value })}
                className={`w-full min-h-[48px] px-4 py-3 bg-slate-50 border rounded-xl text-xl font-mono font-black text-slate-900 focus:bg-white focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none transition-all pl-16 text-left ${
                  (submitAttempted || touchedFields.amount) && (!formData.amount || parseFloat(formData.amount) <= 0 || !hasMaxThreeDecimals(formData.amount))
                    ? 'border-rose-400 bg-rose-50/40'
                    : 'border-slate-200'
                }`}
                dir="ltr"
              />
              <div className="absolute left-4 top-1/2 -translate-y-1/2 font-bold text-xs text-slate-400">
                KWD
              </div>
            </div>
            {(submitAttempted || touchedFields.amount) && (!formData.amount || parseFloat(formData.amount) <= 0) && (
              <p className="text-[11px] font-bold text-rose-600 mt-1">يرجى إدخال مبلغ صحيح أكبر من الصفر</p>
            )}
            {(submitAttempted || touchedFields.amount) && formData.amount && parseFloat(formData.amount) > 0 && !hasMaxThreeDecimals(formData.amount) && (
              <p className="text-[11px] font-bold text-rose-600 mt-1">الحد الأقصى 3 منازل عشرية (مثال: 12.500)</p>
            )}
          </div>

          {/* Description */}
          <div>
            <label className="text-xs font-bold text-slate-700 mb-1.5 flex items-center gap-1.5">
              <FileText size={14} className="text-slate-400 shrink-0" />
              <span>البيان / الوصف التفصيلي</span>
            </label>
            <textarea
              required
              rows={3}
              placeholder="اكتب تفاصيل المعاملة هنا بدقة..."
              value={formData.description}
              onBlur={() => setTouchedFields(prev => ({ ...prev, description: true }))}
              onChange={(e) => setFormData({ ...formData, description: e.target.value })}
              className={`w-full px-3.5 py-2.5 bg-slate-50 border rounded-xl text-xs font-medium text-slate-900 focus:bg-white focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none transition-all resize-y ${
                (submitAttempted || touchedFields.description) && !formData.description.trim() && type !== 'Transfer' && type !== 'Settlement'
                  ? 'border-rose-400 bg-rose-50/40'
                  : 'border-slate-200'
              }`}
            />
            {(submitAttempted || touchedFields.description) && !formData.description.trim() && type !== 'Transfer' && type !== 'Settlement' && (
              <p className="text-[11px] font-bold text-rose-600 mt-1">يرجى كتابة البيان والتفاصيل المحاسبية</p>
            )}
          </div>

          {/* Accrued / Credit Purchase Toggle (Only for Expense) */}
          {type === 'Expense' && (
            <label className="p-4 bg-amber-50/70 border border-amber-200 rounded-2xl flex items-center justify-between gap-3 cursor-pointer">
              <div className="min-w-0 flex-1">
                <span className="text-xs font-black text-amber-950 block">شراء آجل / مصاريف مستحقة (دين غير مسدد)</span>
                <span className="text-[11px] text-amber-700 font-medium leading-relaxed block mt-0.5">
                  تسجيل الالتزام في شهر الاستحقاق دون خصم فوري من الصندوق النقدي لحين السداد
                </span>
              </div>
              <input
                type="checkbox"
                checked={formData.isAccrual}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setFormData({ ...formData, isAccrual: checked });
                  if (checked) setShowAdvancedOptions(true);
                }}
                className="w-5 h-5 text-amber-600 rounded cursor-pointer accent-amber-600 shrink-0"
              />
            </label>
          )}

          {/* Advanced Accounting Options Collapsible Toggle */}
          <div className="border border-slate-200 rounded-2xl overflow-hidden">
            <button
              type="button"
              onClick={() => setShowAdvancedOptions(!showAdvancedOptions)}
              className="w-full min-h-[44px] px-4 py-3 bg-slate-50 hover:bg-slate-100 flex items-center justify-between gap-2 text-xs font-black text-slate-700 transition-colors cursor-pointer text-right"
            >
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <Clock size={15} className="text-slate-500 shrink-0" />
                <span className="leading-snug">خيارات محاسبية متقدمة (شهر الاستحقاق P&L، بيانات المورد)</span>
                {(formData.hasTargetMonth || formData.vendorName) && (
                  <span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 text-[10px] rounded-full font-bold whitespace-nowrap">
                    مُحدد
                  </span>
                )}
              </div>
              {showAdvancedOptions ? <ChevronUp size={16} className="shrink-0" /> : <ChevronDown size={16} className="shrink-0" />}
            </button>

            <AnimatePresence>
              {showAdvancedOptions && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  className="p-4 bg-white border-t border-slate-200 space-y-4"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {/* Target Month Allocation */}
                    <div className="min-w-0">
                      <label className="flex items-center justify-between mb-1.5 cursor-pointer">
                        <span className="text-xs font-bold text-slate-700">تخص شهر (استحقاق P&L)</span>
                        <input
                          type="checkbox"
                          checked={formData.hasTargetMonth}
                          onChange={(e) => setFormData({ ...formData, hasTargetMonth: e.target.checked })}
                          className="w-4 h-4 accent-emerald-600 rounded cursor-pointer"
                        />
                      </label>
                      <input
                        type="month"
                        dir="ltr"
                        disabled={!formData.hasTargetMonth}
                        value={formData.targetMonth}
                        onChange={(e) => setFormData({ ...formData, targetMonth: e.target.value })}
                        className="w-full min-h-[42px] px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-900 text-right disabled:opacity-40 outline-none focus:bg-white focus:border-emerald-500"
                      />
                      <p className="text-[10px] text-slate-500 mt-1 leading-relaxed">
                        تحديد الشهر الذي تتحمل فيه قائمة الأرباح والخسائر (P&L) هذا المصروف
                      </p>
                    </div>

                    {/* Vendor Name & Quick Select */}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center justify-between gap-1 mb-1.5">
                        <label className="block text-xs font-bold text-slate-700">اسم المورد / الشركة الدائنة</label>
                        {activeVendorsList.length > 0 && (
                          <span className="text-[10px] text-purple-700 font-bold">موردون معتمدون في الإعدادات</span>
                        )}
                      </div>
                      <div className="space-y-1.5">
                        {activeVendorsList.length > 0 && (
                          <select
                            value={activeVendorsList.includes(formData.vendorName) ? formData.vendorName : ''}
                            onChange={(e) => {
                              if (e.target.value) {
                                setFormData({ ...formData, vendorName: e.target.value });
                              }
                            }}
                            className="w-full min-h-[40px] px-3 py-1.5 bg-purple-50/60 border border-purple-200 rounded-xl text-xs font-bold text-purple-900 outline-none focus:border-purple-500"
                          >
                            <option value="">-- اختر من قائمة الموردين المعتمدين (أو اكتب أدناه) --</option>
                            {activeVendorsList.map(v => (
                              <option key={v} value={v}>{v}</option>
                            ))}
                          </select>
                        )}
                        <input
                          type="text"
                          placeholder="مثال: شركة المواد الغذائية، المؤجر، مورد الصيانة..."
                          value={formData.vendorName}
                          onChange={(e) => setFormData({ ...formData, vendorName: e.target.value })}
                          className="w-full min-h-[42px] px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-900 outline-none focus:bg-white focus:border-emerald-500"
                        />
                      </div>
                      <p className="text-[10px] text-slate-500 mt-1 leading-relaxed">
                        لتتبع مديونيات الموردين في سجل الالتزامات الآجلة وشيت الإعدادات
                      </p>
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Submit Actions */}
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="submit"
              disabled={isBusy}
              aria-label={isEditMode ? 'مراجعة وحفظ وتحديث العملية' : 'مراجعة وتسجيل العملية'}
              className="flex-1 min-h-[44px] py-3 px-6 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white rounded-xl font-black text-sm flex items-center justify-center gap-2 shadow-xs transition-all cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              {isBusy ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />}
              <span>{isEditMode ? 'حفظ وتحديث العملية' : 'تسجيل العملية'}</span>
            </button>
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                aria-label="إلغاء النموذج"
                className="min-h-[44px] py-3 px-5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-bold text-xs transition-all cursor-pointer whitespace-nowrap"
              >
                إلغاء
              </button>
            )}
          </div>
        </form>
      </div>

      {/* Pre-Submit Verification & Accounting Summary Modal */}
      {confirmSummary && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-xs no-print">
          <div className="bg-white max-w-lg w-full max-h-[92dvh] overflow-y-auto rounded-3xl p-5 sm:p-6 shadow-2xl border border-slate-200 space-y-5">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
              <div className="flex items-center gap-3 min-w-0">
                <div className="p-2.5 bg-emerald-50 text-emerald-700 rounded-2xl shrink-0">
                  <ShieldCheck size={22} />
                </div>
                <div className="min-w-0">
                  <h3 className="text-base font-black text-slate-900">مراجعة وتأكيد القيد قبل الترحيل</h3>
                  <p className="text-xs font-bold text-slate-500 mt-0.5">تحقق من الأثر المحاسبي والأرصدة قبل الاعتماد النهائي</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setConfirmSummary(null)}
                aria-label="إغلاق نافذة المراجعة"
                className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 cursor-pointer shrink-0"
              >
                <X size={18} />
              </button>
            </div>

            {confirmSummary.insufficientWarning && (
              <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-2xl flex items-start gap-2.5 text-xs font-bold text-rose-800">
                <AlertCircle size={18} className="text-rose-600 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{confirmSummary.insufficientWarning}</span>
              </div>
            )}

            {confirmSummary.duplicateWarning && (
              <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-2xl flex items-start gap-2.5 text-xs font-bold text-amber-900">
                <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{confirmSummary.duplicateWarning}</span>
              </div>
            )}

            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2.5 text-xs font-bold">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200">
                <span className="text-slate-500">نوع العملية:</span>
                <span className="text-slate-950 font-black">{confirmSummary.opLabel}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">التاريخ (توقيت الكويت):</span>
                <span className="font-mono text-slate-900 bidi-ltr">{confirmSummary.payload.date}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">الطرف / العهدة:</span>
                <span className="text-slate-900">{confirmSummary.custodianName}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">الفرع والتصنيف:</span>
                <span className="text-slate-900">{confirmSummary.payload.branch} • {confirmSummary.payload.category}</span>
              </div>
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200">
                <span className="text-slate-600">المبلغ المعتمد:</span>
                <span className="text-lg font-mono font-black text-emerald-700 bidi-ltr">
                  {formatKWD(confirmSummary.parsedAmount)} د.ك
                </span>
              </div>

              {confirmSummary.currentBalanceKWD !== null && (
                <div className="pt-2 border-t border-slate-200 grid grid-cols-2 gap-3 text-center">
                  <div className="p-2.5 bg-white rounded-xl border border-slate-200">
                    <span className="block text-[10px] text-slate-500">الرصيد الحالي للعهدة</span>
                    <span className="font-mono font-black text-slate-900 bidi-ltr">
                      {formatKWD(confirmSummary.currentBalanceKWD)} د.ك
                    </span>
                  </div>
                  <div className="p-2.5 bg-white rounded-xl border border-slate-200">
                    <span className="block text-[10px] text-slate-500">الرصيد المتوقع بعد الحفظ</span>
                    <span className={`font-mono font-black bidi-ltr ${
                      (confirmSummary.projectedBalanceKWD ?? 0) < 0 ? 'text-rose-600' : 'text-emerald-700'
                    }`}>
                      {formatKWD(confirmSummary.projectedBalanceKWD ?? 0)} د.ك
                    </span>
                  </div>
                </div>
              )}

              <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-[11px] font-bold text-blue-900 leading-relaxed">
                الأثر المحاسبي: {confirmSummary.accountingEffectAr}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                disabled={loading}
                onClick={() => executeSave(confirmSummary)}
                aria-label="تأكيد وحفظ العملية نهائياً في السجل"
                className="flex-1 min-h-[44px] px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {loading ? <Loader2 size={16} className="animate-spin" /> : <CheckCheck size={16} />}
                <span>تأكيد وحفظ نهائي في السجل</span>
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => setConfirmSummary(null)}
                aria-label="الرجوع لتعديل البيانات"
                className="min-h-[44px] px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-black cursor-pointer"
              >
                تعديل البيانات
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
