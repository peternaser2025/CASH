import { gasService } from './gasService';
import { apiService } from './apiService';
import { EmployeeBalance, ReportFilter } from '../types';
import { NormalizedReportRow, parseReportRow, safeParseReportRow, calculateRowCashFlow, isTransferType, isSettlementTransactionType } from '../utils/format';
import { toFils, toKWD } from '../utils/money';
import { formatKuwaitDateTime, isSuspenseAccountName, splitCustodiesAndSuspense } from '../utils/kuwaitTime';

export type DataSourceType = 'google_sheets' | 'express_server' | 'cache' | 'unavailable';

export interface CanonicalDataMeta {
  source: DataSourceType;
  sourceLabelAr: string;
  rowCount: number;
  asOf: string;
  asOfIso: string;
  version: number;
  error: string | null;
  derivedFromLedger?: boolean;
  ledgerRowCount?: number;
}

export interface CanonicalLedgerResult {
  rows: NormalizedReportRow[];
  rawRows: any[];
  meta: CanonicalDataMeta;
}

export interface CanonicalBalancesResult {
  balances: EmployeeBalance[];
  employeeCustodies: EmployeeBalance[];
  suspenseFunds: EmployeeBalance[];
  totalPositiveLiquidityKWD: number;
  totalNegativeCustodyKWD: number;
  netPositionKWD: number;
  meta: CanonicalDataMeta;
}

let currentVersion = 1;
const listeners = new Set<(version: number) => void>();

export function getCanonicalDataVersion(): number {
  return currentVersion;
}

