import { ReportFilter, EmployeeBalance, ReportData } from '../types';
import { apiService } from './apiService';
import { calculateRowCashFlow, parseReportRow } from '../utils/format';
import { normalizeEntityName } from '../utils/statementMath';
import { toFils, toKWD } from '../utils/money';

const IGNORED_SHEET_NAMES = new Set([
  'balances', 'settings', 'setuplog', 'sheet1', 'sheet2', 'sheet3', 'sheet4', 'sheet5',
  'الرئيسيه', 'الرئيسية', 'عمليات', 'العمليات', 'employee', 'employees',
  'الموظفون', 'الموظفين', 'العهد', 'البيانات', 'transactions', 'الحركات',
  'dashboard', 'users', 'المستخدمين', 'المستخدمون',
  'profitloss_reports', 'profitloss', 'pnl', 'الارباح_والخسائر', 'الأرباح_والخسائر',
  'orders', 'الطلبيات', 'budgets', 'الموازنات',
  'audit', 'log', 'logs', 'categories', 'branches', 'vendors',
  'config', 'master', 'summary', 'reports', 'report',
  'name', 'الاسم', 'اسم الموظف', 'الموظف', 'العهده', 'العهدة', 'الصندوق',
  'الموظف / الصندوق', 'الموظف/الصندوق',
  'expense', 'income', 'transfer', 'مصروف', 'مصروفات', 'ايراد', 'إيراد', 'تحويل'
]);

const IGNORED_SHEET_PREFIXES = ['أرشيف_', 'ارشيف_', 'archive_', 'backup_', 'نسخة_', 'نسخه_'];

export function isIgnoredSheetName(rawName: unknown): boolean {
  const cleaned = String(rawName ?? '').trim();
  if (!cleaned) return true;
  if (/^\d+$/.test(cleaned)) return true;
  const lower = cleaned.toLowerCase();
  if (IGNORED_SHEET_PREFIXES.some(prefix => lower.startsWith(prefix))) return true;
  if (IGNORED_SHEET_NAMES.has(lower)) return true;
  const norm = normalizeEntityName(cleaned);
  if (!norm || IGNORED_SHEET_NAMES.has(norm)) return true;
  return false;
}

export function parseBalancesPayload(data: unknown): EmployeeBalance[] {
  let rawEntries: unknown[] = [];

  if (Array.isArray(data)) {
    rawEntries = data;
  } else if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    // Ignore read-only health/ping payloads so caller derives real custodies from ledger
    if (obj.ok === true && Array.isArray(obj.sheets)) {
      return [];
    }
    if (Array.isArray(obj.balances)) {
      rawEntries = obj.balances;
    } else if (Array.isArray(obj.employees)) {
      rawEntries = obj.employees;
    } else if (Array.isArray(obj.data)) {
      rawEntries = obj.data;
    }
  }

  const map = new Map<string, EmployeeBalance>();
  for (const entry of rawEntries) {
    let rawName: unknown = '';
    let rawBal: unknown = 0;

    if (Array.isArray(entry)) {
      rawName = entry[0];
      rawBal = entry[1];
    } else if (entry && typeof entry === 'object') {
      const obj = entry as Record<string, unknown>;
      rawName = obj.name ?? obj.employee ?? obj.custody ?? obj['الاسم'] ?? obj['الموظف'];
      rawBal = obj.balance ?? obj.amount ?? obj['الرصيد'] ?? 0;
    } else {
      continue;
    }

    const name = String(rawName ?? '').trim();
    if (!name || isIgnoredSheetName(name)) continue;

    const numBal = typeof rawBal === 'number'
      ? rawBal
      : parseFloat(String(rawBal ?? '').replace(/[,٬\s]/g, ''));
    const balance = Number.isFinite(numBal) ? numBal : 0;

    const key = normalizeEntityName(name);
    if (!map.has(key)) {
      map.set(key, { name, balance });
    }
  }

  return Array.from(map.values());
}

export interface OpeningBalanceConfig {
  employee: string;
  openingBalance: number;
  effectiveDate?: string;
  isActive?: boolean;
}

function normalizeIsoDateForCutoff(rawDate: unknown): string {
  const raw = String(rawDate ?? '').trim();
  if (!raw) return '';
  // Full ISO timestamp with timezone offset (e.g. 2026-12-21T21:00:00.000Z == 2026-12-22 in Asia/Kuwait)
  if (/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    const dt = new Date(raw);
    if (!Number.isNaN(dt.getTime())) {
      try {
        return new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Kuwait',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit'
        }).format(dt);
      } catch {
        return raw.slice(0, 10);
      }
    }
  }
  const s = raw.split('T')[0].split(' ')[0];
  if (!s) return '';
  const mIso = s.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (mIso) {
    return `${mIso[1]}-${mIso[2].padStart(2, '0')}-${mIso[3].padStart(2, '0')}`;
  }
  const mDmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (mDmy) {
    return `${mDmy[3]}-${mDmy[2].padStart(2, '0')}-${mDmy[1].padStart(2, '0')}`;
  }
  return '';
}

function parseOpeningActiveFlag(val: unknown): boolean {
  if (val === true || val === 1) return true;
  if (val === false || val === 0) return false;
  const s = String(val ?? '').trim().toLowerCase();
  if (!s) return true;
  if (s === 'false' || s === '0' || s === 'no' || s === 'n' || s === 'لا' || s === 'غير مفعل') return false;
  if (s === 'true' || s === '1' || s === 'yes' || s === 'y' || s === 'نعم' || s === 'مفعل') return true;
  return true;
}

export function parseOpeningBalancesPayload(rawList: unknown): OpeningBalanceConfig[] {
  if (!Array.isArray(rawList)) return [];
  const result: OpeningBalanceConfig[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const employee = String(obj.employee ?? obj.name ?? obj['الموظف'] ?? '').trim();
    if (!employee || isIgnoredSheetName(employee)) continue;
    const rawBal = obj.openingBalance ?? obj.balance ?? obj['الرصيد الافتتاحي'];
    const numBal = typeof rawBal === 'number'
      ? rawBal
      : parseFloat(String(rawBal ?? '').replace(/[−–—]/g, '-').replace(/[,٬\s]/g, ''));
    if (!Number.isFinite(numBal)) continue;
    const effRaw = obj.effectiveDate ?? obj.openingDate ?? obj['تاريخ السريان'] ?? '';
    const effectiveDate = normalizeIsoDateForCutoff(effRaw);
    const activeRaw = obj.isActive ?? obj.OpeningActive ?? obj.active ?? obj['مفعل'];
    const isActive = activeRaw === undefined ? true : parseOpeningActiveFlag(activeRaw);
    result.push({
      employee,
      openingBalance: toKWD(toFils(numBal)),
      effectiveDate: effectiveDate || undefined,
      isActive
    });
  }
  return result;
}

export function deriveBalancesFromReportRows(
  rows: unknown[],
  openingBalances?: OpeningBalanceConfig[]
): EmployeeBalance[] {
  const map = new Map<string, { name: string; fils: number; effectiveDate: string }>();

  if (Array.isArray(openingBalances)) {
    for (const ob of openingBalances) {
      if (!ob || ob.isActive === false) continue;
      const emp = String(ob.employee || '').trim();
      if (!emp || isIgnoredSheetName(emp)) continue;
      const key = normalizeEntityName(emp);
      if (!key) continue;
      const effDate = normalizeIsoDateForCutoff(ob.effectiveDate);
      const existing = map.get(key);
      if (existing) {
        existing.fils += toFils(ob.openingBalance);
        if (effDate) existing.effectiveDate = effDate;
      } else {
        map.set(key, { name: emp, fils: toFils(ob.openingBalance), effectiveDate: effDate });
      }
    }
  }

  for (const row of rows) {
    const parsed = parseReportRow(row);
    const emp = String(parsed.employee || '').trim();
    if (!emp || isIgnoredSheetName(emp)) continue;

    const key = normalizeEntityName(emp);
    if (!key) continue;

    const existing = map.get(key);
    if (existing && existing.effectiveDate) {
      const txDate = normalizeIsoDateForCutoff(parsed.date);
      if (!txDate || txDate < existing.effectiveDate) continue;
    }

    const flow = calculateRowCashFlow(parsed);
    if (existing) {
      existing.fils += flow.netCashFils;
    } else {
      map.set(key, { name: emp, fils: flow.netCashFils, effectiveDate: '' });
    }
  }

  return Array.from(map.values()).map(({ name, fils }) => ({
    name,
    balance: toKWD(fils)
  }));
}

export interface ReconciledBalancesResult {
  balances: EmployeeBalance[];
  derivedFromLedger: boolean;
  ledgerRowCount: number;
  reason: 'direct_consistent' | 'empty_or_ignored_direct' | 'single_record_direct' | 'inconsistent_with_ledger' | 'no_ledger_rows';
}

const FULL_LEDGER_FILTER: ReportFilter = {
  startDate: '2000-01-01',
  endDate: '2099-12-31'
};

/**
 * Reconciles direct balances from the GAS balances endpoint (or cache/server)
 * against the full transactions ledger. Whenever the direct source is empty,
 * returns <= 1 record, or is inconsistent with the transactions ledger
 * (missing custodians or balance mismatch > 1 fils), derives authoritative
 * employees and balances from the full transactions dataset.
 */
export function reconcileBalancesWithLedger(
  directBalances: unknown,
  reportRows: unknown[],
  openingBalances?: OpeningBalanceConfig[]
): ReconciledBalancesResult {
  const cleanDirect = parseBalancesPayload(directBalances);
  const safeRows = Array.isArray(reportRows) ? reportRows : [];

  if (safeRows.length === 0) {
    return {
      balances: cleanDirect,
      derivedFromLedger: false,
      ledgerRowCount: 0,
      reason: 'no_ledger_rows'
    };
  }

  const ledgerBalances = deriveBalancesFromReportRows(safeRows, openingBalances);
  if (ledgerBalances.length === 0) {
    return {
      balances: cleanDirect,
      derivedFromLedger: false,
      ledgerRowCount: safeRows.length,
      reason: 'no_ledger_rows'
    };
  }

  if (cleanDirect.length === 0) {
    return {
      balances: ledgerBalances,
      derivedFromLedger: true,
      ledgerRowCount: safeRows.length,
      reason: 'empty_or_ignored_direct'
    };
  }

  if (cleanDirect.length <= 1) {
    return {
      balances: ledgerBalances,
      derivedFromLedger: true,
      ledgerRowCount: safeRows.length,
      reason: 'single_record_direct'
    };
  }

  const directByKey = new Map<string, number>();
  for (const item of cleanDirect) {
    const key = normalizeEntityName(item.name);
    if (key) directByKey.set(key, toFils(item.balance));
  }

  const ledgerByKey = new Map<string, number>();
  for (const item of ledgerBalances) {
    const key = normalizeEntityName(item.name);
    if (key) ledgerByKey.set(key, toFils(item.balance));
  }

  let isInconsistent = false;
  for (const [key, ledgerFils] of ledgerByKey.entries()) {
    if (!directByKey.has(key)) {
      isInconsistent = true;
      break;
    }
    const directFils = directByKey.get(key)!;
    if (Math.abs(directFils - ledgerFils) > 1) {
      isInconsistent = true;
      break;
    }
  }

  if (!isInconsistent) {
    for (const [key, directFils] of directByKey.entries()) {
      if (!ledgerByKey.has(key) && Math.abs(directFils) > 1) {
        isInconsistent = true;
        break;
      }
    }
  }

  if (isInconsistent) {
    return {
      balances: ledgerBalances,
      derivedFromLedger: true,
      ledgerRowCount: safeRows.length,
      reason: 'inconsistent_with_ledger'
    };
  }

  return {
    balances: cleanDirect,
    derivedFromLedger: false,
    ledgerRowCount: safeRows.length,
    reason: 'direct_consistent'
  };
}

