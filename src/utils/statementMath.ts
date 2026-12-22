import {
  NormalizedReportRow,
  calculateRowCashFlow,
  getAccountingOperationType,
  isSettlementTransactionType,
  isTransferType,
  matchBranch,
  normalizeExcelDate
} from './format';
import { toFils, toKWD } from './money';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Normalizes Arabic & Latin entity names (employees/custodians/funds) so matching
 * between the Employees sheet and Transactions sheet is immune to whitespace,
 * casing, alef/taa/yaa variants, diacritics, and zero-width characters.
 */
export const normalizeEntityName = (name?: string | null): string => {
  if (!name) return '';
  return String(name)
    .replace(/[\u200B-\u200F\uFEFF]/g, '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
};

export const isAllFilterValue = (val?: string | null): boolean => {
  if (!val) return true;
  const trimmed = String(val).trim();
  return (
    trimmed === '' ||
    trimmed === 'All' ||
    trimmed === 'all' ||
    trimmed === 'الكل' ||
    trimmed === 'كافة الموظفين' ||
    trimmed === 'كافة الفروع' ||
    trimmed === 'كل الفروع' ||
    trimmed === 'كل الموظفين'
  );
};

export const isMatchingEntityName = (
  rowEmployee?: string | null,
  selectedEmployee?: string | null
): boolean => {
  if (isAllFilterValue(selectedEmployee)) return true;
  return normalizeEntityName(rowEmployee) === normalizeEntityName(selectedEmployee);
};

export const isValidIsoDate = (val?: string | null): val is string => {
  if (!val) return false;
  return ISO_DATE_RE.test(val);
};

/**
 * Normalizes any Excel/sheet date cell to a strict YYYY-MM-DD string,
 * returning '' when missing or unparseable (never falling back to JS Date timezone shifts).
 */
export const toStrictIsoDate = (rawDate?: string | number | null): string => {
  if (rawDate === null || rawDate === undefined || rawDate === '') return '';
  const norm = normalizeExcelDate(rawDate);
  return isValidIsoDate(norm) ? norm : '';
};

export interface StatementScopeFilters {
  employee?: string;
  branch?: string;
  department?: string;
  startDate?: string;
  endDate?: string;
}

export interface RowCashBuckets {
  operatingReceiptFils: number;
  transferInFils: number;
  operatingCashPaymentFils: number;
  transferOutFils: number;
  settlementFils: number;
  unpaidAccrualFils: number;
  incomeFils: number;
  cashExpenseFils: number;
  netCashFils: number;
  isTransfer: boolean;
  isSettlement: boolean;
  isClosing: boolean;
  isAccrual: boolean;
  opType: string;
}

const isFundClosingRow = (type?: string, category?: string, description?: string): boolean => {
  const combined = `${type || ''} ${category || ''} ${description || ''}`;
  return (
    combined.includes('إغلاق صندوق') ||
    combined.includes('تصفية صندوق') ||
    combined.includes('تسوية رصيد') ||
    combined.includes('إغلاق عهدة')
  );
};

/**
 * Canonical cash-bucket classification using `calculateRowCashFlow` as the single
 * source of truth for cash movement, while separating transfers and settlements
 * so receipts and cash payments reconcile visibly to the penny (fils).
 */
export const classifyRowCashBuckets = (row: {
  type?: string;
  category?: string;
  description?: string;
  income?: number | string;
  expense?: number | string;
  amount?: number | string;
  amountFils?: number;
}): RowCashBuckets => {
  const flow = calculateRowCashFlow(row);
  const isTransfer = isTransferType(row.type || '', row.category, row.description);
  const isSettlement = !isTransfer && isSettlementTransactionType(row.type, row.category, row.description);
  const isClosing = !isTransfer && !isSettlement && isFundClosingRow(row.type, row.category, row.description);

  const operatingReceiptFils = isTransfer ? 0 : flow.incomeFils;
  const transferInFils = isTransfer ? flow.incomeFils : 0;

  let transferOutFils = 0;
  let settlementFils = 0;
  let operatingCashPaymentFils = 0;

  if (flow.cashExpenseFils > 0) {
    if (isTransfer) {
      transferOutFils = flow.cashExpenseFils;
    } else if (isSettlement || isClosing) {
      settlementFils = flow.cashExpenseFils;
    } else {
      operatingCashPaymentFils = flow.cashExpenseFils;
    }
  }

  return {
    operatingReceiptFils,
    transferInFils,
    operatingCashPaymentFils,
    transferOutFils,
    settlementFils,
    unpaidAccrualFils: flow.unpaidAccrualFils,
    incomeFils: flow.incomeFils,
    cashExpenseFils: flow.cashExpenseFils,
    netCashFils: flow.netCashFils,
    isTransfer,
    isSettlement,
    isClosing,
    isAccrual: flow.isAccrual,
    opType:
      flow.opType ||
      getAccountingOperationType(
        row.type || '',
        row.category || '',
        row.description || '',
        toKWD(flow.incomeFils),
        toKWD(flow.expenseFils)
      )
  };
};

export const matchesStatementScope = (
  row: { employee?: string; branch?: string; department?: string | null },
  filters: Pick<StatementScopeFilters, 'employee' | 'branch' | 'department'>
): boolean => {
  if (!isAllFilterValue(filters.branch)) {
    if (!matchBranch(row.branch || '', filters.branch || '')) return false;
  }

  const isCity = matchBranch(filters.branch || '', 'سيتي') || filters.branch === 'سيتي';
  if (isCity && !isAllFilterValue(filters.department)) {
    const dep = (filters.department || '').trim();
    const rowDep = (row.department || '').trim();
    if (dep === 'unassigned' || dep === 'غير محدد / بيانات سابقة') {
      if (rowDep !== '') return false;
    } else if (rowDep !== dep) {
      return false;
    }
  }

  if (!isMatchingEntityName(row.employee, filters.employee)) {
    return false;
  }

  return true;
};

export interface OpeningBalanceResult {
  openingBalanceFils: number;
  openingBalanceKWD: number;
  priorRowCount: number;
  undatedRowCount: number;
}

/**
 * Shared opening-balance calculator across statements, daily closing journal,
 * and fund views. Sums cash-impacting movements STRICTLY BEFORE `targetDateIso`
 * (`rowIso < targetIso`) from the FULL transaction history.
 */
export const computeOpeningBalanceBeforeDate = (
  rows: Array<{
    date?: string | number | null;
    employee?: string;
    branch?: string;
    department?: string | null;
    type?: string;
    category?: string;
    description?: string;
    income?: number | string;
    expense?: number | string;
    amount?: number | string;
  }>,
  targetDateIso?: string | null,
  filters: Pick<StatementScopeFilters, 'employee' | 'branch' | 'department'> = {}
): OpeningBalanceResult => {
  const normTarget = toStrictIsoDate(targetDateIso);
  if (!normTarget) {
    return {
      openingBalanceFils: 0,
      openingBalanceKWD: 0,
      priorRowCount: 0,
      undatedRowCount: 0
    };
  }

  let openingBalanceFils = 0;
  let priorRowCount = 0;
  let undatedRowCount = 0;

  for (const row of rows) {
    if (!matchesStatementScope(row, filters)) continue;
    const rowIso = toStrictIsoDate(row.date);
    if (!rowIso) {
      undatedRowCount += 1;
      continue;
    }
    if (rowIso < normTarget) {
      openingBalanceFils += calculateRowCashFlow(row).netCashFils;
      priorRowCount += 1;
    }
  }

  return {
    openingBalanceFils,
    openingBalanceKWD: toKWD(openingBalanceFils),
    priorRowCount,
    undatedRowCount
  };
};

export type StatementRowWithIndex = NormalizedReportRow & { originalRowIndex?: number };

export interface ComputedStatementRow extends StatementRowWithIndex {
  isAccrued: boolean;
  isTransfer: boolean;
  isSettlement: boolean;
  computedBalance: number;
  opType: string;
}

export interface StatementMetricsResult {
  normStartDate: string;
  normEndDate: string;
  totalEntityHistoryCount: number;
  priorRowCount: number;
  periodRowCount: number;
  subsequentRowCount: number;
  undatedRowCount: number;
  otherBranchRowCount: number;

  // All in integer Fils for exact verification
  openingBalanceFils: number;
  periodOperatingReceiptsFils: number;
  periodTransfersInFils: number;
  periodTotalReceiptsFils: number;
  periodOperatingCashPaymentsFils: number;
  periodTransfersOutFils: number;
  periodSettlementsFils: number;
  periodTotalCashPaymentsFils: number;
  periodUnpaidAccrualsFils: number;
  periodNetCashFils: number;
  periodClosingBalanceFils: number;

  subsequentNetFils: number;
  otherBranchScopeNetFils: number;
  fullHistoryClosingBalanceFils: number;
  liveBalanceFils: number | null;
  sheetVsHistoryDiffFils: number | null;
  totalLiveGapFils: number | null;

  // Display values in KWD
  openingBalance: number;
  periodOperatingReceipts: number;
  periodTransfersIn: number;
  periodTotalReceipts: number;
  periodOperatingCashPayments: number;
  periodTransfersOut: number;
  periodSettlements: number;
  periodTotalCashPayments: number;
  periodUnpaidAccruals: number;
  periodTotalExpense: number;
  periodClosingBalance: number;

  subsequentNet: number;
  otherBranchScopeNet: number;
  fullHistoryClosingBalance: number;
  liveBalance: number | null;
  sheetVsHistoryDiff: number | null;
  totalLiveGap: number | null;

  // Explicit reconciliation checks
  isPeriodIdentityReconciled: boolean;
  isLiveIdentityReconciled: boolean;

  allPeriodComputedRows: ComputedStatementRow[];
}

export interface StatementOpeningBalanceEntry {
  employee: string;
  openingBalance: number;
  effectiveDate?: string;
  isActive?: boolean;
}

/**
 * Full-history statement & reconciliation calculator (single source of truth).
 * Must always receive the FULL unfiltered transaction history so opening balance,
 * running balance, subsequent movements, and live-balance bridge are exact.
 */
export const computeStatementMetrics = (params: {
  rawRows: StatementRowWithIndex[];
  filters: StatementScopeFilters;
  liveEmployeeBalance?: number | null;
  openingBalances?: StatementOpeningBalanceEntry[];
}): StatementMetricsResult & {
  appliedOpeningCutoff: { employee: string; openingBalance: number; effectiveDate: string } | null;
} => {
  const { rawRows, filters, liveEmployeeBalance = null, openingBalances = [] } = params;
  const normStartDate = toStrictIsoDate(filters.startDate);
  const normEndDate = toStrictIsoDate(filters.endDate);

  const hasEmployeeFilter = !isAllFilterValue(filters.employee);
  const hasBranchOrDeptFilter =
    !isAllFilterValue(filters.branch) ||
    ((matchBranch(filters.branch || '', 'سيتي') || filters.branch === 'سيتي') &&
      !isAllFilterValue(filters.department));

  const entityRows: StatementRowWithIndex[] = [];
  let otherBranchScopeNetFils = 0;
  let otherBranchRowCount = 0;

  for (const row of rawRows) {
    const inScope = matchesStatementScope(row, filters);
    if (inScope) {
      entityRows.push(row);
    } else if (hasEmployeeFilter && hasBranchOrDeptFilter && isMatchingEntityName(row.employee, filters.employee)) {
      otherBranchScopeNetFils += calculateRowCashFlow(row).netCashFils;
      otherBranchRowCount += 1;
    }
  }

  // Chronological sort using strict ISO YYYY-MM-DD comparison (no Date timezone shift)
  const sortedEntityRows = [...entityRows].sort((a, b) => {
    const isoA = toStrictIsoDate(a.date);
    const isoB = toStrictIsoDate(b.date);
    if (isoA && isoB) {
      if (isoA !== isoB) return isoA.localeCompare(isoB);
    } else if (isoA && !isoB) {
      return -1;
    } else if (!isoA && isoB) {
      return 1;
    }
    const idCmp = String(a.id || '').localeCompare(String(b.id || ''));
    if (idCmp !== 0) return idCmp;
    return (a.originalRowIndex ?? 0) - (b.originalRowIndex ?? 0);
  });

  let appliedOpeningCutoff: { employee: string; openingBalance: number; effectiveDate: string } | null = null;
  let openingBalanceFils = 0;
  if (hasEmployeeFilter && Array.isArray(openingBalances) && openingBalances.length > 0) {
    const matchedOb = openingBalances.find(
      ob => ob && ob.isActive !== false && isMatchingEntityName(ob.employee, filters.employee)
    );
    if (matchedOb && Number.isFinite(matchedOb.openingBalance)) {
      const effDate = toStrictIsoDate(matchedOb.effectiveDate || '');
      openingBalanceFils = toFils(matchedOb.openingBalance);
      appliedOpeningCutoff = {
        employee: matchedOb.employee,
        openingBalance: toKWD(openingBalanceFils),
        effectiveDate: effDate
      };
    }
  }

  let priorRowCount = 0;
  let subsequentNetFils = 0;
  let subsequentRowCount = 0;
  let undatedRowCount = 0;

  let periodOperatingReceiptsFils = 0;
  let periodTransfersInFils = 0;
  let periodOperatingCashPaymentsFils = 0;
  let periodTransfersOutFils = 0;
  let periodSettlementsFils = 0;
  let periodUnpaidAccrualsFils = 0;

  const periodRows: StatementRowWithIndex[] = [];
  const cutoffDate = appliedOpeningCutoff?.effectiveDate || '';

  for (const row of sortedEntityRows) {
    const iso = toStrictIsoDate(row.date);
    if (!iso) undatedRowCount += 1;

    // When an active Settings opening-balance cutoff applies for this employee,
    // ignore all rows strictly prior to effectiveDate (and undated rows) since they
    // are already encapsulated inside OpeningBalance.
    if (cutoffDate && (!iso || iso < cutoffDate)) {
      continue;
    }

    if (normStartDate && iso && iso < normStartDate) {
      openingBalanceFils += calculateRowCashFlow(row).netCashFils;
      priorRowCount += 1;
      continue;
    }

    if (normEndDate && iso && iso > normEndDate) {
      subsequentNetFils += calculateRowCashFlow(row).netCashFils;
      subsequentRowCount += 1;
      continue;
    }

    periodRows.push(row);
  }

  let runningAccFils = openingBalanceFils;
  const allPeriodComputedRows: ComputedStatementRow[] = periodRows.map(pRow => {
    const buckets = classifyRowCashBuckets(pRow);

    periodOperatingReceiptsFils += buckets.operatingReceiptFils;
    periodTransfersInFils += buckets.transferInFils;
    periodOperatingCashPaymentsFils += buckets.operatingCashPaymentFils;
    periodTransfersOutFils += buckets.transferOutFils;
    periodSettlementsFils += buckets.settlementFils;
    periodUnpaidAccrualsFils += buckets.unpaidAccrualFils;

    runningAccFils += buckets.netCashFils;

    return {
      ...pRow,
      isAccrued: buckets.isAccrual,
      isTransfer: buckets.isTransfer,
      isSettlement: buckets.isSettlement || buckets.isClosing,
      computedBalance: toKWD(runningAccFils),
      opType: buckets.opType
    };
  });

  const periodTotalReceiptsFils = periodOperatingReceiptsFils + periodTransfersInFils;
  const periodTotalCashPaymentsFils =
    periodOperatingCashPaymentsFils + periodTransfersOutFils + periodSettlementsFils;
  const periodNetCashFils = periodTotalReceiptsFils - periodTotalCashPaymentsFils;
  const periodClosingBalanceFils = openingBalanceFils + periodNetCashFils;

  const fullHistoryClosingBalanceFils =
    periodClosingBalanceFils + subsequentNetFils + otherBranchScopeNetFils;

  const liveBalanceFils =
    liveEmployeeBalance !== null && liveEmployeeBalance !== undefined && Number.isFinite(liveEmployeeBalance)
      ? toFils(liveEmployeeBalance)
      : null;

  const sheetVsHistoryDiffFils =
    liveBalanceFils !== null ? liveBalanceFils - fullHistoryClosingBalanceFils : null;

  const totalLiveGapFils =
    liveBalanceFils !== null ? liveBalanceFils - periodClosingBalanceFils : null;

  const isPeriodIdentityReconciled =
    runningAccFils === periodClosingBalanceFils &&
    openingBalanceFils + periodTotalReceiptsFils - periodTotalCashPaymentsFils === periodClosingBalanceFils;

  const isLiveIdentityReconciled =
    liveBalanceFils === null ||
    periodClosingBalanceFils + subsequentNetFils + otherBranchScopeNetFils + (sheetVsHistoryDiffFils ?? 0) ===
      liveBalanceFils;

  return {
    normStartDate,
    normEndDate,
    totalEntityHistoryCount: sortedEntityRows.length,
    priorRowCount,
    periodRowCount: periodRows.length,
    subsequentRowCount,
    undatedRowCount,
    otherBranchRowCount,

    openingBalanceFils,
    periodOperatingReceiptsFils,
    periodTransfersInFils,
    periodTotalReceiptsFils,
    periodOperatingCashPaymentsFils,
    periodTransfersOutFils,
    periodSettlementsFils,
    periodTotalCashPaymentsFils,
    periodUnpaidAccrualsFils,
    periodNetCashFils,
    periodClosingBalanceFils,

    subsequentNetFils,
    otherBranchScopeNetFils,
    fullHistoryClosingBalanceFils,
    liveBalanceFils,
    sheetVsHistoryDiffFils,
    totalLiveGapFils,

    openingBalance: toKWD(openingBalanceFils),
    periodOperatingReceipts: toKWD(periodOperatingReceiptsFils),
    periodTransfersIn: toKWD(periodTransfersInFils),
    periodTotalReceipts: toKWD(periodTotalReceiptsFils),
    periodOperatingCashPayments: toKWD(periodOperatingCashPaymentsFils),
    periodTransfersOut: toKWD(periodTransfersOutFils),
    periodSettlements: toKWD(periodSettlementsFils),
    periodTotalCashPayments: toKWD(periodTotalCashPaymentsFils),
    periodUnpaidAccruals: toKWD(periodUnpaidAccrualsFils),
    periodTotalExpense: toKWD(periodTotalCashPaymentsFils + periodUnpaidAccrualsFils),
    periodClosingBalance: toKWD(periodClosingBalanceFils),

    subsequentNet: toKWD(subsequentNetFils),
    otherBranchScopeNet: toKWD(otherBranchScopeNetFils),
    fullHistoryClosingBalance: toKWD(fullHistoryClosingBalanceFils),
    liveBalance: liveBalanceFils !== null ? toKWD(liveBalanceFils) : null,
    sheetVsHistoryDiff: sheetVsHistoryDiffFils !== null ? toKWD(sheetVsHistoryDiffFils) : null,
    totalLiveGap: totalLiveGapFils !== null ? toKWD(totalLiveGapFils) : null,

    isPeriodIdentityReconciled,
    isLiveIdentityReconciled,

    allPeriodComputedRows,
    appliedOpeningCutoff
  };
};
