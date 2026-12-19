import { EmployeeBalance } from '../types';
import {
  NormalizedReportRow,
  calculateRowCashFlow,
  isTransferType,
  isAccrualType,
  isSettlementTransactionType,
  isExcludedFromOperatingExpense,
  normalizeExcelDate
} from './format';
import { toFils, toKWD } from './money';
import { isSuspenseAccountName, splitCustodiesAndSuspense } from './kuwaitTime';
import { normalizeEntityName } from './statementMath';

export type FundScopeType = 'dashboard_custody' | 'dashboard_suspense' | 'tx_only_extra';

export interface FundExpenseItem {
  id: string | number | null;
  date: string;
  category: string;
  description: string;
  amount: number;
  branch: string;
  type: string;
  isTransfer: boolean;
  isAccrual: boolean;
  isSettlement?: boolean;
}

export interface FundDayRecord {
  employee: string;
  branch: string;
  scope: FundScopeType;
  inEmployeesSheet: boolean;
  openingBalance: number;
  todayOperatingIncome: number;
  todayTransfersIn: number;
  todayIncome: number;
  // Operating expenses ONLY (excludes custody transfers, settlements, fund closings, and unpaid accruals)
  todaySpent: number;
  // Outgoing custody transfers tracked separately so they never inflate operating expense
  todayTransfersOut: number;
  // Payable settlements / fund closings tracked separately
  todaySettlements: number;
  // Total cash outflow = todaySpent + todayTransfersOut + todaySettlements
  totalCashOut: number;
  spentItems: FundExpenseItem[];
  transferOutItems: FundExpenseItem[];
  settlementItems: FundExpenseItem[];
  incomeItems: FundExpenseItem[];
  closingBalance: number;
  unpaidAccruals: number;
  spentCount: number;
  transferOutCount: number;
  settlementCount: number;
  hasSpentToday: boolean;
  hasCashOutToday: boolean;
  hasActivityToday: boolean;
}

export interface DailyFundBridgeSummary {
  operatingExpensesKWD: number;
  outgoingTransfersKWD: number;
  settlementsAndClosingsKWD: number;
  totalCashOutflowsKWD: number;
  custodyFundsCount: number;
  custodyLedgerNetKWD: number;
  custodyLedgerPositiveKWD: number;
  suspenseFundsCount: number;
  suspenseLedgerNetKWD: number;
  suspenseNames: string[];
  extraAccountsCount: number;
  extraAccountsLedgerNetKWD: number;
  extraAccountNames: string[];
  totalAllFundsClosingKWD: number;
  employeesSheetLedgerNetKWD: number;
  dashboardCustodyCount: number;
  dashboardPositiveLiquidityKWD: number;
  dashboardNetPositionKWD: number;
  custodyVsDashboardNetDiffKWD: number;
}

export function classifyFundScope(
  empName: string,
  balances: EmployeeBalance[]
): { scope: FundScopeType; inEmployeesSheet: boolean; matchedBalance?: EmployeeBalance } {
  const normName = normalizeEntityName(empName);
  const matchedBalance = balances.find(
    b => normalizeEntityName(b.name) === normName
  );
  if (matchedBalance) {
    return {
      scope: isSuspenseAccountName(empName) ? 'dashboard_suspense' : 'dashboard_custody',
      inEmployeesSheet: true,
      matchedBalance
    };
  }
  if (isSuspenseAccountName(empName)) {
    return { scope: 'dashboard_suspense', inEmployeesSheet: false };
  }
  return { scope: 'tx_only_extra', inEmployeesSheet: false };
}

