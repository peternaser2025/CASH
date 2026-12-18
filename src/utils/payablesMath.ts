import { toFils, toKWD } from './money';

export type PayablesStatusFilter = 'All' | 'Outstanding' | 'Due' | 'PartiallyPaid' | 'Paid';

export interface PayableLike {
  amount: number;
  paidAmount: number;
  remainingAmount: number;
  status: 'Due' | 'PartiallyPaid' | 'Paid';
}

export interface PayablesSummaryTotals {
  trueTotals: {
    totalAccrued: number;
    totalPaid: number;
    unpaidRemaining: number;
    partialRemaining: number;
    totalRemaining: number;
    totalCount: number;
    unpaidCount: number;
    partiallyPaidCount: number;
    paidCount: number;
    outstandingCount: number;
  };
  filteredTotals: {
    totalAccrued: number;
    totalPaid: number;
    totalRemaining: number;
    rowCount: number;
    outstandingCount: number;
  };
}

export function filterPayableByStatus(
  status: 'Due' | 'PartiallyPaid' | 'Paid',
  remainingAmount: number,
  statusFilter: PayablesStatusFilter
): boolean {
  if (statusFilter === 'All') return true;
  if (statusFilter === 'Outstanding') {
    return (status === 'Due' || status === 'PartiallyPaid') && toFils(remainingAmount) > 0;
  }
  return status === statusFilter;
}

export function computePayablesTotals<T extends PayableLike>(
  allItems: T[],
  filteredItems: T[]
): PayablesSummaryTotals {
  let allAccruedFils = 0;
  let allPaidFils = 0;
  let unpaidRemFils = 0;
  let partialRemFils = 0;
  let unpaidCount = 0;
  let partiallyPaidCount = 0;
  let paidCount = 0;

  for (const item of allItems) {
    allAccruedFils += toFils(item.amount);
    allPaidFils += toFils(item.paidAmount);
    const remFils = toFils(item.remainingAmount);

    if (item.status === 'Paid' || remFils === 0) {
      paidCount += 1;
    } else if (item.status === 'PartiallyPaid') {
      partiallyPaidCount += 1;
      partialRemFils += remFils;
    } else {
      unpaidCount += 1;
      unpaidRemFils += remFils;
    }
  }

  let filtAccruedFils = 0;
  let filtPaidFils = 0;
  let filtRemFils = 0;
  let filtOutstandingCount = 0;

  for (const item of filteredItems) {
    filtAccruedFils += toFils(item.amount);
    filtPaidFils += toFils(item.paidAmount);
    const remFils = toFils(item.remainingAmount);
    filtRemFils += remFils;
    if (remFils > 0 && item.status !== 'Paid') {
      filtOutstandingCount += 1;
    }
  }

  return {
    trueTotals: {
      totalAccrued: toKWD(allAccruedFils),
      totalPaid: toKWD(allPaidFils),
      unpaidRemaining: toKWD(unpaidRemFils),
      partialRemaining: toKWD(partialRemFils),
      totalRemaining: toKWD(unpaidRemFils + partialRemFils),
      totalCount: allItems.length,
      unpaidCount,
      partiallyPaidCount,
      paidCount,
      outstandingCount: unpaidCount + partiallyPaidCount
    },
    filteredTotals: {
      totalAccrued: toKWD(filtAccruedFils),
      totalPaid: toKWD(filtPaidFils),
      totalRemaining: toKWD(filtRemFils),
      rowCount: filteredItems.length,
      outstandingCount: filtOutstandingCount
    }
  };
}
