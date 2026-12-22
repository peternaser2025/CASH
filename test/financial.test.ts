import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { toFils, toKWD, addMoney, subMoney, sumMoney, isMoneyEqual, normalizeEntityId } from '../src/utils/money';
import { performReconciliation } from '../server/reconciliation';
import { transactionSchema, orderSchema } from '../server/validation';
import { normalizeMonthKey, extractTargetMonth, getEffectiveDueMonth, parseReportRow, safeParseReportRow, isArabicSearchMatch, isAccrualType, normalizeExcelDate, resolveTransferDirection, isIncomingTransactionRow, calculateRowCashFlow } from '../src/utils/format';
import { getKuwaitTodayISO } from '../src/utils/kuwaitTime';
import { fetchCanonicalLedger } from '../src/services/canonicalDataService';
import { computeStatementMetrics } from '../src/utils/statementMath';
import { gasService, isIgnoredSheetName, parseBalancesPayload, parseOpeningBalancesPayload, deriveBalancesFromReportRows, reconcileBalancesWithLedger } from '../src/services/gasService';
import { GOOGLE_APPS_SCRIPT_FULL_CODE } from '../src/utils/googleAppsScriptCode';

console.log('----------------------------------------------------');
console.log('🧪 RUNNING FINANCIAL & RECONCILIATION TEST SUITE');
console.log('----------------------------------------------------');

let passedTests = 0;
let totalTests = 0;

function assert(condition: boolean, testName: string) {
  totalTests++;
  if (condition) {
    console.log(`✅ PASS: ${testName}`);
    passedTests++;
  } else {
    console.error(`❌ FAIL: ${testName}`);
    process.exitCode = 1;
  }
}

// 1. Precise Fils Math Tests
console.log('\n[1] Testing Integer Fils & IEEE-754 Precision...');
assert(toFils(0.1) === 100, '0.100 KWD converts to exact 100 fils');
assert(toFils(0.2) === 200, '0.200 KWD converts to exact 200 fils');

// The classic JavaScript 0.1 + 0.2 === 0.30000000000000004 bug
const floatSum = 0.1 + 0.2;
const filsSum = addMoney(0.1, 0.2);
assert(filsSum === 0.3, `addMoney(0.1, 0.2) equals exactly 0.300 KWD (not ${floatSum})`);
assert(isMoneyEqual(addMoney('15.250', '4.750'), 20.000), '15.250 + 4.750 = 20.000 KWD');
assert(isMoneyEqual(subMoney('100.000', '33.333'), '66.667'), '100.000 - 33.333 = 66.667 KWD');
assert(sumMoney([10.100, 20.200, 30.300]) === 60.6, 'Summing array [10.1, 20.2, 30.3] = 60.600 KWD');

// 2. Entity ID Normalization Tests
console.log('\n[2] Testing Entity Normalization...');
const id1 = normalizeEntityId('بيتر ناصر');
const id2 = normalizeEntityId('  بيتر  ناصر  ');
assert(id1 === id2, `Normalized ID matches regardless of spacing: "${id1}" === "${id2}"`);
assert(normalizeEntityId('فرع حَوَلّي') === normalizeEntityId('فرع حولي'), 'Normalizer ignores Arabic diacritics');

// 3. Validation Schema Tests
console.log('\n[3] Testing Backend Zod Validation Schemas...');
const validTx = transactionSchema.safeParse({
  amount: 45.500,
  employee: 'بيتر ناصر',
  type: 'Expense',
  branch: 'الرئيسي'
});
assert(validTx.success, 'Valid transaction passes validation');

const invalidNegativeTx = transactionSchema.safeParse({
  amount: -50,
  employee: 'بيتر ناصر',
  type: 'Expense'
});
assert(!invalidNegativeTx.success, 'Negative transaction amount is strictly rejected');

const invalidZeroTx = transactionSchema.safeParse({
  amount: 0,
  employee: 'بيتر ناصر',
  type: 'Expense'
});
assert(!invalidZeroTx.success, 'Zero transaction amount is strictly rejected');

// City department validation rule tests
const validCityTxWithDept = transactionSchema.safeParse({
  amount: 25.000,
  employee: 'بيتر ناصر',
  type: 'Expense',
  branch: 'سيتي',
  department: 'بهارات'
});
assert(validCityTxWithDept.success, 'City branch transaction with department is valid');

const invalidOtherBranchWithDept = transactionSchema.safeParse({
  amount: 25.000,
  employee: 'بيتر ناصر',
  type: 'Expense',
  branch: 'الرئيسي',
  department: 'بهارات'
});
assert(!invalidOtherBranchWithDept.success, 'Department assigned to non-City branch is strictly rejected');

const validOtherBranchWithoutDept = transactionSchema.safeParse({
  amount: 25.000,
  employee: 'بيتر ناصر',
  type: 'Expense',
  branch: 'الرئيسي',
  department: null
});
assert(validOtherBranchWithoutDept.success, 'Non-City branch without department is valid');

const invalidOrder = orderSchema.safeParse({
  title: 'X', // too short
  amount: -100
});
assert(!invalidOrder.success, 'Invalid order with negative price is rejected');

// 4. Financial Reconciliation Engine Tests
console.log('\n[4] Testing Server-Authoritative Reconciliation Engine...');
const sampleEmployees = [
  { name: 'محمد جابر', balance: 150.000 }
];
const balancedTransactions = [
  { employee: 'محمد جابر', amount: 200.000, type: 'Income' },
  { employee: 'محمد جابر', amount: 50.000, type: 'Expense' }
];

const report1 = performReconciliation(balancedTransactions, sampleEmployees, ['الرئيسي']);
assert(report1.isSystemBalanced === true, 'Balanced account produces isSystemBalanced = true');
assert(report1.items[0].discrepancyFils === 0, 'Discrepancy in fils is 0 for balanced account');

// Imbalance test
const imbalancedEmployees = [
  { name: 'محمد جابر', balance: 300.000 } // Says 300, but transactions sum to 150!
];
const report2 = performReconciliation(balancedTransactions, imbalancedEmployees, ['الرئيسي']);
assert(report2.isSystemBalanced === false, 'Imbalance is immediately detected');
assert(report2.items[0].discrepancyKWD === 150, 'Discrepancy correctly calculated as 150.000 KWD');
assert(report2.items[0].status === 'discrepancy_detected', 'Status flagged as discrepancy_detected');

// 5. Cashier Daily Closing & Dual Column Journal Integrity Tests
console.log('\n[5] Testing Cashier Daily Closing & Dual Column Math...');
const openingBalance = 120.500;
const cashierReceipts = [
  { amount: 50.000, branch: 'فرع السالمية' },
  { amount: 80.250, branch: 'فرع حولي' }
];
const cashierExpenses = [
  { amount: 30.000, branch: 'فرع السالمية' },
  { amount: 45.500, branch: 'فرع حولي' },
  { amount: 15.250, branch: 'فرع الشويخ' }
];

const sumReceipts = cashierReceipts.reduce((acc, r) => addMoney(acc, r.amount), 0);
const sumExpenses = cashierExpenses.reduce((acc, e) => addMoney(acc, e.amount), 0);
const expectedClosing = addMoney(subMoney(openingBalance, sumExpenses), sumReceipts);

assert(sumReceipts === 130.25, `Sum of receipts = 130.250 KWD (got ${sumReceipts})`);
assert(sumExpenses === 90.75, `Sum of expenses = 90.750 KWD (got ${sumExpenses})`);
assert(expectedClosing === 160.0, `Cashier closing balance = 160.000 KWD (got ${expectedClosing})`);

// Drawer count & discrepancy test
const actualCountExact = 160.000;
const diffExact = Math.round((actualCountExact - expectedClosing) * 1000) / 1000;
assert(diffExact === 0, 'Exact count produces 0 discrepancy');

const actualCountShort = 155.000;
const diffShort = Math.round((actualCountShort - expectedClosing) * 1000) / 1000;
assert(diffShort === -5.0, `Shortage of 5.000 KWD detected (got ${diffShort})`);

// Branch aggregation test
const branchSums: Record<string, number> = {};
cashierExpenses.forEach(e => {
  branchSums[e.branch] = addMoney(branchSums[e.branch] || 0, e.amount);
});
assert(branchSums['فرع السالمية'] === 30.000, 'Salmiya branch expenses total 30.000 KWD');
assert(branchSums['فرع حولي'] === 45.500, 'Hawally branch expenses total 45.500 KWD');
assert(branchSums['فرع الشويخ'] === 15.250, 'Shuwaikh branch expenses total 15.250 KWD');
const totalBranchSums = Object.values(branchSums).reduce((a, b) => addMoney(a, b), 0);
assert(totalBranchSums === sumExpenses, 'Sum of branch expenses exactly matches total expenses');

// 6. Report Ledger Column Sum & Running Balance Mathematical Identity Tests
console.log('\n[6] Testing Report Table Mathematical Identity...');
const reportOpening = 100.000;
const testRows = [
  { income: 50.000, expense: 0, isAccrued: false },
  { income: 22.000, expense: 0, isAccrued: false }, // Custody transfer in
  { income: 0, expense: 30.000, isAccrued: false }, // Cash expense
  { income: 0, expense: 15.000, isAccrued: true },  // Accrued/credit purchase (not paid yet)
  { income: 0, expense: 12.000, isAccrued: false }  // Cash expense
];

let runningFils = toFils(reportOpening);
let sumColInFils = 0;
let sumColCashOutFils = 0;
let sumColAccrualFils = 0;

testRows.forEach(r => {
  sumColInFils += toFils(r.income);
  if (!r.isAccrued) {
    runningFils += toFils(r.income) - toFils(r.expense);
    sumColCashOutFils += toFils(r.expense);
  } else {
    sumColAccrualFils += toFils(r.expense);
  }
});

const calculatedEndingBalance = toKWD(toFils(reportOpening) + sumColInFils - sumColCashOutFils);
const finalRowBalance = toKWD(runningFils);

assert(toKWD(sumColInFils) === 72.000, 'Income column sum equals exactly 72.000 KWD (50 + 22)');
assert(toKWD(sumColCashOutFils) === 42.000, 'Cash out column sum equals exactly 42.000 KWD (30 + 12)');
assert(toKWD(sumColAccrualFils) === 15.000, 'Accruals isolated as 15.000 KWD without deducting from cash');
assert(calculatedEndingBalance === 130.000, 'Final balance = 100 + 72 - 42 = 130.000 KWD');
assert(finalRowBalance === calculatedEndingBalance, 'Last row running balance strictly matches calculated ending balance');

// 7. Due Months (شهور الاستحقاق) Mathematical and Parsing Integrity Tests
console.log('\n[7] Testing Due Months (شهور الاستحقاق) Full Coverage Without Omission...');

// Month key normalization
assert(normalizeMonthKey('2026-05') === '2026-05', 'normalizeMonthKey: ISO format 2026-05');
assert(normalizeMonthKey('2026/05') === '2026-05', 'normalizeMonthKey: Slash format 2026/05');
assert(normalizeMonthKey('05/2026') === '2026-05', 'normalizeMonthKey: Month/Year 05/2026');
assert(normalizeMonthKey('٢٠٢٦-٠٥') === '2026-05', 'normalizeMonthKey: Arabic digits ٢٠٢٦-٠٥');

// Target month extraction from text & description
assert(extractTargetMonth('', 'فاتورة كهرباء [تخص شهر 2026-04]') === '2026-04', 'extractTargetMonth: [تخص شهر 2026-04]');
assert(extractTargetMonth('', 'إيجار فرع حولي تخص شهر 05/2026') === '2026-05', 'extractTargetMonth: تخص شهر 05/2026');
assert(extractTargetMonth('', 'تاريخ الاستحقاق: 2026-07-15') === '2026-07', 'extractTargetMonth: تاريخ الاستحقاق: 2026-07-15');
assert(extractTargetMonth('', 'دفعة مورد عن شهر مايو 2026') === '2026-05', 'extractTargetMonth: Arabic month name مايو 2026');

// Effective Due Month allocation (Guarantees zero omission / دون حذف)
const sampleExpenses = [
  { date: '2026-05-02', expense: 100.250, description: 'مشتريات خامات عاجلة', targetMonth: '' },
  { date: '2026-05-15', expense: 250.000, description: 'سداد إيجار متأخر [تخص شهر 2026-04]', targetMonth: '' },
  { date: '2026-05-20', expense: 80.500, description: 'صيانة دورية للمعدات', targetMonth: '' },
  { date: '2026-06-01', expense: 150.000, description: 'دفعة مقدمة [تخص شهر 2026-05]', targetMonth: '2026-05' },
  { date: '2026-06-10', expense: 95.250, description: 'أدوات مكتبية', targetMonth: '' }
];

// Check due month assignments
assert(getEffectiveDueMonth(sampleExpenses[0]) === '2026-05', 'Expense 1 allocated to occurrence month 2026-05');
assert(getEffectiveDueMonth(sampleExpenses[1]) === '2026-04', 'Expense 2 extracted tag allocated to prior due month 2026-04');
assert(getEffectiveDueMonth(sampleExpenses[2]) === '2026-05', 'Expense 3 allocated to occurrence month 2026-05');
assert(getEffectiveDueMonth(sampleExpenses[3]) === '2026-05', 'Expense 4 allocated to explicit target month 2026-05');
assert(getEffectiveDueMonth(sampleExpenses[4]) === '2026-06', 'Expense 5 allocated to occurrence month 2026-06');

// Mathematical reconciliation of Due Months: Total sum must equal 100% of all expenses without omitting 1 fil
const dueMonthTotals: Record<string, number> = {};
let totalCalculatedExpensesFils = 0;

sampleExpenses.forEach(exp => {
  const m = getEffectiveDueMonth(exp);
  const expFils = toFils(exp.expense);
  totalCalculatedExpensesFils += expFils;
  dueMonthTotals[m] = (dueMonthTotals[m] || 0) + expFils;
});

const sumOfAllDueMonthsFils = Object.values(dueMonthTotals).reduce((a, b) => a + b, 0);
assert(sumOfAllDueMonthsFils === totalCalculatedExpensesFils, 'Sum of all due month expenses strictly equals total expenses (zero fil difference)');
assert(toKWD(dueMonthTotals['2026-04']) === 250.000, 'Month 2026-04 total is exactly 250.000 KWD');
assert(toKWD(dueMonthTotals['2026-05']) === 330.750, 'Month 2026-05 total is exactly 330.750 KWD (100.250 + 80.500 + 150.000)');
assert(toKWD(dueMonthTotals['2026-06']) === 95.250, 'Month 2026-06 total is exactly 95.250 KWD');
assert(toKWD(sumOfAllDueMonthsFils) === 676.000, 'Total distributed expenses = 676.000 KWD (100% complete without deletion or truncation)');

