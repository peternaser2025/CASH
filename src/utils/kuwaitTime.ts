/**
 * Unified Timezone (Asia/Kuwait), Validation, Accounting Classification,
 * and Formatting Helpers for KWD Finance Pro
 */

export const KUWAIT_TIMEZONE = 'Asia/Kuwait';

/**
 * Returns today's date in YYYY-MM-DD anchored strictly to Asia/Kuwait (GMT+3).
 */
export function getKuwaitTodayISO(date: Date = new Date()): string {
  if (!(date instanceof Date) || isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: KUWAIT_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(date);
  } catch {
    try {
      const kwt = new Date(date.getTime() + 3 * 60 * 60 * 1000);
      if (isNaN(kwt.getTime())) return '';
      return kwt.toISOString().slice(0, 10);
    } catch {
      return '';
    }
  }
}

export function getKuwaitMonthStartISO(date: Date = new Date()): string {
  const today = getKuwaitTodayISO(date);
  return `${today.slice(0, 7)}-01`;
}

export function getKuwaitYearStartISO(date: Date = new Date()): string {
  const today = getKuwaitTodayISO(date);
  return `${today.slice(0, 4)}-01-01`;
}

export function getKuwaitYear(date: Date = new Date()): number {
  return parseInt(getKuwaitTodayISO(date).slice(0, 4), 10);
}

export function getKuwaitMonth(date: Date = new Date()): number {
  return parseInt(getKuwaitTodayISO(date).slice(5, 7), 10);
}

export function getKuwaitYearMonth(date: Date = new Date()): string {
  return getKuwaitTodayISO(date).slice(0, 7);
}

/**
 * Formats date/time in Arabic (Kuwait) using unified Latin digits and Asia/Kuwait TZ.
 */
