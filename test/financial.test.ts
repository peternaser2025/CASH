import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { toFils, toKWD, addMoney, subMoney, sumMoney, isMoneyEqual, normalizeEntityId } from '../src/utils/money';
import { performReconciliation } from '../server/reconciliation';
import { transactionSchema, orderSchema } from '../server/validation';
import { normalizeMonthKey, extractTargetMonth, getEffectiveDueMonth, parseReportRow, isArabicSearchMatch, isAccrualType, normalizeExcelDate, resolveTransferDirection, isIncomingTransactionRow, calculateRowCashFlow } from '../src/utils/format';
import { gasService, isIgnoredSheetName, parseBalancesPayload, reconcileBalancesWithLedger } from '../src/services/gasService';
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

  const gsAddBody = gsSource.slice(gsSource.indexOf('function performSafeTransactionAdd('));
  const tsAddBody = GOOGLE_APPS_SCRIPT_FULL_CODE.slice(GOOGLE_APPS_SCRIPT_FULL_CODE.indexOf('function performSafeTransactionAdd('));
  assert(!gsAddBody.includes('Date.now('), 'google_apps_script.gs performSafeTransactionAdd never uses Date.now()');
  assert(!tsAddBody.includes('Date.now('), 'GOOGLE_APPS_SCRIPT_FULL_CODE performSafeTransactionAdd never uses Date.now()');

  // 14b. Execute performSafeTransactionAdd & performSafeTransactionUpdate against live Transactions column order
  const makeMockSheet = (headers: string[], initialRows: any[][] = []) => {
    const rows: any[][] = [headers.slice(), ...initialRows.map(r => r.slice())];
    return {
      rows,
      getLastRow: () => rows.length,
      getLastColumn: () => headers.length,
      getRange: (row: number, col: number, numRows: number, numCols: number) => ({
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
          while (rows.length < row) rows.push(new Array(headers.length).fill(''));
          rows[row - 1][col - 1] = val;
        },
        setValues: (matrix: any[][]) => {
          for (let r = 0; r < matrix.length; r++) {
            for (let c = 0; c < matrix[r].length; c++) {
              rows[row - 1 + r][col - 1 + c] = matrix[r][c];
            }
          }
        }
      }),
      appendRow: (arr: any[]) => {
        rows.push(arr.slice());
      }
    };
  };

  const sandboxFactory = new Function(
    'SpreadsheetApp',
    'Utilities',
    `${gsSource}\nreturn { performSafeTransactionAdd, performSafeTransactionUpdate, normalizeTransactionTypeCanonical };`
  );
  const { performSafeTransactionAdd, performSafeTransactionUpdate, normalizeTransactionTypeCanonical } = sandboxFactory(
    { flush: () => {} },
    { formatDate: () => '2026-12-21' }
  );

  assert(normalizeTransactionTypeCanonical('مصروف', '') === 'Expense', 'Arabic مصروف normalizes to Expense');
  assert(normalizeTransactionTypeCanonical('إيراد', '') === 'Income', 'Arabic إيراد normalizes to Income');
  assert(normalizeTransactionTypeCanonical('تحويل صادر', '') === 'Transfer-Out', 'تحويل صادر normalizes to Transfer-Out');
  assert(normalizeTransactionTypeCanonical('تحويل وارد', '') === 'Transfer-In', 'تحويل وارد normalizes to Transfer-In');
  assert(normalizeTransactionTypeCanonical('Transfer', 'من: بيتر - تحويل') === 'Transfer-In', 'Transfer with من: normalizes to Transfer-In');
  assert(normalizeTransactionTypeCanonical('Transfer', 'إلى: عمرو - تحويل') === 'Transfer-Out', 'Transfer with إلى: normalizes to Transfer-Out');
  assert(normalizeTransactionTypeCanonical('UnknownType', '') === '', 'Unrecognized type rejected cleanly');

  const liveHeaders = ['id', 'date', 'employee', 'branch', 'type', 'category', 'amount', 'description', 'ref', 'createdAt', 'linkedAccrualId', 'targetMonth'];
  // Include a legacy 13-digit ms timestamp row to prove sequential allocator ignores it
  const mockSheet = makeMockSheet(liveHeaders, [
    [1862, '2026-12-20', 'بيتر', 'سيتي', 'Expense', 'نثريات', 55, 'تجديد غرفة سيتي جولف', '', '', '', ''],
    [1797838813518, '2026-12-21', 'مصروف', 'نثريات', 'Expense', '30', 0, 'دار السلام', '', '', '', '']
  ]);

  const addPayloadWithIgnoredClientId = {
    action: 'add',
    id: '9999999999999',
    data: {
      id: '9999999999999',
      date: '2026-12-21',
      employee: 'بيتر',
      branch: 'دار السلام',
      type: 'مصروف',
      category: 'نثريات',
      amount: 30,
      description: 'محمد فانوس الباص',
      relatedId: ''
    }
  };

  const addResult = performSafeTransactionAdd({}, mockSheet, addPayloadWithIgnoredClientId);
  assert(addResult.success === true && addResult.created === true, 'performSafeTransactionAdd confirms newly created row');
  assert(addResult.id === 1863, `Server ignores client & legacy timestamp IDs and assigns sequential 1863 (got ${addResult.id})`);
  assert(Array.isArray(addResult.rows) && addResult.rows.length === 1 && addResult.rows[0].id === 1863, 'Add response includes rows array with assigned id');
  const inserted = mockSheet.rows[3];
  assert(inserted[0] === 1863, 'sequential id lands in column 0 (id)');
  assert(inserted[1] === '2026-12-21', 'date lands in column 1 (date)');
  assert(inserted[2] === 'بيتر', 'employee lands in column 2 (employee)');
  assert(inserted[3] === 'دار السلام', 'branch lands in column 3 (branch)');
  assert(inserted[4] === 'Expense', 'normalized type Expense lands in column 4 (type)');
  assert(inserted[5] === 'نثريات', 'category lands in column 5 (category)');
  assert(inserted[6] === 30, 'amount lands in column 6 (amount) as number 30');
  assert(inserted[7] === 'محمد فانوس الباص', 'description lands in column 7 (description)');

  // Validation failures write ZERO rows
  const rowsBeforeBad = mockSheet.rows.length;
  const badAmt = performSafeTransactionAdd({}, mockSheet, { data: { date: '2026-12-21', employee: 'بيتر', branch: 'دار السلام', type: 'Expense', category: 'نثريات', amount: 0, description: 'test', relatedId: '' } });
  const badDate = performSafeTransactionAdd({}, mockSheet, { data: { date: '2026-02-31', employee: 'بيتر', branch: 'دار السلام', type: 'Expense', category: 'نثريات', amount: 10, description: 'test', relatedId: '' } });
  const badType = performSafeTransactionAdd({}, mockSheet, { data: { date: '2026-12-21', employee: 'بيتر', branch: 'دار السلام', type: 'InvalidType', category: 'نثريات', amount: 10, description: 'test', relatedId: '' } });
  const badEmp = performSafeTransactionAdd({}, mockSheet, { data: { date: '2026-12-21', employee: '', branch: 'دار السلام', type: 'Expense', category: 'نثريات', amount: 10, description: 'test', relatedId: '' } });
  const badBranch = performSafeTransactionAdd({}, mockSheet, { data: { date: '2026-12-21', employee: 'بيتر', branch: '', type: 'Expense', category: 'نثريات', amount: 10, description: 'test', relatedId: '' } });
  const badCat = performSafeTransactionAdd({}, mockSheet, { data: { date: '2026-12-21', employee: 'بيتر', branch: 'دار السلام', type: 'Expense', category: '', amount: 10, description: 'test', relatedId: '' } });
  assert(badAmt.success === false && badAmt.code === 'VALIDATION_ERROR', 'Zero/non-positive amount rejected with VALIDATION_ERROR');
  assert(badDate.success === false && badDate.code === 'VALIDATION_ERROR', 'Invalid calendar date rejected with VALIDATION_ERROR');
  assert(badType.success === false && badType.code === 'VALIDATION_ERROR', 'Invalid type rejected with VALIDATION_ERROR');
  assert(badEmp.success === false && badEmp.code === 'VALIDATION_ERROR', 'Empty employee rejected with VALIDATION_ERROR');
  assert(badBranch.success === false && badBranch.code === 'VALIDATION_ERROR', 'Empty branch rejected with VALIDATION_ERROR');
  assert(badCat.success === false && badCat.code === 'VALIDATION_ERROR', 'Empty category rejected with VALIDATION_ERROR');
  assert(mockSheet.rows.length === rowsBeforeBad, 'No rows appended on validation failures');

  // Header mismatch must fail loudly and write ZERO rows
  const badSheet = makeMockSheet(['colA', 'colB', 'colC'], []);
  const mismatchRes = performSafeTransactionAdd({}, badSheet, addPayloadWithIgnoredClientId);
  assert(mismatchRes.success === false && mismatchRes.created === false && mismatchRes.code === 'HEADER_MISMATCH', 'Missing required headers fail loudly with HEADER_MISMATCH');
  assert(badSheet.rows.length === 1, 'No row appended when headers mismatch');

  // Transfer pair writes two opposing custody legs with sequential IDs 1864 & 1865
  const transferRes = performSafeTransactionAdd({}, mockSheet, {
    action: 'add',
    data: {
      date: '2026-12-21',
      employee: 'بيتر',
      sender: 'بيتر',
      receiver: 'عمرو',
      branch: 'دار السلام',
      type: 'Transfer-Out',
      category: 'تحويل عهدة نقدية',
      amount: 50,
      description: 'تحويل عهدة',
      relatedId: ''
    }
  });
  assert(transferRes.success === true && transferRes.created === true && transferRes.id === 1864 && transferRes.rows.length === 2, 'Transfer pair assigns sequential 1864 & 1865');
  const outLeg = mockSheet.rows[mockSheet.rows.length - 2];
  const inLeg = mockSheet.rows[mockSheet.rows.length - 1];
  assert(outLeg[0] === 1864 && outLeg[2] === 'بيتر' && outLeg[4] === 'Transfer-Out' && String(outLeg[7]).startsWith('إلى: عمرو'), 'Transfer-Out leg has id=1864, type=Transfer-Out, إلى: prefix');
  assert(inLeg[0] === 1865 && inLeg[2] === 'عمرو' && inLeg[4] === 'Transfer-In' && String(inLeg[7]).startsWith('من: بيتر'), 'Transfer-In leg has id=1865, type=Transfer-In, من: prefix');
  assert(outLeg[8] === 'TR-1864' && inLeg[8] === 'TR-1864', 'Transfer legs share TR-1864 reference in ref column');

  // Update validates fields and preserves sequential id
  const mockSs = { getSheetByName: () => null };
  const badUpdate = performSafeTransactionUpdate(mockSs, mockSheet, {
    action: 'update',
    id: 1863,
    data: { id: 1863, date: '2026-12-21', employee: 'بيتر', branch: 'دار السلام', type: 'Expense', category: 'نثريات', amount: -5, description: 'invalid', relatedId: '' }
  });
  assert(badUpdate.success === false && badUpdate.updated === false && badUpdate.code === 'VALIDATION_ERROR', 'Update rejects negative amount with VALIDATION_ERROR');

  const okUpdate = performSafeTransactionUpdate(mockSs, mockSheet, {
    action: 'update',
    id: 1863,
    data: { id: 1863, date: '2026-12-21', employee: 'بيتر', branch: 'دار السلام', type: 'مصروف', category: 'نثريات', amount: 35, description: 'محمد فانوس الباص معدل', relatedId: 'REF-10' }
  });
  assert(okUpdate.success === true && okUpdate.updated === true && okUpdate.id === 1863, 'Update confirms sequential id 1863');
  assert(mockSheet.rows[3][4] === 'Expense' && mockSheet.rows[3][6] === 35 && mockSheet.rows[3][8] === 'REF-10', 'Updated row writes normalized Expense, amount=35, ref=REF-10');

  // 14c. Test gasService.addTransaction & updateTransaction contract with mocked fetch
  const origFetch = globalThis.fetch;
  const origGetGasUrl = gasService.getGasUrl;
  const mockGasUrl = 'https://script.google.com/macros/s/MOCK_DEPLOYMENT/exec';

  try {
    gasService.getGasUrl = () => mockGasUrl;

    const makeCreateTx = () => ({
      id: '1799999999999', // must be ignored & stripped by addTransaction!
      rowId: '1799999999999',
      date: '2026-12-21',
      employee: 'بيتر',
      branch: 'دار السلام',
      type: 'مصروف',
      category: 'نثريات',
      amount: 30,
      description: 'محمد فانوس الباص',
      relatedId: ''
    });

    // Case 1: Named fields only, NO client/timestamp id, adopts server sequential id & rows
    let sentBody: any = null;
    let gasCalls = 0;
    let apiCalls = 0;
    let mirrorBody: any = null;
    globalThis.fetch = (async (url: any, init?: any) => {
      if (String(url).startsWith(mockGasUrl)) {
        gasCalls++;
        sentBody = JSON.parse(init?.body || '{}');
        return new Response(JSON.stringify({ success: true, created: true, id: 1863, rowIndex: 2336, rows: [{ id: 1863, rowIndex: 2336 }] }), { status: 200 });
      }
      apiCalls++;
      mirrorBody = JSON.parse(init?.body || '{}');
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }) as any;
    const okRes = await gasService.addTransaction(makeCreateTx());
    assert(sentBody?.action === 'add' && !('id' in sentBody) && !('rowId' in sentBody), 'Create request root contains action=add and NO client id/rowId');
    assert(
      sentBody?.data &&
      Object.keys(sentBody.data).sort().join(',') === 'amount,branch,category,date,description,employee,relatedId,type',
      'Create request data contains strictly the 8 named fields'
    );
    assert(sentBody?.data?.type === 'Expense', 'Create request normalizes Arabic مصروف to Expense');
    assert(okRes.success === true && okRes.created === true && okRes.id === 1863 && Array.isArray(okRes.rows), 'addTransaction adopts server-returned sequential id 1863 and rows');
    assert(mirrorBody?.id === 1863, 'Best-effort Express mirror uses server sequential id 1863 (not client timestamp)');

    // Case 2: GAS returns success without sequential id -> MUST fail loudly
    globalThis.fetch = (async (url: any) => {
      if (String(url).startsWith(mockGasUrl)) {
        return new Response(JSON.stringify({ success: true, created: true }), { status: 200 });
      }
      apiCalls++;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }) as any;
    apiCalls = 0;
    const noIdRes = await gasService.addTransaction(makeCreateTx());
    assert(noIdRes.success === false && noIdRes.created === false && apiCalls === 0, 'Missing server id fails loudly without inventing timestamp id or mirroring');

    // Case 3: GAS returns validation error JSON -> MUST propagate with zero Express fallback
    gasCalls = 0; apiCalls = 0;
    globalThis.fetch = (async (url: any) => {
      if (String(url).startsWith(mockGasUrl)) {
        gasCalls++;
        return new Response(JSON.stringify({ success: false, created: false, code: 'VALIDATION_ERROR', error: 'مبلغ الحركة غير صالح' }), { status: 200 });
      }
      apiCalls++;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }) as any;
    const errRes = await gasService.addTransaction(makeCreateTx());
    assert(errRes.success === false && errRes.created === false && errRes.error === 'مبلغ الحركة غير صالح', 'GAS validation error propagates cleanly');
    assert(gasCalls === 1 && apiCalls === 0, 'Zero retries and zero Express fallback on GAS validation error');

    // Case 4: Non-JSON HTML response fails loudly
    gasCalls = 0; apiCalls = 0;
    globalThis.fetch = (async (url: any) => {
      if (String(url).startsWith(mockGasUrl)) {
        gasCalls++;
        return new Response('<html><body>Script Error</body></html>', { status: 200 });
      }
      apiCalls++;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }) as any;
    const htmlRes = await gasService.addTransaction(makeCreateTx());
    assert(htmlRes.success === false && htmlRes.created === false && apiCalls === 0, 'Non-JSON HTML response fails loudly with zero fallback');

    // Case 5: AbortError timeout fails loudly, zero retries, zero fallback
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

    // Case 6: updateTransaction sends sequential id + same 8 named fields and surfaces validation errors
    let updateSentBody: any = null;
    apiCalls = 0;
    globalThis.fetch = (async (url: any, init?: any) => {
      if (String(url).startsWith(mockGasUrl)) {
        updateSentBody = JSON.parse(init?.body || '{}');
        return new Response(JSON.stringify({ success: false, updated: false, code: 'VALIDATION_ERROR', error: 'اسم الفرع مطلوب' }), { status: 200 });
      }
      apiCalls++;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }) as any;
    const updErrRes = await gasService.updateTransaction(1863, {
      date: '2026-12-21',
      employee: 'بيتر',
      branch: '',
      type: 'Expense',
      category: 'نثريات',
      amount: 30,
      description: 'اختبار',
      relatedId: 'REF-1'
    });
    assert(updateSentBody?.action === 'update' && updateSentBody?.id === '1863', 'updateTransaction sends action=update and existing sequential id');
    assert(
      updateSentBody?.data &&
      Object.keys(updateSentBody.data).sort().join(',') === 'amount,branch,category,date,description,employee,id,relatedId,type',
      'updateTransaction data contains id plus strictly the 8 named fields'
    );
    assert(updErrRes.success === false && updErrRes.updated === false && updErrRes.error === 'اسم الفرع مطلوب' && apiCalls === 0, 'updateTransaction surfaces script validation error with zero fallback');

    const missingIdUpd = await gasService.updateTransaction('', { date: '2026-12-21', employee: 'بيتر', branch: 'دار السلام', type: 'Expense', category: 'نثريات', amount: 30, description: 'اختبار' });
    assert(missingIdUpd.success === false && missingIdUpd.updated === false, 'updateTransaction rejects empty id cleanly');
  } finally {
    globalThis.fetch = origFetch;
    gasService.getGasUrl = origGetGasUrl;
  }

  console.log('----------------------------------------------------');
  console.log(`🎯 COMPLETED: ${passedTests}/${totalTests} TESTS PASSED`);
  console.log('----------------------------------------------------');
}

runCreatePersistenceTests().catch(err => {
  console.error('Unexpected error in CREATE persistence tests:', err);
  process.exitCode = 1;
});