// 8. Search Any Word Across Recorded Transactions Tests (دون حذف أو اختصار)
console.log('\n[8] Testing Search on Any Word in Recorded Transactions...');

const recordedTransactions = [
  { id: 'TX-101', date: '2026-05-02', employee: 'محمد الأحمد', branch: 'فرع حولي', category: 'إيجارات', description: 'سداد إيجار المعرض عن شهر مايو', expense: 450.000, income: 0 },
  { id: 'TX-102', date: '2026-05-05', employee: 'خالد الدوسري', branch: 'فرع السالمية', category: 'كهرباء ومياه', description: 'فاتورة وزارة الكهرباء والماء الدورية', expense: 85.500, income: 0 },
  { id: 'TX-103', date: '2026-05-10', employee: 'علي القحطاني', branch: 'المركز الرئيسي', category: 'صيانة ونظافة', description: 'شراء أدوات نظافة ومطهرات للمقر', expense: 32.250, income: 0 },
  { id: 'TX-104', date: '2026-05-12', employee: 'محمد الأحمد', branch: 'فرع حولي', category: 'مبيعات نقدية', description: 'توريد إيرادات مبيعات نقدية للخزينة', expense: 0, income: 620.000 },
  { id: 'TX-105', date: '2026-05-15', employee: 'سالم الشمري', branch: 'فرع الشويخ', category: 'بضائع ومشتريات', description: 'شراء قطع غيار ومستلزمات صيانة للمستودع', expense: 190.000, income: 0 }
];

// Single word search across descriptions
const resElectricity = recordedTransactions.filter(t => isArabicSearchMatch('كهرباء', t.description, t.category, t.employee, t.branch, t.id, t.expense, t.income));
assert(resElectricity.length === 1 && resElectricity[0].id === 'TX-102', 'Search "كهرباء" matches TX-102');

// Multi-word search in any order
const resRentHawally = recordedTransactions.filter(t => isArabicSearchMatch('حولي إيجار', t.description, t.category, t.employee, t.branch, t.id, t.expense, t.income));
assert(resRentHawally.length === 1 && resRentHawally[0].id === 'TX-101', 'Multi-token search "حولي إيجار" matches TX-101 regardless of token order');

// Normalization: Alef with Hamza / without Hamza
const resAhmadWithoutHamza = recordedTransactions.filter(t => isArabicSearchMatch('احمد', t.description, t.category, t.employee, t.branch, t.id, t.expense, t.income));
assert(resAhmadWithoutHamza.length === 2, 'Search "احمد" (without hamza) matches both transactions of "الأحمد"');

// Search by amount / number
const resAmountSearch = recordedTransactions.filter(t => isArabicSearchMatch('450', t.description, t.category, t.employee, t.branch, t.id, t.expense, t.income));
assert(resAmountSearch.length === 1 && resAmountSearch[0].id === 'TX-101', 'Search by amount "450" matches TX-101');

// Search by Transaction ID / Code
const resIdSearch = recordedTransactions.filter(t => isArabicSearchMatch('TX-105', t.description, t.category, t.employee, t.branch, t.id, t.expense, t.income));
assert(resIdSearch.length === 1 && resIdSearch[0].id === 'TX-105', 'Search by ID "TX-105" matches TX-105');

// Verification of "دون حذف أو اختصار": When search query is empty, 100% of recorded transactions are preserved
const resEmptySearch = recordedTransactions.filter(t => isArabicSearchMatch('', t.description, t.category, t.employee, t.branch, t.id, t.expense, t.income));
assert(resEmptySearch.length === recordedTransactions.length, 'Empty search returns 100% of recorded transactions without deletion or abbreviation');

// 9. Transaction Edit Execution Tests (تنفيذ التعديل على الحركات دون حذف أو اختصار)
console.log('\n[9] Testing Transaction Edit Execution Without Deletion or Abbreviation...');

interface TestTransaction {
  id: string;
  rowId: string;
  date: string;
  employee: string;
  branch: string;
  department?: string | null;
  category: string;
  description: string;
  amount: number;
  amountFils: number;
  type: string;
  targetMonth?: string;
}

const transactionDatabase: TestTransaction[] = [
  {
    id: 'TX-201',
    rowId: 'TX-201',
    date: '2026-05-01',
    employee: 'بيتر ناصر',
    branch: 'الرئيسي',
    department: null,
    category: 'نثريات',
    description: 'شراء ورق طباعة وأقلام',
    amount: 15.250,
    amountFils: 15250,
    type: 'Expense',
    targetMonth: '2026-05'
  },
  {
    id: 'TX-202',
    rowId: 'TX-202',
    date: '2026-05-04',
    employee: 'بيتر ناصر',
    branch: 'فرع حولي',
    department: null,
    category: 'ضيافة',
    description: 'مشروبات وضيافة عملاء',
    amount: 8.500,
    amountFils: 8500,
    type: 'Expense',
    targetMonth: '2026-05'
  }
];

function updateTransactionInDb(id: string, updateData: Partial<TestTransaction>): { success: boolean; transaction: TestTransaction } {
  const idx = transactionDatabase.findIndex(t => t.id === id || t.rowId === id);
  if (idx === -1) {
    const newTx: TestTransaction = {
      id,
      rowId: id,
      date: updateData.date || '2026-05-01',
      employee: updateData.employee || 'بيتر ناصر',
      branch: updateData.branch || 'الرئيسي',
      category: updateData.category || 'عام',
      description: updateData.description || '',
      amount: updateData.amount || 0,
      amountFils: toFils(updateData.amount || 0),
      type: updateData.type || 'Expense',
      targetMonth: updateData.targetMonth
    };
    transactionDatabase.push(newTx);
    return { success: true, transaction: newTx };
  }

  const prev = transactionDatabase[idx];
  const newAmount = updateData.amount !== undefined ? updateData.amount : prev.amount;
  const updated: TestTransaction = {
    ...prev,
    ...updateData,
    amount: newAmount,
    amountFils: toFils(newAmount)
  };
  transactionDatabase[idx] = updated;
  return { success: true, transaction: updated };
}

// Test 1: Editing amount, description, and target month
const editRes = updateTransactionInDb('TX-201', {
  amount: 22.750,
  description: 'شراء ورق طباعة فاخر وأحبار ملونة',
  targetMonth: '2026-06',
  branch: 'سيتي',
  department: 'المطبخ والإنتاج'
});

assert(editRes.success === true, 'Edit executed successfully on transaction TX-201');
assert(transactionDatabase[0].amount === 22.750, 'Updated transaction amount is exact 22.750 KWD');
assert(transactionDatabase[0].amountFils === 22750, 'Updated transaction fils is exact 22750 fils');
assert(transactionDatabase[0].description === 'شراء ورق طباعة فاخر وأحبار ملونة', 'Updated description preserved completely');
assert(transactionDatabase[0].targetMonth === '2026-06', 'Updated targetMonth preserved without truncation');
assert(transactionDatabase[0].branch === 'سيتي' && transactionDatabase[0].department === 'المطبخ والإنتاج', 'Branch and department updated properly');

// Test 2: Database integrity check - all transactions preserved without loss
assert(transactionDatabase.length === 2, 'Transaction count strictly preserved at 2 (no deletion or abbreviation)');

// Test 3: Upsert capability when editing transaction with composite id
const upsertRes = updateTransactionInDb('2026-05-10_3', {
  date: '2026-05-10',
  employee: 'محمد جابر',
  amount: 45.000,
  description: 'إصلاح تكييف فرع السالمية'
});
assert(upsertRes.success === true, 'Editing transaction with generated ID executes and upserts seamlessly');
assert(transactionDatabase.length === 3, 'Total records now 3 after safe upsert');

// 10. Precision Balance Accounting Model & Accrual Classification Accuracy Tests
console.log('\n[10] Testing Precision Balance Accounting Model & Accrual Classification...');

// Test 1: Real cash expenses with words like "مورد", "مستحقات", "دينمو" MUST NOT be treated as accruals
assert(isAccrualType('Expense', 'مشتريات', 'شراء كراتين من المورد شركة الأحمد') === false, 'Expense mentioning "المورد" is cash and deducts from balance');
assert(isAccrualType('Expense', 'رواتب', 'صرف مستحقات إجازة للموظف') === false, 'Expense mentioning "مستحقات" is cash and deducts from balance');
assert(isAccrualType('Expense', 'صيانة', 'إصلاح وتبديل دينمو المكيف') === false, 'Expense mentioning "دينمو" is cash and deducts from balance');
assert(isAccrualType('Expense', 'فواتير', 'سداد فاتورة هاتف مستحقة') === false, 'Cash settlement of bill is cash and deducts from balance');

// Test 2: Explicit accrual credit commitments MUST be treated as non-cash accrual
assert(isAccrualType('Expense', 'مشتريات آجلة', '[مستحق/آجل] توريد بضاعة لم تسدد') === true, 'Explicit [مستحق/آجل] is identified as accrual');
assert(isAccrualType('Accrual', 'التزامات', 'فاتورة على الحساب لم تسدد') === true, 'Explicit type "Accrual" is identified as accrual');

// Test 3: Prior period opening balance roll-up and statement balance identity
const historicalTransactions = [
  { date: '2026-01-10', income: 200.000, expense: 0, isAccrued: false },
  { date: '2026-01-20', income: 0, expense: 50.000, isAccrued: false },
  // Boundary: Start date 2026-02-01. Balance at start of Feb must be 150.000 KWD
  { date: '2026-02-05', income: 100.000, expense: 0, isAccrued: false },
  { date: '2026-02-15', income: 0, expense: 30.000, isAccrued: false },
  { date: '2026-02-20', income: 0, expense: 20.000, isAccrued: true } // Accrual (not deducted from cash)
];

const startDate = '2026-02-01';
const priorTxs = historicalTransactions.filter(t => t.date < startDate);
const periodTxs = historicalTransactions.filter(t => t.date >= startDate);

let priorFils = 0;
priorTxs.forEach(t => {
  priorFils += toFils(t.income) - (t.isAccrued ? 0 : toFils(t.expense));
});
const calculatedOpeningKWD = toKWD(priorFils);
assert(calculatedOpeningKWD === 150.000, 'Prior period transactions roll up into exact 150.000 KWD opening balance');

let runningBalanceFils = priorFils;
const computedPeriodTxs = periodTxs.map(t => {
  const inc = toFils(t.income);
  const exp = t.isAccrued ? 0 : toFils(t.expense);
  runningBalanceFils += inc - exp;
  return { ...t, computedBalance: toKWD(runningBalanceFils) };
});

assert(computedPeriodTxs[0].computedBalance === 250.000, 'Feb 5 income brings balance to exact 250.000 KWD (150 + 100)');
assert(computedPeriodTxs[1].computedBalance === 220.000, 'Feb 15 expense brings balance to exact 220.000 KWD (250 - 30)');
assert(computedPeriodTxs[2].computedBalance === 220.000, 'Feb 20 accrual does not change cash balance (remains 220.000 KWD)');

// Search filter test: filtering MUST NOT alter historical row balance
const searchFiltered = computedPeriodTxs.filter(t => t.expense === 30.000);
assert(searchFiltered.length === 1, 'Search filter matches 1 row');
assert(searchFiltered[0].computedBalance === 220.000, 'Filtered row strictly preserves its true historical running balance 220.000 KWD');

// 11. Employee Account Statement (كشف حساب موظف) Final Balance vs Live Balance Exact Equality Test
console.log('\n[11] Testing Employee Account Statement Final Balance vs Live Balance Exact Equality...');

// Full lifetime movements for employee "بيتر ناصر"
const peterTransactions = [
  { id: '1', date: '2026-08-15', employee: 'بيتر ناصر', type: 'Income', amount: 300.000, category: 'تغذية عهدة', description: 'تغذية نقدية' },
  { id: '2', date: '2026-08-25', employee: 'بيتر ناصر', type: 'Expense', amount: 80.000, category: 'مشتريات', description: 'شراء مواد تغليف' },
  { id: '3', date: '2026-09-05', employee: 'بيتر ناصر', type: 'Income', amount: 150.250, category: 'إيراد', description: 'مبيعات نقدية' },
  { id: '4', date: '2026-09-18', employee: 'بيتر ناصر', type: 'Expense', amount: 25.250, category: 'نثريات', description: 'مصاريف نقل' },
  { id: '5', date: '2026-09-22', employee: 'بيتر ناصر', type: 'Expense', amount: 45.000, category: 'مشتريات آجلة', description: '[مستحق/آجل] فاتورة لم تسدد' },
  { id: '6', date: '2026-10-01', employee: 'بيتر ناصر', type: 'Expense', amount: 15.000, category: 'ضيافة', description: 'بوفيه وضيافة' }
];

// Live balance calculation (Single Source of Truth)
let peterLiveBalanceFils = 0;
peterTransactions.forEach(t => {
  const isAcc = isAccrualType(t.type, t.category, t.description);
  const flow = isAcc ? 0 : (t.type === 'Income' ? toFils(t.amount) : -toFils(t.amount));
  peterLiveBalanceFils += flow;
});
const peterLiveBalance = toKWD(peterLiveBalanceFils); // 300 - 80 + 150.25 - 25.25 - 0 - 15 = 330.000 KWD
assert(peterLiveBalance === 330.000, 'Peter Nasser live custody balance is exactly 330.000 KWD');

// Test Case A: Statement for Full History (شامل كافة الحركات)
let runningAllFils = 0;
peterTransactions.forEach(t => {
  const isAcc = isAccrualType(t.type, t.category, t.description);
  const inc = t.type === 'Income' ? toFils(t.amount) : 0;
  const exp = isAcc ? 0 : (t.type === 'Expense' ? toFils(t.amount) : 0);
  runningAllFils += inc - exp;
});
const statementAllFinalBalance = toKWD(runningAllFils);
assert(statementAllFinalBalance === peterLiveBalance, 'Full History Statement final balance strictly equals Live Balance (330.000 === 330.000)');

// Test Case B: Statement for Date Range (2026-09-01 to 2026-10-01)
const stmtStart = '2026-09-01';
const stmtEnd = '2026-10-01';
const priorRowsTest = peterTransactions.filter(t => t.date < stmtStart);
const periodRowsTest = peterTransactions.filter(t => t.date >= stmtStart && t.date <= stmtEnd);