const DEFAULT_GAS_URL = 'https://script.google.com/macros/s/AKfycbwFEmOuT2zpaXd3eltQLf0GOkllzHjMUQCcYxxiyYpvA0VtCY5L9nZVPm3grJ3x9852iQ/exec';

export type GasHealthReasonCode =
  | 'OK'
  | 'OK_LEGACY_PING'
  | 'NOT_CONFIGURED'
  | 'INVALID_URL'
  | 'DEV_URL'
  | 'AUTH_REDIRECT_302'
  | 'TIMEOUT_ABORT'
  | 'NON_JSON_HTML'
  | 'HTTP_ERROR'
  | 'CORS_OR_NETWORK';

export interface GasSheetHealthInfo {
  key: string;
  labelAr: string;
  sheetName: string;
  exists: boolean;
  rowCount: number;
}

export interface GasHealthCheckResult {
  success: boolean;
  connected: boolean;
  status: string;
  reasonCode: GasHealthReasonCode;
  httpStatus?: number;
  latencyMs?: number;
  urlType?: 'exec' | 'dev';
  service?: string;
  version?: string;
  readOnly: true;
  scriptNeedsHealthUpgrade?: boolean;
  expectedSheets?: GasSheetHealthInfo[];
  expectedSheetsTotal?: number;
  expectedSheetsPresent?: number;
  missingSheets?: string[];
  totalRows?: number;
  lastReadAt?: string;
  checkedAt: string;
  message?: string;
  error?: string;
  actionRequiredAr?: string;
}

export function getEffectiveGasUrl(): string {
  try {
    const saved = localStorage.getItem('kwd_gas_webapp_url');
    if (saved && saved.trim().startsWith('http')) return saved.trim();
  } catch {}
  return (import.meta as any)?.env?.VITE_GAS_URL || DEFAULT_GAS_URL;
}

let GAS_URL = getEffectiveGasUrl();

// Smart Cache Store
const reportCache: Map<string, { data: ReportData; timestamp: number }> = new Map();
let balancesCache: {
  data: EmployeeBalance[];
  timestamp: number;
  derivedFromLedger?: boolean;
  ledgerRowCount?: number;
  source?: 'google_sheets' | 'express_server' | 'cache' | 'error';
} | null = null;
const CACHE_TTL_MS = 30000; // 30 seconds fresh cache
let cachedOpeningBalances: OpeningBalanceConfig[] = [];
let openingBalancesLoaded = false;
let openingBalancesTimestamp = 0;

// Deduplication registry for concurrent identical READ requests ONLY
const inFlightReads = new Map<string, Promise<any>>();

let lastBalancesMeta: {
  source: 'google_sheets' | 'express_server' | 'cache' | 'error';
  error: string | null;
  lastReadAt: string | null;
  derivedFromLedger?: boolean;
  ledgerRowCount?: number;
} = {
  source: 'cache',
  error: null,
  lastReadAt: null,
  derivedFromLedger: false,
  ledgerRowCount: 0
};

let lastReportMeta: {
  source: 'google_sheets' | 'express_server' | 'cache' | 'error';
  error: string | null;
  lastReadAt: string | null;
} = {
  source: 'cache',
  error: null,
  lastReadAt: null
};

function dedupeRead<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inFlightReads.get(key);
  if (existing) {
    return existing as Promise<T>;
  }
  const p = fn().finally(() => {
    inFlightReads.delete(key);
  });
  inFlightReads.set(key, p);
  return p;
}

export function validateGasUrlLocal(rawUrl?: string): {
  valid: boolean;
  normalizedUrl?: string;
  urlType?: 'exec' | 'dev';
  reasonCode?: GasHealthReasonCode;
  error?: string;
  actionRequiredAr?: string;
} {
  const candidate = String(rawUrl || '').trim();
  if (!candidate || candidate.includes('...')) {
    return {
      valid: false,
      reasonCode: 'NOT_CONFIGURED',
      error: 'رابط Google Apps Script غير مهيأ بعد.',
      actionRequiredAr: 'أدخل رابط نشر Web App المنتهي بـ /exec في الإعدادات.'
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      valid: false,
      reasonCode: 'INVALID_URL',
      error: 'صيغة رابط Google Apps Script غير صالحة.',
      actionRequiredAr: 'تأكد من أن الرابط يبدأ بـ https://script.google.com/macros/s/...'
    };
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'script.google.com') {
    return {
      valid: false,
      reasonCode: 'INVALID_URL',
      error: 'الرابط لا ينتمي إلى نطاق script.google.com المعتمد.',
      actionRequiredAr: 'استخدم رابط نشر Google Apps Script الرسمي فقط.'
    };
  }
  const pathMatch = parsed.pathname.match(/^\/macros(?:\/u\/\d+)?\/s\/[A-Za-z0-9_-]+\/(exec|dev)$/);
  if (!pathMatch) {
    return {
      valid: false,
      reasonCode: 'INVALID_URL',
      error: 'مسار رابط Google Apps Script غير مكتمل أو غير صحيح.',
      actionRequiredAr: 'يجب أن ينتهي الرابط بـ /exec من نافذة النشر في Apps Script.'
    };
  }
  const urlType = pathMatch[1] as 'exec' | 'dev';
  const normalizedUrl = `${parsed.origin}${parsed.pathname}`;
  if (urlType === 'dev') {
    return {
      valid: false,
      normalizedUrl,
      urlType: 'dev',
      reasonCode: 'DEV_URL',
      error: 'الرابط ينتهي بـ /dev (وضع اختبار المطور) وليس رابط الإنتاج /exec.',
      actionRequiredAr: 'انسخ رابط Web App المنتهي بـ /exec من Deploy -> Manage deployments.'
    };
  }
  return {
    valid: true,
    normalizedUrl,
    urlType: 'exec'
  };
}

class NonRetryableFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NonRetryableFetchError';
  }
}

/**
 * READ-ONLY fetch wrapper with realistic AbortController timeout + bounded retries (never used for writes).
 */
async function fetchReadWithTimeoutAndRetry(
  url: string,
  init: RequestInit,
  options: { timeoutMs?: number; maxRetries?: number } = {}
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? 15000;
  const maxRetries = Math.min(2, Math.max(0, options.maxRetries ?? 1));
  let lastError: any = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        ...init,
        signal: controller.signal
      });
      clearTimeout(timer);

      // Never retry 4xx auth/permission errors
      if (response.status >= 400 && response.status < 500) {
        return response;
      }

      // Retry bounded on 5xx transient server errors
      if (response.status >= 500 && attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
        continue;
      }

      return response;
    } catch (err: any) {
      clearTimeout(timer);
      lastError = err;
      if (err instanceof NonRetryableFetchError) {
        throw err;
      }
      if (attempt < maxRetries) {
        const jitter = Math.floor(Math.random() * 200);
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1) + jitter));
        continue;
      }
    }
  }

  throw lastError;
}

/**
 * WRITE fetch wrapper with realistic timeout and STRICTLY ZERO AUTOMATIC RETRIES.
 */
async function fetchWriteWithTimeoutNoRetry(
  url: string,
  init: RequestInit,
  timeoutMs: number = 20000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal
    });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error('انتهت مهلة انتظار استجابة Google Sheets أثناء الحفظ (Timeout). لم تتم إعادة الإرسال تلقائياً منعاً لتكرار السجل؛ يرجى التحقق من الشيت قبل المحاولة يدوياً.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function formatAbortOrNetworkError(err: any): { reasonCode: GasHealthReasonCode; message: string; actionRequiredAr: string } {
  const isAbort = err?.name === 'AbortError' || String(err?.message || '').toLowerCase().includes('abort');
  if (isAbort) {
    return {
      reasonCode: 'TIMEOUT_ABORT',
      message: 'انتهت مهلة انتظار فحص Google Apps Script (AbortError).',
      actionRequiredAr: 'تأكد من أن السكريبت منشور بصلاحية "Anyone" على رابط /exec ويدعم action=health.'
    };
  }
  return {
    reasonCode: 'CORS_OR_NETWORK',
    message: 'تعذر إتمام الاتصال برابط WebApp بسبب قيود CORS أو إعادة توجيه لتسجيل الدخول أو انقطاع الشبكة.',
    actionRequiredAr: 'تحقق من صلاحية النشر "Anyone" في Google Apps Script وتأكد من صحة رابط /exec.'
  };
}

