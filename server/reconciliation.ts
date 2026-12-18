import { calculateRowCashFlow, isTransferType, isSettlementTransactionType } from '../src/utils/format';
import { toFils } from '../src/utils/money';

export interface ReconciliationResultItem {
  entityType: 'employee' | 'branch';
  name: string;
  id: string;
  storedBalanceFils: number;
  storedBalanceKWD: number;
  calculatedBalanceFils: number;
  calculatedBalanceKWD: number;
  discrepancyFils: number;
  discrepancyKWD: number;
  totalIncomeFils: number;
  totalExpenseFils: number;
  transactionsCount: number;
  status: 'balanced' | 'discrepancy_detected';
}

export interface FullReconciliationReport {
  timestamp: string;
  isSystemBalanced: boolean;
  totalDiscrepancyFils: number;
  totalDiscrepancyKWD: number;
  transferSymmetryDiffFils: number;
  totalTransactionsEvaluated: number;
  items: ReconciliationResultItem[];
}

export function performReconciliation(
  transactions: any[],
  employees: { name: string; balance: number }[],
  _branches: string[] = []
): FullReconciliationReport {
  const items: ReconciliationResultItem[] = [];
  let totalDiscrepancyFils = 0;
  let totalTransferInFils = 0;
  let totalTransferOutFils = 0;

  // Verify transfer custody symmetry across all rows
  transactions.forEach(t => {
    const flow = calculateRowCashFlow(t);
    const isTrf = t.type === 'Transfer-In' || t.type === 'Transfer-Out' || isTransferType(t.type || '', t.category, t.description);
    if (isTrf) {
      totalTransferInFils += flow.incomeFils;
      totalTransferOutFils += flow.expenseFils;
    }
  });

  // 1. Employee Reconciliation using exact cash-flow rules (unpaid accruals excluded from cash box,
  // transfers custody-to-custody only, settlements deduct cash without doubling OPEX)
  employees.forEach((emp) => {
    const empNorm = emp.name.trim().toLowerCase();
    const empTxs = transactions.filter(t => String(t.employee || '').trim().toLowerCase() === empNorm);

    let incFils = 0;
    let expFils = 0;

    empTxs.forEach(t => {
      const flow = calculateRowCashFlow(t);
      incFils += flow.incomeFils;
      // Cash custody impact only: unpaid credit accruals do NOT reduce physical cash
      expFils += flow.cashExpenseFils;
    });

    const calculatedBalanceFils = incFils - expFils;
    const storedBalanceFils = toFils(emp.balance || 0);
    const diffFils = storedBalanceFils - calculatedBalanceFils;

    const isBalanced = diffFils === 0;
    if (!isBalanced) {
      totalDiscrepancyFils += Math.abs(diffFils);
    }

    items.push({
      entityType: 'employee',
      name: emp.name,
      id: `emp_${emp.name.replace(/\s+/g, '_')}`,
      storedBalanceFils,
      storedBalanceKWD: storedBalanceFils / 1000,
      calculatedBalanceFils,
      calculatedBalanceKWD: calculatedBalanceFils / 1000,
      discrepancyFils: diffFils,
      discrepancyKWD: diffFils / 1000,
      totalIncomeFils: incFils,
      totalExpenseFils: expFils,
      transactionsCount: empTxs.length,
      status: isBalanced ? 'balanced' : 'discrepancy_detected'
    });
  });

  const transferSymmetryDiffFils = totalTransferInFils - totalTransferOutFils;

  return {
    timestamp: new Date().toISOString(),
    isSystemBalanced: totalDiscrepancyFils === 0,
    totalDiscrepancyFils,
    totalDiscrepancyKWD: totalDiscrepancyFils / 1000,
    transferSymmetryDiffFils,
    totalTransactionsEvaluated: transactions.length,
    items
  };
}