export function subscribeDataVersion(cb: (version: number) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function invalidateCanonicalData(): void {
  currentVersion += 1;
  gasService.clearCache();
  listeners.forEach(cb => {
    try {
      cb(currentVersion);
    } catch (e) {
      console.warn('Data version subscriber error:', e);
    }
  });
}

export function getSourceLabelAr(source: DataSourceType): string {
  switch (source) {
    case 'google_sheets':
      return 'Google Sheets المباشر';
    case 'express_server':
      return 'الخادم المحلي الاحتياطي';
    case 'cache':
      return 'الذاكرة المؤقتة (Cache)';
    default:
      return 'غير متاح / فشل التحميل';
  }
}

export { splitCustodiesAndSuspense };

/**
 * Canonical ledger loader returning normalized rows, rowCount, source, asOf, and real errors
 * rather than masking failures as empty arrays.
 */
export async function fetchCanonicalLedger(
  filters: ReportFilter = {},
  forceRefresh: boolean = false
): Promise<CanonicalLedgerResult> {
  const now = new Date();
  const normalizedFilters: ReportFilter = {
    ...filters,
    startDate: filters.startDate || '2000-01-01',
    endDate: filters.endDate || '2099-12-31'
  };

  let gasError: string | null = null;
  let serverError: string | null = null;

  try {
    const report = await gasService.getReport(normalizedFilters, forceRefresh);
    const rMeta = gasService.getLastReportMeta();
    gasError = rMeta.error || null;

    const resolvedSource: DataSourceType =
      rMeta.source === 'google_sheets'
        ? 'google_sheets'
        : rMeta.source === 'express_server'
        ? 'express_server'
        : rMeta.source === 'cache'
        ? 'cache'
        : 'unavailable';

    const parsedStamp = rMeta.lastReadAt ? new Date(rMeta.lastReadAt) : now;
    const stampDate = !isNaN(parsedStamp.getTime()) ? parsedStamp : now;
    const asOfIso = stampDate.toISOString();
    const asOf = formatKuwaitDateTime(stampDate);

    if (report && Array.isArray(report.rows) && resolvedSource !== 'unavailable') {
      const normalized: NormalizedReportRow[] = [];
      const cleanRawRows: any[] = [];
      let skippedCount = 0;
      for (let i = 0; i < report.rows.length; i++) {
        const parsed = safeParseReportRow(report.rows[i], i);
        if (parsed) {
          normalized.push(parsed);
          cleanRawRows.push(report.rows[i]);
        } else {
          skippedCount++;
        }
      }
      if (skippedCount > 0) {
        console.warn(`[canonicalDataService] Normalized ${normalized.length} rows (skipped ${skippedCount} malformed legacy rows).`);
      }
      return {
        rows: normalized,
        rawRows: cleanRawRows,
        meta: {
          source: resolvedSource,
          sourceLabelAr: getSourceLabelAr(resolvedSource),
          rowCount: normalized.length,
          asOf,
          asOfIso,
          version: currentVersion,
          error: resolvedSource === 'google_sheets' ? null : rMeta.error
        }
      };
    }

    if (gasError) {
      console.error('[canonicalDataService] GAS report read failed:', gasError);
    }
  } catch (err: any) {
    gasError = err?.message || String(err || 'خطأ غير معروف أثناء قراءة Google Sheets');
    console.error('[canonicalDataService] Google Sheets report load threw error, checking Express fallback:', err);
  }

  const fallbackIso = now.toISOString();
  const fallbackAsOf = formatKuwaitDateTime(now);

  // Try authenticated server store explicitly before returning an error state
  try {
    const serverReport = await apiService.getTransactions(normalizedFilters);
    if (serverReport && Array.isArray(serverReport.rows)) {
      const normalized: NormalizedReportRow[] = [];
      const cleanRawRows: any[] = [];
      for (let i = 0; i < serverReport.rows.length; i++) {
        const parsed = safeParseReportRow(serverReport.rows[i], i);
        if (parsed) {
          normalized.push(parsed);
          cleanRawRows.push(serverReport.rows[i]);
        }
      }
      return {
        rows: normalized,
        rawRows: cleanRawRows,
        meta: {
          source: 'express_server',
          sourceLabelAr: getSourceLabelAr('express_server'),
          rowCount: normalized.length,
          asOf: fallbackAsOf,
          asOfIso: fallbackIso,
          version: currentVersion,
          error: gasError
            ? `تعذر الوصول إلى Google Sheets (${gasError})؛ يتم العرض من الخادم الاحتياطي.`
            : 'تعذر الوصول إلى Google Sheets مباشرة؛ يتم العرض من الخادم الاحتياطي.'
        }
      };
    }
    serverError = 'الخادم الاحتياطي لم يُعد قائمة حركات صالحة';
  } catch (err: any) {
    serverError = err?.message || 'فشل الاتصال بالخادم الاحتياطي';
    console.warn('[canonicalDataService] Server fallback failed:', err);
  }

  const detailParts: string[] = [];
  if (gasError) detailParts.push(`Google Sheets: ${gasError}`);
  if (serverError) detailParts.push(`Server: ${serverError}`);
  const detailedError = detailParts.length > 0
    ? `تعذر جلب الحركات المالية — ${detailParts.join(' | ')}`
    : 'تعذر جلب الحركات المالية من Google Sheets أو الخادم. يرجى فحص الاتصال وإعادة المحاولة.';

  return {
    rows: [],
    rawRows: [],
    meta: {
      source: 'unavailable',
      sourceLabelAr: getSourceLabelAr('unavailable'),
      rowCount: 0,
      asOf: fallbackAsOf,
      asOfIso: fallbackIso,
      version: currentVersion,
      error: detailedError
    }
  };
}

/**
 * Canonical balances loader returning separated employee custodies & suspense accounts + metadata.
 */
export async function fetchCanonicalBalances(forceRefresh: boolean = false): Promise<CanonicalBalancesResult> {
  const now = new Date();
  const asOfIso = now.toISOString();
  const asOf = formatKuwaitDateTime(now);

  try {
    const balances = await gasService.getBalances(forceRefresh);
    const bMeta = gasService.getLastBalancesMeta();
    const resolvedSource: DataSourceType =
      bMeta.source === 'google_sheets'
        ? 'google_sheets'
        : bMeta.source === 'express_server'
        ? 'express_server'
        : bMeta.source === 'cache'
        ? 'cache'
        : 'unavailable';

    if (Array.isArray(balances)) {
      const split = splitCustodiesAndSuspense(balances);
      const ledgerRowCount = Number(bMeta.ledgerRowCount || 0);
      const derivedFromLedger = Boolean(bMeta.derivedFromLedger && ledgerRowCount > 0);
      return {
        balances,
        ...split,
        meta: {
          source: resolvedSource,
          sourceLabelAr: getSourceLabelAr(resolvedSource),
          rowCount: derivedFromLedger ? ledgerRowCount : balances.length,
          asOf,
          asOfIso,
          version: currentVersion,
          error: bMeta.error,
          derivedFromLedger,
          ledgerRowCount
        }
      };
    }
  } catch (err: any) {
    console.warn('[canonicalDataService] Balances load failed:', err);
    return {
      balances: [],
      employeeCustodies: [],
      suspenseFunds: [],
      totalPositiveLiquidityKWD: 0,
      totalNegativeCustodyKWD: 0,
      netPositionKWD: 0,
      meta: {
        source: 'unavailable',
        sourceLabelAr: getSourceLabelAr('unavailable'),
        rowCount: 0,
        asOf,
        asOfIso,
        version: currentVersion,
        error: err?.message || 'تعذر جلب أرصدة العهد حالياً.'
      }
    };
  }

  return {
    balances: [],
    employeeCustodies: [],
    suspenseFunds: [],
    totalPositiveLiquidityKWD: 0,
    totalNegativeCustodyKWD: 0,
    netPositionKWD: 0,
    meta: {
      source: 'unavailable',
      sourceLabelAr: getSourceLabelAr('unavailable'),
      rowCount: 0,
      asOf,
      asOfIso,
      version: currentVersion,
      error: 'تعذر جلب أرصدة العهد حالياً.'
    }
  };
}

/**
 * Canonical transaction audit metrics (single accounting rule for P&L, Budgets, CostControl, Journals).
 */
export function summarizeCanonicalCashAndOpex(rows: NormalizedReportRow[]) {
  let incomeFils = 0;
  let cashOpexFils = 0;
  let accruedOpexFils = 0;
  let settlementFils = 0;
  let transferFils = 0;

  for (const r of rows) {
    const flow = calculateRowCashFlow(r);
    if (isTransferType(r.type, r.category, r.description)) {
      transferFils += flow.incomeFils || flow.expenseFils;
      continue;
    }
    if (isSettlementTransactionType(r.type, r.category, r.description)) {
      settlementFils += flow.cashExpenseFils || flow.expenseFils;
      continue;
    }
    if (flow.incomeFils > 0) {
      incomeFils += flow.incomeFils;
    } else if (flow.isAccrual) {
      accruedOpexFils += flow.unpaidAccrualFils;
    } else if (flow.cashExpenseFils > 0) {
      cashOpexFils += flow.cashExpenseFils;
    }
  }

  return {
    incomeKWD: toKWD(incomeFils),
    cashOpexKWD: toKWD(cashOpexFils),
    accruedOpexKWD: toKWD(accruedOpexFils),
    settlementKWD: toKWD(settlementFils),
    transferKWD: toKWD(transferFils),
    totalOperatingExpenseKWD: toKWD(cashOpexFils + accruedOpexFils)
  };
}