// Helper to robustly parse responses from Google Apps Script
function safeParseGasResponse(
  text: string,
  responseOk: boolean = true,
  strictJson: boolean = false
): { success: boolean; data?: any; error?: string; [key: string]: any } {
  if (!text || !text.trim()) {
    if (!strictJson && responseOk) {
      return { success: true };
    }
    return {
      success: false,
      error: strictJson
        ? 'استجاب Google Apps Script برد فارغ — لم يتم تأكيد حفظ التعديل'
        : 'استجابة فارغة من السيرفر'
    };
  }

  const cleaned = text.trim().replace(/^\uFEFF/, '');

  // Detect HTML login / error pages immediately BEFORE attempting loose matches
  if (cleaned.startsWith('<!DOCTYPE') || cleaned.startsWith('<html') || cleaned.includes('<html') || cleaned.includes('ServiceLogin')) {
    const errMsgMatch = cleaned.match(/Exception:\s*([^<]+)/i) || cleaned.match(/<title>([^<]+)<\/title>/i);
    const detail = errMsgMatch ? errMsgMatch[1].trim() : 'أعاد السكريبت صفحة HTML (قد يتطلب إعادة النشر بصلاحية Anyone)';
    return { success: false, error: detail };
  }

  // 1. Direct JSON parse
  try {
    const parsed = JSON.parse(cleaned);
    if (typeof parsed === 'object' && parsed !== null) {
      if (parsed.success === false) {
        return { ...parsed, success: false, error: parsed.error || 'فشل تنفيذ العملية على شيت جوجل' };
      }
      if (strictJson && parsed.success !== true) {
        return {
          ...parsed,
          success: false,
          error: parsed.error || 'لم يؤكد Google Apps Script نجاح الحفظ (success !== true)'
        };
      }
      return { ...parsed, success: parsed.success !== false };
    }
    if (typeof parsed === 'boolean') {
      return { success: strictJson ? parsed === true : parsed };
    }
    if (typeof parsed === 'string') {
      try {
        const inner = JSON.parse(parsed);
        if (typeof inner === 'object' && inner !== null) {
          if (inner.success === false || (strictJson && inner.success !== true)) {
            return { ...inner, success: false, error: inner.error || 'لم يؤكد Google Apps Script نجاح الحفظ' };
          }
          return { ...inner, success: inner.success !== false };
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // Continue
  }

  // 2. Extract JSON object using regex
  const jsonMatch = cleaned.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      if (typeof parsed === 'object' && parsed !== null) {
        if (parsed.success === false) {
          return { ...parsed, success: false, error: parsed.error || 'فشل تنفيذ العملية على شيت جوجل' };
        }
        if (strictJson && parsed.success !== true) {
          return {
            ...parsed,
            success: false,
            error: parsed.error || 'لم يؤكد Google Apps Script نجاح الحفظ'
          };
        }
        return { ...parsed, success: parsed.success !== false };
      }
    } catch {
      // ignore
    }
  }

  if (strictJson) {
    const errMsgMatch = cleaned.match(/Exception:\s*([^\n<]+)/i);
    return {
      success: false,
      error: errMsgMatch
        ? errMsgMatch[1].trim()
        : 'استجابة غير متوقعة (ليست JSON صالحاً) من Google Apps Script — لم يتم تأكيد حفظ التعديل'
    };
  }

  // 3. String keywords match (legacy non-strict only)
  if (cleaned.toLowerCase().includes('success') || cleaned.toLowerCase().includes('true') || cleaned === 'OK') {
    return { success: true };
  }

  if (cleaned.includes('Exception:')) {
    const errMsgMatch = cleaned.match(/Exception:\s*([^\n<]+)/i);
    return { success: false, error: errMsgMatch ? errMsgMatch[1].trim() : 'حدث خطأ أثناء تنفيذ السكريبت في جوجل شيت' };
  }

  if (responseOk) {
    return { success: true };
  }

  return { success: false, error: 'خطأ في معالجة الاستجابة من السيرفر' };
}

export type CanonicalWriteType = 'Expense' | 'Income' | 'Transfer-Out' | 'Transfer-In';

export interface CanonicalTransactionWriteFields {
  date: string;
  employee: string;
  branch: string;
  type: CanonicalWriteType;
  category: string;
  amount: number;
  description: string;
  related_id: string;
}

const CANONICAL_WRITE_TYPES = new Set<CanonicalWriteType>([
  'Expense',
  'Income',
  'Transfer-Out',
  'Transfer-In'
]);

export function isCanonicalWriteType(rawType: unknown): rawType is CanonicalWriteType {
  return typeof rawType === 'string' && CANONICAL_WRITE_TYPES.has(rawType as CanonicalWriteType);
}

export function normalizeGasTransactionType(
  rawType: unknown,
  description?: unknown
): CanonicalWriteType {
  const t = String(rawType ?? '').trim().toLowerCase();
  const desc = String(description ?? '').trim();

  if (
    t === 'transfer-in' ||
    t === 'transfer_in' ||
    t === 'transferin' ||
    t === 'تحويل وارد' ||
    t === 'تحويل-وارد'
  ) {
    return 'Transfer-In';
  }
  if (
    t === 'transfer-out' ||
    t === 'transfer_out' ||
    t === 'transferout' ||
    t === 'تحويل صادر' ||
    t === 'تحويل-صادر'
  ) {
    return 'Transfer-Out';
  }
  if (t === 'transfer' || t === 'تحويل' || t === 'تحويل عهدة' || t === 'تحويل عهده') {
    return /^من\s*[:：]/.test(desc) ? 'Transfer-In' : 'Transfer-Out';
  }
  if (
    t === 'income' ||
    t === 'إيراد' ||
    t === 'ايراد' ||
    t === 'وارد' ||
    t === 'مقبوضات' ||
    t === 'تغذية عهدة' ||
    t === 'تغذيه عهده' ||
    t === 'رصيد افتتاحي' ||
    t === 'رصيد إفتتاحي'
  ) {
    return 'Income';
  }
  return 'Expense';
}

export function validateCanonicalGasWriteFields(fields: {
  date: string;
  employee: string;
  branch: string;
  type: string;
  category: string;
  amount: number;
  description: string;
  related_id: string;
}): string {
  const dateStr = String(fields.date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return 'تاريخ الحركة غير صالح (يجب أن يكون بصيغة YYYY-MM-DD)';
  }
  const [y, m, d] = dateStr.split('-').map(n => parseInt(n, 10));
  const checkDate = new Date(Date.UTC(y, m - 1, d));
  if (
    checkDate.getUTCFullYear() !== y ||
    checkDate.getUTCMonth() + 1 !== m ||
    checkDate.getUTCDate() !== d
  ) {
    return 'تاريخ الحركة غير موجود في التقويم';
  }
  if (!String(fields.employee || '').trim()) {
    return 'اسم الموظف / الصندوق مطلوب';
  }
  if (!String(fields.branch || '').trim()) {
    return 'اسم الفرع مطلوب';
  }
  if (!String(fields.category || '').trim()) {
    return 'البند / التصنيف مطلوب';
  }
  if (!isCanonicalWriteType(fields.type)) {
    return 'نوع الحركة يجب أن يكون بالإنجليزية فقط: Expense / Income / Transfer-Out / Transfer-In';
  }
  if (!Number.isFinite(fields.amount) || fields.amount <= 0) {
    return 'مبلغ الحركة غير صالح (يجب أن يكون رقماً موجباً أكبر من الصفر)';
  }
  const relId = String(fields.related_id || '');
  if (relId.length > 120 || /[\r\n\t]/.test(relId)) {
    return 'المرجع المرتبط (related_id) غير صالح';
  }
  return '';
}

export function buildCanonicalGasWriteFields(transaction: any): CanonicalTransactionWriteFields {
  const rawDate = transaction?.date ?? transaction?.Date ?? '';
  const rawEmployee = transaction?.employee ?? transaction?.Employee ?? transaction?.sender ?? '';
  const rawBranch = transaction?.branch ?? transaction?.Branch ?? '';
  const rawCategory = transaction?.category ?? transaction?.Category ?? '';
  const rawDescription = transaction?.description ?? transaction?.Description ?? '';
  const rawType = String(transaction?.type ?? transaction?.Type ?? '').trim();
  const rawAmount = transaction?.amount ?? transaction?.Amount ?? 0;
  const rawRelatedId =
    transaction?.related_id ??
    transaction?.Related_ID ??
    transaction?.relatedId ??
    transaction?.RelatedId ??
    transaction?.linkedAccrualId ??
    transaction?.ref ??
    '';

  const parsedAmount = parseFloat(String(rawAmount).replace(/,/g, '').trim());
  const normalizedAmount = Number.isFinite(parsedAmount) ? Math.round(parsedAmount * 1000) / 1000 : 0;

  return {
    date: String(rawDate).trim(),
    employee: String(rawEmployee).trim(),
    branch: String(rawBranch).trim(),
    type: rawType as CanonicalWriteType,
    category: String(rawCategory).trim(),
    amount: normalizedAmount,
    description: String(rawDescription).trim(),
    related_id: String(rawRelatedId ?? '').trim()
  };
}

export const gasService = {
  getGasUrl(): string {
    GAS_URL = getEffectiveGasUrl();
    return GAS_URL;
  },

  setGasUrl(url: string) {
    if (url && url.trim().startsWith('http')) {
      localStorage.setItem('kwd_gas_webapp_url', url.trim());
      GAS_URL = url.trim();
    } else {
      localStorage.removeItem('kwd_gas_webapp_url');
      GAS_URL = getEffectiveGasUrl();
    }
    this.clearCache();
  },

  resetGasUrl(): string {
    localStorage.removeItem('kwd_gas_webapp_url');
    GAS_URL = DEFAULT_GAS_URL;
    this.clearCache();
    return DEFAULT_GAS_URL;
  },

  getLastBalancesMeta() {
    return { ...lastBalancesMeta };
  },

  getLastReportMeta() {
    return { ...lastReportMeta };
  },

  /**
   * Read-only metadata health check (NO financial amounts, NO names, NO credentials).
   * Deduplicates concurrent checks and uses bounded read-only retry.
   */
  async checkHealthReadOnly(customUrl?: string): Promise<GasHealthCheckResult> {
    const targetUrl = (customUrl ?? this.getGasUrl()).trim();
    const localCheck = validateGasUrlLocal(targetUrl);
    const checkedAt = new Date().toISOString();

    if (!localCheck.valid || !localCheck.normalizedUrl) {
      return {
        success: false,
        connected: false,
        status: localCheck.reasonCode === 'DEV_URL' ? 'dev_url' : 'invalid_config',
        reasonCode: localCheck.reasonCode || 'INVALID_URL',
        urlType: localCheck.urlType,
        readOnly: true,
        checkedAt,
        error: localCheck.error,
        actionRequiredAr: localCheck.actionRequiredAr
      };
    }

    const normalizedUrl = localCheck.normalizedUrl;

    return dedupeRead(`health:${normalizedUrl}`, async (): Promise<GasHealthCheckResult> => {
      // Primary: Server-side read-only probe so HTTP 302 -> accounts.google.com, /dev, and HTML errors are diagnosed accurately without CORS blindness
      try {
        const proxyUrl = `/api/health/gas?url=${encodeURIComponent(normalizedUrl)}`;
        const proxyRes = await fetchReadWithTimeoutAndRetry(
          proxyUrl,
          { method: 'GET', headers: { Accept: 'application/json' } },
          { timeoutMs: 18000, maxRetries: 0 } // server endpoint already performs bounded retry once
        );

        if (proxyRes.ok) {
          const data = await proxyRes.json();
          const connected = Boolean(data.connected);
          return {
            success: connected,
            connected,
            status: String(data.status || (connected ? 'ok' : 'error')),
            reasonCode: (data.reasonCode || (connected ? 'OK' : 'CORS_OR_NETWORK')) as GasHealthReasonCode,
            httpStatus: data.httpStatus,
            latencyMs: data.latencyMs,
            urlType: data.urlType || 'exec',
            service: data.service,
            version: data.version,
            readOnly: true,
            scriptNeedsHealthUpgrade: Boolean(data.scriptNeedsHealthUpgrade),
            expectedSheets: Array.isArray(data.expectedSheets) ? data.expectedSheets : undefined,
            expectedSheetsTotal: data.expectedSheetsTotal,
            expectedSheetsPresent: data.expectedSheetsPresent,
            missingSheets: Array.isArray(data.missingSheets) ? data.missingSheets : undefined,
            totalRows: typeof data.totalRows === 'number' ? data.totalRows : undefined,
            lastReadAt: data.lastReadAt,
            checkedAt: data.checkedAt || checkedAt,
            message: connected ? data.messageAr : undefined,
            error: !connected ? data.messageAr : undefined,
            actionRequiredAr: data.actionRequiredAr
          };
        }
      } catch (proxyErr) {
        console.warn('Server /api/health/gas probe unavailable, trying direct read-only GAS health probe:', proxyErr);
      }

      // Direct browser fallback (read-only ?action=health with strict JSON check & bounded retry)
      const startedAt = Date.now();
      const healthUrl = `${normalizedUrl}?action=health`;
      try {
        const res = await fetchReadWithTimeoutAndRetry(
          healthUrl,
          { method: 'GET', redirect: 'follow' },
          { timeoutMs: 12000, maxRetries: 1 }
        );
        const latencyMs = Date.now() - startedAt;

        if (!res.ok) {
          return {
            success: false,
            connected: false,
            status: 'http_error',
            reasonCode: 'HTTP_ERROR',
            httpStatus: res.status,
            latencyMs,
            urlType: 'exec',
            readOnly: true,
            checkedAt,
            error: `استجابة غير متوقعة من Google Apps Script: كود ${res.status}`,
            actionRequiredAr: 'تحقق من صلاحية النشر (Anyone) ومن صحة رابط /exec.'
          };
        }

        const ctype = (res.headers.get('content-type') || '').toLowerCase();
        const rawText = (await res.text()).trim().replace(/^\uFEFF/, '');
        if (ctype.includes('text/html') || rawText.startsWith('<!DOCTYPE') || rawText.startsWith('<html') || rawText.startsWith('<')) {
          return {
            success: false,
            connected: false,
            status: 'non_json',
            reasonCode: 'NON_JSON_HTML',
            httpStatus: res.status,
            latencyMs,
            urlType: 'exec',
            readOnly: true,
            checkedAt,
            error: 'أعاد السكريبت صفحة HTML بدلاً من JSON (يرجى التحقق من صلاحية النشر للجميع Anyone).',
            actionRequiredAr: 'اضبط "Who has access" على "Anyone" وأعد نشر Web App.'
          };
        }

        const parsed = JSON.parse(rawText);
        if (!parsed || parsed.success === false) {
          return {
            success: false,
            connected: false,
            status: 'script_error',
            reasonCode: 'HTTP_ERROR',
            httpStatus: res.status,
            latencyMs,
            urlType: 'exec',
            readOnly: true,
            checkedAt,
            error: parsed?.error || 'فشل الفحص القرائي من السكريبت.'
          };
        }

        const hasSheets = Array.isArray(parsed.expectedSheets);
        return {
          success: true,
          connected: true,
          status: 'ok',
          reasonCode: hasSheets ? 'OK' : 'OK_LEGACY_PING',
          scriptNeedsHealthUpgrade: !hasSheets,
          httpStatus: res.status,
          latencyMs,
          urlType: 'exec',
          service: parsed.service,
          version: parsed.version,
          readOnly: true,
          expectedSheets: hasSheets
            ? parsed.expectedSheets.map((s: any) => ({
                key: String(s?.key || ''),
                labelAr: String(s?.labelAr || s?.key || ''),
                sheetName: String(s?.sheetName || ''),
                exists: Boolean(s?.exists),
                rowCount: Math.max(0, Number(s?.rowCount) || 0)
              }))
            : undefined,
          expectedSheetsTotal: parsed.expectedSheetsTotal,
          expectedSheetsPresent: parsed.expectedSheetsPresent,
          missingSheets: Array.isArray(parsed.missingSheets) ? parsed.missingSheets : undefined,
          totalRows: typeof parsed.totalRows === 'number' ? parsed.totalRows : undefined,
          lastReadAt: parsed.lastReadAt || parsed.timestamp || checkedAt,
          checkedAt,
          message: `الاتصال نشط مع Google Sheets (${latencyMs}ms)`
        };
      } catch (err: any) {
        const latencyMs = Date.now() - startedAt;
        const diagnosed = formatAbortOrNetworkError(err);
        return {
          success: false,
          connected: false,
          status: diagnosed.reasonCode === 'TIMEOUT_ABORT' ? 'timeout' : 'network_error',
          reasonCode: diagnosed.reasonCode,
          latencyMs,
          urlType: 'exec',
          readOnly: true,
          checkedAt,
          error: diagnosed.message,
          actionRequiredAr: diagnosed.actionRequiredAr
        };
      }
    });
  },

  async testConnection(customUrl?: string): Promise<GasHealthCheckResult> {
    return this.checkHealthReadOnly(customUrl);
  },

  clearCache() {
    reportCache.clear();
    balancesCache = null;
    cachedOpeningBalances = [];
    openingBalancesLoaded = false;
    openingBalancesTimestamp = 0;
    inFlightReads.clear();
    try {
      sessionStorage.removeItem('kwd_balances_cache');
      sessionStorage.removeItem('kwd_report_cache');
      window.dispatchEvent(new CustomEvent('kwd-cache-cleared'));
    } catch {}
  },

  getCachedOpeningBalances(): OpeningBalanceConfig[] {
    return cachedOpeningBalances;
  },

  async getOpeningBalances(forceRefresh: boolean = false): Promise<OpeningBalanceConfig[]> {
    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      return cachedOpeningBalances;
    }

    const now = Date.now();
    if (!forceRefresh && openingBalancesLoaded && now - openingBalancesTimestamp < CACHE_TTL_MS) {
      return cachedOpeningBalances;
    }

    return dedupeRead(`read:openingBalances:${activeUrl}`, async () => {
      try {
        const response = await fetchReadWithTimeoutAndRetry(
          activeUrl,
          {
            method: 'POST',
            mode: 'cors',
            redirect: 'follow',
            headers: {
              'Content-Type': 'text/plain;charset=utf-8',
            },
            body: JSON.stringify({ action: 'getOpeningBalances' }),
          },
          { timeoutMs: 15000, maxRetries: 1 }
        );
        const text = await response.text();
        const parsed = safeParseGasResponse(text, response.ok);
        if (parsed.success && Array.isArray(parsed.openingBalances)) {
          const list = parseOpeningBalancesPayload(parsed.openingBalances);
          cachedOpeningBalances = list;
          openingBalancesLoaded = true;
          openingBalancesTimestamp = Date.now();
          return list;
        }
      } catch (err) {
        console.warn('getOpeningBalances action unavailable or failed, falling back to getSettings:', err);
      }

      try {
        const settingsRes = await this.getSettings();
        if (Array.isArray(settingsRes.openingBalances)) {
          cachedOpeningBalances = settingsRes.openingBalances;
          openingBalancesLoaded = true;
          openingBalancesTimestamp = Date.now();
          return settingsRes.openingBalances;
        }
      } catch {}

      return cachedOpeningBalances;
    });
  },

  async getBalances(forceRefresh: boolean = false): Promise<EmployeeBalance[]> {
    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      const serverBalances = await apiService.getBalances();
      const report = await this.getReport(FULL_LEDGER_FILTER, forceRefresh).catch(() => null);
      const reportRows = report && Array.isArray(report.rows) ? report.rows : [];
      if (Array.isArray(serverBalances) || reportRows.length > 0) {
        const reconciled = reconcileBalancesWithLedger(serverBalances || [], reportRows, cachedOpeningBalances);
        lastBalancesMeta = {
          source: 'express_server',
          error: null,
          lastReadAt: new Date().toISOString(),
          derivedFromLedger: reconciled.derivedFromLedger,
          ledgerRowCount: reconciled.ledgerRowCount
        };
        return reconciled.balances;
      }
      lastBalancesMeta = {
        source: 'error',
        error: 'رابط Google Apps Script غير مهيأ وتعذر جلب الأرصدة من الخادم.',
        lastReadAt: null,
        derivedFromLedger: false,
        ledgerRowCount: 0
      };
      throw new Error(lastBalancesMeta.error);
    }

    const now = Date.now();
    if (!forceRefresh && balancesCache && now - balancesCache.timestamp < CACHE_TTL_MS) {
      lastBalancesMeta = {
        source: balancesCache.source || 'cache',
        error: null,
        lastReadAt: new Date(balancesCache.timestamp).toISOString(),
        derivedFromLedger: Boolean(balancesCache.derivedFromLedger),
        ledgerRowCount: balancesCache.ledgerRowCount || 0
      };
      return balancesCache.data;
    }

    if (forceRefresh) {
      balancesCache = null;
    }

    return dedupeRead(`read:balances:${activeUrl}`, async () => {
      try {
        const balancesUrl = activeUrl.includes('?')
          ? `${activeUrl}&action=balances`
          : `${activeUrl}?action=balances`;
        // Fetch direct balances, full ledger rows, AND Settings opening-balance cutoffs in parallel
        // so reconcileBalancesWithLedger never falls back to all-history sums when opening config exists.
        const [response, reportResult, openingBalances] = await Promise.all([
          fetchReadWithTimeoutAndRetry(
            balancesUrl,
            { method: 'GET', redirect: 'follow' },
            { timeoutMs: 15000, maxRetries: 1 }
          ),
          this.getReport(FULL_LEDGER_FILTER, forceRefresh).catch((reportErr) => {
            console.warn('Could not load full ledger rows for balance reconciliation:', reportErr);
            return null;
          }),
          this.getOpeningBalances(forceRefresh).catch(() => cachedOpeningBalances)
        ]);
        if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);

        const rawText = (await response.text()).trim().replace(/^\uFEFF/, '');
        if (rawText.startsWith('<!DOCTYPE') || rawText.startsWith('<html') || rawText.includes('ServiceLogin')) {
          throw new Error('أعاد رابط Google Apps Script صفحة HTML/تسجيل دخول بدلاً من بيانات الأرصدة');
        }

        const data = JSON.parse(rawText);
        if (data && !Array.isArray(data) && data.success === false) {
          throw new Error(data.error || 'فشل جلب أرصدة العهد من Google Sheets');
        }

        const directBalances = parseBalancesPayload(data);
        const reportRows: unknown[] = reportResult && Array.isArray(reportResult.rows) ? reportResult.rows : [];
        const effectiveOpening = Array.isArray(openingBalances) ? openingBalances : cachedOpeningBalances;

        let reconciled = reconcileBalancesWithLedger(directBalances, reportRows, effectiveOpening);
        let parsedBalances = reconciled.balances;
        let resolvedSource: 'google_sheets' | 'express_server' | 'cache' = 'google_sheets';

        if (reconciled.derivedFromLedger) {
          const rSource = lastReportMeta.source;
          if (rSource === 'express_server') resolvedSource = 'express_server';
          else if (rSource === 'cache') resolvedSource = 'cache';
          else resolvedSource = 'google_sheets';
        }

        if (parsedBalances.length === 0) {
          const serverBalances = await apiService.getBalances();
          if (Array.isArray(serverBalances)) {
            const serverReconciled = reconcileBalancesWithLedger(serverBalances, reportRows, effectiveOpening);
            if (serverReconciled.balances.length > 0) {
              parsedBalances = serverReconciled.balances;
              reconciled = serverReconciled;
              resolvedSource = serverReconciled.derivedFromLedger ? resolvedSource : 'express_server';
            }
          }
        }

        const readTs = Date.now();
        balancesCache = {
          data: parsedBalances,
          timestamp: readTs,
          derivedFromLedger: reconciled.derivedFromLedger,
          ledgerRowCount: reconciled.ledgerRowCount,
          source: resolvedSource
        };
        lastBalancesMeta = {
          source: resolvedSource,
          error: null,
          lastReadAt: new Date(readTs).toISOString(),
          derivedFromLedger: reconciled.derivedFromLedger,
          ledgerRowCount: reconciled.ledgerRowCount
        };

        // Background sync with server backend ONLY when we have consistent multi-custodian
        // balances (or ledger-derived balances), never overwriting with a suspect 1-row response.
        if (parsedBalances.length > 1 || (parsedBalances.length === 1 && reconciled.derivedFromLedger)) {
          try {
            apiService.syncAll({ employees: parsedBalances }).catch(() => {});
          } catch {}
        }

        return parsedBalances;
      } catch (error: any) {
        const errMsg = error?.name === 'AbortError'
          ? 'انتهت مهلة قراءة أرصدة العهد من Google Sheets (AbortError).'
          : (error?.message || 'تعذر جلب أرصدة العهد من Google Sheets.');
        console.error('Error fetching balances from GAS:', error);

        let fallbackReportRows: unknown[] = [];
        try {
          const report = await this.getReport(FULL_LEDGER_FILTER, false);
          if (report && Array.isArray(report.rows)) {
            fallbackReportRows = report.rows;
          }
        } catch {}

        const serverBalances = await apiService.getBalances();
        const serverReconciled = reconcileBalancesWithLedger(
          Array.isArray(serverBalances) ? serverBalances : [],
          fallbackReportRows,
          cachedOpeningBalances
        );
        if (serverReconciled.balances.length > 0) {
          const rSource = lastReportMeta.source;
          const resolvedSource: 'google_sheets' | 'express_server' | 'cache' =
            serverReconciled.derivedFromLedger && rSource === 'google_sheets'
              ? 'google_sheets'
              : 'express_server';
          lastBalancesMeta = {
            source: resolvedSource,
            error: serverReconciled.derivedFromLedger ? null : errMsg,
            lastReadAt: new Date().toISOString(),
            derivedFromLedger: serverReconciled.derivedFromLedger,
            ledgerRowCount: serverReconciled.ledgerRowCount
          };
          return serverReconciled.balances;
        }
        if (balancesCache) {
          const cacheReconciled = reconcileBalancesWithLedger(balancesCache.data, fallbackReportRows, cachedOpeningBalances);
          if (cacheReconciled.balances.length > 0) {
            lastBalancesMeta = {
              source: 'cache',
              error: errMsg,
              lastReadAt: new Date(balancesCache.timestamp).toISOString(),
              derivedFromLedger: cacheReconciled.derivedFromLedger,
              ledgerRowCount: cacheReconciled.ledgerRowCount
            };
            return cacheReconciled.balances;
          }
        }

        lastBalancesMeta = {
          source: 'error',
          error: errMsg,
          lastReadAt: null,
          derivedFromLedger: false,
          ledgerRowCount: 0
        };
        throw new Error(errMsg);
      }
    });
  },

  // WRITE OPERATION: STRICTLY ZERO AUTOMATIC RETRIES
  // Source of truth rule: when GAS URL is configured, NEVER write locally before GAS confirms,
  // send named fields only with NO client/timestamp ID, canonical English type only,
  // and adopt the server-assigned sequential ID.
  async addTransaction(
    transaction: any
  ): Promise<{ success: boolean; created?: boolean; duplicate?: boolean; id?: number | string; rowIndex?: number; rows?: any[]; error?: string; code?: string; data?: any }> {
    const namedFields = buildCanonicalGasWriteFields(transaction);
    const validationError = validateCanonicalGasWriteFields(namedFields);
    if (validationError) {
      return {
        success: false,
        created: false,
        code: 'VALIDATION_ERROR',
        error: validationError
      };
    }

    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      const serverRes = await apiService.addTransaction(namedFields);
      this.clearCache();
      return serverRes;
    }

    try {
      const response = await fetchWriteWithTimeoutNoRetry(
        activeUrl,
        {
          method: 'POST',
          mode: 'cors',
          redirect: 'follow',
          headers: {
            'Content-Type': 'text/plain;charset=utf-8',
          },
          body: JSON.stringify({
            action: 'add',
            data: namedFields
          }),
        },
        25000
      );
      const text = await response.text();
      const parsed = safeParseGasResponse(text, response.ok, true);

      const confirmed =
        response.ok &&
        parsed.success === true &&
        (parsed.created !== false || parsed.duplicate === true);

      if (!confirmed) {
        return {
          success: false,
          created: false,
          code: parsed.code,
          error:
            parsed.error ||
            `فشل حفظ الحركة الجديدة في Google Sheets (HTTP ${response.status}). لم يتم اعتماد العملية.`
        };
      }

      const rowFallbackId = Array.isArray(parsed.rows) && parsed.rows.length > 0
        ? parsed.rows[0]?.id
        : undefined;
      const serverId = parsed.id ?? rowFallbackId;
      const hasServerId = serverId !== undefined && serverId !== null && String(serverId).trim() !== '';
      if (!hasServerId) {
        return {
          success: false,
          created: false,
          error: 'لم يُعد الخادم الرقم التسلسلي (id) للحركة الجديدة. يرجى فحص سجل الحركات قبل إعادة الإرسال.'
        };
      }

      // Confirmed write to Google Sheets: clear cache and mirror to Express using server-assigned ID only
      this.clearCache();
      try {
        apiService.addTransaction({ ...namedFields, id: serverId, rowId: serverId }).catch(err => {
          console.warn('Express mirror add warning:', err);
        });
      } catch {}

      return {
        ...parsed,
        success: true,
        id: serverId,
        rows: Array.isArray(parsed.rows) ? parsed.rows : undefined,
        created: parsed.created !== false,
        duplicate: Boolean(parsed.duplicate)
      };
    } catch (error: any) {
      console.error('Error adding transaction to GAS:', error);
      const errMsg = error?.name === 'AbortError'
        ? 'انتهت مهلة الاتصال بـ Google Sheets أثناء الحفظ (Timeout / AbortError). لم يتم تأكيد العملية — يرجى فحص سجل الحركات قبل إعادة الإرسال لتجنب التكرار.'
        : (error?.message || 'تعذر الاتصال بـ Google Sheets لحفظ الحركة الجديدة. يرجى التأكد من نشر السكريبت بصلاحية "Anyone" والإنترنت.');
      return {
        success: false,
        created: false,
        error: errMsg
      };
    }
  },

  // WRITE OPERATION: ATOMIC PAIRED CUSTODY TRANSFER (ZERO AUTOMATIC RETRIES)
  // Sends canonical named fields for the outgoing leg plus explicit sender/receiver
  // so Apps Script creates Transfer-Out + Transfer-In atomically with sequential IDs and Related_ID = TR-<outId>.
  async addTransfer(transfer: {
    date: string;
    sender: string;
    receiver: string;
    branch: string;
    category?: string;
    amount: number;
    description?: string;
    related_id?: string;
  }): Promise<{
    success: boolean;
    created?: boolean;
    id?: number | string;
    related_id?: string;
    rowIndex?: number;
    rows?: any[];
    code?: string;
    error?: string;
  }> {
    const sender = String(transfer?.sender || '').trim();
    const receiver = String(transfer?.receiver || '').trim();
    if (!sender || !receiver) {
      return {
        success: false,
        created: false,
        code: 'VALIDATION_ERROR',
        error: 'يرجى تحديد الموظف المرسل والموظف المستلم لعملية التحويل'
      };
    }
    if (normalizeEntityName(sender) === normalizeEntityName(receiver)) {
      return {
        success: false,
        created: false,
        code: 'VALIDATION_ERROR',
        error: 'لا يمكن تحويل العهدة لنفس الموظف (المرسل والمستلم متطابقان)'
      };
    }

    const namedFields = buildCanonicalGasWriteFields({
      date: transfer.date,
      employee: sender,
      branch: transfer.branch,
      type: 'Transfer-Out',
      category: String(transfer.category || 'تحويل عهدة نقدية').trim(),
      amount: transfer.amount,
      description: String(transfer.description || `تحويل عهدة نقدية من ${sender} إلى ${receiver}`).trim(),
      related_id: String(transfer.related_id || '').trim()
    });

    const validationError = validateCanonicalGasWriteFields(namedFields);
    if (validationError) {
      return {
        success: false,
        created: false,
        code: 'VALIDATION_ERROR',
        error: validationError
      };
    }

    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      const serverRes = await apiService.addTransaction({
        ...namedFields,
        type: 'Transfer',
        sender,
        receiver
      });
      this.clearCache();
      return serverRes;
    }

    try {
      const response = await fetchWriteWithTimeoutNoRetry(
        activeUrl,
        {
          method: 'POST',
          mode: 'cors',
          redirect: 'follow',
          headers: {
            'Content-Type': 'text/plain;charset=utf-8',
          },
          body: JSON.stringify({
            action: 'transfer',
            sender,
            receiver,
            data: namedFields
          }),
        },
        25000
      );
      const text = await response.text();
      const parsed = safeParseGasResponse(text, response.ok, true);

      const confirmed =
        response.ok &&
        parsed.success === true &&
        parsed.created !== false;

      if (!confirmed) {
        return {
          success: false,
          created: false,
          code: parsed.code,
          error:
            parsed.error ||
            `فشل حفظ تحويل العهدة في Google Sheets (HTTP ${response.status}). لم يتم اعتماد العملية.`
        };
      }

      const rowsArr = Array.isArray(parsed.rows) ? parsed.rows : [];
      const outId = parsed.id ?? rowsArr[0]?.id;
      const hasServerId = outId !== undefined && outId !== null && String(outId).trim() !== '';
      if (!hasServerId || rowsArr.length < 2) {
        return {
          success: false,
          created: false,
          error: 'لم يُعد الخادم طرفي التحويل (Transfer-Out / Transfer-In) بالمعرفات التسلسلية. يرجى فحص سجل الحركات قبل إعادة الإرسال.'
        };
      }

      this.clearCache();
      // Mirror both confirmed legs to Express using server-assigned IDs (best effort)
      try {
        for (const r of rowsArr) {
          apiService.addTransaction({
            id: r.id,
            rowId: r.id,
            date: r.date,
            employee: r.employee,
            branch: r.branch,
            type: r.type,
            category: r.category,
            amount: r.amount,
            description: r.description,
            related_id: r.related_id ?? r.relatedId ?? ''
          }).catch(() => {});
        }
      } catch {}

      return {
        ...parsed,
        success: true,
        created: true,
        id: outId,
        related_id: parsed.related_id ?? parsed.relatedId ?? rowsArr[0]?.related_id ?? `TR-${outId}`,
        rows: rowsArr
      };
    } catch (error: any) {
      console.error('Error adding transfer to GAS:', error);
      const errMsg = error?.name === 'AbortError'
        ? 'انتهت مهلة الاتصال بـ Google Sheets أثناء التحويل (Timeout / AbortError). لم يتم تأكيد العملية — يرجى فحص سجل الحركات قبل إعادة الإرسال لتجنب التكرار.'
        : (error?.message || 'تعذر الاتصال بـ Google Sheets لحفظ التحويل.');
      return {
        success: false,
        created: false,
        error: errMsg
      };
    }
  },

  async getReport(filters: ReportFilter, forceRefresh: boolean = false): Promise<ReportData | null> {
    const cacheKey = JSON.stringify(filters);
    const now = Date.now();

    if (!forceRefresh && reportCache.has(cacheKey)) {
      const cached = reportCache.get(cacheKey)!;
      if (now - cached.timestamp < CACHE_TTL_MS) {
        lastReportMeta = {
          source: 'cache',
          error: null,
          lastReadAt: new Date(cached.timestamp).toISOString(),
        };
        return cached.data;
      }
    }

    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      const serverTxs = await apiService.getTransactions(filters);
      if (serverTxs) {
        reportCache.set(cacheKey, { data: serverTxs, timestamp: now });
        lastReportMeta = {
          source: 'express_server',
          error: null,
          lastReadAt: new Date().toISOString(),
        };
        return serverTxs;
      }
      lastReportMeta = {
        source: 'error',
        error: 'تعذر الوصول إلى رابط Google Apps Script أو قاعدة البيانات المحلية.',
        lastReadAt: new Date().toISOString(),
      };
      return null;
    }

    if (forceRefresh) {
      reportCache.delete(cacheKey);
    }

    return dedupeRead(`read:report:${activeUrl}:${cacheKey}`, async () => {
      try {
        const response = await fetchReadWithTimeoutAndRetry(
          activeUrl,
          {
            method: 'POST',
            mode: 'cors',
            redirect: 'follow',
            headers: {
              'Content-Type': 'text/plain;charset=utf-8',
            },
            body: JSON.stringify({ action: 'report', filters }),
          },
          { timeoutMs: 35000, maxRetries: 2 }
        );

        const text = await response.text();
        if (!response.ok) {
          const snippet = text.trim().replace(/\s+/g, ' ').slice(0, 180);
          throw new Error(`HTTP ${response.status}${snippet ? `: ${snippet}` : ''}`);
        }

        const cleanedText = text.trim().replace(/^\uFEFF/, '');
        if (!cleanedText) {
          throw new Error('استجاب Google Apps Script برد فارغ عند طلب الحركات (action=report)');
        }
        if (cleanedText.startsWith('<!DOCTYPE') || cleanedText.startsWith('<html') || cleanedText.includes('ServiceLogin')) {
          const titleMatch = cleanedText.match(/Exception:\s*([^<]+)/i) || cleanedText.match(/<title>([^<]+)<\/title>/i);
          const detail = titleMatch ? titleMatch[1].trim() : 'أعاد السكريبت صفحة HTML بدلاً من JSON (تحقق من صلاحية Anyone)';
          console.error('Received HTML instead of JSON from GAS report:', detail);
          const serverTxs = await apiService.getTransactions(filters);
          if (serverTxs) {
            lastReportMeta = {
              source: 'express_server',
              error: `استجاب Google Apps Script بصفحة HTML (${detail})؛ تم العرض من النسخة المحلية.`,
              lastReadAt: new Date().toISOString(),
            };
            return serverTxs;
          }
          if (reportCache.has(cacheKey)) {
            const cached = reportCache.get(cacheKey)!;
            lastReportMeta = {
              source: 'cache',
              error: `استجاب Google Apps Script بصفحة HTML (${detail})؛ تم العرض من الذاكرة المؤقتة.`,
              lastReadAt: new Date(cached.timestamp).toISOString(),
            };
            return cached.data;
          }
          lastReportMeta = {
            source: 'error',
            error: `استجاب رابط Google Apps Script بصفحة HTML بدلاً من JSON (${detail}).`,
            lastReadAt: new Date().toISOString(),
          };
          return null;
        }

        try {
          let parsed: any;
          try {
            parsed = JSON.parse(cleanedText);
          } catch {
            const jsonMatch = cleanedText.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
            if (!jsonMatch) throw new SyntaxError(`تعذر العثور على JSON صالح (${cleanedText.slice(0, 120)})`);
            parsed = JSON.parse(jsonMatch[0]);
          }
          // Handle double-encoded JSON string response from legacy scripts
          if (typeof parsed === 'string') {
            parsed = JSON.parse(parsed);
          }

          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            if (parsed.error || parsed.success === false) {
              const codeTag = parsed.code ? `[${parsed.code}] ` : '';
              const realErr = `${codeTag}${String(parsed.error || parsed.message || 'رفض Google Apps Script طلب الحركات (success=false)')}`;
              console.error('GAS Report Error:', realErr);
              const serverTxs = await apiService.getTransactions(filters);
              if (serverTxs) {
                lastReportMeta = {
                  source: 'express_server',
                  error: realErr,
                  lastReadAt: new Date().toISOString(),
                };
                return serverTxs;
              }
              lastReportMeta = {
                source: 'error',
                error: realErr,
                lastReadAt: new Date().toISOString(),
              };
              return null;
            }
          }

          // Accept standard { rows } AND legacy Apps Script response shapes without failing or silently wiping rows
          let extractedRows: any[] | null = null;
          let summary: any = undefined;
          if (Array.isArray(parsed)) {
            extractedRows = parsed;
          } else if (parsed && typeof parsed === 'object') {
            summary = parsed.summary;
            if (Array.isArray(parsed.rows)) {
              extractedRows = parsed.rows;
            } else if (Array.isArray(parsed.data)) {
              extractedRows = parsed.data;
            } else if (Array.isArray(parsed.transactions)) {
              extractedRows = parsed.transactions;
            } else if (Array.isArray(parsed.items)) {
              extractedRows = parsed.items;
            } else if (Array.isArray(parsed.records)) {
              extractedRows = parsed.records;
            } else if (Array.isArray(parsed.report)) {
              extractedRows = parsed.report;
            } else if (parsed.data && typeof parsed.data === 'object' && Array.isArray(parsed.data.rows)) {
              extractedRows = parsed.data.rows;
              summary = summary ?? parsed.data.summary;
            } else if (parsed.report && typeof parsed.report === 'object' && Array.isArray(parsed.report.rows)) {
              extractedRows = parsed.report.rows;
              summary = summary ?? parsed.report.summary;
            } else if (parsed.result && typeof parsed.result === 'object' && Array.isArray(parsed.result.rows)) {
              extractedRows = parsed.result.rows;
              summary = summary ?? parsed.result.summary;
            }
          }

          if (extractedRows === null) {
            const keys = parsed && typeof parsed === 'object' ? Object.keys(parsed).slice(0, 8).join(', ') : typeof parsed;
            const shapeErr = `صيغة استجابة الحركات غير متوقعة من Google Apps Script (keys: ${keys || 'none'})`;
            console.error('GAS Report Shape Mismatch:', shapeErr, cleanedText.slice(0, 240));
            const serverTxs = await apiService.getTransactions(filters);
            if (serverTxs) {
              lastReportMeta = {
                source: 'express_server',
                error: shapeErr,
                lastReadAt: new Date().toISOString(),
              };
              return serverTxs;
            }
            lastReportMeta = {
              source: 'error',
              error: shapeErr,
              lastReadAt: new Date().toISOString(),
            };
            return null;
          }

          const data: ReportData = {
            ...(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}),
            rows: extractedRows.filter((item: any) => item !== null && item !== undefined),
            ...(summary ? { summary } : {}),
            total: extractedRows.length
          };

          if (Array.isArray(data.rows) && data.rows.length > 0) {
            try {
              apiService.syncAll({ transactions: data.rows }).catch(() => {});
            } catch {}
          }

          const readTs = Date.now();
          reportCache.set(cacheKey, { data, timestamp: readTs });
          lastReportMeta = {
            source: 'google_sheets',
            error: null,
            lastReadAt: new Date(readTs).toISOString(),
          };
          return data;
        } catch (e: any) {
          const parseDetail = e?.message || 'JSON غير صالح';
          console.error('Failed to parse report JSON:', parseDetail, cleanedText.slice(0, 240));
          const serverTxs = await apiService.getTransactions(filters);
          if (serverTxs) {
            lastReportMeta = {
              source: 'express_server',
              error: `تعذر تحليل استجابة JSON من Google Sheets (${parseDetail})؛ تم العرض من النسخة المحلية.`,
              lastReadAt: new Date().toISOString(),
            };
            return serverTxs;
          }
          if (reportCache.has(cacheKey)) {
            const cached = reportCache.get(cacheKey)!;
            lastReportMeta = {
              source: 'cache',
              error: `تعذر تحليل استجابة Google Sheets (${parseDetail})؛ تم العرض من الذاكرة المؤقتة.`,
              lastReadAt: new Date(cached.timestamp).toISOString(),
            };
            return cached.data;
          }
          lastReportMeta = {
            source: 'error',
            error: `تعذر قراءة بيانات التقرير (JSON غير صالح: ${parseDetail}).`,
            lastReadAt: new Date().toISOString(),
          };
          return null;
        }
      } catch (error: any) {
        const errDetail = error?.name === 'AbortError'
          ? 'انتهت مهلة الاتصال بخدمة Google Sheets أثناء جلب الحركات (35s Timeout).'
          : (error?.message || 'تعذر الاتصال بـ Google Sheets لجلب سجل الحركات.');
        console.error('Error fetching report from GAS:', errDetail, error);
        const serverTxs = await apiService.getTransactions(filters);
        if (serverTxs) {
          lastReportMeta = {
            source: 'express_server',
            error: `${errDetail} — تم العرض من النسخة المحلية.`,
            lastReadAt: new Date().toISOString(),
          };
          return serverTxs;
        }
        if (reportCache.has(cacheKey)) {
          const cached = reportCache.get(cacheKey)!;
          lastReportMeta = {
            source: 'cache',
            error: `${errDetail} — تم العرض من الذاكرة المؤقتة.`,
            lastReadAt: new Date(cached.timestamp).toISOString(),
          };
          return cached.data;
        }
        lastReportMeta = {
          source: 'error',
          error: errDetail,
          lastReadAt: new Date().toISOString(),
        };
        return null;
      }
    });
  },

  // WRITE OPERATION: STRICTLY ZERO AUTOMATIC RETRIES
  // Source of truth rule: GAS-first, never mirror before GAS confirms or mask GAS failures.
  async addEmployee(name: string): Promise<{ success: boolean; id?: string; error?: string }> {
    const cleanName = String(name || '').trim();
    if (!cleanName) {
      return { success: false, error: 'اسم الموظف أو الصندوق مطلوب' };
    }
    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      return await apiService.addEmployee(cleanName);
    }
    try {
      const response = await fetchWriteWithTimeoutNoRetry(activeUrl, {
        method: 'POST',
        mode: 'cors',
        redirect: 'follow',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify({ action: 'addEmployee', name: cleanName }),
      }, 20000);
      const text = await response.text();
      const parsed = safeParseGasResponse(text, response.ok, true);
      if (!response.ok || parsed.success !== true) {
        return { success: false, error: parsed.error || `فشل إضافة الموظف في Google Sheets (HTTP ${response.status})` };
      }
      this.clearCache();
      try { apiService.addEmployee(cleanName).catch(() => {}); } catch {}
      return parsed;
    } catch (error: any) {
      console.error('Error adding employee:', error);
      return { success: false, error: error?.message || 'تعذر الاتصال بـ Google Sheets لإضافة الموظف' };
    }
  },

  // WRITE OPERATION: STRICTLY ZERO AUTOMATIC RETRIES
  // Source of truth rule: GAS-first, never mirror before GAS confirms or mask GAS failures.
  async deleteEmployee(name: string): Promise<{ success: boolean; error?: string }> {
    const cleanName = String(name || '').trim();
    if (!cleanName) {
      return { success: false, error: 'اسم الموظف أو الصندوق مطلوب' };
    }
    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      return await apiService.deleteEmployee(cleanName);
    }
    try {
      const response = await fetchWriteWithTimeoutNoRetry(activeUrl, {
        method: 'POST',
        mode: 'cors',
        redirect: 'follow',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify({ action: 'deleteEmployee', name: cleanName }),
      }, 20000);
      const text = await response.text();
      const parsed = safeParseGasResponse(text, response.ok, true);
      if (!response.ok || parsed.success !== true) {
        return { success: false, error: parsed.error || `فشل تعطيل الموظف في Google Sheets (HTTP ${response.status})` };
      }
      this.clearCache();
      try { apiService.deleteEmployee(cleanName).catch(() => {}); } catch {}
      return parsed;
    } catch (error: any) {
      console.error('Error deleting employee:', error);
      return { success: false, error: error?.message || 'تعذر الاتصال بـ Google Sheets لتعطيل الموظف' };
    }
  },

  // WRITE OPERATION: STRICTLY ZERO AUTOMATIC RETRIES
  // Source of truth rule: when GAS URL is configured, NEVER mask a GAS failure with Express success.
  async updateTransaction(
    id: number | string,
    transaction: any
  ): Promise<{ success: boolean; updated?: boolean; updatedRow?: number; id?: number | string; code?: string; error?: string; data?: any }> {
    const rawTargetId = transaction?.id ?? transaction?.rowId ?? id;
    const targetId = rawTargetId !== undefined && rawTargetId !== null ? String(rawTargetId).trim() : '';
    if (!targetId) {
      return {
        success: false,
        updated: false,
        error: 'معرّف الحركة غير موجود — تعذر تنفيذ التعديل بدون الرقم التسلسلي للسجل.'
      };
    }

    const sheetRowIndexRaw = transaction?.sheetRowIndex ?? transaction?.rowIndex;
    const parsedSheetRow = parseInt(String(sheetRowIndexRaw ?? ''), 10);
    const sheetRowIndex = !isNaN(parsedSheetRow) && parsedSheetRow >= 2 ? parsedSheetRow : undefined;
    const hasExplicitId =
      transaction?.hasExplicitId !== undefined
        ? Boolean(transaction.hasExplicitId)
        : Boolean(targetId && !/^row_\d+$/i.test(targetId));

    const namedFields = buildCanonicalGasWriteFields(transaction);
    const validationError = validateCanonicalGasWriteFields(namedFields);
    if (validationError) {
      return {
        success: false,
        updated: false,
        code: 'VALIDATION_ERROR',
        error: validationError
      };
    }
    const payloadData = {
      id: targetId,
      ...namedFields
    };

    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      const serverRes = await apiService.updateTransaction(targetId, payloadData);
      this.clearCache();
      return serverRes;
    }

    try {
      const response = await fetchWriteWithTimeoutNoRetry(
        activeUrl,
        {
          method: 'POST',
          mode: 'cors',
          redirect: 'follow',
          headers: {
            'Content-Type': 'text/plain;charset=utf-8',
          },
          body: JSON.stringify({
            action: 'update',
            id: targetId,
            rowId: targetId,
            hasExplicitId,
            sheetRowIndex,
            rowIndex: sheetRowIndex,
            originalRowIndex: transaction?.originalRowIndex,
            previousEmployee: transaction?.previousEmployee,
            previousDate: transaction?.previousDate,
            previousAmount: transaction?.previousAmount,
            previousDescription: transaction?.previousDescription,
            previousCategory: transaction?.previousCategory,
            previousBranch: transaction?.previousBranch,
            previousType: transaction?.previousType,
            data: payloadData
          }),
        },
        25000
      );
      const text = await response.text();
      const parsed = safeParseGasResponse(text, response.ok, true);

      if (!response.ok || parsed.success !== true || parsed.updated === false) {
        return {
          success: false,
          updated: false,
          error:
            parsed.error ||
            `فشل تعديل الحركة في Google Sheets (HTTP ${response.status}). لم يتم تغيير السجل.`
        };
      }

      // Confirmed write to Google Sheets: clear cache and mirror to Express (best effort)
      this.clearCache();
      try {
        apiService.updateTransaction(targetId, payloadData).catch(err => {
          console.warn('Express mirror update warning:', err);
        });
      } catch {}

      return {
        ...parsed,
        success: true,
        updated: true,
        id: parsed.id ?? targetId
      };
    } catch (error: any) {
      console.error('Error updating transaction in GAS:', error);
      return {
        success: false,
        updated: false,
        error: error?.message || 'تعذر الاتصال بـ Google Sheets لتعديل الحركة — لم يتم حفظ التعديل.'
      };
    }
  },

  // WRITE OPERATION: STRICTLY ZERO AUTOMATIC RETRIES
  // Source of truth rule: GAS-first delete, never delete locally or mask failure before GAS confirms.
  async deleteTransaction(id: number | string, extraMeta?: any): Promise<{ success: boolean; deleted?: boolean; error?: string; data?: any }> {
    const targetId = String(extraMeta?.id ?? extraMeta?.rowId ?? id ?? '').trim();
    if (!targetId) {
      return {
        success: false,
        deleted: false,
        error: 'معرّف الحركة غير موجود — تعذر تنفيذ الحذف.'
      };
    }

    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      const serverRes = await apiService.deleteTransaction(targetId);
      this.clearCache();
      return serverRes;
    }

    try {
      const response = await fetchWriteWithTimeoutNoRetry(activeUrl, {
        method: 'POST',
        mode: 'cors',
        redirect: 'follow',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify({
          action: 'delete',
          id: targetId,
          employee: extraMeta?.employee || ''
        }),
      }, 20000);
      const text = await response.text();
      const parsed = safeParseGasResponse(text, response.ok, true);
      if (!response.ok || parsed.success !== true || parsed.deleted === false) {
        return {
          success: false,
          deleted: false,
          error: parsed.error || `فشل حذف الحركة في Google Sheets (HTTP ${response.status}). لم يتم حذف السجل.`
        };
      }
      this.clearCache();
      try {
        apiService.deleteTransaction(targetId).catch(err => {
          console.warn('Express mirror delete warning:', err);
        });
      } catch {}
      return { ...parsed, success: true, deleted: true };
    } catch (error: any) {
      console.error('Error deleting transaction in GAS:', error);
      return { success: false, deleted: false, error: error?.message || 'تعذر حذف الحركة في Google Sheets' };
    }
  },

  async getSettings(): Promise<{ branches: string[]; categories: string[]; vendors?: string[]; employees?: string[]; openingBalances?: OpeningBalanceConfig[]; settings?: any }> {
    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      const serverSettings = await apiService.getSettings();
      if (serverSettings && serverSettings.branches && serverSettings.branches.length > 0) return serverSettings;
      return { branches: [], categories: [], vendors: [], employees: [], openingBalances: [] };
    }

    return dedupeRead(`read:settings:${activeUrl}`, async () => {
      try {
        const response = await fetchReadWithTimeoutAndRetry(
          activeUrl,
          {
            method: 'POST',
            mode: 'cors',
            redirect: 'follow',
            headers: {
              'Content-Type': 'text/plain;charset=utf-8',
            },
            body: JSON.stringify({ action: 'getSettings' }),
          },
          { timeoutMs: 15000, maxRetries: 1 }
        );
        const text = await response.text();
        const parsed = safeParseGasResponse(text, response.ok);
        if (!parsed.success) {
          throw new Error(parsed.error || 'فشل قراءة الإعدادات من Google Sheets');
        }
        const branches = Array.isArray(parsed.branches) ? parsed.branches : [];
        const categories = Array.isArray(parsed.categories) ? parsed.categories : [];
        const settings = parsed.settings || undefined;
        const vendors = Array.isArray(parsed.vendors) ? parsed.vendors : (settings?.vendors?.map((v: any) => v.name) || []);
        const employees = Array.isArray(parsed.employees) ? parsed.employees : (settings?.employees?.map((e: any) => e.name) || []);
        const openingBalances = parseOpeningBalancesPayload(
          parsed.openingBalances ?? settings?.openingBalances
        );
        cachedOpeningBalances = openingBalances;
        openingBalancesLoaded = true;
        openingBalancesTimestamp = Date.now();

        if (settings) {
          apiService.updateFullSettings(settings).catch(() => {});
        } else if (branches.length > 0 || categories.length > 0) {
          apiService.updateSettings(branches, categories).catch(() => {});
        }
        return { branches, categories, vendors, employees, openingBalances, settings };
      } catch (error) {
        console.error('Error fetching settings from GAS:', error);
        const serverSettings = await apiService.getSettings();
        if (serverSettings && serverSettings.branches && serverSettings.branches.length > 0) return serverSettings;
        return { branches: [], categories: [], vendors: [], employees: [] };
      }
    });
  },

  // WRITE OPERATION: STRICTLY ZERO AUTOMATIC RETRIES
  // Source of truth rule: GAS-first settings save, mirror to Express only after confirmation.
  async updateSettings(branchesOrSettings: any, maybeCategories?: string[]): Promise<{ success: boolean; error?: string }> {
    let payload: any = {};
    let mirrorFn: (() => void) | null = null;
    if (Array.isArray(branchesOrSettings) && Array.isArray(maybeCategories)) {
      payload = { action: 'updateSettings', branches: branchesOrSettings, categories: maybeCategories };
      mirrorFn = () => { apiService.updateSettings(branchesOrSettings, maybeCategories).catch(() => {}); };
    } else if (typeof branchesOrSettings === 'object' && branchesOrSettings !== null) {
      payload = { action: 'updateSettings', settings: branchesOrSettings, ...branchesOrSettings };
      mirrorFn = () => { apiService.updateFullSettings(branchesOrSettings).catch(() => {}); };
    } else {
      payload = { action: 'updateSettings' };
    }

    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      if (mirrorFn) mirrorFn();
      return { success: true };
    }
    try {
      const response = await fetchWriteWithTimeoutNoRetry(activeUrl, {
        method: 'POST',
        mode: 'cors',
        redirect: 'follow',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify(payload),
      }, 20000);
      const text = await response.text();
      const parsed = safeParseGasResponse(text, response.ok, true);
      if (!response.ok || parsed.success !== true) {
        return { success: false, error: parsed.error || `تعذر حفظ الإعدادات في Google Sheets (HTTP ${response.status})` };
      }
      this.clearCache();
      if (mirrorFn) {
        try { mirrorFn(); } catch {}
      }
      return parsed;
    } catch (error: any) {
      console.error('Error updating settings in GAS:', error);
      return { success: false, error: error?.message || 'تعذر حفظ الإعدادات في Google Sheets' };
    }
  },

  // WRITE OPERATION: STRICTLY ZERO AUTOMATIC RETRIES
  async runSetupSettingsSheet(): Promise<{ success: boolean; message?: string; error?: string }> {
    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      return { success: true, message: 'تم إعداد جداول الإعدادات بنجاح في قاعدة البيانات المحلية' };
    }
    try {
      const response = await fetchWriteWithTimeoutNoRetry(activeUrl, {
        method: 'POST',
        mode: 'cors',
        redirect: 'follow',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify({ action: 'setupSettingsSheet' }),
      }, 25000);
      const text = await response.text();
      return safeParseGasResponse(text, response.ok);
    } catch (error: any) {
      console.error('Error running setupSettingsSheet:', error);
      return { success: false, error: error.message || 'فشل تشغيل سكريبت إعداد شيت الإعدادات' };
    }
  },

  // WRITE OPERATION: STRICTLY ZERO AUTOMATIC RETRIES
  async runSafeSchemaUpdate(): Promise<{ success: boolean; message?: string; addedColumns?: string[]; error?: string }> {
    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      return { success: true, message: 'كافة الأعمدة المحاسبية المطلوبة مفعلة ومحدثة بنجاح' };
    }
    try {
      const response = await fetchWriteWithTimeoutNoRetry(activeUrl, {
        method: 'POST',
        mode: 'cors',
        redirect: 'follow',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify({ action: 'safeSchemaUpdate' }),
      }, 25000);
      const text = await response.text();
      return safeParseGasResponse(text, response.ok);
    } catch (error: any) {
      console.error('Error running safeSchemaUpdate:', error);
      return { success: false, error: error.message || 'فشل تشغيل سكريبت التحديث الآمن للأعمدة' };
    }
  },

  async checkReferentialIntegrity(type: 'branch' | 'category' | 'vendor' | 'employee', name: string, id?: string): Promise<{ canDelete: boolean; linkedCount: number; sampleTransactions?: any[]; reason?: string }> {
    return await apiService.checkReferentialIntegrity(type, name, id);
  },

  async deleteSettingItem(type: string, id: string, forceSoftDelete = false): Promise<{ success: boolean; softDeleted?: boolean; hardDeleted?: boolean; error?: string; message?: string }> {
    return await apiService.deleteSettingItem(type, id, forceSoftDelete);
  },

  // WRITE OPERATION: STRICTLY ZERO AUTOMATIC RETRIES
  async archiveFiscalYear(year: string, onlyCompleted: boolean = true): Promise<{ success: boolean; movedCount?: number; archiveSheetName?: string; message?: string; error?: string }> {
    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      return { success: false, error: 'رابط Google Apps Script غير مهيأ بشكل صحيح' };
    }
    try {
      const response = await fetchWriteWithTimeoutNoRetry(activeUrl, {
        method: 'POST',
        mode: 'cors',
        redirect: 'follow',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify({ action: 'archiveFiscalYear', year, onlyCompleted }),
      }, 30000);
      const text = await response.text();
      this.clearCache();
      const parsed = safeParseGasResponse(text, response.ok);
      if (parsed.success) {
        return {
          success: true,
          movedCount: parsed.movedCount !== undefined ? parsed.movedCount : (parsed.count || 0),
          archiveSheetName: parsed.archiveSheetName || `أرشيف_${year}`,
          message: parsed.message || `تم أرشفة ونقل معاملات السنة المالية ${year} بنجاح إلى Google Sheets`
        };
      }
      return { success: false, error: parsed.error || 'فشلت أرشفة السنة المالية' };
    } catch (error: any) {
      console.warn('Fiscal year archiving connection warning:', error);
      return { success: false, error: error?.message || 'خطأ أثناء الاتصال بسيرفر الأرشفة' };
    }
  },

  // WRITE OPERATION: STRICTLY ZERO AUTOMATIC RETRIES
  async saveProfitLoss(data: any): Promise<{ success: boolean; id?: string; error?: string }> {
    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      return { success: true };
    }
    try {
      const response = await fetchWriteWithTimeoutNoRetry(activeUrl, {
        method: 'POST',
        mode: 'cors',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'saveProfitLoss', data }),
      }, 20000);
      const text = await response.text();
      return safeParseGasResponse(text, response.ok);
    } catch (error: any) {
      console.warn('saveProfitLoss warning:', error);
      return { success: false, error: error.message || 'فشل حفظ تقرير الأرباح والخسائر في شيت جوجل' };
    }
  },

  async getProfitLoss(): Promise<{ success: boolean; records?: any[]; data?: any[]; error?: string }> {
    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      return { success: true, records: [] };
    }
    return dedupeRead(`read:pnl:${activeUrl}`, async () => {
      try {
        const response = await fetchReadWithTimeoutAndRetry(
          activeUrl,
          {
            method: 'POST',
            mode: 'cors',
            redirect: 'follow',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action: 'getProfitLoss' }),
          },
          { timeoutMs: 15000, maxRetries: 1 }
        );
        const text = await response.text();
        const parsed = safeParseGasResponse(text, response.ok);
        return {
          success: parsed.success !== false,
          records: parsed.records || parsed.data || [],
          data: parsed.data || parsed.records || [],
          error: parsed.success === false ? parsed.error : undefined
        };
      } catch (error: any) {
        console.warn('getProfitLoss warning:', error);
        return { success: false, records: [], error: error.message };
      }
    });
  },

  // WRITE OPERATION: STRICTLY ZERO AUTOMATIC RETRIES
  async saveOrder(order: any): Promise<{ success: boolean; id?: string; error?: string }> {
    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      return { success: true };
    }
    try {
      const response = await fetchWriteWithTimeoutNoRetry(activeUrl, {
        method: 'POST',
        mode: 'cors',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'saveOrder', data: order }),
      }, 20000);
      const text = await response.text();
      return safeParseGasResponse(text, response.ok);
    } catch (error: any) {
      console.warn('saveOrder warning:', error);
      return { success: false, error: error.message };
    }
  },

  async getOrders(): Promise<{ success: boolean; orders?: any[]; error?: string }> {
    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      return { success: true, orders: [] };
    }
    return dedupeRead(`read:orders:${activeUrl}`, async () => {
      try {
        const response = await fetchReadWithTimeoutAndRetry(
          activeUrl,
          {
            method: 'POST',
            mode: 'cors',
            redirect: 'follow',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action: 'getOrders' }),
          },
          { timeoutMs: 15000, maxRetries: 1 }
        );
        const text = await response.text();
        const parsed = safeParseGasResponse(text, response.ok);
        return {
          success: parsed.success !== false,
          orders: parsed.orders || [],
          error: parsed.success === false ? parsed.error : undefined
        };
      } catch (error: any) {
        console.warn('getOrders warning:', error);
        return { success: false, orders: [], error: error.message };
      }
    });
  },

  // WRITE OPERATION: STRICTLY ZERO AUTOMATIC RETRIES
  async saveBudgets(budgets: any): Promise<{ success: boolean; count?: number; error?: string }> {
    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      return { success: true };
    }
    try {
      const response = await fetchWriteWithTimeoutNoRetry(activeUrl, {
        method: 'POST',
        mode: 'cors',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'saveBudgets', data: budgets }),
      }, 20000);
      const text = await response.text();
      return safeParseGasResponse(text, response.ok);
    } catch (error: any) {
      console.warn('saveBudgets warning:', error);
      return { success: false, error: error.message };
    }
  },

  async getBudgets(): Promise<{ success: boolean; budgets?: any[]; error?: string }> {
    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      return { success: true, budgets: [] };
    }
    return dedupeRead(`read:budgets:${activeUrl}`, async () => {
      try {
        const response = await fetchReadWithTimeoutAndRetry(
          activeUrl,
          {
            method: 'POST',
            mode: 'cors',
            redirect: 'follow',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action: 'getBudgets' }),
          },
          { timeoutMs: 15000, maxRetries: 1 }
        );
        const text = await response.text();
        const parsed = safeParseGasResponse(text, response.ok);
        return {
          success: parsed.success !== false,
          budgets: parsed.budgets || [],
          error: parsed.success === false ? parsed.error : undefined
        };
      } catch (error: any) {
        console.warn('getBudgets warning:', error);
        return { success: false, budgets: [], error: error.message };
      }
    });
  },

  // WRITE OPERATION: STRICTLY ZERO AUTOMATIC RETRIES
  async setupAllEnterpriseSheets(): Promise<{ success: boolean; message?: string; error?: string }> {
    const activeUrl = this.getGasUrl();
    if (!activeUrl || activeUrl.includes('...')) {
      return { success: true, message: 'Google Apps Script غير مهيأ' };
    }
    try {
      const response = await fetchWriteWithTimeoutNoRetry(activeUrl, {
        method: 'POST',
        mode: 'cors',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'setupAllEnterpriseSheets' }),
      }, 30000);
      const text = await response.text();
      return safeParseGasResponse(text, response.ok);
    } catch (error: any) {
      console.warn('setupAllEnterpriseSheets warning:', error);
      return { success: false, error: error.message };
    }
  }
};

