import {
  isAccrualType,
  isExcludedFromOperatingExpense,
  isSettlementTransactionType
} from './format';
import { toFils, toKWD } from './money';

export type AccountingBasis = 'accrual' | 'cash';

export interface PLMathTransaction {
  Type: string;
  Category: string;
  Description: string;
  Amount: number;
  isExcluded: number;
  isAccrual?: number;
}

export interface PLMathAccrualItem {
  type: 'رواتب' | 'إيجار' | 'أخرى';
  amount: number;
}

export interface ComputeProfitLossInput {
  viewData: PLMathTransaction[];
  invOpening: number;
  invClosing: number;
  branchMatchedAccruals: PLMathAccrualItem[];
  accountingBasis: AccountingBasis;
  avoidAccrualCashOverlap: boolean;
}

export interface ProfitLossStats {
  income: number;
  purchases: number;
  opex: number;
  byCat: Record<string, number>;
  op: number;
  cl: number;
  accrued: number;
  accS: number;
  accR: number;
  accO: number;
  cogs: number;
  gross: number;
  totalExp: number;
  net: number;
  overlapExcludedCash: number;
  overlapMatchedCategories: string[];
  excludedAccrualsTotal: number;
  cashSettlements: number;
}

export const PL_COGS_CATEGORIES = new Set([
  'مشتريات',
  'مشتريات (آجل/مستحق)',
  'تكلفة البضاعة المباعة',
  'بضاعة'
]);

export function computeProfitLossStats({
  viewData,
  invOpening,
  invClosing,
  branchMatchedAccruals,
  accountingBasis,
  avoidAccrualCashOverlap
}: ComputeProfitLossInput): ProfitLossStats {
  let incomeFils = 0;
  let purchasesFils = 0;
  let opexFils = 0;
  const byCatFils: Record<string, number> = {};

  const manualAccSFils = branchMatchedAccruals
    .filter(a => a.type === 'رواتب')
    .reduce((s, a) => s + toFils(a.amount || 0), 0);
  const manualAccRFils = branchMatchedAccruals
    .filter(a => a.type === 'إيجار')
    .reduce((s, a) => s + toFils(a.amount || 0), 0);
  const manualAccOFils = branchMatchedAccruals
    .filter(a => a.type === 'أخرى')
    .reduce((s, a) => s + toFils(a.amount || 0), 0);

  const accSFils = accountingBasis === 'accrual' ? manualAccSFils : 0;
  const accRFils = accountingBasis === 'accrual' ? manualAccRFils : 0;
  const accOFils = accountingBasis === 'accrual' ? manualAccOFils : 0;
  const accruedFils = accSFils + accRFils + accOFils;

  let overlapExcludedCashFils = 0;
  const overlapMatchedCategories: string[] = [];
  let excludedSheetAccrualsFils = 0;
  let cashSettlementsFils = 0;

  viewData.forEach(r => {
    const amtFils = toFils(r.Amount || 0);
    if (amtFils <= 0) return;

    // Settlements reduce payables; never treat as operating expense in either basis
    if (isSettlementTransactionType(r.Type, r.Category, r.Description)) {
      cashSettlementsFils += amtFils;
      return;
    }

    if (r.isExcluded === 1 || isExcludedFromOperatingExpense(r.Type, r.Category, r.Description)) {
      return;
    }

    const rowIsAccrual = r.isAccrual === 1 || isAccrualType(r.Type, r.Category, r.Description);
    // In Cash Basis, unpaid accrued items must NOT hit P&L
    if (accountingBasis === 'cash' && rowIsAccrual) {
      excludedSheetAccrualsFils += amtFils;
      return;
    }

    if (r.Type === 'Income') {
      incomeFils += amtFils;
    } else if (r.Type === 'Expense') {
      const cName = r.Category || 'مصروفات أخرى';
      if (PL_COGS_CATEGORIES.has(cName)) {
        purchasesFils += amtFils;
      } else {
        // Under Accrual Basis, prevent accrued salaries/rent + cash paid salaries/rent from both hitting P&L
        const isSalaryCat = /رواتب|أجور|راتب/i.test(`${cName} ${r.Description || ''}`);
        const isRentCat = /إيجار|ايجار/i.test(`${cName} ${r.Description || ''}`);
        const overlapsSalary = accountingBasis === 'accrual' && !rowIsAccrual && isSalaryCat && accSFils > 0;
        const overlapsRent = accountingBasis === 'accrual' && !rowIsAccrual && isRentCat && accRFils > 0;

        if ((overlapsSalary || overlapsRent) && avoidAccrualCashOverlap) {
          overlapExcludedCashFils += amtFils;
          if (overlapsSalary && !overlapMatchedCategories.includes('الرواتب')) overlapMatchedCategories.push('الرواتب');
          if (overlapsRent && !overlapMatchedCategories.includes('الإيجارات')) overlapMatchedCategories.push('الإيجارات');
          return;
        }

        opexFils += amtFils;
        byCatFils[cName] = (byCatFils[cName] || 0) + amtFils;
      }
    }
  });

  // In Cash Basis, non-cash opening/closing book inventory adjustments are excluded (COGS = Cash Purchases)
  const opFils = accountingBasis === 'accrual' ? toFils(invOpening) : 0;
  const clFils = accountingBasis === 'accrual' ? toFils(invClosing) : 0;
  const cogsFils = opFils + purchasesFils - clFils;
  const grossFils = incomeFils - cogsFils;
  const totalExpFils = cogsFils + opexFils + accruedFils;
  const netFils = incomeFils - totalExpFils;

  const excludedManualAccrualsFils =
    accountingBasis === 'cash' ? manualAccSFils + manualAccRFils + manualAccOFils : 0;

  const byCat: Record<string, number> = {};
  Object.entries(byCatFils).forEach(([k, v]) => {
    byCat[k] = toKWD(v);
  });

  return {
    income: toKWD(incomeFils),
    purchases: toKWD(purchasesFils),
    opex: toKWD(opexFils),
    byCat,
    op: toKWD(opFils),
    cl: toKWD(clFils),
    accrued: toKWD(accruedFils),
    accS: toKWD(accSFils),
    accR: toKWD(accRFils),
    accO: toKWD(accOFils),
    cogs: toKWD(cogsFils),
    gross: toKWD(grossFils),
    totalExp: toKWD(totalExpFils),
    net: toKWD(netFils),
    overlapExcludedCash: toKWD(overlapExcludedCashFils),
    overlapMatchedCategories,
    excludedAccrualsTotal: toKWD(excludedSheetAccrualsFils + excludedManualAccrualsFils),
    cashSettlements: toKWD(cashSettlementsFils)
  };
}