export function computeDailyFundPositions(params: {
  fundNames: string[];
  parsedRows: NormalizedReportRow[];
  selectedDate: string;
  balances: EmployeeBalance[];
}): FundDayRecord[] {
  const { fundNames, parsedRows, selectedDate, balances } = params;
  const targetDate = normalizeExcelDate(selectedDate) || selectedDate;
  const recordsMap = new Map<string, FundDayRecord>();

  const initRecord = (empName: string, fallbackBranch = 'المركز الرئيسي'): FundDayRecord => {
    const cls = classifyFundScope(empName, balances);
    const branch = (cls.matchedBalance as any)?.branch || fallbackBranch;
    return {
      employee: empName,
      branch,
      scope: cls.scope,
      inEmployeesSheet: cls.inEmployeesSheet,
      openingBalance: 0,
      todayOperatingIncome: 0,
      todayTransfersIn: 0,
      todayIncome: 0,
      todaySpent: 0,
      todayTransfersOut: 0,
      todaySettlements: 0,
      totalCashOut: 0,
      spentItems: [],
      transferOutItems: [],
      settlementItems: [],
      incomeItems: [],
      closingBalance: 0,
      unpaidAccruals: 0,
      spentCount: 0,
      transferOutCount: 0,
      settlementCount: 0,
      hasSpentToday: false,
      hasCashOutToday: false,
      hasActivityToday: false
    };
  };

  fundNames.forEach(empName => {
    recordsMap.set(empName, initRecord(empName));
  });

  parsedRows.forEach(row => {
    const emp = (row.employee || 'عام').trim();
    if (!emp || emp === 'عام') return;

    if (!recordsMap.has(emp)) {
      recordsMap.set(emp, initRecord(emp, row.branch || 'المركز الرئيسي'));
    }

    const rec = recordsMap.get(emp)!;
    if (row.branch && (!rec.branch || rec.branch === 'المركز الرئيسي')) {
      rec.branch = row.branch;
    }

    const rowDate = normalizeExcelDate(row.date);
    const isTransfer = isTransferType(row.type, row.category, row.description);
    const isSettlement = isSettlementTransactionType(row.type, row.category, row.description);
    const isAccrual = isSettlement ? false : isAccrualType(row.type, row.category, row.description);
    const isExcludedOp = isExcludedFromOperatingExpense(row.type, row.category, row.description);

    // 1. Transactions strictly BEFORE selectedDate -> opening balance (canonical cash-flow helper)
    if (rowDate && targetDate && rowDate < targetDate) {
      rec.openingBalance = toKWD(toFils(rec.openingBalance) + calculateRowCashFlow(row).netCashFils);
      return;
    }

    // 2. Transactions ON selectedDate -> day activity
    if (rowDate && targetDate && rowDate === targetDate) {
      rec.hasActivityToday = true;

      if (isTransfer) {
        if (row.income > 0) {
          rec.todayTransfersIn = toKWD(toFils(rec.todayTransfersIn) + toFils(row.income));
          rec.todayIncome = toKWD(toFils(rec.todayOperatingIncome) + toFils(rec.todayTransfersIn));
          rec.incomeItems.push({
            id: row.id,
            date: row.date,
            category: row.category || 'تحويل عهدة وارد',
            description: row.description,
            amount: row.income,
            branch: row.branch,
            type: row.type,
            isTransfer: true,
            isAccrual: false
          });
        }
        if (row.expense > 0) {
          rec.todayTransfersOut = toKWD(toFils(rec.todayTransfersOut) + toFils(row.expense));
          rec.transferOutCount += 1;
          rec.hasCashOutToday = true;
          rec.transferOutItems.push({
            id: row.id,
            date: row.date,
            category: row.category || 'تحويل عهدة صادر',
            description: row.description,
            amount: row.expense,
            branch: row.branch,
            type: row.type,
            isTransfer: true,
            isAccrual: false
          });
        }
      } else if (isAccrual) {
        rec.unpaidAccruals = toKWD(toFils(rec.unpaidAccruals) + toFils(row.expense));
      } else {
        if (row.income > 0) {
          rec.todayOperatingIncome = toKWD(toFils(rec.todayOperatingIncome) + toFils(row.income));
          rec.todayIncome = toKWD(toFils(rec.todayOperatingIncome) + toFils(rec.todayTransfersIn));
          rec.incomeItems.push({
            id: row.id,
            date: row.date,
            category: row.category,
            description: row.description,
            amount: row.income,
            branch: row.branch,
            type: row.type,
            isTransfer: false,
            isAccrual: false
          });
        }
        if (row.expense > 0) {
          if (isExcludedOp) {
            rec.todaySettlements = toKWD(toFils(rec.todaySettlements) + toFils(row.expense));
            rec.settlementCount += 1;
            rec.hasCashOutToday = true;
            rec.settlementItems.push({
              id: row.id,
              date: row.date,
              category: isSettlement ? `${row.category || 'سداد مستحقات'} (سداد آجل)` : row.category,
              description: row.description,
              amount: row.expense,
              branch: row.branch,
              type: row.type,
              isTransfer: false,
              isAccrual: false,
              isSettlement: true
            });
          } else {
            // Strictly operating cash expenses
            rec.todaySpent = toKWD(toFils(rec.todaySpent) + toFils(row.expense));
            rec.spentCount += 1;
            rec.hasSpentToday = true;
            rec.hasCashOutToday = true;
            rec.spentItems.push({
              id: row.id,
              date: row.date,
              category: row.category,
              description: row.description,
              amount: row.expense,
              branch: row.branch,
              type: row.type,
              isTransfer: false,
              isAccrual: false
            });
          }
        }
      }
    }
  });

  const list: FundDayRecord[] = [];
  recordsMap.forEach(rec => {
    const outFils = toFils(rec.todaySpent) + toFils(rec.todayTransfersOut) + toFils(rec.todaySettlements);
    rec.totalCashOut = toKWD(outFils);
    rec.closingBalance = toKWD(toFils(rec.openingBalance) + toFils(rec.todayIncome) - outFils);
    list.push(rec);
  });

  return list.sort((a, b) => {
    if (a.hasSpentToday && !b.hasSpentToday) return -1;
    if (!a.hasSpentToday && b.hasSpentToday) return 1;
    if (b.todaySpent !== a.todaySpent) return b.todaySpent - a.todaySpent;
    if (b.todayTransfersOut !== a.todayTransfersOut) return b.todayTransfersOut - a.todayTransfersOut;
    return b.closingBalance - a.closingBalance;
  });
}

