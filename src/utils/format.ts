/**
 * Financial formatting and accounting utilities for KWD (Kuwaiti Dinar)
 */

import { toFils, toKWD } from './money';
import { getKuwaitTodayISO, isPlausibleFiscalDate } from './kuwaitTime';

export const normalizeExcelDate = (val: any): string => {
  if (val === undefined || val === null) return '';

  // 1. If it's already a Date object
  if (val instanceof Date) {
    if (isNaN(val.getTime())) return '';
    const iso = getKuwaitTodayISO(val);
    return isPlausibleFiscalDate(iso) ? iso : '';
  }

  // 2. If it's a Number
  if (typeof val === 'number') {
    if (isNaN(val) || val <= 0) return '';
    // Epoch timestamp in milliseconds (e.g. 1712345678000)
    if (val > 100000000000) {
      const d = new Date(val);
      if (!isNaN(d.getTime())) {
        const iso = getKuwaitTodayISO(d);
        return isPlausibleFiscalDate(iso) ? iso : '';
      }
    }
    // Epoch timestamp in seconds (e.g. 1712345678)
    if (val > 1000000000) {
      const d = new Date(val * 1000);
      if (!isNaN(d.getTime())) {
        const iso = getKuwaitTodayISO(d);
        return isPlausibleFiscalDate(iso) ? iso : '';
      }
    }
    // Excel serial number (valid fiscal years >= 2000 start at serial >= 36526)
    if (val >= 36526 && val <= 100000) {
      const wholeDays = Math.floor(val);
      const epochMs = Date.UTC(1899, 11, 30);
      const targetDate = new Date(epochMs + wholeDays * 86400000);
      const y = targetDate.getUTCFullYear();
      const m = String(targetDate.getUTCMonth() + 1).padStart(2, '0');
      const d = String(targetDate.getUTCDate()).padStart(2, '0');
      const iso = `${y}-${m}-${d}`;
      return isPlausibleFiscalDate(iso) ? iso : '';
    }
    return '';
  }

  let str = String(val).trim();
  if (!str || str === '-' || str === 'null' || str === 'undefined') return '';

  // 3. Convert Arabic/Eastern-Indic digits to standard 0-9
  const arabicDigits = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
  const persianDigits = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
  for (let i = 0; i < 10; i++) {
    str = str.replace(new RegExp(arabicDigits[i], 'g'), String(i));
    str = str.replace(new RegExp(persianDigits[i], 'g'), String(i));
  }

  str = str.replace(/^["']+|["']+$/g, '').trim();

  // 4. Pure numeric Excel serial string
  if (/^\d{4,6}(\.\d+)?$/.test(str)) {
    const num = parseFloat(str);
    if (!isNaN(num) && num >= 36526 && num <= 100000) {
      const wholeDays = Math.floor(num);
      const epochMs = Date.UTC(1899, 11, 30);
      const targetDate = new Date(epochMs + wholeDays * 86400000);
      const y = targetDate.getUTCFullYear();
      const m = String(targetDate.getUTCMonth() + 1).padStart(2, '0');
      const d = String(targetDate.getUTCDate()).padStart(2, '0');
      const iso = `${y}-${m}-${d}`;
      return isPlausibleFiscalDate(iso) ? iso : '';
    }
    return '';
  }

  // 4b. Full ISO timestamp WITH explicit timezone offset (e.g. "2026-12-16T21:00:00.000Z" === Kuwait "2026-12-17")
  // Convert to Asia/Kuwait instead of blindly stripping the time/offset and causing a UTC off-by-one shift.
  if (/^\d{4}-\d{1,2}-\d{1,2}[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(str)) {
    const normalizedTs = str.replace(' ', 'T');
    const parsedTs = new Date(normalizedTs);
    if (!isNaN(parsedTs.getTime())) {
      const iso = getKuwaitTodayISO(parsedTs);
      return isPlausibleFiscalDate(iso) ? iso : '';
    }
  }

  // 5. ISO format: YYYY-MM-DD (plain calendar date or timestamp with NO timezone offset)
  const isoMatch = str.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (isoMatch) {
    const y = isoMatch[1];
    const m = isoMatch[2].padStart(2, '0');
    const d = isoMatch[3].padStart(2, '0');
    const iso = `${y}-${m}-${d}`;
    return isPlausibleFiscalDate(iso) ? iso : '';
  }

  // 6. Middle East / British format: DD/MM/YYYY
  const dmyMatch = str.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  if (dmyMatch) {
    const p1 = parseInt(dmyMatch[1], 10);
    const p2 = parseInt(dmyMatch[2], 10);
    const y = dmyMatch[3];
    let d = p1;
    let m = p2;
    if (p1 <= 12 && p2 > 12) {
      m = p1;
      d = p2;
    }
    const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return isPlausibleFiscalDate(iso) ? iso : '';
  }

  // 7. Short 2-digit year format: DD/MM/YY
  const dmyShortMatch = str.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2})$/);
  if (dmyShortMatch) {
    const p1 = parseInt(dmyShortMatch[1], 10);
    const p2 = parseInt(dmyShortMatch[2], 10);
    let yr = parseInt(dmyShortMatch[3], 10);
    yr = yr < 50 ? 2000 + yr : 1900 + yr;
    let d = p1;
    let m = p2;
    if (p1 <= 12 && p2 > 12) {
      m = p1;
      d = p2;
    }
    const iso = `${yr}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return isPlausibleFiscalDate(iso) ? iso : '';
  }

  // 8. General Date parsing fallback anchored to Asia/Kuwait
  const parsed = Date.parse(str);
  if (!isNaN(parsed)) {
    const iso = getKuwaitTodayISO(new Date(parsed));
    return isPlausibleFiscalDate(iso) ? iso : '';
  }

  // 9. Fallback split
  const cleanPart = str.split(/[ T]/)[0];
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleanPart) && isPlausibleFiscalDate(cleanPart)) {
    return cleanPart;
  }

  return '';
};

/**
 * Validates whether an arbitrary cell or value looks like a valid date representation
 */
export const isValidDateLike = (val: any): boolean => {
  if (val === null || val === undefined || val === '') return false;
  if (val instanceof Date) return !isNaN(val.getTime());
  if (typeof val === 'number') {
    return (val >= 1000 && val <= 100000) || val > 1000000000;
  }
  if (typeof val === 'string') {
    const s = val.trim();
    if (!s) return false;
    // Pure numeric Excel serial
    if (/^\d{4,5}(\.\d+)?$/.test(s)) {
      const num = parseFloat(s);
      return num >= 1000 && num <= 100000;
    }
    // Formats with separators
    if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/.test(s)) return true;
    if (/^\d{1,2}[-/.]\d{1,2}[-/.]\d{4}/.test(s)) return true;
    if (/^[٠-٩]{4}[-/.]/.test(s) || /^[٠-٩]{1,2}[-/.]/.test(s)) return true;
    const p = Date.parse(s);
    if (!isNaN(p)) {
      const y = new Date(p).getFullYear();
      return y >= 1990 && y <= 2100;
    }
  }
  return false;
};

/**
 * Formats a number to KWD standard (3 decimal places)
 */
export const formatKWD = (amount: number | string | undefined | null): string => {
  if (amount === undefined || amount === null) return '0.000';
  const value = typeof amount === 'string' ? parseFloat(amount) : amount;
  if (isNaN(value)) return '0.000';
  return value.toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
};

/**
 * Formats a number with a sign for financial statements
 */
export const formatFinancialAmount = (amount: number | string | undefined | null): string => {
  if (amount === undefined || amount === null) return '0.000';
  const value = typeof amount === 'string' ? parseFloat(amount) : amount;
  if (isNaN(value)) return '0.000';
  
  const formatted = Math.abs(value).toFixed(3);
  
  if (value > 0) return `+${formatted}`;
  if (value < 0) return `-${formatted}`;
  return formatted;
};

/**
 * Advanced Arabic text normalizer for smooth, lightning-fast, and forgiving search queries
 */
export const normalizeArabicSearch = (text: string | number | undefined | null): string => {
  if (text === undefined || text === null) return '';
  let str = String(text).toLowerCase().trim();

  // Convert Arabic-Indic (Eastern Arabic) digits to Western digits: ٠-٩ -> 0-9
  const arabicDigits = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
  const persianDigits = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
  for (let i = 0; i < 10; i++) {
    str = str.replace(new RegExp(arabicDigits[i], 'g'), String(i));
    str = str.replace(new RegExp(persianDigits[i], 'g'), String(i));
  }

  // Remove Arabic diacritics / Tashkeel & Tatweel (kashida)
  str = str.replace(/[\u064B-\u065F\u0670\u0640]/g, '');

  // Normalize Alef variations (إ, أ, آ, ٱ, ا -> ا)
  str = str.replace(/[إأآٱ]/g, 'ا');

  // Normalize Taa Marbouta / Haa (ة -> ه)
  str = str.replace(/ة/g, 'ه');

  // Normalize Yaa / Alef Maqsoura / Hamza on Nabira (ي, ى, ئ -> ي)
  str = str.replace(/[ىئ]/g, 'ي');

  // Normalize Hamza on Waw (ؤ -> و)
  str = str.replace(/ؤ/g, 'و');

  // Remove common punctuation and collapse spaces
  str = str.replace(/[-_.,/\\()[\]{}#@!?:;"'«»]/g, ' ').replace(/\s+/g, ' ').trim();

  return str;
};

export const normalizeArabic = normalizeArabicSearch;

/**
 * Smooth multi-keyword search matcher across multiple fields
 * Returns true if ALL keywords in query exist in ANY of the target fields.
 */
export const isArabicSearchMatch = (query: string, ...targets: (string | number | undefined | null)[]): boolean => {
  if (!query || !query.trim()) return true;

  const normalizedQuery = normalizeArabicSearch(query);
  const queryTokens = normalizedQuery.split(' ').filter(token => token.length > 0);

  if (queryTokens.length === 0) return true;

  // Build a single unified searchable text from all targets
  const combinedTargetText = targets
    .map(t => {
      if (t === undefined || t === null) return '';
      if (typeof t === 'number') {
        return `${t} ${t.toFixed(3)} ${t.toFixed(2)}`;
      }
      return String(t);
    })
    .join(' ');

  const normalizedTarget = normalizeArabicSearch(combinedTargetText);

  // Every token from the search query must be present in the normalized target text
  return queryTokens.every(token => normalizedTarget.includes(token));
};

/**
 * Determines if a transaction row is a transfer type or custody movement
 */
export const isTransferType = (type: string, category?: string, description?: string): boolean => {
  const combined = `${type || ''} ${category || ''} ${description || ''}`.toLowerCase();
  return (
    combined.includes('transfer') || 
    combined.includes('تحويل') || 
    combined.includes('تغذية عهدة') ||
    combined.includes('تسليم عهدة') ||
    combined.includes('استلام عهدة') ||
    combined.includes('تحويل مالي') ||
    combined.includes('نقل عهدة')
  );
};

/**
 * Determines if a transaction row is an income type
 */
export const isIncomeType = (type: string, category?: string, description?: string): boolean => {
  if (isTransferType(type, category, description)) return false;
  const combined = `${type || ''} ${category || ''} ${description || ''}`.toLowerCase();
  return (
    combined.includes('income') || 
    combined.includes('إيراد') || 
    combined.includes('ايراد') || 
    combined.includes('مبيعات') || 
    combined.includes('توريد') || 
    combined.includes('وارد') || 
    combined.includes('إيداع') ||
    combined.includes('ايداع') ||
    combined.includes('تغذية')
  );
};

/**
 * Resolves direction for custody transfer rows, including Google Sheets `action: 'report'`
 * rows where Apps Script flattens `type` to `'Expense'` and keeps `category: 'Transfer'`
 * with direction encoded in `description`/`branch` (`من: ...` vs `إلى: ...`).
 */
export const resolveTransferDirection = (
  type: string = '',
  category: string = '',
  description: string = '',
  branch: string = ''
): 'in' | 'out' | null => {
  const t = String(type || '').trim().toLowerCase();
  const c = String(category || '').trim().toLowerCase();
  const d = String(description || '').trim();
  const b = String(branch || '').trim();

  if (t === 'transfer-in' || t === 'تحويل وارد') return 'in';
  if (t === 'transfer-out' || t === 'تحويل صادر') return 'out';

  const isTransferRow =
    c === 'transfer' ||
    t === 'transfer' ||
    t === 'تحويل' ||
    t === 'تحويل مالي' ||
    t === 'نقل عهدة' ||
    c.includes('تحويل عهدة') ||
    c.includes('تحويل مالي') ||
    c.includes('نقل عهدة') ||
    c.includes('تغذية عهدة') ||
    c.includes('استلام عهدة') ||
    c.includes('تسليم عهدة');

  if (!isTransferRow) return null;

  if (
    /^[إا]لى\s*:/i.test(d) ||
    /^[إا]لى\s*:/i.test(b) ||
    /صادر\s*(?:إلى|الى|الي)/i.test(c) ||
    c.includes('تسليم عهدة')
  ) {
    return 'out';
  }

  if (
    /^من\s*:/i.test(d) ||
    /^من\s*:/i.test(b) ||
    /وارد\s*من/i.test(c) ||
    c.includes('تغذية عهدة') ||
    c.includes('استلام عهدة')
  ) {
    return 'in';
  }

  // Legacy unlabelled transfer leg (e.g. #1787 paired with receiver "من:" leg)
  return 'out';
};

/**
 * Single source of truth for classifying cash-inflow vs cash-outflow when explicit
 * `income`/`expense` columns are not supplied.
 */
export const isIncomingTransactionRow = (
  type: string = '',
  category: string = '',
  description: string = '',
  branch: string = ''
): boolean => {
  const transferDir = resolveTransferDirection(type, category, description, branch);
  if (transferDir !== null) return transferDir === 'in';

  const t = String(type || '').trim();
  const tLower = t.toLowerCase();
  const c = String(category || '').trim();

  if (
    tLower === 'settlement' ||
    t === 'سداد' ||
    t === 'سداد مستحقات' ||
    t === 'سداد مشتريات' ||
    t === 'صرف عهدة'
  ) {
    return false;
  }

  if (
    tLower === 'income' ||
    t === 'إيراد' ||
    t === 'ايراد' ||
    t === 'مبيعات' ||
    t === 'توريد' ||
    t === 'إيداع' ||
    t === 'ايداع' ||
    t === 'تغذية عهدة' ||
    t === 'تغذيه عهده' ||
    t === 'رصيد افتتاحي' ||
    t === 'رصيد إفتتاحي' ||
    t === 'قبض' ||
    t === 'مقبوضات'
  ) {
    return true;
  }

  if (/رصيد\s*[إاأ]فتتاحي|رصيد\s*سابق|رصيد\s*[أا]ول\s*المدة/i.test(`${t} ${c}`)) {
    return true;
  }

  // Explicit Expense rows must NOT flip to income due to incidental description words
  if (tLower === 'expense' || t === 'مصروف' || t === 'مصروفات' || t === 'صرف' || t === 'مشتريات') {
    return false;
  }

  return isIncomeType(t, c, description);
};

/**
 * Determines if a transaction row is an expense type
 */
export const isExpenseType = (type: string, category?: string, description?: string): boolean => {
  if (isTransferType(type, category, description)) return false;
  const combined = `${type || ''} ${category || ''} ${description || ''}`.toLowerCase();
  return (
    combined.includes('expense') || 
    combined.includes('صرف') || 
    combined.includes('مصروف') || 
    combined.includes('سحب') || 
    combined.includes('مشتريات') ||
    combined.includes('شراء')
  );
};

/**
 * Determines if a transaction row is an unpaid accrual or credit purchase (does NOT deduct from cash box)
 * CRITICAL PRECISION: Must ONLY return true if the transaction is explicitly an unpaid credit obligation.
 * Normal cash expenses mentioning "مورد" (vendor) or "مستحقات" (employee dues) or "صيانة" are REAL CASH EXPENSES
 * and MUST deduct from the cash balance!
 */
export const isAccrualType = (type?: string, category?: string, description?: string): boolean => {
  const typeStr = String(type || '').trim().toLowerCase();
  const catStr = String(category || '').trim();
  const descStr = String(description || '').trim();
  const text = `${typeStr} ${catStr} ${descStr}`;

  // 1. Explicit formal tag generated by system/TransactionForm: [مستحق/آجل] or [آجل] or [التزام آجل] or [غير مدفوع]
  if (/\[(مستحق\/آجل|آجل|اجل|التزام آجل|فاتورة آجلة|غير مدفوع|غير مسدد|شراء آجل)\]/i.test(descStr)) {
    return true;
  }

  // 2. Explicit accrual type or category
  if (typeStr === 'accrual' || typeStr === 'آجل' || typeStr === 'اجل' || typeStr === 'مشتريات آجلة' || typeStr === 'مصاريف مستحقة') {
    return true;
  }
  if (/مشتريات آجلة|مصاريف آجلة|\(آجل\/مستحق\)|\(آجل\)|\(غير مسدد\)/i.test(catStr)) {
    return true;
  }

  // 3. If it's a cash settlement / payment (سداد / تسوية ديون / دفع كاش), cash definitely moved!
  if (/سداد|تسوية|دفع كاش|دفع نقد|دفعة نقدية|صرف كاش/i.test(text)) {
    return false;
  }

  // 4. Description explicitly states it is on credit and unpaid (e.g. "على الحساب ولم يسدد" or "بالأجل غير مدفوع")
  if (/(\bعلى الحساب\b|\bبالأجل\b|\bبالاجل\b).*(لم يسدد|غير مدفوع|غير مسدد)/i.test(descStr)) {
    return true;
  }

  return false;
};

/**
 * Classifies a transaction into standard accounting operation types:
 * - مبيعات
 * - مشتريات
 * - مصاريف
 * - مشتريات آجلة
 * - مصاريف مستحقة
 * - سداد مستحقات
 * - تحويل مالي
 * - إغلاق وتصفية صندوق
 */
export const isSettlementTransactionType = (
  type?: string,
  category: string = '',
  description: string = ''
): boolean => {
  const typeStr = String(type || '').trim();
  if (/^settlement$/i.test(typeStr)) return true;
  const combined = `${typeStr} ${category || ''} ${description || ''}`;
  if (/ACCRUAL_REF:/i.test(description)) return true;
  if (/سداد.*(مستحق|آجل|اجل|دين|دائن|مورد|التزام)|سداد مشتريات|تسوية التزامات|سداد آجل|سداد مستحقات/i.test(combined)) {
    return true;
  }
  return false;
};

export const isExcludedFromOperatingExpense = (
  type?: string,
  category: string = '',
  description: string = ''
): boolean => {
  if (isTransferType(type || '', category, description)) return true;
  if (isSettlementTransactionType(type, category, description)) return true;
  const combined = `${type || ''} ${category || ''} ${description || ''}`;
  if (combined.includes('إغلاق صندوق') || combined.includes('تصفية صندوق') || combined.includes('تسوية رصيد') || combined.includes('إغلاق عهدة')) {
    return true;
  }
  return false;
};

export const getAccountingOperationType = (
  type: string, 
  category: string = '', 
  description: string = '', 
  income: number = 0, 
  _expense: number = 0
): string => {
  const combined = `${type} ${category} ${description}`;
  
  if (isTransferType(type, category, description)) {
    return 'تحويل مالي';
  }

  if (combined.includes('إغلاق صندوق') || combined.includes('تصفية صندوق') || combined.includes('تسوية رصيد') || combined.includes('إغلاق عهدة')) {
    return 'إغلاق وتصفية صندوق';
  }

  if (income > 0 || isIncomeType(type, category, description)) {
    return 'مبيعات';
  }

  if (isSettlementTransactionType(type, category, description)) {
    return 'سداد مستحقات';
  }

  const isAccrual = isAccrualType(type, category, description);
  const isPurchase = category.includes('مشتريات') || category.includes('شراء') || combined.toLowerCase().includes('purchase') || description.includes('شراء');

  if (isPurchase) {
    return isAccrual ? 'مشتريات آجلة' : 'مشتريات';
  } else {
    return isAccrual ? 'مصاريف مستحقة' : 'مصاريف';
  }
};

/**
 * Matches branch names accurately with Arabic normalization and prefix stripping
 */
export const matchBranch = (rowBranch: string, selectedBranch: string): boolean => {
  if (!selectedBranch || selectedBranch === 'All' || selectedBranch === 'الكل' || selectedBranch === 'كافة الفروع' || selectedBranch === 'كل الفروع') {
    return true;
  }
  if (!rowBranch) return false;

  const normalize = (str: string) => 
    normalizeArabicSearch(str).replace(/^فرع\s+/, '');

  const cleanRow = normalize(rowBranch);
  const cleanSel = normalize(selectedBranch);

  return cleanRow === cleanSel || cleanRow.includes(cleanSel) || cleanSel.includes(cleanRow);
};

export interface NormalizedReportRow {
  id: string | number | null;
  date: string;
  employee: string;
  branch: string;
  department?: string | null;
  type: string;
  category: string;
  income: number;
  expense: number;
  amount: number;
  description: string;
  related_id?: string;
  relatedId?: string;
  targetMonth: string;
  rawBalance: number;
  raw: any;
}

export interface RowCashFlow {
  incomeFils: number;
  expenseFils: number;
  cashExpenseFils: number;
  unpaidAccrualFils: number;
  netCashFils: number;
  isAccrual: boolean;
  opType: string;
}

/**
 * Universally calculates exact cash flow impact for any transaction row
 * Single Source of Truth for cash balances across Server, Client, and Reports
 */
export const calculateRowCashFlow = (row: {
  type?: string;
  category?: string;
  description?: string;
  branch?: string;
  income?: number | string;
  expense?: number | string;
  amount?: number | string;
  amountFils?: number;
}): RowCashFlow => {
  const typeStr = String(row.type || '');
  const catStr = String(row.category || '');
  const descStr = String(row.description || '');
  const branchStr = String(row.branch || '');

  let rawInc = parseFloat(String(row.income || 0)) || 0;
  let rawExp = parseFloat(String(row.expense || 0)) || 0;
  const rawAmt = parseFloat(String(row.amount || 0)) || 0;

  if (rawInc === 0 && rawExp === 0 && rawAmt > 0) {
    if (isIncomingTransactionRow(typeStr, catStr, descStr, branchStr)) {
      rawInc = rawAmt;
    } else {
      rawExp = rawAmt;
    }
  }

  const incomeFils = toFils(rawInc);
  const expenseFils = toFils(rawExp);
  const isAccrual = isAccrualType(typeStr, catStr, descStr);
  const cashExpenseFils = isAccrual ? 0 : expenseFils;
  const unpaidAccrualFils = isAccrual ? expenseFils : 0;
  const netCashFils = incomeFils - cashExpenseFils;
  const opType = getAccountingOperationType(typeStr, catStr, descStr, rawInc, rawExp);

  return {
    incomeFils,
    expenseFils,
    cashExpenseFils,
    unpaidAccrualFils,
    netCashFils,
    isAccrual,
    opType
  };
};

/**
 * Accurately extracts From/To party names for custody-to-custody transfers without fabricating bank/sales receipts.
 */
export const extractTransferParties = (
  description: string,
  category: string,
  currentEmployee: string,
  isIncoming: boolean
): { fromWhom: string; toWhom: string } => {
  const desc = (description || '').trim();
  const cat = (category || '').trim();
  const emp = (currentEmployee || '').trim();

  let fromWhom = isIncoming ? 'عهدة مُحوِّلة (غير محددة)' : (emp || 'عهدة مُحوِّلة');
  let toWhom = isIncoming ? (emp || 'عهدة مستلِمة') : 'عهدة مستلِمة (غير محددة)';

  if (!desc && !cat) {
    return { fromWhom, toWhom };
  }

  // Check for 'من ... إلى ...' pattern
  const fromToMatch = desc.match(/من\s+([^إالي,،–\-]+?)(?:\s+(?:إلى|الي|لـ|لصالح)\s+([^,،–\-\n]+))?$/i) ||
                      desc.match(/من\s+([^\s,،]+(?:\s+[^\s,،]+)?)\s+(?:إلى|الي|لـ|لصالح)\s+([^\s,،]+(?:\s+[^\s,،]+)?)/i);

  if (fromToMatch) {
    if (fromToMatch[1]) {
      const cleanSender = fromToMatch[1].replace(/عهدة|حساب|الموظف|الأستاذ|السيد/g, '').trim();
      if (cleanSender) fromWhom = cleanSender;
    }
    if (fromToMatch[2]) {
      const cleanReceiver = fromToMatch[2].replace(/عهدة|حساب|الموظف|الأستاذ|السيد/g, '').trim();
      if (cleanReceiver) toWhom = cleanReceiver;
    }
    return { fromWhom, toWhom };
  }

  // Check category patterns like 'صادر إلى X' or 'وارد من Y'
  const catToMatch = cat.match(/صادر\s*(?:إلى|الي)\s+([^)]+)/i);
  if (catToMatch && catToMatch[1]) {
    const clean = catToMatch[1].replace(/عهدة|حساب|الموظف/g, '').trim();
    if (clean) toWhom = clean;
  }
  const catFromMatch = cat.match(/وارد\s*من\s+([^)]+)/i);
  if (catFromMatch && catFromMatch[1]) {
    const clean = catFromMatch[1].replace(/عهدة|حساب|الموظف/g, '').trim();
    if (clean) fromWhom = clean;
  }

  // Check for individual 'من' match
  const fromMatch = desc.match(/من\s+([^إالي,،–\-\n\d]+)/i);
  if (fromMatch && fromMatch[1]) {
    const clean = fromMatch[1].replace(/عهدة|حساب|الموظف|الأستاذ|السيد/g, '').trim();
    if (clean && !clean.startsWith('تاريخ') && !clean.startsWith('مبلغ') && !clean.startsWith('قيمة')) {
      fromWhom = clean;
    }
  }

  // Check for individual 'إلى' or 'الي' or 'لـ' match
  const toMatch = desc.match(/(?:إلى|الي|لـ|لصالح|للموظف)\s+([^,،–\-\n\d]+)/i);
  if (toMatch && toMatch[1]) {
    const clean = toMatch[1].replace(/عهدة|حساب|الموظف|الأستاذ|السيد/g, '').trim();
    if (clean && !clean.startsWith('تاريخ') && !clean.startsWith('مبلغ') && !clean.startsWith('قيمة')) {
      toWhom = clean;
    }
  }

  if (desc.includes('رصيد افتتاحي') || desc.includes('رصيد سابق') || cat.includes('رصيد افتتاحي')) {
    fromWhom = 'رصيد افتتاحي مدور';
  }

  return { fromWhom, toWhom };
};

/**
 * Normalizes any string representation of a month into standard YYYY-MM
 */
export const normalizeMonthKey = (val: any): string => {
  if (!val) return '';
  let str = String(val).trim();
  if (!str || str === '-' || str === 'null' || str === 'undefined') return '';

  // Arabic / Persian digits to 0-9
  const arabicDigits = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
  const persianDigits = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
  for (let i = 0; i < 10; i++) {
    str = str.replace(new RegExp(arabicDigits[i], 'g'), String(i));
    str = str.replace(new RegExp(persianDigits[i], 'g'), String(i));
  }
  str = str.replace(/^["'\[\]]+|["'\[\]]+$/g, '').trim();

  // YYYY-MM or YYYY/MM or YYYY.MM
  let m = str.match(/^(\d{4})[-/.](\d{1,2})$/);
  if (m) {
    const y = m[1];
    const mo = parseInt(m[2], 10);
    if (mo >= 1 && mo <= 12) {
      return `${y}-${String(mo).padStart(2, '0')}`;
    }
  }

  // MM-YYYY or MM/YYYY or MM.YYYY
  m = str.match(/^(\d{1,2})[-/.](\d{4})$/);
  if (m) {
    const y = m[2];
    const mo = parseInt(m[1], 10);
    if (mo >= 1 && mo <= 12) {
      return `${y}-${String(mo).padStart(2, '0')}`;
    }
  }

  // ISO date YYYY-MM-DD
  m = str.match(/^(\d{4})[-/.](\d{1,2})[-/.]\d{1,2}/);
  if (m) {
    const y = m[1];
    const mo = parseInt(m[2], 10);
    if (mo >= 1 && mo <= 12) {
      return `${y}-${String(mo).padStart(2, '0')}`;
    }
  }

  // DD/MM/YYYY
  m = str.match(/^\d{1,2}[-/.](\d{1,2})[-/.](\d{4})/);
  if (m) {
    const y = m[2];
    const mo = parseInt(m[1], 10);
    if (mo >= 1 && mo <= 12) {
      return `${y}-${String(mo).padStart(2, '0')}`;
    }
  }

  return '';
};

/**
 * Extracts and standardizes target/due month from explicit values, transaction description,
 * or category.
 */
export const extractTargetMonth = (
  explicitVal?: any,
  description?: string,
  category?: string
): string => {
  // 1. Explicit targetMonth value
  if (explicitVal) {
    const norm = normalizeMonthKey(explicitVal);
    if (norm) return norm;
  }

  const text = `${description || ''} ${category || ''}`.trim();
  if (!text) return '';

  // Arabic month names mapping
  const arabicMonths: Record<string, string> = {
    'يناير': '01',
    'فبراير': '02',
    'مارس': '03',
    'أبريل': '04',
    'ابريل': '04',
    'مايو': '05',
    'يونيو': '06',
    'يوليو': '07',
    'أغسطس': '08',
    'اغسطس': '08',
    'سبتمبر': '09',
    'أكتوبر': '10',
    'اكتوبر': '10',
    'نوفمبر': '11',
    'ديسمبر': '12'
  };

  // Pattern 1: [تخص شهر YYYY-MM] or تخص شهر YYYY-MM or يخص شهر ... or عن شهر ... or استحقاق شهر ...
  const m1 = text.match(/(?:تخص|يخص|عن|استحقاق|تاريخ\s+الاستحقاق|سداد\s+مستحقات\/آجل\s+سابق\s*-\s*تخص)\s*(?:شهر)?\s*[:=\-]?\s*(\d{4}[-/.]\d{1,2})/i);
  if (m1) {
    const norm = normalizeMonthKey(m1[1]);
    if (norm) return norm;
  }

  // Pattern 2: تخص شهر MM-YYYY or عن شهر MM/YYYY
  const m2 = text.match(/(?:تخص|يخص|عن|استحقاق)\s*(?:شهر)?\s*[:=\-]?\s*(\d{1,2}[-/.]\d{4})/i);
  if (m2) {
    const norm = normalizeMonthKey(m2[1]);
    if (norm) return norm;
  }

  // Pattern 3: تاريخ الاستحقاق: YYYY-MM-DD or DD-MM-YYYY
  const m3 = text.match(/(?:تاريخ\s*الاستحقاق|الاستحقاق)\s*[:=\-]\s*(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4})/i);
  if (m3) {
    const norm = normalizeMonthKey(m3[1]);
    if (norm) return norm;
  }

  // Pattern 4: Tag brackets [2026-05] or [2026/05]
  const m4 = text.match(/\[(\d{4}[-/.]\d{1,2})\]/);
  if (m4) {
    const norm = normalizeMonthKey(m4[1]);
    if (norm) return norm;
  }

  // Pattern 5: Arabic month name: e.g. "شهر مايو 2026" or "مايو 2026"
  const m5 = text.match(/(?:شهر\s+)?(يناير|فبراير|مارس|أبريل|ابريل|مايو|يونيو|يوليو|أغسطس|اغسطس|سبتمبر|أكتوبر|اكتوبر|نوفمبر|ديسمبر)\s*(?:لسنة\s*|\s*\/|\s+)?(\d{4})/i);
  if (m5 && arabicMonths[m5[1]]) {
    return `${m5[2]}-${arabicMonths[m5[1]]}`;
  }

  return '';
};

/**
 * Returns the effective due month for a transaction (YYYY-MM).
 * In accrual accounting:
 * - If the transaction has an explicit targetMonth (e.g. rent of June paid in May), returns targetMonth.
 * - Otherwise, returns the transaction's occurrence date month.
 * This guarantees that NO expenses are ever dropped or omitted ("دون حذف").
 */
export const getEffectiveDueMonth = (row: { targetMonth?: string; date?: string; description?: string; category?: string }): string => {
  const explicit = extractTargetMonth(row.targetMonth, row.description, row.category);
  if (explicit) return explicit;
  const normDate = normalizeExcelDate(row.date);
  if (normDate && normDate.length >= 7) {
    return normDate.slice(0, 7);
  }
  return 'غير محدد';
};

/**
 * Formats a YYYY-MM string into an elegant Arabic title (e.g. 2026-05 -> "مايو 2026")
 */
export const formatMonthLabelAr = (monthStr: string): string => {
  if (!monthStr || monthStr === 'غير محدد') return 'غير محدد';
  const parts = monthStr.split('-');
  if (parts.length < 2) return monthStr;
  const monthNum = parseInt(parts[1], 10);
  const arabicMonths = [
    'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
    'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'
  ];
  const name = arabicMonths[monthNum - 1] || parts[1];
  return `${name} ${parts[0]} (${monthStr})`;
};

/**
 * Universal, ultra-robust parser for any report row format (GAS Object or Array tuple)
 */
export const parseReportRow = (row: any): NormalizedReportRow => {
  if (!row) {
    return {
      id: null,
      date: '',
      employee: 'عام',
      branch: 'المركز الرئيسي',
      type: '',
      category: 'عام',
      income: 0,
      expense: 0,
      amount: 0,
      description: '-',
      targetMonth: '',
      rawBalance: 0,
      raw: row
    };
  }

  const safeText = (val: any, fallback: string = ''): string => {
    if (val === undefined || val === null) return fallback;
    try {
      return String(val);
    } catch {
      return fallback;
    }
  };
  const safeNum = (val: any): number => {
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    if (val === undefined || val === null || val === '') return 0;
    try {
      const cleaned = String(val)
        .replace(/[,٬\s]/g, '')
        .replace(/د\.?ك/g, '')
        .replace(/kwd/gi, '')
        .trim();
      const n = parseFloat(cleaned);
      return Number.isFinite(n) ? n : 0;
    } catch {
      return 0;
    }
  };

  // 1. If it's a JavaScript Object (returned by modern GAS script, raw sheet map, or Firebase)
  if (typeof row === 'object' && row !== null && !Array.isArray(row)) {
    const rawAmt = safeNum(row.amount ?? row.Amount ?? row['المبلغ (د.ك)'] ?? row['المبلغ']);
    let inc = safeNum(row.income ?? row.Income ?? row.in ?? row['الوارد'] ?? row['المقبوضات']);
    let exp = safeNum(row.expense ?? row.Expense ?? row.out ?? row['المنصرف'] ?? row['المدفوعات']);
    const typeStr = safeText(row.type ?? row.Type ?? row['النوع']).trim();
    const catStr = safeText(row.category ?? row.Category ?? row.cat ?? row['البند والتصنيف'] ?? row['التصنيف'] ?? row['البند'], 'عام').trim() || 'عام';
    const descStr = safeText(row.description ?? row.Description ?? row.desc ?? row.notes ?? row.details ?? row['الملاحظات والبيان'] ?? row['البيان'] ?? row['الملاحظات'], '-');
    const empStr = safeText(row.employee ?? row.Employee ?? row.emp ?? row.user ?? row['الموظف / الصندوق'] ?? row['الموظف'] ?? row['الصندوق'], 'عام').trim();
    const branchStr = safeText(row.branch ?? row.Branch ?? row.location ?? row['الفرع'], 'المركز الرئيسي').trim();
    const relatedIdStr = safeText(
      row.related_id ?? row.Related_ID ?? row.relatedId ?? row.RelatedId ?? row.ref ?? row.reference ?? row['المرجع'],
      ''
    ).trim();

    const transferDir = resolveTransferDirection(typeStr, catStr, descStr, branchStr);
    const normalizedTypeStr = transferDir === 'in'
      ? 'Transfer-In'
      : transferDir === 'out'
      ? 'Transfer-Out'
      : (typeStr || (inc > 0 ? 'إيراد' : 'مصروف'));

    // If inc and exp were not explicitly provided, calculate them from amount and canonical direction
    if (inc === 0 && exp === 0 && rawAmt > 0) {
      if (isIncomingTransactionRow(typeStr, catStr, descStr, branchStr)) {
        inc = rawAmt;
      } else {
        exp = rawAmt;
      }
    }

    const finalAmount = rawAmt > 0 ? rawAmt : (inc > 0 ? inc : exp);
    const unifiedDate = normalizeExcelDate(row.date ?? row.Date ?? row['التاريخ'] ?? row['تاريخ'] ?? row.time ?? row.timestamp ?? row.Timestamp);
    const targetMonthVal = extractTargetMonth(
      row.targetMonth ?? row.BudgetMonth ?? row.budgetMonth ?? row.budget_month ?? row.month ?? row.target_month ?? row.dueMonth,
      descStr,
      catStr
    );

    return {
      id: row.id ?? row.ID ?? row.rowId ?? row.rowIndex ?? null,
      date: unifiedDate,
      employee: empStr || 'عام',
      branch: branchStr || 'المركز الرئيسي',
      department: (row.department ?? row.Department) ? safeText(row.department ?? row.Department).trim() : null,
      type: normalizedTypeStr,
      category: catStr,
      income: inc,
      expense: exp,
      amount: finalAmount,
      description: descStr,
      related_id: relatedIdStr,
      relatedId: relatedIdStr,
      targetMonth: targetMonthVal,
      rawBalance: safeNum(row.balance ?? row.Balance),
      raw: row
    };
  }

  // 2. If it's an Array
  if (Array.isArray(row)) {
    // Check if row[1] is a Date: Format [0:id, 1:date, 2:type/branch, 3:category, 4:employee/description, 5:amount/income, 6:description/expense, ...]
    const isMainSheetWithId = isValidDateLike(row[1]) && (row.length <= 10 || !isValidDateLike(row[0]));

    if (isMainSheetWithId) {
      const idVal = row[0];
      const dateVal = normalizeExcelDate(row[1]);
      
      // Could be Employee Sheet format: [id, date, branch, category, description, income, expense, balance, targetMonth, name]
      // OR Main Sheet format: [id, date, type, category, employee, amount, description, branch]
      const isEmployeeSheetFormat = (typeof row[5] === 'number' || !isNaN(parseFloat(row[5]))) &&
                                    (typeof row[6] === 'number' || !isNaN(parseFloat(row[6]))) &&
                                    row.length >= 7;

      if (isEmployeeSheetFormat && row.length >= 8 && typeof row[2] === 'string' && typeof row[4] === 'string' && isNaN(parseFloat(row[2]))) {
        const branchVal = String(row[2] || 'المركز الرئيسي').trim();
        const catVal = String(row[3] || 'عام');
        const descVal = String(row[4] || '-');
        const inc = parseFloat(row[5]) || 0;
        const exp = parseFloat(row[6]) || 0;
        const bal = parseFloat(row[7]) || 0;
        const possibleTargetMonth = row.length > 8 ? row[8] : '';
        const empVal = row.length > 9 ? String(row[9] || 'عام').trim() : 'عام';
        const typeVal = inc > 0 ? 'إيراد' : 'مصروف';
        const amtVal = inc > 0 ? inc : exp;
        const targetMonthVal = extractTargetMonth(possibleTargetMonth, descVal, catVal);

        return {
          id: idVal,
          date: dateVal,
          employee: empVal,
          branch: branchVal,
          type: typeVal,
          category: catVal,
          income: inc,
          expense: exp,
          amount: amtVal,
          description: descVal,
          targetMonth: targetMonthVal,
          rawBalance: bal,
          raw: row
        };
      }

      const typeVal = String(row[2] || '');
      const catVal = String(row[3] || 'عام');
      const empVal = String(row[4] || 'عام').trim();
      const amtVal = parseFloat(row[5]) || 0;
      const descVal = String(row[6] || '-');
      const branchVal = String(row[7] || 'المركز الرئيسي').trim();
      const possibleTarget = row.length > 8 ? row[8] : '';

      let inc = 0;
      let exp = 0;
      const transferDir = resolveTransferDirection(typeVal, catVal, descVal, branchVal);
      const normalizedTypeVal = transferDir === 'in'
        ? 'Transfer-In'
        : transferDir === 'out'
        ? 'Transfer-Out'
        : typeVal;
      if (isIncomingTransactionRow(typeVal, catVal, descVal, branchVal)) {
        inc = amtVal;
      } else {
        exp = amtVal;
      }

      const targetMonthVal = extractTargetMonth(possibleTarget, descVal, catVal);

      return {
        id: idVal,
        date: dateVal,
        employee: empVal,
        branch: branchVal,
        type: normalizedTypeVal,
        category: catVal,
        income: inc,
        expense: exp,
        amount: amtVal,
        description: descVal,
        targetMonth: targetMonthVal,
        rawBalance: 0,
        raw: row
      };
    }

    // Check if row[0] is Date and row[1] is a transaction Type: [0:date, 1:type, 2:category, 3:employee, 4:amount, 5:description, 6:branch]
    const isMainSheetWithoutId = isValidDateLike(row[0]) &&
                                 row.length <= 8 &&
                                 typeof row[1] === 'string' &&
                                 (row[1].includes('مصروف') || row[1].includes('إيراد') || row[1].includes('Expense') || row[1].includes('Income') || row[1].includes('تحويل'));

    if (isMainSheetWithoutId) {
      const dateVal = normalizeExcelDate(row[0]);
      const typeVal = String(row[1] || '');
      const catVal = String(row[2] || 'عام');
      const empVal = String(row[3] || 'عام').trim();
      const amtVal = parseFloat(row[4]) || 0;
      const descVal = String(row[5] || '-');
      const branchVal = String(row[6] || 'المركز الرئيسي').trim();

      let inc = 0;
      let exp = 0;
      const transferDir = resolveTransferDirection(typeVal, catVal, descVal, branchVal);
      const normalizedTypeVal = transferDir === 'in'
        ? 'Transfer-In'
        : transferDir === 'out'
        ? 'Transfer-Out'
        : typeVal;
      if (isIncomingTransactionRow(typeVal, catVal, descVal, branchVal)) {
        inc = amtVal;
      } else {
        exp = amtVal;
      }

      const targetMonthVal = extractTargetMonth('', descVal, catVal);

      return {
        id: null,
        date: dateVal,
        employee: empVal,
        branch: branchVal,
        type: normalizedTypeVal,
        category: catVal,
        income: inc,
        expense: exp,
        amount: amtVal,
        description: descVal,
        targetMonth: targetMonthVal,
        rawBalance: 0,
        raw: row
      };
    }

    // Standard 10-column report tuple: [0:date, 1:emp, 2:branch, 3:type, 4:cat, 5:inc, 6:exp, 7:bal, 8:desc, 9:targetMonth, 10:id]
    const inc = parseFloat(row[5]) || 0;
    const exp = parseFloat(row[6]) || 0;
    const typeVal = String(row[3] || (inc > 0 ? 'إيراد' : 'مصروف'));
    const catVal = String(row[4] || 'عام');
    const descVal = row.length > 8 && row[8] !== undefined ? String(row[8]) : (typeof row[7] === 'string' ? String(row[7]) : '-');
    const amt = inc > 0 ? inc : exp;
    const dateVal = normalizeExcelDate(row[0]);
    const explicitTarget = row.length > 9 ? row[9] : '';
    const targetMonthVal = extractTargetMonth(explicitTarget, descVal, catVal);

    return {
      id: row.length > 10 ? row[10] : (row[0] && typeof row[0] === 'number' && !isValidDateLike(row[0]) ? row[0] : null),
      date: dateVal,
      employee: String(row[1] || 'عام').trim(),
      branch: String(row[2] || 'المركز الرئيسي').trim(),
      type: typeVal,
      category: catVal,
      income: inc,
      expense: exp,
      amount: amt,
      description: descVal,
      targetMonth: targetMonthVal,
      rawBalance: parseFloat(row[7]) || 0,
      raw: row
    };
  }

  return {
    id: null,
    date: '',
    employee: 'عام',
    branch: 'المركز الرئيسي',
    type: '',
    category: 'عام',
    income: 0,
    expense: 0,
    amount: 0,
    description: '-',
    related_id: '',
    relatedId: '',
    targetMonth: '',
    rawBalance: 0,
    raw: row
  };
};

/**
 * Safe per-row wrapper around parseReportRow so a single corrupt legacy row
 * can never abort parsing of an entire multi-thousand-row ledger response.
 */
export const safeParseReportRow = (row: any, rowIndex?: number): NormalizedReportRow | null => {
  if (row === null || row === undefined) return null;
  try {
    return parseReportRow(row);
  } catch (err) {
    console.warn(`[safeParseReportRow] Skipped malformed row${rowIndex !== undefined ? ` #${rowIndex}` : ''}:`, err);
    return null;
  }
};