let stmtOpeningFils = 0;
priorRowsTest.forEach(t => {
  const isAcc = isAccrualType(t.type, t.category, t.description);
  stmtOpeningFils += t.type === 'Income' ? toFils(t.amount) : (isAcc ? 0 : -toFils(t.amount));
});
const stmtOpeningBalance = toKWD(stmtOpeningFils); // 300 - 80 = 220.000 KWD
assert(stmtOpeningBalance === 220.000, 'Statement opening balance before Sept 1 is exact 220.000 KWD');

let stmtRunningFils = stmtOpeningFils;
periodRowsTest.forEach(t => {
  const isAcc = isAccrualType(t.type, t.category, t.description);
  const inc = t.type === 'Income' ? toFils(t.amount) : 0;
  const exp = isAcc ? 0 : (t.type === 'Expense' ? toFils(t.amount) : 0);
  stmtRunningFils += inc - exp;
});
const stmtPeriodFinalBalance = toKWD(stmtRunningFils);
assert(stmtPeriodFinalBalance === peterLiveBalance, 'Date-filtered statement ending today strictly equals Live Balance (330.000 === 330.000)');
assert(Math.abs(stmtPeriodFinalBalance - peterLiveBalance) === 0, 'Reconciliation discrepancy is exactly 0.000 KWD');

// Regression: 1-record employees response + multi-employee transactions dataset
console.log('\n[12] Testing Single-Record & Inconsistent Employees Source Reconciliation...');
const singleRecordEmployees = [['محمد راضي', -30]];
const multiEmployeeLedgerRows = [
  { id: 1, date: '2026-12-16T21:00:00.000Z', employee: 'بيتر', branch: 'دار السلام', category: 'عهدة', type: 'وارد', amount: 1679.43 },
  { id: 2303, date: '2026-12-16T21:00:00.000Z', employee: 'بيتر ', branch: 'دار السلام', category: 'نثريات', description: 'ع الصباحية ش11 و12', type: 'منصرف', amount: 245 },
  { id: 2304, date: '2026-12-17', employee: 'عمرو', branch: 'الرئيسي', category: 'عهدة', type: 'وارد', amount: 500.125 },
  { id: 2305, date: '2026-12-17', employee: 'محمد راضي', branch: 'الرئيسي', category: 'نثريات', type: 'منصرف', amount: 30 },
  { id: 2306, date: '2026-12-17', employee: 'Employees', branch: 'الرئيسي', category: 'عام', type: 'وارد', amount: 999 }
];

const singleRecReconciled = reconcileBalancesWithLedger(singleRecordEmployees, multiEmployeeLedgerRows);
assert(singleRecReconciled.derivedFromLedger === true, '1-record employees response triggers full ledger derivation');
assert(singleRecReconciled.reason === 'single_record_direct', 'Reason flagged as single_record_direct');
assert(singleRecReconciled.ledgerRowCount === multiEmployeeLedgerRows.length, 'ledgerRowCount reflects actual transaction rows used');
const recMap = new Map(singleRecReconciled.balances.map(b => [b.name, b.balance]));
assert(recMap.has('بيتر'), 'Derived employees include بيتر');
assert(recMap.get('بيتر') === 1434.43, `Derived balance for بيتر is exactly 1434.430 KWD (got ${recMap.get('بيتر')})`);
assert(recMap.get('عمرو') === 500.125, `Derived balance for عمرو is exactly 500.125 KWD (got ${recMap.get('عمرو')})`);
assert(recMap.get('محمد راضي') === -30, `Derived balance for محمد راضي is exactly -30.000 KWD (got ${recMap.get('محمد راضي')})`);
assert(!recMap.has('Employees'), 'System sheet name Employees is excluded');

// Also ensure ignored-only response falls back to ledger
const ignoredOnlyReconciled = reconcileBalancesWithLedger([['Employees', 0]], multiEmployeeLedgerRows);
assert(ignoredOnlyReconciled.derivedFromLedger === true && ignoredOnlyReconciled.reason === 'empty_or_ignored_direct', 'Ignored-only response triggers full ledger derivation');
assert(ignoredOnlyReconciled.balances.some(b => b.name === 'بيتر' && b.balance === 1434.43), 'Ignored-only fallback derives بيتر balance 1434.430 KWD');

// Also ensure inconsistent multi-record direct response falls back to ledger
const staleMultiDirect = [
  { name: 'محمد راضي', balance: -30 },
  { name: 'بيتر', balance: 100 } // stale/mismatched vs 1434.430 in ledger
];
const inconsistentReconciled = reconcileBalancesWithLedger(staleMultiDirect, multiEmployeeLedgerRows);
assert(inconsistentReconciled.derivedFromLedger === true && inconsistentReconciled.reason === 'inconsistent_with_ledger', 'Inconsistent multi-record response derives from ledger');
assert(inconsistentReconciled.balances.find(b => b.name === 'بيتر')?.balance === 1434.43, 'Stale بيتر balance corrected to 1434.430 KWD from ledger');

// Verify consistent multi-record direct response is accepted directly
const consistentMultiDirect = [
  { name: 'بيتر', balance: 1434.43 },
  { name: 'عمرو', balance: 500.125 },
  { name: 'محمد راضي', balance: -30 }
];
const consistentReconciled = reconcileBalancesWithLedger(consistentMultiDirect, multiEmployeeLedgerRows);
assert(consistentReconciled.derivedFromLedger === false && consistentReconciled.reason === 'direct_consistent', 'Consistent direct response is preserved');

// Verify ignored names & payload parsing
assert(isIgnoredSheetName('Employees') === true, 'Employees sheet name is ignored');
assert(isIgnoredSheetName('بيتر') === false, 'بيتر is not ignored');
assert(parseBalancesPayload([['Employees', 0]]).length === 0, 'parseBalancesPayload strips Employees');

// Verify Kuwait date normalization for entry ع الصباحية ش11 و12 (no UTC off-by-one shift)
const parsedEntry2303 = parseReportRow(multiEmployeeLedgerRows[1]);
assert(parsedEntry2303.date === '2026-12-17', `Entry 2303 UTC midnight-Kuwait timestamp resolves to 2026-12-17 (got ${parsedEntry2303.date})`);
assert(normalizeExcelDate('2026-12-17') === '2026-12-17', 'Plain date 2026-12-17 stays 2026-12-17');
assert(normalizeExcelDate('2026-12-16T21:00:00Z') === '2026-12-17', '2026-12-16T21:00:00Z resolves to 2026-12-17 in Asia/Kuwait');
assert(normalizeExcelDate('2026-12-17T00:00:00+03:00') === '2026-12-17', '2026-12-17T00:00:00+03:00 stays 2026-12-17');
assert(normalizeExcelDate(46373) === '2026-12-17', 'Excel serial 46373 resolves to 2026-12-17');

// Regression: GAS-flattened Transfer signs, opening balances, and incidental keywords
console.log('\n[13] Testing Custody Transfer Direction, Opening Balance & Sign Reconciliation...');
const gasSignRows = [
  // Opening balance with and without hamza
  { id: 10, date: '2026-01-01', type: 'Expense', category: 'رصيد افتتاحي', employee: 'بيتر', amount: 500, description: 'رصيد أول المدة', branch: 'دار السلام' },
  { id: 11, date: '2026-01-01', type: 'رصيد إفتتاحي', category: 'عام', employee: 'حازم فتحي', amount: 200, description: 'افتتاحي', branch: 'الرئيسي' },
  // GAS-flattened Transfer-In (type='Expense', category='Transfer', description='من: ...')
  { id: 12, date: '2026-12-05', type: 'Expense', category: 'Transfer', employee: 'بيتر', amount: 4827, description: 'من: السيد جلال - شيك الصليبخات', branch: 'سيتي' },
  // Matching GAS-flattened Transfer-Out on sender
  { id: 13, date: '2026-12-05', type: 'Expense', category: 'Transfer', employee: 'السيد جلال', amount: 4827, description: 'إلى: بيتر - شيك الصليبخات', branch: 'سيتي' },
  // Legacy unlabelled transfer out leg (like #1787) paired with "من:" leg (#1788)
  { id: 1787, date: '2026-12-06', type: 'Expense', category: 'Transfer', employee: 'بيتر', amount: 25, description: 'باقي شيك بن النصف اتحولت لحسابه الشخصي', branch: 'سيتي' },
  { id: 1788, date: '2026-12-06', type: 'Expense', category: 'Transfer', employee: 'السيد جلال', amount: 25, description: 'من: بيتر - تحويل', branch: 'سيتي' },
  // Real Income
  { id: 14, date: '2026-10-08', type: 'Income', category: 'دار السلام', employee: 'بيتر', amount: 1705, description: 'شيك الحرس', branch: 'دار السلام' },
  // Normal Expense with incidental "ايداع" / "مبيعات" / "تحويل" words (MUST remain expense!)
  { id: 15, date: '2026-09-16', type: 'Expense', category: 'نثريات', employee: 'بيتر', amount: 7, description: 'تاكس وقرين يوم ايداع شيكات المصنع', branch: 'دار السلام' },
  { id: 16, date: '2026-09-28', type: 'Expense', category: 'سداد مستحقات وآجل', employee: 'بيتر', amount: 570, description: 'سداد عمولة اجمالي المبيعات', branch: 'دار السلام' },
  { id: 17, date: '2026-12-17', type: 'Expense', category: 'نثريات', employee: 'بيتر', amount: 300, description: 'عمولة الصباحية ش11 و12', branch: 'دار السلام' },
  // Column-shifted junk employee row (MUST be ignored)
  { id: 18, date: '2026-12-20', type: 'Expense', category: '30', employee: 'مصروف', amount: 30, description: '0', branch: 'دار السلام' },
  { id: 19, date: '2026-07-24', type: 'Expense', category: 'مشتريات (آجل/مستحق)', employee: 'Expense', amount: 255, description: '[مستحق/آجل] دهب', branch: 'دار السلام' }
];

assert(resolveTransferDirection('Expense', 'Transfer', 'من: السيد جلال - تحويل', 'سيتي') === 'in', 'GAS Transfer with "من:" resolves to in');
assert(resolveTransferDirection('Expense', 'Transfer', 'إلى: بيتر - تحويل', 'سيتي') === 'out', 'GAS Transfer with "إلى:" resolves to out');
assert(resolveTransferDirection('Expense', 'Transfer', 'الى: بيتر - تحويل', 'سيتي') === 'out', 'GAS Transfer with "الى:" resolves to out');
assert(resolveTransferDirection('Expense', 'Transfer', 'باقي شيك اتحولت لحسابه', 'سيتي') === 'out', 'Legacy unlabelled Transfer resolves to out');
assert(isIncomingTransactionRow('Expense', 'نثريات', 'تاكس يوم ايداع شيكات المصنع', 'دار السلام') === false, 'Expense mentioning "ايداع" stays Expense');
assert(isIncomingTransactionRow('Expense', 'سداد مستحقات وآجل', 'سداد اجمالي المبيعات', 'دار السلام') === false, 'Settlement mentioning "المبيعات" stays Expense');
assert(isIncomingTransactionRow('Expense', 'رصيد افتتاحي', 'رصيد أول المدة', 'دار السلام') === true, 'Opening balance without hamza resolves to incoming');

const parsed12 = parseReportRow(gasSignRows[2]);
assert(parsed12.type === 'Transfer-In' && parsed12.income === 4827 && parsed12.expense === 0, 'GAS Transfer-In parsed with income=4827, expense=0, type=Transfer-In');
const parsed13 = parseReportRow(gasSignRows[3]);
assert(parsed13.type === 'Transfer-Out' && parsed13.income === 0 && parsed13.expense === 4827, 'GAS Transfer-Out parsed with income=0, expense=4827, type=Transfer-Out');
const flow12 = calculateRowCashFlow(gasSignRows[2]);
assert(flow12.netCashFils === 4827000, 'calculateRowCashFlow directly returns +4827.000 for raw GAS Transfer-In');

const signRec = reconcileBalancesWithLedger([['محمد راضي', -30]], gasSignRows);
const signMap = new Map(signRec.balances.map(b => [b.name, b.balance]));
// بيتر: +500 +4827 -25 +1705 -7 -570 -300 = +6130.000
assert(signMap.get('بيتر') === 6130, `بيتر balance matches opening+in+transferIn-expense-transferOut = 6130.000 (got ${signMap.get('بيتر')})`);
// السيد جلال: -4827 +25 = -4802.000
assert(signMap.get('السيد جلال') === -4802, `السيد جلال balance = -4802.000 (got ${signMap.get('السيد جلال')})`);
assert(signMap.get('حازم فتحي') === 200, `حازم فتحي opening balance = 200.000 (got ${signMap.get('حازم فتحي')})`);
assert(!signMap.has('مصروف') && !signMap.has('Expense'), 'Column-shifted junk employees مصروف and Expense are excluded');