export function buildDailyFundBridge(
  records: FundDayRecord[],
  balances: EmployeeBalance[]
): DailyFundBridgeSummary {
  let opFils = 0;
  let trOutFils = 0;
  let settFils = 0;

  let custodyNetFils = 0;
  let custodyPosFils = 0;
  let custodyCount = 0;

  let suspenseNetFils = 0;
  let suspenseCount = 0;
  const suspenseNames: string[] = [];

  let extraNetFils = 0;
  let extraCount = 0;
  const extraAccountNames: string[] = [];

  records.forEach(rec => {
    opFils += toFils(rec.todaySpent);
    trOutFils += toFils(rec.todayTransfersOut);
    settFils += toFils(rec.todaySettlements);

    const closeFils = toFils(rec.closingBalance);
    if (rec.scope === 'dashboard_custody') {
      custodyCount += 1;
      custodyNetFils += closeFils;
      if (closeFils > 0) custodyPosFils += closeFils;
    } else if (rec.scope === 'dashboard_suspense') {
      suspenseCount += 1;
      suspenseNetFils += closeFils;
      suspenseNames.push(rec.employee);
    } else {
      extraCount += 1;
      extraNetFils += closeFils;
      extraAccountNames.push(rec.employee);
    }
  });

  const split = splitCustodiesAndSuspense(balances);
  const dashNetFils = toFils(split.netPositionKWD);
  const empSheetNetFils = custodyNetFils + suspenseNetFils;

  return {
    operatingExpensesKWD: toKWD(opFils),
    outgoingTransfersKWD: toKWD(trOutFils),
    settlementsAndClosingsKWD: toKWD(settFils),
    totalCashOutflowsKWD: toKWD(opFils + trOutFils + settFils),
    custodyFundsCount: custodyCount,
    custodyLedgerNetKWD: toKWD(custodyNetFils),
    custodyLedgerPositiveKWD: toKWD(custodyPosFils),
    suspenseFundsCount: suspenseCount,
    suspenseLedgerNetKWD: toKWD(suspenseNetFils),
    suspenseNames,
    extraAccountsCount: extraCount,
    extraAccountsLedgerNetKWD: toKWD(extraNetFils),
    extraAccountNames,
    totalAllFundsClosingKWD: toKWD(custodyNetFils + suspenseNetFils + extraNetFils),
    employeesSheetLedgerNetKWD: toKWD(empSheetNetFils),
    dashboardCustodyCount: split.employeeCustodies.length,
    dashboardPositiveLiquidityKWD: split.totalPositiveLiquidityKWD,
    dashboardNetPositionKWD: split.netPositionKWD,
    custodyVsDashboardNetDiffKWD: toKWD(empSheetNetFils - dashNetFils)
  };
}