export function formatKuwaitDateTime(val: Date | string | number = new Date()): string {
  const d = val instanceof Date ? val : new Date(val);
  if (isNaN(d.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat('ar-KW', {
      timeZone: KUWAIT_TIMEZONE,
      numberingSystem: 'latn',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    }).format(d);
  } catch {
    return getKuwaitTodayISO(d);
  }
}

/**
 * Safely formats a canonical metadata timestamp (preferring ISO 8601 `asOfIso`,
 * falling back to pre-formatted `asOfFallback` without throwing RangeError).
 */
export function formatSafeKuwaitLastUpdated(asOfIso?: string | null, asOfFallback?: string | null): string {
  const tryFormat = (raw?: string | null): string | null => {
    const val = String(raw || '').trim();
    if (!val) return null;
    const d = new Date(val);
    if (isNaN(d.getTime())) return null;
    try {
      return new Intl.DateTimeFormat('en-GB', {
        timeZone: KUWAIT_TIMEZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }).format(d);
    } catch {
      return getKuwaitTodayISO(d);
    }
  };

  return (
    tryFormat(asOfIso) ||
    tryFormat(asOfFallback) ||
    (String(asOfFallback || '').trim() || '—')
  );
}

export function formatKuwaitDateLabel(val: Date | string | number = new Date()): string {
  const d = val instanceof Date ? val : new Date(val);
  if (isNaN(d.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat('ar-KW', {
      timeZone: KUWAIT_TIMEZONE,
      numberingSystem: 'latn',
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(d);
  } catch {
    return getKuwaitTodayISO(d);
  }
}

/**
 * Checks if an ISO date (YYYY-MM-DD) is strictly after today's date in Asia/Kuwait.
 */
export function isFutureKuwaitDate(isoDate: string): boolean {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return false;
  return isoDate > getKuwaitTodayISO();
}

/**
 * Guards against epoch/invalid dates such as 1970-01-01 or 1899-12-30.
 */
export function isPlausibleFiscalDate(isoDate: string): boolean {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return false;
  const year = parseInt(isoDate.slice(0, 4), 10);
  return year >= 2000 && year <= 2099;
}

/**
 * Validates that an input number/string has at most 3 decimal places (1 KWD = 1,000 Fils).
 */
export function hasMaxThreeDecimals(value: string | number): boolean {
  const str = String(value ?? '').trim();
  if (!str) return false;
  if (!/^-?\d+(\.\d+)?$/.test(str)) return false;
  const parts = str.split('.');
  if (parts.length === 2 && parts[1].length > 3) return false;
  const num = Number(str);
  return Number.isFinite(num);
}

/**
 * Classifies whether a fund/account name represents a clearing/suspense/collection account
 * rather than a human employee custodian.
 */
export function isSuspenseAccountName(name: string | undefined | null): boolean {
  const normalized = String(name || '').trim().toLowerCase();
  if (!normalized) return false;
  return (
    normalized.includes('حساب وسيط') ||
    normalized.includes('مقبوضات') ||
    normalized.includes('حساب معلق') ||
    normalized.includes('حساب تسوية') ||
    normalized.includes('suspense') ||
    normalized.includes('clearing') ||
    normalized === 'إدارة' ||
    normalized === 'عام'
  );
}

/**
 * Splits custodian accounts into human Employee Custodies vs Clearing/Suspense accounts
 * (e.g. 'حساب وسيط/مقبوضات') and computes accurate positive liquidity totals.
 */
export function splitCustodiesAndSuspense<T extends { name: string; balance: number }>(balances: T[]) {
  const employeeCustodies: T[] = [];
  const suspenseFunds: T[] = [];

  let positiveLiquidityFils = 0;
  let negativeCustodyFils = 0;
  let netFils = 0;

  const roundKwd = (fils: number) => Math.round(fils) / 1000;
  const toFilsLocal = (v: number) => Math.round((Number(v) || 0) * 1000);

  for (const b of balances) {
    const fils = toFilsLocal(b.balance);
    const entry = { ...b, balance: roundKwd(fils) };
    netFils += fils;

    if (isSuspenseAccountName(entry.name)) {
      suspenseFunds.push(entry);
    } else {
      employeeCustodies.push(entry);
      if (fils > 0) {
        positiveLiquidityFils += fils;
      } else if (fils < 0) {
        negativeCustodyFils += Math.abs(fils);
      }
    }
  }

  return {
    employeeCustodies,
    suspenseFunds,
    totalPositiveLiquidityKWD: roundKwd(positiveLiquidityFils),
    totalNegativeCustodyKWD: roundKwd(negativeCustodyFils),
    netPositionKWD: roundKwd(netFils)
  };
}

/**
 * Safe percentage formatting that prevents dividing by zero or displaying 100% on 0 revenue.
 */
export function formatSafePercentage(numerator: number, denominator: number, decimals: number = 1): string {
  if (!Number.isFinite(denominator) || denominator <= 0) return '—';
  if (!Number.isFinite(numerator)) return '—';
  return `${((numerator / denominator) * 100).toFixed(decimals)}%`;
}

/**
 * Deduplicates master data records (branches, categories, vendors, employees) by ID or normalized name
 * for clean UI dropdowns/tables without altering or deleting any underlying sheet rows.
 */
export function dedupeMasterRecords<T extends { id?: string; name?: string }>(
  items: T[],
  idField?: keyof T
): T[] {
  const seen = new Map<string, T>();
  for (const item of items) {
    if (!item) continue;
    const rawId = idField && item[idField] ? String(item[idField]).trim() : (item.id ? String(item.id).trim() : '');
    const normName = String(item.name || '').trim().replace(/\s+/g, ' ').toLowerCase();
    const key = rawId || normName;
    if (!key) continue;
    if (!seen.has(key)) {
      seen.set(key, item);
    } else if (normName) {
      // Keep existing canonical spelling
      const existing = seen.get(key)!;
      if (!existing.name && item.name) {
        seen.set(key, item);
      }
    }
  }
  return Array.from(seen.values());
}

/**
 * Deduplicates simple string arrays using normalized Arabic/whitespace comparison, preserving first canonical spelling.
 */
export function dedupeStringList(items: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of items) {
    const clean = String(raw || '').trim().replace(/\s+/g, ' ');
    if (!clean) continue;
    const norm = clean
      .toLowerCase()
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/[ىئ]/g, 'ي');
    if (!seen.has(norm)) {
      seen.add(norm);
      result.push(clean);
    }
  }
  return result;
}