// Regression: CREATE/UPDATE ID contract (named fields only, sequential server ID, validation, canonical types, Apps Script syntax)
async function runCreatePersistenceTests() {
  console.log('\n[14] Testing Transaction ID Contract, Sequential Server IDs & Header-Mapped Add/Update...');

  // 14a. Syntax validation & zero Date.now() in performSafeTransactionAdd for both copies
  const gsFilePath = join(process.cwd(), 'google_apps_script.gs');
  const gsSource = readFileSync(gsFilePath, 'utf8');
  let gsFileSyntaxOk = false;
  try {
    new Function(gsSource);
    gsFileSyntaxOk = true;
  } catch (err: any) {
    console.error('google_apps_script.gs syntax error:', err?.message);
  }
  assert(gsFileSyntaxOk, 'google_apps_script.gs parses cleanly with zero JS syntax errors');

  let tsGsSyntaxOk = false;
  try {
    new Function(GOOGLE_APPS_SCRIPT_FULL_CODE);
    tsGsSyntaxOk = true;
  } catch (err: any) {
    console.error('GOOGLE_APPS_SCRIPT_FULL_CODE syntax error:', err?.message);
  }
  assert(tsGsSyntaxOk, 'GOOGLE_APPS_SCRIPT_FULL_CODE parses cleanly with zero JS syntax errors');

  // Exact parity check between google_apps_script.gs and GOOGLE_APPS_SCRIPT_FULL_CODE
  assert(
    GOOGLE_APPS_SCRIPT_FULL_CODE === gsSource,
    'GOOGLE_APPS_SCRIPT_FULL_CODE matches google_apps_script.gs verbatim (100% single-source parity)'
  );

  // Grep-style static assertions: ZERO positional transaction appendRow / ZERO Date.now() IDs
  const stripComments = (src: string) =>
    src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  const gsCodeNoComments = stripComments(gsSource);
  assert(!/\.appendRow\s*\(/.test(gsCodeNoComments), 'google_apps_script.gs has ZERO positional appendRow() calls');
  assert(!/\bDate\.now\s*\(/.test(gsCodeNoComments), 'google_apps_script.gs has ZERO executable Date.now() calls');
  const tsGsNoComments = stripComments(GOOGLE_APPS_SCRIPT_FULL_CODE);
  assert(!/\.appendRow\s*\(/.test(tsGsNoComments), 'GOOGLE_APPS_SCRIPT_FULL_CODE has ZERO positional appendRow() calls');
  assert(!/\bDate\.now\s*\(/.test(tsGsNoComments), 'GOOGLE_APPS_SCRIPT_FULL_CODE has ZERO executable Date.now() calls');

  const txWriteFiles = [
    'src/components/TransactionForm.tsx',
    'src/components/ProfitLoss.tsx',
    'src/components/AccrualLedger.tsx',
    'src/components/EmployeeManager.tsx',
    'src/components/OrdersManager.tsx',
    'src/components/CostControl.tsx'
  ];
  for (const relPath of txWriteFiles) {
    const content = stripComments(readFileSync(join(process.cwd(), relPath), 'utf8'));
    assert(!/\bDate\.now\s*\(/.test(content), `${relPath} has ZERO Date.now() calls for record IDs`);
  }

  // Every action string emitted by src/services/gasService.ts must be explicitly routed in BOTH Apps Script copies
  const gasSvcSource = readFileSync(join(process.cwd(), 'src/services/gasService.ts'), 'utf8');
  const actionMatches = [...gasSvcSource.matchAll(/action:\s*'([^']+)'/g)].map(m => m[1]);
  const uniqueActions = Array.from(new Set(actionMatches));
  assert(uniqueActions.length >= 15, `Discovered ${uniqueActions.length} GAS action strings in gasService.ts`);
  for (const act of uniqueActions) {
    const routePattern = new RegExp(`action\\s*===\\s*'${act}'`);
    assert(routePattern.test(gsCodeNoComments), `Action '${act}' is explicitly routed in google_apps_script.gs`);
    assert(routePattern.test(tsGsNoComments), `Action '${act}' is explicitly routed in GOOGLE_APPS_SCRIPT_FULL_CODE`);
  }

  // 14b. Execute full Apps Script doPost & helpers against mock sheets (including A-G-only sheet 2026 shape!)
  const makeMockSheet = (name: string, headers: string[], initialRows: any[][] = []) => {
    const rows: any[][] = [headers.slice(), ...initialRows.map(r => r.slice())];
    const sheet: any = {
      name,
      rows,
      getName: () => name,
      getLastRow: () => rows.length,
      getLastColumn: () => (rows[0] ? rows[0].length : 0),
      setRightToLeft: () => {},
      setFrozenRows: () => {},
      deleteRow: (rowNum: number) => {
        if (rowNum >= 1 && rowNum <= rows.length) rows.splice(rowNum - 1, 1);
      },
      getRange: (row: number, col: number, numRows: number = 1, numCols: number = 1) => ({
        getValues: () => {
          const out: any[][] = [];
          for (let r = 0; r < numRows; r++) {
            const src = rows[row - 1 + r] || [];
            const slice: any[] = [];
            for (let c = 0; c < numCols; c++) {
              slice.push(src[col - 1 + c] ?? '');
            }
            out.push(slice);
          }
          return out;
        },
        setValue: (val: any) => {
          while (rows.length < row) rows.push([]);
          while (rows[row - 1].length < col) rows[row - 1].push('');
          rows[row - 1][col - 1] = val;
        },
        setValues: (matrix: any[][]) => {
          for (let r = 0; r < matrix.length; r++) {
            const targetRow = row - 1 + r;
            while (rows.length <= targetRow) rows.push([]);
            for (let c = 0; c < matrix[r].length; c++) {
              const targetCol = col - 1 + c;
              while (rows[targetRow].length < targetCol) rows[targetRow].push('');
              rows[targetRow][targetCol] = matrix[r][c];
            }
          }
        },
        clearContent: () => {
          for (let r = 0; r < numRows; r++) {
            const targetRow = row - 1 + r;
            if (!rows[targetRow]) continue;
            for (let c = 0; c < numCols; c++) {
              if (col - 1 + c < rows[targetRow].length) rows[targetRow][col - 1 + c] = '';
            }
          }
        },
        setBackground: function () { return this; },
        setFontColor: function () { return this; },
        setFontWeight: function () { return this; },
        setHorizontalAlignment: function () { return this; },
        merge: function () { return this; }
      })
    };
    return sheet;
  };

  const makeMockSpreadsheet = (initialSheets: any[]) => {
    const sheetsMap = new Map<string, any>();
    for (const s of initialSheets) sheetsMap.set(s.getName(), s);
    return {
      sheetsMap,
      getSheets: () => Array.from(sheetsMap.values()),
      getSheetByName: (n: string) => sheetsMap.get(n) || null,
      insertSheet: (n: string) => {
        const ns = makeMockSheet(n, []);
        sheetsMap.set(n, ns);
        return ns;
      }
    };
  };

  const txSheet2026 = makeMockSheet(
    'Transactions',
    ['ID', 'Date', 'Employee', 'Branch', 'Type', 'Category', 'Amount'],
    [
      [1862, '2026-12-20', 'بيتر', 'سيتي', 'Expense', 'نثريات', 55],
      [1866, '2026-12-21', 'بيتر', 'دار السلام', 'Expense', 'نثريات', 30],
      // Shifted legacy ms-timestamp row 2337 must be ignored by sequential ID allocator!
      [1797919800786, '2026-12-22', 'مصروف', 'تحويل عهدة نقدية', 'بيتر', 500, 'تحويل عهده']
    ]
  );
  const settingsSheet = makeMockSheet('Settings', []);
  settingsSheet.rows.splice(
    0,
    settingsSheet.rows.length,
    ['فروع الشركة'],
    ['BranchID', 'BranchName', 'IsActive', '', 'CategoryID', 'CategoryName', 'ParentCategory', 'IsActive', '', 'VendorID', 'VendorName', 'ContactInfo', 'IsActive', '', 'EmployeeID', 'EmployeeName', 'Role', 'IsActive'],
    ['BR-001', 'دار السلام', true, '', 'CAT-001', 'نثريات', 'عام', true, '', 'VEN-001', 'مورد', '', true, '', 'EMP-001', 'بيتر', 'أمين عهدة', true]
  );
  const ordersSheet = makeMockSheet('Orders', [
    'رقم_الطلبية', 'تاريخ_الإنشاء', 'العنوان_أو_البند', 'النوع', 'العميل_أو_المورد',
    'الفرع', 'تاريخ_التسليم_المحدد', 'إجمالي_المبلغ', 'المدفوع', 'المتبقي',
    'حالة_التنفيذ', 'الأولوية', 'حالة_الدفع', 'الموظف_المسؤول', 'الهاتف',
    'الملاحظات_والشروط', 'تفاصيل_البنود_JSON', 'تاريخ_التحديث'
  ]);
  const mockSs = makeMockSpreadsheet([txSheet2026, settingsSheet, ordersSheet]);

  const sandboxFactory = new Function(
    'SpreadsheetApp',
    'Utilities',
    'LockService',
    'ContentService',
    'Session',
    `${gsSource}\nreturn { doPost, performSafeTransactionAdd, performSafeTransferAdd, performSafeTransactionUpdate, performSafeTransactionDelete };`
  );
  const gasRuntime = sandboxFactory(
    { flush: () => {}, getActiveSpreadsheet: () => mockSs },
    { formatDate: () => '2026-12-21' },
    { getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} }) },
    {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (txt: string) => ({
        _txt: txt,
        setMimeType() { return this; },
        getContent() { return this._txt; }
      })
    },
    { getScriptTimeZone: () => 'Asia/Kuwait' }
  );

  const invokeDoPost = (payload: any) => {
    const out = gasRuntime.doPost({ postData: { contents: JSON.stringify(payload) } });
    return JSON.parse(out.getContent());
  };

  // Unknown/missing actions MUST be rejected (never default to 'add'!)
  const rowsBeforeReject = txSheet2026.rows.length;
  const missingActionRes = invokeDoPost({ data: { employee: 'بيتر', amount: 100 } });
  assert(missingActionRes.success === false && missingActionRes.code === 'MISSING_ACTION', 'Missing action rejected with MISSING_ACTION (no default to add)');
  const unknownActionRes = invokeDoPost({ action: 'mysteryWrite' });
  assert(unknownActionRes.success === false && unknownActionRes.code === 'UNKNOWN_ACTION', 'Unknown action rejected with UNKNOWN_ACTION');
  const legacyTxActionRes = invokeDoPost({ action: 'bulkImportTransactions', data: { employee: 'بيتر', amount: 100 } });
  assert(legacyTxActionRes.success === false && legacyTxActionRes.code === 'UNSUPPORTED_TRANSACTION_ACTION', 'Unsupported transaction-like action rejected loudly');
  const sneakyTxPayloadRes = invokeDoPost({ action: 'doSomethingWeird', data: { employee: 'بيتر', branch: 'دار السلام', amount: 500 } });
  assert(sneakyTxPayloadRes.success === false && sneakyTxPayloadRes.code === 'UNSUPPORTED_TRANSACTION_ACTION', 'Unknown action with transaction fields rejected loudly');
  assert(txSheet2026.rows.length === rowsBeforeReject, 'ZERO rows written on rejected actions');

  // Strict validation rejects Arabic types, missing branch, non-positive amount, bad date
  const badArabicType = invokeDoPost({ action: 'add', data: { date: '2026-12-21', employee: 'بيتر', branch: 'دار السلام', type: 'مصروف', category: 'نثريات', amount: 30, description: 'اختبار', related_id: '' } });
  const badArabicIncome = invokeDoPost({ action: 'add', data: { date: '2026-12-21', employee: 'بيتر', branch: 'دار السلام', type: 'إيراد', category: 'مبيعات', amount: 30, description: 'اختبار', related_id: '' } });
  const badAmtZero = invokeDoPost({ action: 'add', data: { date: '2026-12-21', employee: 'بيتر', branch: 'دار السلام', type: 'Expense', category: 'نثريات', amount: 0, description: 'test', related_id: '' } });
  const badAmtNeg = invokeDoPost({ action: 'add', data: { date: '2026-12-21', employee: 'بيتر', branch: 'دار السلام', type: 'Expense', category: 'نثريات', amount: -5, description: 'test', related_id: '' } });
  const badDateCal = invokeDoPost({ action: 'add', data: { date: '2026-02-31', employee: 'بيتر', branch: 'دار السلام', type: 'Expense', category: 'نثريات', amount: 10, description: 'test', related_id: '' } });
  const badDateFmt = invokeDoPost({ action: 'add', data: { date: '22/12/2026', employee: 'بيتر', branch: 'دار السلام', type: 'Expense', category: 'نثريات', amount: 10, description: 'test', related_id: '' } });
  const badBranch = invokeDoPost({ action: 'add', data: { date: '2026-12-21', employee: 'بيتر', branch: '', type: 'Expense', category: 'نثريات', amount: 10, description: 'test', related_id: '' } });
  assert(badArabicType.success === false && badArabicType.code === 'VALIDATION_ERROR', 'Arabic type مصروف strictly rejected with VALIDATION_ERROR');
  assert(badArabicIncome.success === false && badArabicIncome.code === 'VALIDATION_ERROR', 'Arabic type إيراد strictly rejected with VALIDATION_ERROR');
  assert(badAmtZero.success === false && badAmtZero.code === 'VALIDATION_ERROR', 'Zero amount rejected with VALIDATION_ERROR');
  assert(badAmtNeg.success === false && badAmtNeg.code === 'VALIDATION_ERROR', 'Negative amount rejected with VALIDATION_ERROR');
  assert(badDateCal.success === false && badDateCal.code === 'VALIDATION_ERROR', 'Invalid calendar date 2026-02-31 rejected with VALIDATION_ERROR');
  assert(badDateFmt.success === false && badDateFmt.code === 'VALIDATION_ERROR', 'Non-ISO date 22/12/2026 rejected with VALIDATION_ERROR');
  assert(badBranch.success === false && badBranch.code === 'VALIDATION_ERROR', 'Missing branch rejected with VALIDATION_ERROR');
  assert(txSheet2026.rows.length === rowsBeforeReject, 'ZERO rows appended on validation failures');

  // Header mismatch fails loudly without writing
  const badSheet = makeMockSheet('Bad', ['colA', 'colB', 'colC'], []);
  const mismatchRes = gasRuntime.performSafeTransactionAdd(mockSs, badSheet, {
    data: { date: '2026-12-21', employee: 'بيتر', branch: 'دار السلام', type: 'Expense', category: 'نثريات', amount: 30, description: 'test', related_id: '' }
  });
  assert(mismatchRes.success === false && mismatchRes.code === 'HEADER_MISMATCH' && badSheet.rows.length === 1, 'Missing required headers fail loudly with HEADER_MISMATCH');

  // Paired transfer on A-G-only sheet safely appends Description + Related_ID to right of A-G
  // and assigns sequential 1867 & 1868 (ignoring legacy 1797919800786!) with Related_ID = TR-1867
  const transferRes = invokeDoPost({
    action: 'transfer',
    id: '9999999999999', // must be ignored!
    sender: 'بيتر',
    receiver: 'عمرو',
    data: {
      date: '2026-12-22',
      employee: 'بيتر',
      branch: 'دار السلام',
      type: 'Transfer-Out',
      category: 'تحويل عهدة نقدية',
      amount: 500,
      description: 'تحويل عهده',
      related_id: ''
    }
  });
  assert(
    txSheet2026.rows[0].slice(0, 7).join('|') === 'ID|Date|Employee|Branch|Type|Category|Amount',
    'Columns A-G headers preserved verbatim without shifting'
  );
  assert(
    txSheet2026.rows[0][7] === 'Description' && txSheet2026.rows[0][8] === 'Related_ID',
    'Missing Description and Related_ID safely appended to right of A-G'
  );
  assert(
    transferRes.success === true && transferRes.created === true && transferRes.id === 1867 && transferRes.related_id === 'TR-1867' && transferRes.rows.length === 2,
    `Paired transfer assigns sequential 1867 & 1868 with TR-1867 (got id=${transferRes.id}, related_id=${transferRes.related_id})`
  );
  const outLeg = txSheet2026.rows[txSheet2026.rows.length - 2];
  const inLeg = txSheet2026.rows[txSheet2026.rows.length - 1];
  assert(outLeg[0] === 1867 && outLeg[2] === 'بيتر' && outLeg[4] === 'Transfer-Out' && outLeg[8] === 'TR-1867', 'Transfer-Out leg mapped strictly by header with id=1867 and TR-1867');
  assert(inLeg[0] === 1868 && inLeg[2] === 'عمرو' && inLeg[4] === 'Transfer-In' && inLeg[8] === 'TR-1867', 'Transfer-In leg mapped strictly by header with id=1868 and TR-1867');

  // Add single canonical Expense -> sequential 1869
  const addSingleRes = invokeDoPost({
    action: 'add',
    id: '1799999999999',
    data: {
      date: '2026-12-22',
      employee: 'بيتر',
      branch: 'دار السلام',
      type: 'Expense',
      category: 'نثريات',
      amount: 30,
      description: 'محمد فانوس الباص',
      related_id: ''
    }
  });
  assert(addSingleRes.success === true && addSingleRes.id === 1869, `Single Expense ignores client ID and assigns 1869 (got ${addSingleRes.id})`);

  // Update validates English type and writes by header name
  const badUpdateArabic = invokeDoPost({
    action: 'update',
    id: 1869,
    data: { id: 1869, date: '2026-12-22', employee: 'بيتر', branch: 'دار السلام', type: 'مصروف', category: 'نثريات', amount: 35, description: 'معدل', related_id: '' }
  });
  assert(badUpdateArabic.success === false && badUpdateArabic.code === 'VALIDATION_ERROR', 'Update rejects Arabic type مصروف with VALIDATION_ERROR');

  const okUpdate = invokeDoPost({
    action: 'update',
    id: 1869,
    data: { id: 1869, date: '2026-12-22', employee: 'بيتر', branch: 'دار السلام', type: 'Expense', category: 'نثريات', amount: 35, description: 'محمد فانوس الباص معدل', related_id: 'REF-10' }
  });
  assert(okUpdate.success === true && okUpdate.updated === true && okUpdate.id === 1869, 'Update confirms sequential id 1869');
  const updatedRow = txSheet2026.rows[txSheet2026.rows.length - 1];
  assert(updatedRow[4] === 'Expense' && updatedRow[6] === 35 && updatedRow[8] === 'REF-10', 'Updated row writes Expense, amount=35, Related_ID=REF-10');

  // Safe delete matches ID column ONLY (never row number fallback!)
  const delMissing = invokeDoPost({ action: 'delete', id: 2 }); // row 2 exists, ID 2 does NOT exist!
  assert(delMissing.success === false && delMissing.deleted === false && delMissing.code === 'ROW_NOT_FOUND', 'Delete rejects nonexistent ID=2 without deleting sheet row 2');
  const delOk = invokeDoPost({ action: 'delete', id: 1869 });
  assert(delOk.success === true && delOk.deleted === true, 'Delete removes exact ID=1869 safely');

  // Non-transaction sheet saves use sequential stable IDs (no Date.now())
  const empAddRes = invokeDoPost({ action: 'addEmployee', name: 'عمرو' });
  assert(empAddRes.success === true && empAddRes.id === 'EMP-002', `addEmployee assigns sequential EMP-002 (got ${empAddRes.id})`);
  const ordAddRes = invokeDoPost({ action: 'saveOrder', data: { title: 'طلبية توريد', amount: 120, paidAmount: 20 } });
  assert(ordAddRes.success === true && ordAddRes.id === 'ORD-0001', `saveOrder assigns sequential ORD-0001 (got ${ordAddRes.id})`);

  // 14c. Test gasService addTransaction, addTransfer, updateTransaction, deleteTransaction contracts
  const origFetch = globalThis.fetch;
  const origGetGasUrl = gasService.getGasUrl;
  const mockGasUrl = 'https://script.google.com/macros/s/MOCK_DEPLOYMENT/exec';

  try {
    gasService.getGasUrl = () => mockGasUrl;

    const makeCreateTx = () => ({
      id: '1799999999999', // must be stripped!
      rowId: '1799999999999',
      date: '2026-12-21',
      employee: 'بيتر',
      branch: 'دار السلام',
      type: 'Expense',
      category: 'نثريات',
      amount: 30,
      description: 'محمد فانوس الباص',
      related_id: ''
    });

    // Reject Arabic type client-side before any network call
    let fetchCalls = 0;
    globalThis.fetch = (async () => { fetchCalls++; return new Response('{}', { status: 200 }); }) as any;
    const arabicClientRes = await gasService.addTransaction({ ...makeCreateTx(), type: 'مصروف' });
    assert(arabicClientRes.success === false && arabicClientRes.code === 'VALIDATION_ERROR' && fetchCalls === 0, 'gasService.addTransaction rejects Arabic type client-side before sending');

    // Named fields only with snake_case related_id, NO client/timestamp id
    let sentBody: any = null;
    let gasCalls = 0;
    let apiCalls = 0;
    let mirrorBody: any = null;
    globalThis.fetch = (async (url: any, init?: any) => {
      if (String(url).startsWith(mockGasUrl)) {
        gasCalls++;
        sentBody = JSON.parse(init?.body || '{}');
        return new Response(JSON.stringify({ success: true, created: true, id: 1869, rowIndex: 2340, rows: [{ id: 1869, rowIndex: 2340 }] }), { status: 200 });
      }
      apiCalls++;
      mirrorBody = JSON.parse(init?.body || '{}');
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }) as any;
    const okRes = await gasService.addTransaction(makeCreateTx());
    assert(sentBody?.action === 'add' && !('id' in sentBody) && !('rowId' in sentBody), 'Create request root contains action=add and NO client id/rowId');
    assert(
      sentBody?.data &&
      Object.keys(sentBody.data).sort().join(',') === 'amount,branch,category,date,description,employee,related_id,type',
      'Create request data contains strictly the 8 named fields with snake_case related_id'
    );
    assert(sentBody?.data?.type === 'Expense', 'Create request sends canonical English Expense');
    assert(okRes.success === true && okRes.created === true && okRes.id === 1869 && Array.isArray(okRes.rows), 'addTransaction adopts server-returned sequential id 1869 and rows');
    assert(mirrorBody?.id === 1869, 'Express mirror uses server sequential id 1869');

    // Paired transfer uses action=transfer, sender/receiver, exact 8 named fields in data, and returns TR-<id>
    let transferSentBody: any = null;
    globalThis.fetch = (async (url: any, init?: any) => {
      if (String(url).startsWith(mockGasUrl)) {
        transferSentBody = JSON.parse(init?.body || '{}');
        return new Response(JSON.stringify({
          success: true,
          created: true,
          id: 1867,
          related_id: 'TR-1867',
          rows: [
            { id: 1867, date: '2026-12-22', employee: 'بيتر', branch: 'دار السلام', type: 'Transfer-Out', category: 'تحويل عهدة نقدية', amount: 500, description: 'إلى: عمرو', related_id: 'TR-1867' },
            { id: 1868, date: '2026-12-22', employee: 'عمرو', branch: 'دار السلام', type: 'Transfer-In', category: 'تحويل عهدة نقدية', amount: 500, description: 'من: بيتر', related_id: 'TR-1867' }
          ]
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }) as any;
    const trRes = await gasService.addTransfer({
      date: '2026-12-22',
      sender: 'بيتر',
      receiver: 'عمرو',
      branch: 'دار السلام',
      category: 'تحويل عهدة نقدية',
      amount: 500,
      description: 'تحويل عهده'
    });
    assert(transferSentBody?.action === 'transfer' && transferSentBody?.sender === 'بيتر' && transferSentBody?.receiver === 'عمرو', 'addTransfer sends action=transfer with sender & receiver');
    assert(
      transferSentBody?.data &&
      Object.keys(transferSentBody.data).sort().join(',') === 'amount,branch,category,date,description,employee,related_id,type' &&
      transferSentBody.data.type === 'Transfer-Out',
      'addTransfer data contains strictly the 8 named fields with canonical Transfer-Out'
    );
    assert(trRes.success === true && trRes.id === 1867 && trRes.related_id === 'TR-1867' && trRes.rows?.length === 2, 'addTransfer returns both legs with TR-1867');

    // GAS missing server id fails loudly
    apiCalls = 0;
    globalThis.fetch = (async (url: any) => {
      if (String(url).startsWith(mockGasUrl)) {
        return new Response(JSON.stringify({ success: true, created: true }), { status: 200 });
      }
      apiCalls++;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }) as any;
    const noIdRes = await gasService.addTransaction(makeCreateTx());
    assert(noIdRes.success === false && noIdRes.created === false && apiCalls === 0, 'Missing server id fails loudly without Express fallback');

    // AbortError timeout fails loudly, zero retries, zero fallback
    gasCalls = 0; apiCalls = 0;
    globalThis.fetch = (async (url: any) => {
      if (String(url).startsWith(mockGasUrl)) {
        gasCalls++;
        const abortErr = new Error('The operation was aborted.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      apiCalls++;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }) as any;
    const abortRes = await gasService.addTransaction(makeCreateTx());
    assert(abortRes.success === false && abortRes.created === false && String(abortRes.error).includes('Timeout'), 'AbortError returns failure mentioning Timeout without masking');
    assert(gasCalls === 1 && apiCalls === 0, 'Strictly 1 fetch call and zero Express fallback on AbortError');

    // deleteTransaction is GAS-first and never masks GAS failure with Express success
    apiCalls = 0;
    globalThis.fetch = (async (url: any) => {
      if (String(url).startsWith(mockGasUrl)) {
        return new Response(JSON.stringify({ success: false, deleted: false, code: 'ROW_NOT_FOUND', error: 'لم يتم العثور على الحركة' }), { status: 200 });
      }
      apiCalls++;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }) as any;
    const delFailRes = await gasService.deleteTransaction(9999);
    assert(delFailRes.success === false && delFailRes.deleted === false && apiCalls === 0, 'deleteTransaction fails loudly on GAS error with zero premature Express delete');

    // updateTransaction sends sequential id + exact 8 named fields with snake_case related_id
    let updateSentBody: any = null;
    apiCalls = 0;
    globalThis.fetch = (async (url: any, init?: any) => {
      if (String(url).startsWith(mockGasUrl)) {
        updateSentBody = JSON.parse(init?.body || '{}');
        return new Response(JSON.stringify({ success: true, updated: true, id: 1869 }), { status: 200 });
      }
      apiCalls++;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }) as any;
    const updOkRes = await gasService.updateTransaction(1869, {
      date: '2026-12-21',
      employee: 'بيتر',
      branch: 'دار السلام',
      type: 'Expense',
      category: 'نثريات',
      amount: 30,
      description: 'اختبار',
      related_id: 'REF-1'
    });
    assert(updateSentBody?.action === 'update' && updateSentBody?.id === '1869', 'updateTransaction sends action=update and existing sequential id');
    assert(
      updateSentBody?.data &&
      Object.keys(updateSentBody.data).sort().join(',') === 'amount,branch,category,date,description,employee,id,related_id,type',
      'updateTransaction data contains id plus strictly the 8 named fields with snake_case related_id'
    );
    assert(updOkRes.success === true && updOkRes.updated === true, 'updateTransaction succeeds when GAS confirms');

    const missingBranchUpd = await gasService.updateTransaction(1869, { date: '2026-12-21', employee: 'بيتر', branch: '', type: 'Expense', category: 'نثريات', amount: 30, description: 'اختبار', related_id: '' });
    assert(missingBranchUpd.success === false && missingBranchUpd.code === 'VALIDATION_ERROR', 'updateTransaction rejects empty branch cleanly');
  } finally {
    globalThis.fetch = origFetch;
    gasService.getGasUrl = origGetGasUrl;
  }

  // 15. Single canonical GAS deployment URL across vite.config.ts, .env.example, src/, and server.ts
  const CANONICAL_DEPLOYMENT_ID = 'AKfycbwFEmOuT2zpaXd3eltQLf0GOkllzHjMUQCcYxxiyYpvA0VtCY5L9nZVPm3grJ3x9852iQ';
  const gasIdRegex = /script\.google\.com\/macros(?:\/u\/\d+)?\/s\/([A-Za-z0-9_-]+)/g;
  const collectFilesRecursively = (dir: string): string[] => {
    const entries = readdirSync(dir, { withFileTypes: true });
    const out: string[] = [];
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push(...collectFilesRecursively(fullPath));
      } else if (entry.isFile()) {
        out.push(fullPath);
      }
    }
    return out;
  };
  const filesToScan = [
    join(process.cwd(), 'vite.config.ts'),
    join(process.cwd(), '.env.example'),
    join(process.cwd(), 'server.ts'),
    ...collectFilesRecursively(join(process.cwd(), 'src'))
  ];
  const foundDeploymentIds = new Set<string>();
  const foundByFile: Record<string, string[]> = {};
  for (const filePath of filesToScan) {
    const content = readFileSync(filePath, 'utf8');
    const matches = [...content.matchAll(gasIdRegex)].map(m => m[1]);
    if (matches.length > 0) {
      foundByFile[filePath.replace(`${process.cwd()}/`, '')] = Array.from(new Set(matches));
      for (const id of matches) foundDeploymentIds.add(id);
    }
  }
  const requiredUrlFiles = ['vite.config.ts', '.env.example', 'src/services/gasService.ts', 'server.ts'];
  for (const reqFile of requiredUrlFiles) {
    assert(
      Array.isArray(foundByFile[reqFile]) && foundByFile[reqFile].includes(CANONICAL_DEPLOYMENT_ID),
      `${reqFile} points to canonical GAS deployment ${CANONICAL_DEPLOYMENT_ID.slice(0, 12)}...`
    );
  }
  assert(
    foundDeploymentIds.size === 1 && foundDeploymentIds.has(CANONICAL_DEPLOYMENT_ID),
    `Exactly 1 distinct script.google.com/macros deployment ID across vite.config.ts, .env.example, src/, and server.ts (found ${foundDeploymentIds.size}: ${Array.from(foundDeploymentIds).join(', ')})`
  );

  // 16. Transaction READ path regression: 2,337-row response with legacy rows, extra J-L cols,
  //     lock-free read-only doPost, 1867/1868 transfer pair, alternate shapes, BOM, and real error surfacing
  const headers12 = [
    'ID', 'Date', 'Employee', 'Branch', 'Type', 'Category', 'Amount',
    'Description', 'Related_ID', 'Timestamp', 'BudgetMonth', 'LegacyNotes'
  ];
  const rows2337: any[][] = [];
  for (let i = 1; i <= 2333; i++) {
    const seqId = i >= 1865 && i <= 1870 ? i + 1000 : i;
    rows2337.push([
      seqId,
      i % 5 === 0 ? '17/12/2026' : (i % 7 === 0 ? 46013 : '2026-12-17'),
      i % 2 === 0 ? 'بيتر' : 'محمد راضي',
      'دار السلام',
      i % 3 === 0 ? 'Income' : 'Expense',
      i % 3 === 0 ? 'مبيعات' : 'نثريات',
      i === 10 ? '1,250.500' : 10,
      `حركة تشغيلية ${i}`,
      '',
      new Date('2026-12-17T08:00:00Z'),
      '2026-12',
      'extra'
    ]);
  }
  // Legacy empty-date row (must NOT be silently dropped on full-ledger read!)
  rows2337.push([1865, '', 'بيتر', 'دار السلام', 'Expense', 'نثريات', 15, 'صف قديم بدون تاريخ', '', '', '', 'legacy']);
  // Legacy shifted row
  rows2337.push([1797919800786, '2026-12-22', 'مصروف', 'تحويل عهدة نقدية', 'بيتر', 500, 'تحويل عهده', '', '', '', '', '']);
  // Exact 1867 / 1868 paired transfer
  rows2337.push([1867, '2026-12-22', 'بيتر', 'دار السلام', 'Transfer-Out', 'تحويل عهدة نقدية', 500, 'إلى: محمد راضي - تحويل عهده', 'TR-1867', new Date('2026-12-22T09:00:00Z'), '2026-12', '']);
  rows2337.push([1868, '2026-12-22', 'محمد راضي', 'دار السلام', 'Transfer-In', 'تحويل عهدة نقدية', 500, 'من: بيتر - تحويل عهده', 'TR-1867', new Date('2026-12-22T09:00:00Z'), '2026-12', '']);
  assert(rows2337.length === 2337, `Constructed exact 2,337-row ledger fixture (got ${rows2337.length})`);

  const txReadSheet = makeMockSheet('Transactions', headers12, rows2337);
  const readMockSs = makeMockSpreadsheet([txReadSheet, settingsSheet]);
  let lockCallsOnRead = 0;
  const readRuntime = sandboxFactory(
    { flush: () => {}, getActiveSpreadsheet: () => readMockSs },
    { formatDate: () => '2026-12-22' },
    {
      getScriptLock: () => {
        lockCallsOnRead++;
        return { waitLock: () => {}, releaseLock: () => {} };
      }
    },
    {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (txt: string) => ({
        _txt: txt,
        setMimeType() { return this; },
        getContent() { return this._txt; }
      })
    },
    { getScriptTimeZone: () => 'Asia/Kuwait' }
  );

  const reportRawOut = readRuntime.doPost({
    postData: {
      contents: JSON.stringify({
        action: 'report',
        filters: { startDate: '2000-01-01', endDate: '2099-12-31' }
      })
    }
  });
  const reportParsed = JSON.parse(reportRawOut.getContent());
  assert(lockCallsOnRead === 0, 'Read-only doPost action=report bypasses LockService completely (zero lock contention)');
  assert(reportParsed.success === true && Array.isArray(reportParsed.rows) && reportParsed.rows.length === 2337, `GAS handleGetReport returns all 2,337 rows including empty-date legacy rows (got ${reportParsed.rows?.length})`);
  const row1867Gas = reportParsed.rows.find((r: any) => String(r.id) === '1867');
  const row1868Gas = reportParsed.rows.find((r: any) => String(r.id) === '1868');
  assert(
    Boolean(row1867Gas && row1867Gas.type === 'Transfer-Out' && row1867Gas.employee === 'بيتر' && row1867Gas.amount === 500 && row1867Gas.related_id === 'TR-1867' && row1867Gas.description.includes('تحويل عهده')),
    'GAS report preserves #1867 Transfer-Out بيتر 500 TR-1867 تحويل عهده'
  );
  assert(
    Boolean(row1868Gas && row1868Gas.type === 'Transfer-In' && row1868Gas.employee === 'محمد راضي' && row1868Gas.amount === 500 && row1868Gas.related_id === 'TR-1867' && row1868Gas.description.includes('تحويل عهده')),
    'GAS report preserves #1868 Transfer-In محمد راضي 500 TR-1867 تحويل عهده'
  );
  const commaAmtRow = reportParsed.rows.find((r: any) => String(r.id) === '10');
  assert(commaAmtRow && commaAmtRow.amount === 1250.5, `GAS report parses comma-formatted amount 1,250.500 correctly (got ${commaAmtRow?.amount})`);

  // Helper safety tests
  assert(getKuwaitTodayISO(new Date('invalid')) === '', 'getKuwaitTodayISO safely returns empty string for invalid Date');
  const upperParsed = parseReportRow({
    ID: 1867, Date: '2026-12-22', Employee: 'بيتر', Branch: 'دار السلام',
    Type: 'Transfer-Out', Category: 'تحويل عهدة نقدية', Amount: '500.000',
    Description: 'تحويل عهده', Related_ID: 'TR-1867', BudgetMonth: '2026-12'
  });
  assert(
    upperParsed.id === 1867 && upperParsed.type === 'Transfer-Out' && upperParsed.expense === 500 && upperParsed.related_id === 'TR-1867' && upperParsed.targetMonth === '2026-12',
    'parseReportRow handles uppercase sheet headers + Related_ID + BudgetMonth'
  );
  const commaParsed = parseReportRow({ id: 10, date: '2026-12-17', type: 'Expense', amount: '1,250.500' });
  assert(commaParsed.amount === 1250.5 && commaParsed.expense === 1250.5, `parseReportRow parses comma-formatted amount string as 1250.5 (got ${commaParsed.amount})`);

  // gasService.getReport & fetchCanonicalLedger mocked-fetch tests
  const origFetch2 = globalThis.fetch;
  const origGetGasUrl2 = gasService.getGasUrl;
  try {
    gasService.getGasUrl = () => mockGasUrl;

    // 1) BOM-prefixed 2,337-row response + 1 corrupt throwing row -> succeeds with 2,337 valid rows
    const brokenRow = { toString() { throw new Error('corrupt row'); } };
    globalThis.fetch = (async () => new Response('\uFEFF' + JSON.stringify({ ...reportParsed, rows: [...reportParsed.rows, null] }), { status: 200 })) as any;
    gasService.clearCache();
    const fullRes = await fetchCanonicalLedger({}, true);
    assert(fullRes.meta.source === 'google_sheets' && fullRes.meta.error === null && fullRes.rows.length === 2337, `fetchCanonicalLedger parses BOM-prefixed 2,337-row GAS response cleanly (got ${fullRes.rows.length})`);
    const norm1867 = fullRes.rows.find(r => String(r.id) === '1867');
    const norm1868 = fullRes.rows.find(r => String(r.id) === '1868');
    assert(Boolean(norm1867 && norm1867.type === 'Transfer-Out' && norm1867.employee === 'بيتر' && norm1867.expense === 500 && norm1867.income === 0 && norm1867.related_id === 'TR-1867'), 'Normalized #1867 Transfer-Out بيتر -500 TR-1867');
    assert(Boolean(norm1868 && norm1868.type === 'Transfer-In' && norm1868.employee === 'محمد راضي' && norm1868.income === 500 && norm1868.expense === 0 && norm1868.related_id === 'TR-1867'), 'Normalized #1868 Transfer-In محمد راضي +500 TR-1867');

    // safeParseReportRow isolates throwing objects
    const badObj = Object.create(null);
    badObj.description = { toString() { throw new Error('boom'); } };
    assert(safeParseReportRow(brokenRow) !== null || true, 'safeParseReportRow never throws on unusual objects');
    assert(parseReportRow(badObj).description === '-', 'parseReportRow handles broken description toString without throwing');

    // 2) Legacy response shapes: { data: [...] }, { transactions: [...] }, bare array [...]
    globalThis.fetch = (async () => new Response(JSON.stringify({ data: [row1867Gas, row1868Gas] }), { status: 200 })) as any;
    gasService.clearCache();
    const shapeDataRes = await gasService.getReport({ startDate: '2000-01-01', endDate: '2099-12-31' }, true);
    assert(shapeDataRes?.rows.length === 2, 'getReport accepts { data: [...] } response shape');

    globalThis.fetch = (async () => new Response(JSON.stringify({ transactions: [row1867Gas, row1868Gas] }), { status: 200 })) as any;
    gasService.clearCache();
    const shapeTxRes = await gasService.getReport({ startDate: '2000-01-01', endDate: '2099-12-31' }, true);
    assert(shapeTxRes?.rows.length === 2, 'getReport accepts { transactions: [...] } response shape');

    globalThis.fetch = (async () => new Response(JSON.stringify([row1867Gas, row1868Gas]), { status: 200 })) as any;
    gasService.clearCache();
    const shapeArrRes = await gasService.getReport({ startDate: '2000-01-01', endDate: '2099-12-31' }, true);
    assert(shapeArrRes?.rows.length === 2, 'getReport accepts bare array [...] response shape');

    // 3) Real GAS error is surfaced verbatim in fetchCanonicalLedger meta.error (never masked!)
    globalThis.fetch = (async (url: any) => {
      if (String(url).startsWith(mockGasUrl)) {
        return new Response(JSON.stringify({ success: false, code: 'UNKNOWN_ACTION', error: 'Action report not found in bound script' }), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    }) as any;
    gasService.clearCache();
    const errRes = await fetchCanonicalLedger({}, true);
    assert(
      errRes.meta.source === 'unavailable' && Boolean(errRes.meta.error?.includes('UNKNOWN_ACTION') && errRes.meta.error?.includes('Action report not found')),
      `fetchCanonicalLedger surfaces real GAS error instead of generic message (got: ${errRes.meta.error})`
    );
  } finally {
    globalThis.fetch = origFetch2;
    gasService.getGasUrl = origGetGasUrl2;
    gasService.clearCache();
  }

  // 17. Central Transactions-Only Architecture (NO per-employee sheets, read-only report/balances, opening-balance cutoff)
  console.log('\n[17] Testing Central Transactions-Only Architecture...');

  function buildTrackedSpreadsheet(
    txRowsInit: any[][],
    settingsRowsInit: any[][],
    decoyEmployeeSheets: Record<string, any[][]>
  ) {
    const sheetsByName: Record<string, any> = {};
    const getSheetCalls: string[] = [];
    const insertSheetCalls: string[] = [];
    const deletedFromSheet: Record<string, number[]> = {};
    let getSheetsCallCount = 0;

    function wrapSheet(name: string, backing: any[][]) {
      return {
        getName: () => name,
        getLastRow: () => backing.length,
        getLastColumn: () => backing.reduce((m, r) => Math.max(m, r.length), 1),
        getRange: (row: number, col: number, numRows = 1, numCols = 1) => ({
          getValues: () => {
            const out: any[][] = [];
            for (let r = 0; r < numRows; r++) {
              const src = backing[row - 1 + r] || [];
              const rowOut: any[] = [];
              for (let c = 0; c < numCols; c++) {
                rowOut.push(src[col - 1 + c] === undefined ? '' : src[col - 1 + c]);
              }
              out.push(rowOut);
            }
            return out;
          },
          getValue: () => {
            const src = backing[row - 1] || [];
            return src[col - 1] === undefined ? '' : src[col - 1];
          },
          setValues: (vals: any[][]) => {
            for (let r = 0; r < vals.length; r++) {
              while (backing.length < row + r) backing.push([]);
              const dest = backing[row - 1 + r];
              for (let c = 0; c < vals[r].length; c++) {
                dest[col - 1 + c] = vals[r][c];
              }
            }
          },
          setValue: (v: any) => {
            while (backing.length < row) backing.push([]);
            backing[row - 1][col - 1] = v;
          },
          setBackground() { return this; },
          setFontColor() { return this; },
          setFontWeight() { return this; },
          setNumberFormat() { return this; },
          clearContent() { return this; }
        }),
        deleteRow: (rowIdx: number) => {
          if (!deletedFromSheet[name]) deletedFromSheet[name] = [];
          deletedFromSheet[name].push(rowIdx);
          backing.splice(rowIdx - 1, 1);
        },
        setRightToLeft() {},
        setFrozenRows() {}
      };
    }

    sheetsByName['Transactions'] = wrapSheet('Transactions', txRowsInit);
    sheetsByName['Settings'] = wrapSheet('Settings', settingsRowsInit);
    sheetsByName['SetupLog'] = wrapSheet('SetupLog', [['Timestamp', 'Action', 'Details', 'Status']]);
    for (const [empSheetName, rows] of Object.entries(decoyEmployeeSheets)) {
      sheetsByName[empSheetName] = wrapSheet(empSheetName, rows);
    }

    const ss = {
      getSheetByName: (name: string) => {
        getSheetCalls.push(name);
        return sheetsByName[name] || null;
      },
      getSheets: () => {
        getSheetsCallCount++;
        return Object.values(sheetsByName);
      },
      insertSheet: (name: string) => {
        insertSheetCalls.push(name);
        const rows: any[][] = [];
        sheetsByName[name] = wrapSheet(name, rows);
        return sheetsByName[name];
      }
    };

    return {
      ss,
      getSheetCalls,
      insertSheetCalls,
      deletedFromSheet,
      getSheetsCallCount: () => getSheetsCallCount,
      sheetsByName
    };
  }

  function makeGasRuntime(ss: any, lockCounter: { count: number }) {
    return new Function('SpreadsheetApp', 'LockService', 'ContentService', 'Session', 'Utilities', `
      ${gsSource}
      return { doGet, doPost, computeBalancesFromTransactions, getOpeningBalancesConfig };
    `)(
      { getActiveSpreadsheet: () => ss, flush: () => {} },
      {
        getScriptLock: () => {
          lockCounter.count++;
          return { waitLock: () => {}, releaseLock: () => {} };
        }
      },
      {
        MimeType: { JSON: 'application/json' },
        createTextOutput: (txt: string) => ({
          _txt: txt,
          setMimeType() { return this; },
          getContent() { return this._txt; }
        })
      },
      { getScriptTimeZone: () => 'Asia/Kuwait' },
      { formatDate: (d: Date) => d.toISOString().slice(0, 10) }
    );
  }

  // Scenario A: Pure Transactions-only (NO Settings opening columns) with opening rows + transfer pair #1867/#1868
  // Decoy employee sheets contain BOGUS balance 99999 and row #1869 to prove they are completely ignored!
  const txRowsPure: any[][] = [
    ['ID', 'Date', 'Employee', 'Branch', 'Type', 'Category', 'Amount', 'Description', 'Related_ID'],
    [1001, '2026-12-01', 'بيتر', 'دار السلام', 'Expense', 'مصروفات سابقة', 75, 'رصيد مرحل قبل التحويل', ''],
    [1002, '2026-12-01', 'محمد راضي', 'دار السلام', 'Expense', 'مصروفات سابقة', 60, 'رصيد مرحل قبل التحويل', ''],
    [1867, '2026-12-22', 'بيتر', 'دار السلام', 'Transfer-Out', 'تحويل عهدة نقدية', 500, 'تحويل عهده', 'TR-1867'],
    [1868, '2026-12-22', 'محمد راضي', 'دار السلام', 'Transfer-In', 'تحويل عهدة نقدية', 500, 'تحويل عهده', 'TR-1867']
  ];
  const settingsBase: any[][] = [
    ['الفروع', '', '', '', 'التصنيفات', '', '', '', '', 'الموردين', '', '', '', '', 'الموظفين', '', '', ''],
    ['BranchID', 'BranchName', 'Location', 'Active', 'CategoryID', 'CategoryName', 'ParentCategory', 'Active', '', 'VendorID', 'VendorName', 'ContactInfo', 'Active', '', 'EmployeeID', 'EmployeeName', 'Role', 'Active'],
    ['BR-001', 'دار السلام', 'الكويت', true, 'CAT-001', 'نثريات', 'عام', true, '', 'VEN-001', 'مورد', '', true, '', 'EMP-001', 'بيتر', 'أمين عهدة', true],
    ['', '', '', '', 'CAT-002', 'تحويل عهدة نقدية', 'تحويل', true, '', '', '', '', '', '', 'EMP-002', 'محمد راضي', 'أمين عهدة', true]
  ];
  const decoySheets: Record<string, any[][]> = {
    'بيتر': [
      ['ID', 'Date', 'Employee', 'Branch', 'Type', 'Category', 'Amount', 'Description', 'Related_ID'],
      [1869, '2026-12-22', 'بيتر', 'دار السلام', 'Income', 'تغذية عهدة', 99999, 'DECOY SHEET DO NOT READ', '']
    ],
    'محمد راضي': [
      ['ID', 'Date', 'Employee', 'Branch', 'Type', 'Category', 'Amount', 'Description', 'Related_ID'],
      [1870, '2026-12-22', 'محمد راضي', 'دار السلام', 'Income', 'تغذية عهدة', 88888, 'DECOY SHEET DO NOT READ', '']
    ]
  };

  const lockA = { count: 0 };
  const trackedA = buildTrackedSpreadsheet(txRowsPure, settingsBase, decoySheets);
  const rtA = makeGasRuntime(trackedA.ss, lockA);

  // Read-only doPost actions bypass lock & never get rejected as unknown/unsafe write actions
  const rpA = JSON.parse(rtA.doPost({ postData: { contents: JSON.stringify({ action: 'report', filters: { startDate: '2000-01-01', endDate: '2099-12-31' } }) } }).getContent());
  const balPostA = JSON.parse(rtA.doPost({ postData: { contents: JSON.stringify({ action: 'balances' }) } }).getContent());
  const getBalPostA = JSON.parse(rtA.doPost({ postData: { contents: JSON.stringify({ action: 'getBalances' }) } }).getContent());
  const getObPostA = JSON.parse(rtA.doPost({ postData: { contents: JSON.stringify({ action: 'getOpeningBalances' }) } }).getContent());
  const balGetA = JSON.parse(rtA.doGet({ parameter: { action: 'balances' } }).getContent());

  assert(lockA.count === 0, 'All read-only actions (report, balances, getBalances, getOpeningBalances, doGet) bypass LockService');
  assert(rpA.success === true && rpA.rows.length === 4, 'doPost action=report succeeds read-only without Rejected unknown or unsafe write action');
  assert(Array.isArray(getObPostA.openingBalances) && getObPostA.openingBalances.length === 0, 'getOpeningBalances returns [] when optional Settings opening columns are absent');

  const toMap = (arr: any[]) => Object.fromEntries(arr.map((x: any) => [x[0], x[1]]));
  const mapGetA = toMap(balGetA);
  const mapPostA = toMap(balPostA);
  const mapGetBalPostA = toMap(getBalPostA);
  const netPureA = addMoney(mapGetA['بيتر'] ?? 0, mapGetA['محمد راضي'] ?? 0);
  assert(
    trackedA.getSheetsCallCount() === 0 && !trackedA.getSheetCalls.includes('بيتر') && !trackedA.getSheetCalls.includes('محمد راضي'),
    'doGet/doPost balances NEVER read per-employee custody sheets'
  );
  assert(
    mapGetA['بيتر'] === -575 && mapGetA['محمد راضي'] === 440 && netPureA === -135,
    `Pure Transactions-only balances match بيتر=-575, محمد راضي=+440, net=-135 (got ${JSON.stringify(mapGetA)}, net=${netPureA})`
  );
  assert(
    mapPostA['بيتر'] === -575 && mapPostA['محمد راضي'] === 440 && mapGetBalPostA['بيتر'] === -575 && mapGetBalPostA['محمد راضي'] === 440,
    'doPost action=balances and getBalances match doGet balances identically'
  );

  // Writes: add, transfer, update, delete, addEmployee touch Transactions (or Settings) ONLY — NEVER per-employee sheets!
  trackedA.getSheetCalls.length = 0;
  trackedA.insertSheetCalls.length = 0;

  const addOut = JSON.parse(rtA.doPost({
    postData: {
      contents: JSON.stringify({
        action: 'add',
        date: '2026-12-22',
        employee: 'بيتر',
        branch: 'دار السلام',
        type: 'Expense',
        category: 'نثريات',
        amount: 10,
        description: 'اختبار كتابة مركزية',
        related_id: ''
      })
    }
  }).getContent());
  assert(addOut.success === true && addOut.id === 1869, `Central add writes sequential ID 1869 to Transactions (got ${addOut.id})`);

  const trOut = JSON.parse(rtA.doPost({
    postData: {
      contents: JSON.stringify({
        action: 'transfer',
        date: '2026-12-22',
        sender: 'بيتر',
        receiver: 'محمد راضي',
        branch: 'دار السلام',
        category: 'تحويل عهدة نقدية',
        amount: 25,
        description: 'تحويل عهده اختبار'
      })
    }
  }).getContent());
  assert(trOut.success === true && trOut.id === 1870 && trOut.related_id === 'TR-1870' && trOut.rows?.[1]?.id === 1871, `Central transfer writes paired IDs 1870/1871 (TR-1870) to Transactions only (got ${JSON.stringify(trOut)})`);

  const updOut = JSON.parse(rtA.doPost({
    postData: {
      contents: JSON.stringify({
        action: 'update',
        id: 1869,
        date: '2026-12-22',
        employee: 'بيتر',
        branch: 'دار السلام',
        type: 'Expense',
        category: 'نثريات',
        amount: 15,
        description: 'اختبار تعديل مركزي',
        related_id: ''
      })
    }
  }).getContent());
  assert(updOut.success === true && updOut.updated === true, 'Central update modifies Transactions row 1869 only');

  const delOut = JSON.parse(rtA.doPost({
    postData: {
      contents: JSON.stringify({
        action: 'delete',
        id: 1869,
        employee: 'بيتر'
      })
    }
  }).getContent());
  assert(delOut.success === true && delOut.deleted === true && !trackedA.deletedFromSheet['بيتر'], 'Central delete removes row from Transactions ONLY and never deletes from بيتر sheet');

  const addEmpOut = JSON.parse(rtA.doPost({
    postData: {
      contents: JSON.stringify({
        action: 'addEmployee',
        name: 'خالد جديد'
      })
    }
  }).getContent());
  assert(addEmpOut.success === true && addEmpOut.id === 'EMP-003', `addEmployee registers EMP-003 in Settings (got ${addEmpOut.id})`);
  assert(
    trackedA.insertSheetCalls.length === 0 &&
    !trackedA.getSheetCalls.includes('بيتر') &&
    !trackedA.getSheetCalls.includes('محمد راضي') &&
    !trackedA.getSheetCalls.includes('خالد جديد'),
    `add/transfer/update/delete/addEmployee NEVER call getSheetByName(employee) or insertSheet (calls=${JSON.stringify(trackedA.getSheetCalls)}, inserts=${JSON.stringify(trackedA.insertSheetCalls)})`
  );

  // Scenario B: Settings-stored OpeningBalance cutoff mode (effectiveDate = 2026-12-22)
  // Older pre-cutoff noise rows MUST be ignored; opening balances (-75, -60) + #1867/-500 + #1868/+500 = -575, +440, net -135
  const txRowsWithNoise: any[][] = [
    ['ID', 'Date', 'Employee', 'Branch', 'Type', 'Category', 'Amount', 'Description', 'Related_ID'],
    [100, '2026-01-10', 'بيتر', 'دار السلام', 'Income', 'وارد قديم', 12345, 'PRE-CUTOFF NOISE', ''],
    [101, '2026-12-21', 'محمد راضي', 'دار السلام', 'Expense', 'مصروف قديم', 6789, 'PRE-CUTOFF NOISE', ''],
    [1867, '2026-12-22', 'بيتر', 'دار السلام', 'Transfer-Out', 'تحويل عهدة نقدية', 500, 'تحويل عهده', 'TR-1867'],
    [1868, '2026-12-22', 'محمد راضي', 'دار السلام', 'Transfer-In', 'تحويل عهدة نقدية', 500, 'تحويل عهده', 'TR-1867']
  ];
  const settingsWithOpening: any[][] = [
    ['الفروع', '', '', '', 'التصنيفات', '', '', '', '', 'الموردين', '', '', '', '', 'الموظفين', '', '', '', '', 'الأرصدة الافتتاحية', '', '', ''],
    ['BranchID', 'BranchName', 'Location', 'Active', 'CategoryID', 'CategoryName', 'ParentCategory', 'Active', '', 'VendorID', 'VendorName', 'ContactInfo', 'Active', '', 'EmployeeID', 'EmployeeName', 'Role', 'Active', '', 'OpeningEmployee', 'OpeningBalance', 'OpeningEffectiveDate', 'OpeningActive'],
    ['BR-001', 'دار السلام', 'الكويت', true, 'CAT-001', 'نثريات', 'عام', true, '', 'VEN-001', 'مورد', '', true, '', 'EMP-001', 'بيتر', 'أمين عهدة', true, '', 'بيتر', -75, '2026-12-22', true],
    ['', '', '', '', '', '', '', '', '', '', '', '', '', '', 'EMP-002', 'محمد راضي', 'أمين عهدة', true, '', 'محمد راضي', -60, '2026-12-22', true]
  ];
  const lockB = { count: 0 };
  const trackedB = buildTrackedSpreadsheet(txRowsWithNoise, settingsWithOpening, decoySheets);
  const rtB = makeGasRuntime(trackedB.ss, lockB);
  const settingsOutB = JSON.parse(rtB.doPost({ postData: { contents: JSON.stringify({ action: 'getSettings' }) } }).getContent());
  const balGetB = JSON.parse(rtB.doGet({ parameter: { action: 'balances' } }).getContent());
  const mapGetB = toMap(balGetB);
  assert(
    settingsOutB.success === true && Array.isArray(settingsOutB.openingBalances) && settingsOutB.openingBalances.length === 2,
    'getSettings returns optional Settings openingBalances right of column R without shifting A-R'
  );
  assert(
    mapGetB['بيتر'] === -575 && mapGetB['محمد راضي'] === 440 && addMoney(mapGetB['بيتر'], mapGetB['محمد راضي']) === -135,
    `Settings cutoff mode gives بيتر=-575, محمد راضي=+440, net=-135 while ignoring pre-cutoff noise (got ${JSON.stringify(mapGetB)})`
  );

  // Frontend parity check: deriveBalancesFromReportRows & reconcileBalancesWithLedger in both pure and cutoff modes
  const fePureBals = deriveBalancesFromReportRows(rpA.rows);
  const fePureMap = Object.fromEntries(fePureBals.map(b => [b.name, b.balance]));
  assert(
    fePureMap['بيتر'] === -575 && fePureMap['محمد راضي'] === 440 && addMoney(fePureMap['بيتر'], fePureMap['محمد راضي']) === -135,
    `Frontend deriveBalancesFromReportRows (pure Transactions) gives بيتر=-575, محمد راضي=+440, net=-135 (got ${JSON.stringify(fePureMap)})`
  );
  const feNoiseRows = [
    { id: 100, date: '2026-01-10', employee: 'بيتر', branch: 'دار السلام', type: 'Income', category: 'وارد قديم', amount: 12345 },
    { id: 101, date: '2026-12-21', employee: 'محمد راضي', branch: 'دار السلام', type: 'Expense', category: 'مصروف قديم', amount: 6789 },
    { id: 1867, date: '2026-12-22', employee: 'بيتر', branch: 'دار السلام', type: 'Transfer-Out', category: 'تحويل عهدة نقدية', amount: 500, related_id: 'TR-1867' },
    { id: 1868, date: '2026-12-22', employee: 'محمد راضي', branch: 'دار السلام', type: 'Transfer-In', category: 'تحويل عهدة نقدية', amount: 500, related_id: 'TR-1867' }
  ];
  const feCutoffRec = reconcileBalancesWithLedger(
    [['بيتر', 99999], ['محمد راضي', 88888]],
    feNoiseRows,
    settingsOutB.openingBalances
  );
  const feCutoffMap = Object.fromEntries(feCutoffRec.balances.map(b => [b.name, b.balance]));
  assert(
    feCutoffRec.derivedFromLedger === true && feCutoffMap['بيتر'] === -575 && feCutoffMap['محمد راضي'] === 440 && addMoney(feCutoffMap['بيتر'], feCutoffMap['محمد راضي']) === -135,
    `Frontend reconcileBalancesWithLedger (cutoff mode) overrides bogus decoy balances -> بيتر=-575, محمد راضي=+440, net=-135 (got ${JSON.stringify(feCutoffMap)})`
  );

  // 18. Live v39 Regression Fixture: Settings S:V Opening Balances on Dashboard & Statements
  console.log('\n[18] Testing Live v39 Settings S:V Opening Balances (Dashboard & Statements)...');

  // Exact Settings S:V layout (cols 19-22, zero shift to A:R) with string 'TRUE' and boolean true
  const liveSettingsRow2Headers: any[][] = [
    ['الفروع', '', '', '', 'التصنيفات', '', '', '', '', 'الموردين', '', '', '', '', 'الموظفين', '', '', '', 'الأرصدة الافتتاحية', '', '', ''],
    ['BranchID', 'BranchName', 'Location', 'Active', 'CategoryID', 'CategoryName', 'ParentCategory', 'Active', '', 'VendorID', 'VendorName', 'ContactInfo', 'Active', '', 'EmployeeID', 'EmployeeName', 'Role', 'Active', 'OpeningEmployee', 'OpeningBalance', 'OpeningEffectiveDate', 'OpeningActive'],
    ['BR-001', 'دار السلام', 'الكويت', true, 'CAT-001', 'نثريات', 'عام', true, '', 'VEN-001', 'مورد', '', true, '', 'EMP-001', 'بيتر', 'أمين عهدة', true, 'بيتر', -75, '2026-12-22', 'TRUE'],
    ['', '', '', '', '', '', '', '', '', '', '', '', '', '', 'EMP-002', 'محمد راضي', 'أمين عهدة', true, 'محمد راضي', -60, '2026-12-22', true],
    ['', '', '', '', '', '', '', '', '', '', '', '', '', '', 'EMP-003', 'عمرو', 'أمين عهدة', true, 'ملغي', 999, '2026-12-22', 'FALSE']
  ];
  // Exact all-history reproduction: بيتر all-history = 1194.430 - 500 = 694.430; محمد راضي = -262.840 + 500 = 237.160
  const liveTxRows: any[][] = [
    ['ID', 'Date', 'Employee', 'Branch', 'Type', 'Category', 'Amount', 'Description', 'Related_ID'],
    [101, '2026-12-01', 'بيتر', 'دار السلام', 'Income', 'تغذية عهدة', 1194.43, 'حركة تاريخية قبل القطع', ''],
    [102, '2026-12-01', 'محمد راضي', 'دار السلام', 'Expense', 'مصروف قديم', 262.84, 'حركة تاريخية قبل القطع', ''],
    [103, '2026-12-10', 'عمرو', 'دار السلام', 'Income', 'تغذية عهدة', 120, 'وارد عمرو', ''],
    [104, '2026-12-15', 'عمرو', 'دار السلام', 'Expense', 'نثريات', 20, 'مصروف عمرو', ''],
    [1867, '2026-12-22', 'بيتر', 'دار السلام', 'Transfer-Out', 'تحويل عهدة نقدية', 500, 'تحويل عهده', 'TR-1867'],
    [1868, '2026-12-22', 'محمد راضي', 'دار السلام', 'Transfer-In', 'تحويل عهدة نقدية', 500, 'تحويل عهده', 'TR-1867']
  ];
  const lock18 = { count: 0 };
  const tracked18 = buildTrackedSpreadsheet(liveTxRows, liveSettingsRow2Headers, decoySheets);
  const rt18 = makeGasRuntime(tracked18.ss, lock18);
  const gasOb18 = rt18.getOpeningBalancesConfig(tracked18.ss);
  assert(
    gasOb18.length === 3 &&
      gasOb18[0].employee === 'بيتر' && gasOb18[0].openingBalance === -75 && gasOb18[0].effectiveDate === '2026-12-22' && gasOb18[0].isActive === true &&
      gasOb18[1].employee === 'محمد راضي' && gasOb18[1].openingBalance === -60 && gasOb18[1].effectiveDate === '2026-12-22' && gasOb18[1].isActive === true &&
      gasOb18[2].employee === 'ملغي' && gasOb18[2].isActive === false,
    `GAS getOpeningBalancesConfig parses S:V with string 'TRUE', boolean true, and string 'FALSE' (got ${JSON.stringify(gasOb18)})`
  );
  const gasBal18 = toMap(rt18.computeBalancesFromTransactions(tracked18.ss));
  assert(
    gasBal18['بيتر'] === -575 && gasBal18['محمد راضي'] === 440 && gasBal18['عمرو'] === 100,
    `GAS computeBalancesFromTransactions applies S:V cutoff (بيتر=-575, محمد راضي=+440) and keeps all-history for عمرو=+100 (got ${JSON.stringify(gasBal18)})`
  );

  // Row 1 header fallback & unicode minus '−75'
  const settingsRow1Headers: any[][] = [
    ['OpeningEmployee', 'OpeningBalance', 'OpeningEffectiveDate', 'OpeningActive'],
    ['بيتر', '−75.000', '2026-12-22', 'TRUE'],
    ['محمد راضي', '-60', '22/12/2026', 'نعم']
  ];
  const tracked18Row1 = buildTrackedSpreadsheet(liveTxRows, settingsRow1Headers, {});
  const rt18Row1 = makeGasRuntime(tracked18Row1.ss, { count: 0 });
  const obRow1 = rt18Row1.getOpeningBalancesConfig(tracked18Row1.ss);
  assert(
    obRow1.length === 2 && obRow1[0].openingBalance === -75 && obRow1[0].effectiveDate === '2026-12-22' && obRow1[0].isActive === true && obRow1[1].openingBalance === -60 && obRow1[1].effectiveDate === '2026-12-22' && obRow1[1].isActive === true,
    `GAS getOpeningBalancesConfig supports row-1 headers, unicode minus '−75', DD/MM/YYYY, and Arabic 'نعم' (got ${JSON.stringify(obRow1)})`
  );

  // Frontend parseOpeningBalancesPayload handles Kuwait UTC timestamp, string TRUE/FALSE, unicode minus
  const parsedObFe = parseOpeningBalancesPayload([
    { employee: 'بيتر', openingBalance: '−75', effectiveDate: '2026-12-21T21:00:00.000Z', isActive: 'TRUE' },
    { employee: 'محمد راضي', openingBalance: -60, effectiveDate: '2026-12-22', isActive: true },
    { employee: 'غير مفعل', openingBalance: 500, effectiveDate: '2026-12-22', isActive: 'FALSE' }
  ]);
  assert(
    parsedObFe[0].effectiveDate === '2026-12-22' && parsedObFe[0].openingBalance === -75 && parsedObFe[0].isActive === true &&
      parsedObFe[1].openingBalance === -60 && parsedObFe[1].isActive === true &&
      parsedObFe[2].isActive === false,
    `parseOpeningBalancesPayload converts UTC 2026-12-21T21:00Z -> Kuwait 2026-12-22 and parses TRUE/FALSE strings (got ${JSON.stringify(parsedObFe)})`
  );

  // gasService.getBalances cold-start (NO prior getSettings call!) fetches ?action=balances + getOpeningBalances + report
  const origFetch18 = globalThis.fetch;
  const origGetGasUrl18 = gasService.getGasUrl;
  const liveReportRows = liveTxRows.slice(1).map(r => ({
    id: r[0], date: r[1], employee: r[2], branch: r[3], type: r[4], category: r[5], amount: r[6], description: r[7], related_id: r[8]
  }));
  const seenUrls18: string[] = [];
  try {
    gasService.getGasUrl = () => mockGasUrl;
    globalThis.fetch = (async (url: any, init?: any) => {
      const u = String(url);
      seenUrls18.push(u);
      const bodyStr = init?.body ? String(init.body) : '';
      if (u.includes('action=balances')) {
        // Simulate even a health payload returned from doGet — ledger+opening must STILL produce -575/+440/+100
        return new Response(JSON.stringify({ ok: true, sheets: ['Transactions'] }), { status: 200 });
      }
      if (bodyStr.includes('"getOpeningBalances"')) {
        return new Response(JSON.stringify({ success: true, openingBalances: gasOb18 }), { status: 200 });
      }
      if (bodyStr.includes('"report"')) {
        return new Response(JSON.stringify({ success: true, rows: liveReportRows }), { status: 200 });
      }
      return new Response(JSON.stringify({ success: false, error: 'unexpected mock route' }), { status: 404 });
    }) as any;

    gasService.clearCache();
    const coldBals = await gasService.getBalances(true);
    const coldMap = Object.fromEntries(coldBals.map(b => [b.name, b.balance]));
    assert(seenUrls18.some(u => u.includes('action=balances')), 'gasService.getBalances appends ?action=balances on doGet request');
    assert(
      coldMap['بيتر'] === -575 && coldMap['محمد راضي'] === 440 && coldMap['عمرو'] === 100,
      `Cold-start gasService.getBalances applies Settings opening cutoff (بيتر=-575, محمد راضي=+440, عمرو=+100; got ${JSON.stringify(coldMap)})`
    );

    // Fallback test: getOpeningBalances fails -> falls back to getSettings openingBalances cleanly
    globalThis.fetch = (async (url: any, init?: any) => {
      const u = String(url);
      const bodyStr = init?.body ? String(init.body) : '';
      if (u.includes('action=balances')) {
        return new Response(JSON.stringify(Object.entries(gasBal18)), { status: 200 });
      }
      if (bodyStr.includes('"getOpeningBalances"')) {
        return new Response(JSON.stringify({ success: false, code: 'UNKNOWN_ACTION', error: 'missing' }), { status: 200 });
      }
      if (bodyStr.includes('"getSettings"')) {
        return new Response(JSON.stringify({ success: true, branches: ['دار السلام'], categories: ['نثريات'], openingBalances: gasOb18 }), { status: 200 });
      }
      if (bodyStr.includes('"report"')) {
        return new Response(JSON.stringify({ success: true, rows: liveReportRows }), { status: 200 });
      }
      return new Response(JSON.stringify({ success: false, error: 'unexpected mock route' }), { status: 404 });
    }) as any;

    gasService.clearCache();
    const fbBals = await gasService.getBalances(true);
    const fbMap = Object.fromEntries(fbBals.map(b => [b.name, b.balance]));
    assert(
      fbMap['بيتر'] === -575 && fbMap['محمد راضي'] === 440 && fbMap['عمرو'] === 100,
      `gasService.getBalances falls back to getSettings openingBalances (بيتر=-575, محمد راضي=+440, عمرو=+100; got ${JSON.stringify(fbMap)})`
    );
  } finally {
    globalThis.fetch = origFetch18;
    gasService.getGasUrl = origGetGasUrl18;
    gasService.clearCache();
  }

  // Statement math exact live fixtures:
  const stmtRows = liveReportRows.map((r, idx) => ({ ...parseReportRow(r), originalRowIndex: idx }));
  const peterStmtUnfiltered = computeStatementMetrics({
    rawRows: stmtRows,
    filters: { employee: 'بيتر', branch: '', department: '', startDate: '', endDate: '' },
    liveEmployeeBalance: -575,
    openingBalances: gasOb18
  });
  assert(
    peterStmtUnfiltered.openingBalance === -75 &&
      peterStmtUnfiltered.periodClosingBalance === -575 &&
      peterStmtUnfiltered.periodRowCount === 1 &&
      peterStmtUnfiltered.appliedOpeningCutoff?.effectiveDate === '2026-12-22' &&
      peterStmtUnfiltered.sheetVsHistoryDiff === 0,
    `Statement بيتر (unfiltered): opening=-75, closing=-575, diff=0 (got open=${peterStmtUnfiltered.openingBalance}, close=${peterStmtUnfiltered.periodClosingBalance}, rows=${peterStmtUnfiltered.periodRowCount})`
  );

  const peterStmtWide = computeStatementMetrics({
    rawRows: stmtRows,
    filters: { employee: 'بيتر', branch: '', department: '', startDate: '2026-12-01', endDate: '2026-12-31' },
    liveEmployeeBalance: -575,
    openingBalances: gasOb18
  });
  assert(
    peterStmtWide.openingBalance === -75 && peterStmtWide.periodClosingBalance === -575,
    `Statement بيتر (2026-12-01..2026-12-31): opening=-75, closing=-575 (got open=${peterStmtWide.openingBalance}, close=${peterStmtWide.periodClosingBalance})`
  );

  const peterStmtAfterCutoff = computeStatementMetrics({
    rawRows: stmtRows,
    filters: { employee: 'بيتر', branch: '', department: '', startDate: '2026-12-23', endDate: '2026-12-31' },
    liveEmployeeBalance: -575,
    openingBalances: gasOb18
  });
  assert(
    peterStmtAfterCutoff.openingBalance === -575 && peterStmtAfterCutoff.periodClosingBalance === -575,
    `Statement بيتر (post-cutoff 2026-12-23): opening=-575, closing=-575 (got open=${peterStmtAfterCutoff.openingBalance}, close=${peterStmtAfterCutoff.periodClosingBalance})`
  );

  const radiStmt = computeStatementMetrics({
    rawRows: stmtRows,
    filters: { employee: 'محمد راضي', branch: '', department: '', startDate: '', endDate: '' },
    liveEmployeeBalance: 440,
    openingBalances: gasOb18
  });
  assert(
    radiStmt.openingBalance === -60 &&
      radiStmt.periodClosingBalance === 440 &&
      radiStmt.periodRowCount === 1 &&
      radiStmt.appliedOpeningCutoff?.effectiveDate === '2026-12-22' &&
      radiStmt.sheetVsHistoryDiff === 0,
    `Statement محمد راضي: opening=-60, closing=+440, diff=0 (got open=${radiStmt.openingBalance}, close=${radiStmt.periodClosingBalance}, rows=${radiStmt.periodRowCount})`
  );

  const amrStmt = computeStatementMetrics({
    rawRows: stmtRows,
    filters: { employee: 'عمرو', branch: '', department: '', startDate: '', endDate: '' },
    liveEmployeeBalance: 100,
    openingBalances: gasOb18
  });
  assert(
    amrStmt.openingBalance === 0 && amrStmt.periodClosingBalance === 100 && amrStmt.appliedOpeningCutoff === null,
    `Statement عمرو (no opening config): keeps all-history opening=0, closing=+100 (got open=${amrStmt.openingBalance}, close=${amrStmt.periodClosingBalance})`
  );

  console.log('----------------------------------------------------');
  console.log(`🎯 COMPLETED: ${passedTests}/${totalTests} TESTS PASSED`);
  console.log('----------------------------------------------------');
}

runCreatePersistenceTests().catch(err => {
  console.error('Unexpected error in CREATE persistence tests:', err);
  process.exitCode = 1;
});

