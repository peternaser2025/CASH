export const GOOGLE_APPS_SCRIPT_FULL_CODE = `/**
 * ============================================================================
 * KWD FINANCE PRO - GOOGLE APPS SCRIPT (ENTERPRISE EDITION 2026)
 * ============================================================================
 * SAFE UNIFIED CONTRACT:
 * 1. ZERO positional transaction writes (appendRow/setValues with fixed arrays).
 * 2. Top-of-doPost strict router: EVERY transaction-like action is routed to
 *    header-name-mapped, validated handlers; unknown actions are REJECTED.
 * 3. Server-assigned sequential integer IDs only (ignores client IDs and
 *    legacy ms-timestamp IDs >= 1e12). ZERO Date.now() IDs anywhere.
 * 4. Strict canonical English type enum on writes:
 *    Expense | Income | Transfer-Out | Transfer-In (rejects Arabic types).
 * 5. Missing Description / Related_ID headers are safely appended to the right
 *    end of row 1 without modifying or shifting columns A-G.
 * 6. All other sheet saves (orders, budgets, employees, settings, profitLoss,
 *    archive) map strictly by header name with sequential/stable IDs.
 */

// ----------------------------------------------------
// Dynamic Header Resolution Helpers
// ----------------------------------------------------
function normalizeHeaderKey(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[\\s_\\-–—()./\\\\:]/g, '');
}

function buildHeaderMap(sheet) {
  var map = {};
  if (!sheet || sheet.getLastColumn() === 0) return map;
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  for (var c = 0; c < headers.length; c++) {
    var raw = String(headers[c] || '').trim();
    if (!raw) continue;
    var norm = normalizeHeaderKey(raw);
    if (norm && map[norm] === undefined) {
      map[norm] = c + 1; // 1-indexed column
    }
  }
  return map;
}

function buildHeaderMapFromRow(sheet, rowIndex, startCol, numCols) {
  var map = {};
  if (!sheet || numCols <= 0) return map;
  var headers = sheet.getRange(rowIndex, startCol, 1, numCols).getValues()[0];
  for (var c = 0; c < headers.length; c++) {
    var raw = String(headers[c] || '').trim();
    if (!raw) continue;
    var norm = normalizeHeaderKey(raw);
    if (norm && map[norm] === undefined) {
      map[norm] = startCol + c; // 1-indexed absolute column
    }
  }
  return map;
}

function findHeaderCol(headerMap, aliases) {
  for (var i = 0; i < aliases.length; i++) {
    var norm = normalizeHeaderKey(aliases[i]);
    if (headerMap[norm] !== undefined) {
      return headerMap[norm]; // 1-indexed
    }
  }
  return -1;
}

function getColValue(rowValues, headerMap, aliases, fallbackVal) {
  var col = findHeaderCol(headerMap, aliases);
  if (col !== -1) {
    var val = rowValues[col - 1];
    if (val !== undefined && val !== null && val !== '') return val;
  }
  return fallbackVal !== undefined ? fallbackVal : '';
}

function buildMappedRowObject(headerCount, headerMap, fieldEntries) {
  var arr = [];
  for (var c = 0; c < headerCount; c++) arr.push('');
  for (var i = 0; i < fieldEntries.length; i++) {
    var entry = fieldEntries[i];
    var col = findHeaderCol(headerMap, entry.aliases);
    if (col !== -1 && col <= arr.length) {
      arr[col - 1] = entry.value;
    }
  }
  return arr;
}

function respondJSON(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function formatNowTimestamp() {
  try {
    return Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Asia/Kuwait', 'yyyy-MM-dd HH:mm:ss');
  } catch (e) {
    return new Date().toISOString();
  }
}

function getNextSequentialPrefixedId(sheet, colIdx, prefix, padLen) {
  var maxSeq = 0;
  var lastRow = sheet ? sheet.getLastRow() : 0;
  var startRow = 2;
  if (sheet && sheet.getName() === 'Settings') startRow = 3;
  if (colIdx !== -1 && lastRow >= startRow) {
    var vals = sheet.getRange(startRow, colIdx, lastRow - startRow + 1, 1).getValues();
    for (var i = 0; i < vals.length; i++) {
      var raw = String(vals[i][0] === null || vals[i][0] === undefined ? '' : vals[i][0]).trim();
      var m = raw.match(/(\\d+)$/);
      if (m) {
        var n = parseInt(m[1], 10);
        if (n > 0 && n < 100000000 && n > maxSeq) {
          maxSeq = n;
        }
      }
    }
  }
  var nextNum = String(maxSeq + 1);
  while (nextNum.length < (padLen || 3)) nextNum = '0' + nextNum;
  return prefix + nextNum;
}

// ----------------------------------------------------
// Canonical Transaction Header Aliases
// ----------------------------------------------------
var TX_ID_ALIASES = ['الرقم التعريفى', 'الرقم التعريفي', 'الرقم', 'id', 'معرف', 'txid', 'transactionid'];
var TX_DATE_ALIASES = ['التاريخ', 'date', 'تاريخ'];
var TX_TYPE_ALIASES = ['النوع', 'type', 'نوع', 'نوع العملية', 'الحركة'];
var TX_CAT_ALIASES = ['البند والتصنيف', 'التصنيف', 'البند', 'category', 'بند', 'تصنيف'];
var TX_EMP_ALIASES = ['الموظف / الصندوق', 'الموظف', 'الصندوق', 'العهدة', 'المسؤول', 'employee', 'custody', 'عهدة'];
var TX_AMT_ALIASES = ['المبلغ (د.ك)', 'المبلغ د.ك', 'المبلغ', 'القيمة', 'amount', 'المبلغدك'];
var TX_INC_ALIASES = ['الوارد', 'المقبوضات', 'دخل', 'مدين', 'income', 'credit', 'receipt'];
var TX_EXP_ALIASES = ['المنصرف', 'المدفوعات', 'صرف', 'دائن', 'expense', 'debit', 'payment'];
var TX_DESC_ALIASES = ['الملاحظات والبيان', 'البيان', 'الملاحظات', 'الوصف', 'التفاصيل', 'description', 'notes', 'memo', 'ملاحظات'];
var TX_BRANCH_ALIASES = ['الفرع', 'branch', 'فرع', 'القسم'];
var TX_DEPT_ALIASES = ['department', 'القسم الفرعي', 'قسم'];
var TX_TARGET_MONTH_ALIASES = ['targetMonth', 'budgetmonth', 'budget_month', 'شهر الاستحقاق', 'شهرالاستحقاق'];
var TX_REF_ALIASES = ['related_id', 'Related_ID', 'relatedId', 'ref', 'reference', 'المرجع', 'سند مرتبط'];
var TX_VENDOR_ALIASES = ['vendorName', 'اسم المورد', 'المورد'];
var TX_LINKED_ACCRUAL_ALIASES = ['linkedAccrualId', 'معرف الالتزام المرتبط'];
var TX_IS_SETTLEMENT_ALIASES = ['isSettlement', 'نوع التسوية'];
var TX_CREATED_AT_ALIASES = ['createdAt', 'timestamp', 'تاريخ التسجيل', 'وقت التسجيل'];

var CANONICAL_TX_TYPES = ['Expense', 'Income', 'Transfer-Out', 'Transfer-In'];

function getMainTransactionsSheet(ss) {
  return ss.getSheetByName('Transactions') || ss.getSheetByName('البيانات') || ss.getSheetByName('الحركات') || ss.getSheetByName('Sheet1') || ss.getSheets()[0];
}

// ----------------------------------------------------
// Read-Only Health Check (metadata only, zero writes)
// ----------------------------------------------------
function buildReadOnlyHealthPayload(ss) {
  var expectedDefs = [
    { key: 'transactions', labelAr: 'الحركات المالية', candidates: ['Transactions', 'البيانات', 'الحركات', 'Sheet1'] },
    { key: 'settings', labelAr: 'الإعدادات المركزية', candidates: ['Settings'] },
    { key: 'employees', labelAr: 'الموظفون والعهد', candidates: ['Employees', 'الموظفين', 'العهد'] },
    { key: 'profitLoss', labelAr: 'الأرباح والخسائر', candidates: ['ProfitLoss_Reports', 'الارباح_والخسائر', 'الأرباح_والخسائر'] },
    { key: 'orders', labelAr: 'الطلبيات', candidates: ['Orders', 'الطلبيات'] },
    { key: 'budgets', labelAr: 'الموازنات التقديرية', candidates: ['Budgets', 'الموازنات'] },
    { key: 'setupLog', labelAr: 'سجل التدقيق', candidates: ['SetupLog'] }
  ];

  var expectedSheets = [];
  var missingSheets = [];
  var totalRows = 0;

  for (var i = 0; i < expectedDefs.length; i++) {
    var def = expectedDefs[i];
    var foundSheet = null;
    var foundName = def.candidates[0];
    for (var c = 0; c < def.candidates.length; c++) {
      var candidate = ss.getSheetByName(def.candidates[c]);
      if (candidate) {
        foundSheet = candidate;
        foundName = candidate.getName();
        break;
      }
    }
    var exists = Boolean(foundSheet);
    var lastRow = exists ? foundSheet.getLastRow() : 0;
    var dataRows = exists ? Math.max(0, lastRow - 1) : 0;
    totalRows += dataRows;
    if (!exists) {
      missingSheets.push(def.key);
    }
    expectedSheets.push({
      key: def.key,
      labelAr: def.labelAr,
      sheetName: foundName,
      exists: exists,
      rowCount: dataRows
    });
  }

  return {
    success: true,
    connected: true,
    status: 'ok',
    service: 'KWD FINANCE PRO',
    version: '2026.4',
    readOnly: true,
    expectedSheets: expectedSheets,
    expectedSheetsTotal: expectedDefs.length,
    expectedSheetsPresent: expectedDefs.length - missingSheets.length,
    missingSheets: missingSheets,
    totalRows: totalRows,
    lastReadAt: new Date().toISOString()
  };
}

// ----------------------------------------------------
// CENTRAL TRANSACTIONS-ONLY BALANCE ENGINE
// (Never reads per-employee custody subledger sheets!)
// ----------------------------------------------------
var IGNORED_CUSTODY_NAMES = [
  'balances', 'settings', 'setuplog', 'sheet1', 'sheet2', 'sheet3', 'sheet4', 'sheet5',
  'الرئيسيه', 'الرئيسية', 'عمليات', 'العمليات', 'employee', 'employees',
  'الموظفون', 'الموظفين', 'العهد', 'البيانات', 'transactions', 'الحركات',
  'dashboard', 'users', 'المستخدمين', 'المستخدمون',
  'profitloss_reports', 'profitloss', 'pnl', 'الارباح_والخسائر', 'الأرباح_والخسائر',
  'orders', 'الطلبيات', 'budgets', 'الموازنات',
  'name', 'الاسم', 'اسم الموظف', 'الموظف', 'العهده', 'العهدة', 'الصندوق',
  'الموظف / الصندوق', 'الموظف/الصندوق',
  'expense', 'income', 'transfer', 'مصروف', 'مصروفات', 'ايراد', 'إيراد', 'تحويل'
];

function isIgnoredCustodyName(rawName) {
  var cleaned = String(rawName === null || rawName === undefined ? '' : rawName).trim();
  if (!cleaned) return true;
  if (/^\\d+$/.test(cleaned)) return true;
  var lower = cleaned.toLowerCase();
  if (lower.indexOf('أرشيف_') === 0 || lower.indexOf('ارشيف_') === 0 || lower.indexOf('archive_') === 0) return true;
  var norm = normTextForMatch(cleaned);
  for (var i = 0; i < IGNORED_CUSTODY_NAMES.length; i++) {
    var ign = IGNORED_CUSTODY_NAMES[i];
    if (lower === ign || norm === normTextForMatch(ign)) return true;
  }
  return false;
}

/**
 * Optional header-mapped opening balances table in Settings (NEVER shifts columns A-R).
 * Recognised headers (checks row 2 first, falls back to row 1):
 *   OpeningEmployee | OpeningBalance | OpeningEffectiveDate | OpeningActive
 * Returns [] if those optional headers are not present in Settings.
 */
function parseOpeningActiveFlag(val) {
  if (val === true || val === 1) return true;
  if (val === false || val === 0) return false;
  var s = String(val === null || val === undefined ? '' : val).trim().toLowerCase();
  if (!s) return true;
  if (s === 'false' || s === '0' || s === 'no' || s === 'n' || s === 'لا' || s === 'غير مفعل') return false;
  if (s === 'true' || s === '1' || s === 'yes' || s === 'y' || s === 'نعم' || s === 'مفعل') return true;
  return true;
}

function getOpeningBalancesConfig(ss) {
  var settingsSheet = ss.getSheetByName('Settings');
  if (!settingsSheet || settingsSheet.getLastRow() < 2) return [];
  var lastRow = settingsSheet.getLastRow();
  var lastCol = Math.max(1, settingsSheet.getLastColumn());

  function scanHeaderRow(rowNum) {
    var rowVals = settingsSheet.getRange(rowNum, 1, 1, lastCol).getValues()[0];
    function findOptCol(aliases) {
      for (var c = 0; c < rowVals.length; c++) {
        var h = normTextForMatch(rowVals[c]);
        if (!h) continue;
        for (var a = 0; a < aliases.length; a++) {
          if (h === normTextForMatch(aliases[a])) return c + 1;
        }
      }
      return -1;
    }
    var empCol = findOptCol(['OpeningEmployee', 'Opening_Employee', 'موظف الرصيد الافتتاحي', 'صاحب الرصيد الافتتاحي']);
    var balCol = findOptCol(['OpeningBalance', 'Opening_Balance', 'الرصيد الافتتاحي', 'رصيد بداية المدة']);
    if (empCol === -1 || balCol === -1) return null;
    return {
      headerRow: rowNum,
      empCol: empCol,
      balCol: balCol,
      dateCol: findOptCol(['OpeningEffectiveDate', 'Opening_Effective_Date', 'OpeningDate', 'تاريخ سريان الرصيد', 'تاريخ الرصيد الافتتاحي', 'تاريخ القطع']),
      actCol: findOptCol(['OpeningActive', 'Opening_Active', 'تفعيل الرصيد', 'مفعل'])
    };
  }

  var cols = scanHeaderRow(2);
  if (!cols) cols = scanHeaderRow(1);
  if (!cols) return [];

  var startDataRow = cols.headerRow + 1;
  if (lastRow < startDataRow) return [];
  var numRows = lastRow - startDataRow + 1;
  var rows = settingsSheet.getRange(startDataRow, 1, numRows, lastCol).getValues();
  var result = [];

  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    var empName = String(row[cols.empCol - 1] === null || row[cols.empCol - 1] === undefined ? '' : row[cols.empCol - 1]).trim();
    if (!empName || isIgnoredCustodyName(empName)) continue;
    var parsedBal = parseAmountForMatch(row[cols.balCol - 1]);
    if (isNaN(parsedBal)) continue;
    var effDate = cols.dateCol !== -1 ? normalizeDateForMatch(row[cols.dateCol - 1]) : '';
    if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(effDate)) effDate = '';
    var isActive = cols.actCol === -1 ? true : parseOpeningActiveFlag(row[cols.actCol - 1]);
    result.push({
      employee: empName,
      openingBalance: Math.round(parsedBal * 1000) / 1000,
      effectiveDate: effDate,
      isActive: isActive
    });
  }
  return result;
}

/**
 * Derives custody balances strictly from the central Transactions sheet
 * plus optional Settings opening-balance cutoffs (inclusive: tx.date >= effectiveDate).
 * Never reads per-employee custody subledger sheets.
 */
function computeBalancesFromTransactions(ss) {
  var openingList = getOpeningBalancesConfig(ss);
  var map = {};
  var order = [];

  function ensureEntry(displayName) {
    var key = normTextForMatch(displayName);
    if (!map[key]) {
      map[key] = { name: displayName, fils: 0, effectiveDate: '' };
      order.push(key);
    }
    return map[key];
  }

  for (var o = 0; o < openingList.length; o++) {
    var ob = openingList[o];
    if (!ob.isActive) continue;
    var entry = ensureEntry(ob.employee);
    entry.fils += Math.round(ob.openingBalance * 1000);
    if (ob.effectiveDate) entry.effectiveDate = ob.effectiveDate;
  }

  var mainSheet = getMainTransactionsSheet(ss);
  if (mainSheet && mainSheet.getLastRow() > 1) {
    var hMap = buildHeaderMap(mainSheet);
    var lastRow = mainSheet.getLastRow();
    var lastCol = Math.max(1, mainSheet.getLastColumn());
    var data = mainSheet.getRange(2, 1, lastRow - 1, lastCol).getValues();

    var empCol = findHeaderCol(hMap, TX_EMP_ALIASES);
    var typeCol = findHeaderCol(hMap, TX_TYPE_ALIASES);
    var dateCol = findHeaderCol(hMap, TX_DATE_ALIASES);
    var amtCol = findHeaderCol(hMap, TX_AMT_ALIASES);
    var incCol = findHeaderCol(hMap, TX_INC_ALIASES);
    var expCol = findHeaderCol(hMap, TX_EXP_ALIASES);

    for (var r = 0; r < data.length; r++) {
      var row = data[r];
      var emp = empCol !== -1 && empCol <= row.length ? String(row[empCol - 1] === null || row[empCol - 1] === undefined ? '' : row[empCol - 1]).trim() : '';
      if (!emp || isIgnoredCustodyName(emp)) continue;

      var key = normTextForMatch(emp);
      var cutoff = map[key] ? map[key].effectiveDate : '';
      if (cutoff) {
        var txDate = dateCol !== -1 && dateCol <= row.length ? normalizeDateForMatch(row[dateCol - 1]) : '';
        if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(txDate) || txDate < cutoff) continue;
      }

      var type = typeCol !== -1 && typeCol <= row.length ? String(row[typeCol - 1] === null || row[typeCol - 1] === undefined ? '' : row[typeCol - 1]).trim() : '';
      var deltaFils = 0;

      var directAmt = (amtCol !== -1 && amtCol <= row.length) ? parseAmountForMatch(row[amtCol - 1]) : NaN;
      if (!isNaN(directAmt) && directAmt !== 0) {
        var amtFils = Math.round(Math.abs(directAmt) * 1000);
        if (isEmployeeIncomeType(type)) {
          deltaFils = amtFils;
        } else if (isEmployeeExpenseType(type)) {
          deltaFils = -amtFils;
        }
      } else if (incCol !== -1 || expCol !== -1) {
        var incVal = (incCol !== -1 && incCol <= row.length) ? parseAmountForMatch(row[incCol - 1]) : 0;
        var expVal = (expCol !== -1 && expCol <= row.length) ? parseAmountForMatch(row[expCol - 1]) : 0;
        if (!isNaN(incVal) && incVal !== 0) deltaFils += Math.round(Math.abs(incVal) * 1000);
        if (!isNaN(expVal) && expVal !== 0) deltaFils -= Math.round(Math.abs(expVal) * 1000);
      }

      if (deltaFils !== 0 || !map[key]) {
        ensureEntry(emp).fils += deltaFils;
      }
    }
  }

  var balances = [];
  for (var k = 0; k < order.length; k++) {
    var item = map[order[k]];
    balances.push([item.name, Math.round(item.fils) / 1000]);
  }
  return balances;
}

// ----------------------------------------------------
// doGet: Read-Only Health Check & Custody Balances
// ----------------------------------------------------
function doGet(e) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  if (!e || !e.parameter || e.parameter.action === 'ping' || e.parameter.action === 'health' || e.parameter.health === 'true') {
    return respondJSON(buildReadOnlyHealthPayload(ss));
  }

  // Strictly derived from central Transactions sheet (+ optional Settings opening balances)
  return respondJSON(computeBalancesFromTransactions(ss));
}

// ----------------------------------------------------
// Strict Action Classifier (Prevents ANY Fall-Through)
// ----------------------------------------------------
function isTransactionLikeAction(actionName) {
  var a = String(actionName || '').trim().toLowerCase();
  if (!a) return false;
  var keywords = [
    'add', 'create', 'insert', 'append', 'post', 'new',
    'update', 'edit', 'modify', 'patch',
    'delete', 'remove', 'void',
    'transfer', 'custody', 'feed', 'settle', 'settlement',
    'bulk', 'import', 'batch', 'transaction', 'tx', 'ledger'
  ];
  for (var i = 0; i < keywords.length; i++) {
    if (a.indexOf(keywords[i]) !== -1) return true;
  }
  return false;
}

function hasTransactionPayloadFields(requestData) {
  if (!requestData || typeof requestData !== 'object') return false;
  var item = (requestData.data && typeof requestData.data === 'object' && !Array.isArray(requestData.data))
    ? requestData.data
    : requestData;
  var txKeys = ['employee', 'branch', 'category', 'amount', 'sender', 'receiver', 'related_id', 'relatedId'];
  var hitCount = 0;
  for (var i = 0; i < txKeys.length; i++) {
    if (item[txKeys[i]] !== undefined && item[txKeys[i]] !== null && String(item[txKeys[i]]).trim() !== '') {
      hitCount++;
    }
  }
  return hitCount >= 2;
}

// ----------------------------------------------------
// doPost: Strict Top-Level Router (ZERO Legacy Fall-Through)
// ----------------------------------------------------
function doPost(e) {
  var lock = null;
  var lockAcquired = false;

  try {
    var rawBody = (e && e.postData && e.postData.contents) ? String(e.postData.contents) : '';
    if (!rawBody) {
      return respondJSON({ success: false, code: 'EMPTY_PAYLOAD', error: 'لم يتم إرسال أي بيانات للخادم' });
    }
    var requestData = JSON.parse(rawBody);
    if (!requestData || typeof requestData !== 'object') {
      return respondJSON({ success: false, code: 'INVALID_PAYLOAD', error: 'صيغة الطلب غير صالحة' });
    }

    var action = String(requestData.action || '').trim();
    if (!action) {
      return respondJSON({
        success: false,
        code: 'MISSING_ACTION',
        error: 'حقل الإجراء (action) مطلوب — تم رفض الطلب لمنع أي كتابة غير مقصودة'
      });
    }

    var ss = SpreadsheetApp.getActiveSpreadsheet();

    // === BEGIN READ-ONLY PRE-LOCK ALLOWLIST (NO LOCK, NO WRITE VALIDATION) ===
    // 0. Read-Only Routes (Lock-Free so concurrent dashboard/search/journal reads never block or timeout)
    if (action === 'ping' || action === 'health') {
      return respondJSON(buildReadOnlyHealthPayload(ss));
    }

    if (action === 'report' || action === 'getReport') {
      var reportSheet = getMainTransactionsSheet(ss);
      return respondJSON(handleGetReport(reportSheet, requestData.filters || {}));
    }

    if (action === 'balances' || action === 'getBalances') {
      return respondJSON(computeBalancesFromTransactions(ss));
    }

    if (action === 'getOpeningBalances') {
      return respondJSON({ success: true, openingBalances: getOpeningBalancesConfig(ss) });
    }

    if (action === 'getSettings') {
      return respondJSON(handleGetSettings(ss));
    }

    if (action === 'getProfitLoss' || action === 'getProfitLossReports') {
      return respondJSON(handleGetProfitLoss(ss));
    }

    if (action === 'getOrders') {
      return respondJSON(handleGetOrders(ss));
    }

    if (action === 'getBudgets') {
      return respondJSON(handleGetBudgets(ss));
    }
    // === END READ-ONLY PRE-LOCK ALLOWLIST ===

    // Acquire Script Lock strictly for WRITE / schema / archive actions
    lock = LockService.getScriptLock();
    try {
      lock.waitLock(15000);
      lockAcquired = true;
    } catch (err) {
      return respondJSON({ success: false, code: 'LOCK_TIMEOUT', error: 'السيرفر مشغول، يرجى إعادة المحاولة' });
    }

    // 6. Transaction Write Routes (Strict, Header-Mapped, Validated)
    if (action === 'add' || action === 'create' || action === 'addTransaction') {
      var addSheet = getMainTransactionsSheet(ss);
      if (!addSheet) {
        return respondJSON({ success: false, created: false, code: 'SHEET_NOT_FOUND', error: 'لم يتم العثور على شيت الحركات' });
      }
      return respondJSON(performSafeTransactionAdd(ss, addSheet, requestData));
    }

    if (
      action === 'transfer' ||
      action === 'transferCustody' ||
      action === 'custodyTransfer' ||
      action === 'transferSettlement' ||
      action === 'feedCustody'
    ) {
      var trSheet = getMainTransactionsSheet(ss);
      if (!trSheet) {
        return respondJSON({ success: false, created: false, code: 'SHEET_NOT_FOUND', error: 'لم يتم العثور على شيت الحركات' });
      }
      return respondJSON(performSafeTransferAdd(ss, trSheet, requestData));
    }

    if (action === 'update' || action === 'updateTransaction') {
      var updSheet = getMainTransactionsSheet(ss);
      if (!updSheet) {
        return respondJSON({ success: false, updated: false, code: 'SHEET_NOT_FOUND', error: 'لم يتم العثور على شيت الحركات' });
      }
      return respondJSON(performSafeTransactionUpdate(ss, updSheet, requestData));
    }

    if (action === 'delete' || action === 'deleteTransaction') {
      var delSheet = getMainTransactionsSheet(ss);
      if (!delSheet) {
        return respondJSON({ success: false, deleted: false, code: 'SHEET_NOT_FOUND', error: 'لم يتم العثور على شيت الحركات' });
      }
      return respondJSON(performSafeTransactionDelete(ss, delSheet, requestData));
    }

    // 7. Non-Transaction Sheet Operations (Header-Mapped & Sequential/Stable IDs)
    if (action === 'addEmployee') {
      return respondJSON(handleAddEmployee(ss, requestData));
    }

    if (action === 'deleteEmployee') {
      return respondJSON(handleDeleteEmployee(ss, requestData));
    }

    if (action === 'updateSettings') {
      return respondJSON(handleUpdateSettings(ss, requestData));
    }

    if (action === 'saveProfitLoss' || action === 'saveProfitLossReport') {
      return respondJSON(handleSaveProfitLoss(ss, requestData));
    }

    if (action === 'saveOrder') {
      return respondJSON(handleSaveOrder(ss, requestData));
    }

    if (action === 'saveBudget' || action === 'saveBudgets') {
      return respondJSON(handleSaveBudgets(ss, requestData));
    }

    if (action === 'archiveFiscalYear' || action === 'archive') {
      return respondJSON(handleArchiveFiscalYear(ss, requestData));
    }

    if (action === 'setupSettingsSheet') {
      return respondJSON(setupSettingsSheet());
    }

    if (action === 'safeSchemaUpdate') {
      return respondJSON(safeSchemaUpdate());
    }

    if (action === 'setupAllEnterpriseSheets') {
      return respondJSON(setupAllEnterpriseSheets());
    }

    // 8. REJECT Any Unknown Transaction-Like Action or Transaction Payload
    if (isTransactionLikeAction(action) || hasTransactionPayloadFields(requestData)) {
      return respondJSON({
        success: false,
        code: 'UNSUPPORTED_TRANSACTION_ACTION',
        error: 'إجراء الحركة المالية غير مدعوم أو قديم (' + action + ') — تم رفض الطلب لحماية سلامة الأعمدة والبيانات.'
      });
    }

    // 9. REJECT All Other Unknown Actions
    return respondJSON({
      success: false,
      code: 'UNKNOWN_ACTION',
      error: 'الإجراء المطلوب غير معروف: ' + action
    });
  } catch (error) {
    return respondJSON({ success: false, code: 'INTERNAL_ERROR', error: error.toString() });
  } finally {
    if (lock && lockAcquired) {
      try { lock.releaseLock(); } catch (relErr) {}
    }
  }
}

// ----------------------------------------------------
// Read Handlers
// ----------------------------------------------------
function handleGetReport(mainSheet, filters) {
  filters = (filters && typeof filters === 'object') ? filters : {};
  var rows = [];
  var totalIncome = 0;
  var totalExpense = 0;
  var skippedRows = 0;
  if (!mainSheet || mainSheet.getLastRow() <= 1) {
    return {
      success: true,
      rows: [],
      total: 0,
      skippedRows: 0,
      summary: { totalIncome: 0, totalExpense: 0, netProfit: 0 }
    };
  }

  var lastRow = mainSheet.getLastRow();
  var lastCol = Math.max(1, mainSheet.getLastColumn());
  var hMap = buildHeaderMap(mainSheet);
  var values = mainSheet.getRange(2, 1, lastRow - 1, lastCol).getValues();

  var startDate = filters.startDate ? String(filters.startDate).trim() : '';
  var endDate = filters.endDate ? String(filters.endDate).trim() : '';
  var isFullLedgerRange = (!startDate || startDate <= '2000-01-01') && (!endDate || endDate >= '2099-12-31');

  for (var i = 0; i < values.length; i++) {
    try {
      var r = values[i];
      if (!r || !r.length) continue;

      var rIdRaw = getColValue(r, hMap, TX_ID_ALIASES, '');
      var rId = (rIdRaw instanceof Date) ? normalizeDateForMatch(rIdRaw) : rIdRaw;
      var rawDate = getColValue(r, hMap, TX_DATE_ALIASES, '');
      var rDate = normalizeDateForMatch(rawDate);
      var rTypeRaw = String(getColValue(r, hMap, TX_TYPE_ALIASES, '')).trim();
      var rCat = String(getColValue(r, hMap, TX_CAT_ALIASES, '')).trim();
      var rEmp = String(getColValue(r, hMap, TX_EMP_ALIASES, '')).trim();
      var rAmt = parseAmountForMatch(getColValue(r, hMap, TX_AMT_ALIASES, 0));
      if (isNaN(rAmt)) rAmt = 0;
      var rDesc = String(getColValue(r, hMap, TX_DESC_ALIASES, '')).trim();
      var rBranch = String(getColValue(r, hMap, TX_BRANCH_ALIASES, '')).trim();
      var rRelatedId = String(getColValue(r, hMap, TX_REF_ALIASES, '')).trim();
      var rTargetMonth = String(getColValue(r, hMap, TX_TARGET_MONTH_ALIASES, '')).trim();
      var rVendorName = String(getColValue(r, hMap, TX_VENDOR_ALIASES, '')).trim();
      var rLinkedAccrualId = String(getColValue(r, hMap, TX_LINKED_ACCRUAL_ALIASES, '')).trim();
      var rIsSettlement = Boolean(getColValue(r, hMap, TX_IS_SETTLEMENT_ALIASES, false));
      var rCreatedRaw = getColValue(r, hMap, TX_CREATED_AT_ALIASES, '');
      var rTimestamp = (rCreatedRaw instanceof Date && !isNaN(rCreatedRaw.getTime()))
        ? rCreatedRaw.toISOString()
        : String(rCreatedRaw || '').trim();

      // Skip completely blank spacer rows
      if (!rDate && !rEmp && !rTypeRaw && !rCat && !rDesc && rAmt === 0) continue;

      var rTypeNorm = rTypeRaw.toLowerCase();
      var rCanonicalType = rTypeRaw;
      if (rTypeNorm === 'transfer-in' || rTypeNorm === 'transfer_in' || rTypeNorm === 'تحويل وارد') {
        rCanonicalType = 'Transfer-In';
      } else if (rTypeNorm === 'transfer-out' || rTypeNorm === 'transfer_out' || rTypeNorm === 'تحويل صادر') {
        rCanonicalType = 'Transfer-Out';
      } else if (isEmployeeIncomeType(rTypeRaw)) {
        rCanonicalType = 'Income';
      } else if (isEmployeeExpenseType(rTypeRaw)) {
        rCanonicalType = 'Expense';
      }

      // Only apply date range filter when NOT requesting the full ledger (preserves legacy empty/non-ISO dates)
      if (!isFullLedgerRange) {
        if (startDate && (!rDate || rDate < startDate)) continue;
        if (endDate && (!rDate || rDate > endDate)) continue;
      }
      if (filters.employee && rEmp !== filters.employee) continue;
      if (filters.branch && rBranch !== filters.branch) continue;
      if (filters.type && rCanonicalType !== filters.type && rTypeRaw !== filters.type) continue;
      if (filters.category && rCat !== filters.category) continue;
      if (filters.search) {
        var searchLower = String(filters.search).toLowerCase();
        var rowText = (rDesc + ' ' + rCat + ' ' + rEmp + ' ' + rBranch + ' ' + rVendorName + ' ' + rRelatedId).toLowerCase();
        if (rowText.indexOf(searchLower) === -1) continue;
      }

      if (rCanonicalType === 'Income') {
        totalIncome += rAmt;
      } else if (rCanonicalType === 'Expense') {
        totalExpense += rAmt;
      }

      rows.push({
        id: rId,
        date: rDate,
        type: rCanonicalType,
        category: rCat,
        employee: rEmp,
        amount: rAmt,
        description: rDesc,
        branch: rBranch,
        related_id: rRelatedId,
        relatedId: rRelatedId,
        targetMonth: rTargetMonth,
        vendorName: rVendorName,
        linkedAccrualId: rLinkedAccrualId,
        isSettlement: rIsSettlement,
        timestamp: rTimestamp,
        rowIndex: i + 2
      });
    } catch (rowErr) {
      skippedRows++;
    }
  }

  return {
    success: true,
    rows: rows,
    total: rows.length,
    skippedRows: skippedRows,
    summary: {
      totalIncome: totalIncome,
      totalExpense: totalExpense,
      netProfit: totalIncome - totalExpense
    }
  };
}

function getSettingsTableBounds(settingsSheet) {
  var lastCol = Math.max(18, settingsSheet ? settingsSheet.getLastColumn() : 18);
  var headerRow = settingsSheet && settingsSheet.getLastRow() >= 2
    ? settingsSheet.getRange(2, 1, 1, lastCol).getValues()[0]
    : [];
  function findColInRow(aliases, fallbackCol) {
    for (var c = 0; c < headerRow.length; c++) {
      var norm = normalizeHeaderKey(headerRow[c]);
      for (var a = 0; a < aliases.length; a++) {
        if (norm && norm === normalizeHeaderKey(aliases[a])) return c + 1;
      }
    }
    return fallbackCol;
  }
  return {
    branch: {
      id: findColInRow(['BranchID', 'رقم الفرع'], 1),
      name: findColInRow(['BranchName', 'اسم الفرع'], 2),
      active: findColInRow(['IsActive', 'نشط'], 3)
    },
    category: {
      id: findColInRow(['CategoryID', 'رقم التصنيف'], 5),
      name: findColInRow(['CategoryName', 'اسم التصنيف'], 6),
      parent: findColInRow(['ParentCategory', 'التصنيف الرئيسي'], 7),
      active: 8
    },
    vendor: {
      id: findColInRow(['VendorID', 'رقم المورد'], 10),
      name: findColInRow(['VendorName', 'اسم المورد'], 11),
      contact: findColInRow(['ContactInfo', 'معلومات الاتصال'], 12),
      active: 13
    },
    employee: {
      id: findColInRow(['EmployeeID', 'رقم الموظف'], 15),
      name: findColInRow(['EmployeeName', 'اسم الموظف'], 16),
      role: findColInRow(['Role', 'الدور'], 17),
      active: 18
    }
  };
}

function handleGetSettings(ss) {
  var settingsSheet = ss.getSheetByName('Settings');
  if (!settingsSheet || settingsSheet.getLastRow() < 3) {
    return {
      success: true,
      branches: [],
      categories: [],
      vendors: [],
      employees: [],
      openingBalances: [],
      settings: { branches: [], categories: [], vendors: [], employees: [], openingBalances: [] }
    };
  }

  var bounds = getSettingsTableBounds(settingsSheet);
  var numRows = settingsSheet.getLastRow() - 2;
  var lastCol = Math.max(18, settingsSheet.getLastColumn());
  var allRows = settingsSheet.getRange(3, 1, numRows, lastCol).getValues();

  var branchesList = [];
  var categoriesList = [];
  var vendorsList = [];
  var employeesList = [];

  for (var i = 0; i < allRows.length; i++) {
    var row = allRows[i];
    var bName = String(row[bounds.branch.name - 1] || '').trim();
    if (bName) {
      var bId = String(row[bounds.branch.id - 1] || '').trim() || ('BR-' + (i + 1));
      var bAct = row[bounds.branch.active - 1] !== false && String(row[bounds.branch.active - 1]).toLowerCase() !== 'false';
      branchesList.push({ id: bId, branchId: bId, name: bName, isActive: bAct });
    }
    var cName = String(row[bounds.category.name - 1] || '').trim();
    if (cName) {
      var cId = String(row[bounds.category.id - 1] || '').trim() || ('CAT-' + (i + 1));
      var cParent = String(row[bounds.category.parent - 1] || 'عام').trim();
      var cAct = row[bounds.category.active - 1] !== false && String(row[bounds.category.active - 1]).toLowerCase() !== 'false';
      categoriesList.push({ id: cId, categoryId: cId, name: cName, parentCategory: cParent, isActive: cAct });
    }
    var vName = String(row[bounds.vendor.name - 1] || '').trim();
    if (vName) {
      var vId = String(row[bounds.vendor.id - 1] || '').trim() || ('VEN-' + (i + 1));
      var vContact = String(row[bounds.vendor.contact - 1] || '').trim();
      var vAct = row[bounds.vendor.active - 1] !== false && String(row[bounds.vendor.active - 1]).toLowerCase() !== 'false';
      vendorsList.push({ id: vId, vendorId: vId, name: vName, contactInfo: vContact, isActive: vAct });
    }
    var eName = String(row[bounds.employee.name - 1] || '').trim();
    if (eName) {
      var eId = String(row[bounds.employee.id - 1] || '').trim() || ('EMP-' + (i + 1));
      var eRole = String(row[bounds.employee.role - 1] || 'أمين عهدة').trim();
      var eAct = row[bounds.employee.active - 1] !== false && String(row[bounds.employee.active - 1]).toLowerCase() !== 'false';
      employeesList.push({ id: eId, employeeId: eId, name: eName, role: eRole, isActive: eAct });
    }
  }

  var openingBalances = getOpeningBalancesConfig(ss);
  return {
    success: true,
    branches: branchesList.filter(function(x) { return x.isActive; }).map(function(x) { return x.name; }),
    categories: categoriesList.filter(function(x) { return x.isActive; }).map(function(x) { return x.name; }),
    vendors: vendorsList.filter(function(x) { return x.isActive; }).map(function(x) { return x.name; }),
    employees: employeesList.filter(function(x) { return x.isActive; }).map(function(x) { return x.name; }),
    openingBalances: openingBalances,
    settings: {
      branches: branchesList,
      categories: categoriesList,
      vendors: vendorsList,
      employees: employeesList,
      openingBalances: openingBalances
    }
  };
}

// ----------------------------------------------------
// Header-Mapped Transaction Optional Column Helper
// Safely appends missing Description / Related_ID headers
// to the RIGHT end of row 1 (never modifies A-G).
// ----------------------------------------------------
function ensureTransactionOptionalHeaders(mainSheet, hMap) {
  var updated = false;
  var currentLastCol = Math.max(1, mainSheet.getLastColumn());
  if (findHeaderCol(hMap, TX_DESC_ALIASES) === -1) {
    currentLastCol++;
    mainSheet.getRange(1, currentLastCol).setValue('Description');
    updated = true;
  }
  if (findHeaderCol(hMap, TX_REF_ALIASES) === -1) {
    currentLastCol++;
    mainSheet.getRange(1, currentLastCol).setValue('Related_ID');
    updated = true;
  }
  return updated ? buildHeaderMap(mainSheet) : hMap;
}

// ----------------------------------------------------
// Strict Validation (Rejects Arabic Types, Bad Dates,
// Missing Branch/Employee/Category, Non-Positive Amount)
// ----------------------------------------------------
function validateCanonicalTransactionFields(fields) {
  var dateStr = String(fields.date || '').trim();
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(dateStr)) {
    return 'تاريخ الحركة غير صالح (يجب أن يكون بصيغة YYYY-MM-DD)';
  }
  var parts = dateStr.split('-');
  var y = parseInt(parts[0], 10);
  var m = parseInt(parts[1], 10);
  var d = parseInt(parts[2], 10);
  var checkDate = new Date(Date.UTC(y, m - 1, d));
  if (checkDate.getUTCFullYear() !== y || (checkDate.getUTCMonth() + 1) !== m || checkDate.getUTCDate() !== d) {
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
  if (CANONICAL_TX_TYPES.indexOf(String(fields.type || '')) === -1) {
    return 'نوع الحركة غير صالح — يجب استخدام القيم الإنجليزية فقط: Expense / Income / Transfer-Out / Transfer-In';
  }
  var amt = Number(fields.amount);
  if (!isFinite(amt) || amt <= 0) {
    return 'مبلغ الحركة غير صالح (يجب أن يكون رقماً موجباً أكبر من الصفر)';
  }
  var relId = String(fields.related_id || '');
  if (relId.length > 120 || /[\\r\\n\\t]/.test(relId)) {
    return 'المرجع المرتبط (related_id) غير صالح';
  }
  return '';
}

function getNextSequentialTransactionId(mainSheet, idCol) {
  var maxId = 0;
  var lastRow = mainSheet.getLastRow();
  if (idCol !== -1 && lastRow > 1) {
    var values = mainSheet.getRange(2, idCol, lastRow - 1, 1).getValues();
    for (var i = 0; i < values.length; i++) {
      var raw = String(values[i][0] === null || values[i][0] === undefined ? '' : values[i][0]).trim();
      if (/^\\d+$/.test(raw)) {
        var n = parseInt(raw, 10);
        if (n > 0 && n < 1000000000000 && n > maxId) {
          maxId = n;
        }
      }
    }
  }
  return maxId + 1;
}

function readRelatedIdFromItem(item) {
  if (!item) return '';
  var v = item.related_id !== undefined && item.related_id !== null ? item.related_id
    : (item.Related_ID !== undefined && item.Related_ID !== null ? item.Related_ID
    : (item.relatedId !== undefined && item.relatedId !== null ? item.relatedId
    : (item.ref !== undefined && item.ref !== null ? item.ref
    : (item.linkedAccrualId !== undefined && item.linkedAccrualId !== null ? item.linkedAccrualId : ''))));
  return String(v).trim();
}

function appendMappedTransactionRow(mainSheet, hMap, headerCount, rowObj, extraMeta) {
  var amtCol = findHeaderCol(hMap, TX_AMT_ALIASES);
  var incCol = findHeaderCol(hMap, TX_INC_ALIASES);
  var expCol = findHeaderCol(hMap, TX_EXP_ALIASES);
  var entries = [
    { aliases: TX_ID_ALIASES, value: rowObj.id },
    { aliases: TX_DATE_ALIASES, value: rowObj.date },
    { aliases: TX_TYPE_ALIASES, value: rowObj.type },
    { aliases: TX_CAT_ALIASES, value: rowObj.category },
    { aliases: TX_EMP_ALIASES, value: rowObj.employee },
    { aliases: TX_DESC_ALIASES, value: rowObj.description },
    { aliases: TX_BRANCH_ALIASES, value: rowObj.branch }
  ];
  if (amtCol !== -1) {
    entries.push({ aliases: TX_AMT_ALIASES, value: rowObj.amount });
  }
  if (incCol !== -1 || expCol !== -1) {
    var isIn = (rowObj.type === 'Income' || rowObj.type === 'Transfer-In');
    if (incCol !== -1) entries.push({ aliases: TX_INC_ALIASES, value: isIn ? rowObj.amount : 0 });
    if (expCol !== -1) entries.push({ aliases: TX_EXP_ALIASES, value: isIn ? 0 : rowObj.amount });
  }
  if (rowObj.related_id) {
    entries.push({ aliases: TX_REF_ALIASES, value: rowObj.related_id });
  }
  if (extraMeta) {
    if (extraMeta.department) entries.push({ aliases: TX_DEPT_ALIASES, value: extraMeta.department });
    if (extraMeta.targetMonth) entries.push({ aliases: TX_TARGET_MONTH_ALIASES, value: extraMeta.targetMonth });
    if (extraMeta.vendorName) entries.push({ aliases: TX_VENDOR_ALIASES, value: extraMeta.vendorName });
    if (extraMeta.linkedAccrualId) entries.push({ aliases: TX_LINKED_ACCRUAL_ALIASES, value: extraMeta.linkedAccrualId });
    if (extraMeta.isSettlement !== undefined) entries.push({ aliases: TX_IS_SETTLEMENT_ALIASES, value: Boolean(extraMeta.isSettlement) });
  }
  if (findHeaderCol(hMap, TX_CREATED_AT_ALIASES) !== -1) {
    entries.push({ aliases: TX_CREATED_AT_ALIASES, value: new Date() });
  }
  var arr = buildMappedRowObject(headerCount, hMap, entries);
  var nextRow = mainSheet.getLastRow() + 1;
  mainSheet.getRange(nextRow, 1, 1, arr.length).setValues([arr]);
  return nextRow;
}

// ----------------------------------------------------
// Safe Transaction Create (Single Leg or Paired Transfer)
// ----------------------------------------------------
function performSafeTransactionAdd(ss, mainSheet, requestData) {
  var item = (requestData && requestData.data) ? requestData.data : (requestData || {});

  // Route paired custody transfers through the dedicated atomic handler
  var sender = String(requestData.sender || item.sender || '').trim();
  var receiver = String(requestData.receiver || item.receiver || '').trim();
  if (sender && receiver) {
    return performSafeTransferAdd(ss, mainSheet, requestData);
  }

  var date = String(item.date || '').trim();
  var rawType = String(item.type || '').trim();
  var description = String(item.description || '').trim();
  var category = String(item.category || '').trim();
  var employee = String(item.employee || '').trim();
  var branch = String(item.branch || '').trim();
  var amount = parseAmountForMatch(item.amount);
  var related_id = readRelatedIdFromItem(item);

  var validationError = validateCanonicalTransactionFields({
    date: date,
    employee: employee,
    branch: branch,
    category: category,
    type: rawType,
    amount: amount,
    related_id: related_id
  });
  if (validationError) {
    return { success: false, created: false, code: 'VALIDATION_ERROR', error: validationError };
  }

  if (mainSheet.getLastColumn() === 0) {
    mainSheet.getRange(1, 1, 1, 9).setValues([['ID', 'Date', 'Employee', 'Branch', 'Type', 'Category', 'Amount', 'Description', 'Related_ID']]);
  }

  var hMap = buildHeaderMap(mainSheet);
  var idCol = findHeaderCol(hMap, TX_ID_ALIASES);
  var dateCol = findHeaderCol(hMap, TX_DATE_ALIASES);
  var empCol = findHeaderCol(hMap, TX_EMP_ALIASES);
  var amtCol = findHeaderCol(hMap, TX_AMT_ALIASES);
  var incCol = findHeaderCol(hMap, TX_INC_ALIASES);
  var expCol = findHeaderCol(hMap, TX_EXP_ALIASES);
  var hasAmtCol = (amtCol !== -1 || incCol !== -1 || expCol !== -1);

  if (idCol === -1 || dateCol === -1 || empCol === -1 || !hasAmtCol) {
    return {
      success: false,
      created: false,
      code: 'HEADER_MISMATCH',
      error: 'تعذر مطابقة رؤوس أعمدة شيت الحركات (ID/Date/Employee/Amount) — تم إلغاء الحفظ لمنع إفساد الأعمدة.'
    };
  }

  // Safely append Description / Related_ID to the right of existing headers (never modifies A-G)
  hMap = ensureTransactionOptionalHeaders(mainSheet, hMap);
  var headerCount = mainSheet.getLastColumn();
  var nextId = getNextSequentialTransactionId(mainSheet, idCol);

  var rowObj = {
    id: nextId,
    date: date,
    type: rawType,
    category: category,
    employee: employee,
    amount: amount,
    description: description,
    branch: branch,
    related_id: related_id,
    relatedId: related_id
  };
  var rowIndex = appendMappedTransactionRow(mainSheet, hMap, headerCount, rowObj, {
    department: String(item.department || '').trim(),
    targetMonth: String(item.targetMonth || '').trim(),
    vendorName: String(item.vendorName || '').trim(),
    linkedAccrualId: String(item.linkedAccrualId || '').trim(),
    isSettlement: item.isSettlement
  });
  rowObj.rowIndex = rowIndex;

  SpreadsheetApp.flush();
  try {
    var logSheet = getOrCreateSetupLogSheet(ss);
    logAction(logSheet, 'ADD_TRANSACTION', 'إضافة صف ' + rowIndex + ' | المعرف التسلسلي: ' + nextId + ' | النوع: ' + rawType + ' | المبلغ: ' + amount, 'نجاح');
  } catch (logErr) {}

  return {
    success: true,
    created: true,
    id: nextId,
    related_id: related_id,
    rowIndex: rowIndex,
    rows: [rowObj],
    message: 'تم حفظ الحركة المالية بنجاح في شيت الحركات'
  };
}

// ----------------------------------------------------
// Safe Atomic Paired Custody Transfer
// Creates Transfer-Out (outId) + Transfer-In (outId+1)
// sharing Related_ID = 'TR-<outId>'
// ----------------------------------------------------
function performSafeTransferAdd(ss, mainSheet, requestData) {
  var item = (requestData && requestData.data) ? requestData.data : (requestData || {});
  var sender = String(requestData.sender || item.sender || item.employee || '').trim();
  var receiver = String(requestData.receiver || item.receiver || '').trim();
  if (!sender || !receiver) {
    return { success: false, created: false, code: 'VALIDATION_ERROR', error: 'اسم المرسل والمستلم مطلوبان لعملية تحويل العهدة' };
  }
  if (normTextForMatch(sender) === normTextForMatch(receiver)) {
    return { success: false, created: false, code: 'VALIDATION_ERROR', error: 'لا يمكن تحويل العهدة لنفس الموظف (المرسل والمستلم متطابقان)' };
  }

  var date = String(item.date || '').trim();
  var rawType = String(item.type || 'Transfer-Out').trim();
  if (CANONICAL_TX_TYPES.indexOf(rawType) === -1) {
    return {
      success: false,
      created: false,
      code: 'VALIDATION_ERROR',
      error: 'نوع التحويل غير صالح — يجب استخدام Transfer-Out'
    };
  }
  var branch = String(item.branch || '').trim();
  var category = String(item.category || 'تحويل عهدة نقدية').trim();
  var amount = parseAmountForMatch(item.amount);
  var description = String(item.description || '').trim();
  var customRef = readRelatedIdFromItem(item);

  var validationError = validateCanonicalTransactionFields({
    date: date,
    employee: sender,
    branch: branch,
    category: category,
    type: 'Transfer-Out',
    amount: amount,
    related_id: customRef
  });
  if (validationError) {
    return { success: false, created: false, code: 'VALIDATION_ERROR', error: validationError };
  }

  if (mainSheet.getLastColumn() === 0) {
    mainSheet.getRange(1, 1, 1, 9).setValues([['ID', 'Date', 'Employee', 'Branch', 'Type', 'Category', 'Amount', 'Description', 'Related_ID']]);
  }

  var hMap = buildHeaderMap(mainSheet);
  var idCol = findHeaderCol(hMap, TX_ID_ALIASES);
  var dateCol = findHeaderCol(hMap, TX_DATE_ALIASES);
  var empCol = findHeaderCol(hMap, TX_EMP_ALIASES);
  var amtCol = findHeaderCol(hMap, TX_AMT_ALIASES);
  var incCol = findHeaderCol(hMap, TX_INC_ALIASES);
  var expCol = findHeaderCol(hMap, TX_EXP_ALIASES);
  if (idCol === -1 || dateCol === -1 || empCol === -1 || (amtCol === -1 && incCol === -1 && expCol === -1)) {
    return {
      success: false,
      created: false,
      code: 'HEADER_MISMATCH',
      error: 'تعذر مطابقة رؤوس أعمدة شيت الحركات (ID/Date/Employee/Amount) — تم إلغاء التحويل لمنع إفساد الأعمدة.'
    };
  }

  hMap = ensureTransactionOptionalHeaders(mainSheet, hMap);
  var headerCount = mainSheet.getLastColumn();
  var outId = getNextSequentialTransactionId(mainSheet, idCol);
  var inId = outId + 1;
  var transferRef = customRef || ('TR-' + outId);

  var outDesc = description.indexOf('إلى:') === 0 ? description : ('إلى: ' + receiver + (description ? ' - ' + description : ' - تحويل عهدة'));
  var inDesc = 'من: ' + sender + (description ? ' - ' + description.replace(/^إلى:[^-]+-?\\s*/, '') : ' - تحويل عهدة');

  var outObj = {
    id: outId,
    date: date,
    type: 'Transfer-Out',
    category: category,
    employee: sender,
    amount: amount,
    description: outDesc,
    branch: branch,
    related_id: transferRef,
    relatedId: transferRef
  };
  var outRowIdx = appendMappedTransactionRow(mainSheet, hMap, headerCount, outObj, null);
  outObj.rowIndex = outRowIdx;

  var inObj = {
    id: inId,
    date: date,
    type: 'Transfer-In',
    category: category,
    employee: receiver,
    amount: amount,
    description: inDesc,
    branch: branch,
    related_id: transferRef,
    relatedId: transferRef
  };
  var inRowIdx = appendMappedTransactionRow(mainSheet, hMap, headerCount, inObj, null);
  inObj.rowIndex = inRowIdx;

  SpreadsheetApp.flush();
  try {
    var logSheet = getOrCreateSetupLogSheet(ss);
    logAction(logSheet, 'ADD_TRANSFER', 'تحويل مزدوج صف ' + outRowIdx + ',' + inRowIdx + ' | المرجع: ' + transferRef + ' | من: ' + sender + ' إلى: ' + receiver + ' | المبلغ: ' + amount, 'نجاح');
  } catch (logErr) {}

  return {
    success: true,
    created: true,
    id: outId,
    related_id: transferRef,
    relatedId: transferRef,
    rowIndex: outRowIdx,
    rows: [outObj, inObj],
    message: 'تم تسجيل تحويل العهدة (صادر ووارد) بنجاح'
  };
}

// ----------------------------------------------------
// Safe Transaction Delete (Exact Header-Mapped ID Only)
// ZERO row-number fallback deletion!
// ----------------------------------------------------
function performSafeTransactionDelete(ss, mainSheet, requestData) {
  var rawId = requestData.id !== undefined ? requestData.id
    : (requestData.rowId !== undefined ? requestData.rowId
    : (requestData.data && (requestData.data.id !== undefined ? requestData.data.id : requestData.data.rowId)));
  var targetId = String(rawId === null || rawId === undefined ? '' : rawId).trim();
  if (!targetId) {
    return { success: false, deleted: false, code: 'VALIDATION_ERROR', error: 'معرّف الحركة (id) مطلوب لتنفيذ الحذف الآمن' };
  }

  var lastRow = mainSheet.getLastRow();
  if (lastRow <= 1) {
    return { success: false, deleted: false, code: 'ROW_NOT_FOUND', error: 'شيت الحركات فارغ' };
  }

  var hMap = buildHeaderMap(mainSheet);
  var idCol = findHeaderCol(hMap, TX_ID_ALIASES);
  if (idCol === -1) {
    return { success: false, deleted: false, code: 'HEADER_MISMATCH', error: 'تعذر العثور على عمود المعرّف (ID) في شيت الحركات' };
  }

  var idValues = mainSheet.getRange(2, idCol, lastRow - 1, 1).getValues();
  var deletedFromMain = false;

  for (var r = idValues.length - 1; r >= 0; r--) {
    if (String(idValues[r][0] === null || idValues[r][0] === undefined ? '' : idValues[r][0]).trim() === targetId) {
      mainSheet.deleteRow(r + 2);
      deletedFromMain = true;
      break;
    }
  }

  if (!deletedFromMain) {
    return {
      success: false,
      deleted: false,
      code: 'ROW_NOT_FOUND',
      error: 'لم يتم العثور على الحركة بالمعرّف (' + targetId + ') — لم يتم حذف أي صف.'
    };
  }

  // Central Transactions-only ledger: never touch or delete rows from per-employee sheets.

  try {
    var logSheet = getOrCreateSetupLogSheet(ss);
    logAction(logSheet, 'DELETE_TRANSACTION', 'حذف حركة بالمعرف: ' + targetId, 'نجاح');
  } catch (e) {}

  return { success: true, deleted: true, id: targetId, message: 'تم حذف الحركة بأمان تام' };
}

// ----------------------------------------------------
// Safe Transaction Update Helpers
// ----------------------------------------------------
function isAutoRowId(val) {
  var s = String(val === null || val === undefined ? '' : val).trim();
  return /^row_\\d+$/i.test(s);
}

function normTextForMatch(val) {
  return String(val === null || val === undefined ? '' : val)
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\\s+/g, ' ');
}

function parseAmountForMatch(val) {
  if (typeof val === 'number') return isNaN(val) ? NaN : val;
  var s = String(val === null || val === undefined ? '' : val)
    .replace(/[−–—]/g, '-')
    .replace(/[,٬\\s]/g, '')
    .replace(/د\\.?ك/g, '')
    .replace(/kwd/gi, '')
    .trim();
  if (!s) return NaN;
  var n = parseFloat(s);
  return isNaN(n) ? NaN : n;
}

function amountsClose(a, b) {
  if (isNaN(a) || isNaN(b)) return false;
  return Math.abs(Math.abs(a) - Math.abs(b)) <= 0.005;
}

function normalizeDateForMatch(val) {
  if (!val && val !== 0) return '';
  if (val instanceof Date && !isNaN(val.getTime())) {
    try {
      return Utilities.formatDate(val, 'Asia/Kuwait', 'yyyy-MM-dd');
    } catch (e) {
      var y = val.getUTCFullYear();
      var m = ('0' + (val.getUTCMonth() + 1)).slice(-2);
      var d = ('0' + val.getUTCDate()).slice(-2);
      return y + '-' + m + '-' + d;
    }
  }
  if (typeof val === 'number' && val > 1000) {
    var epoch = new Date(Date.UTC(1899, 11, 30) + Math.floor(val) * 86400000);
    return epoch.getUTCFullYear() + '-' + ('0' + (epoch.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + epoch.getUTCDate()).slice(-2);
  }
  var str = String(val).trim().split('T')[0].split(' ')[0];
  var mIso = str.match(/^(\\d{4})[\\/\\-](\\d{1,2})[\\/\\-](\\d{1,2})$/);
  if (mIso) {
    return mIso[1] + '-' + ('0' + mIso[2]).slice(-2) + '-' + ('0' + mIso[3]).slice(-2);
  }
  var mDmy = str.match(/^(\\d{1,2})[\\/\\-](\\d{1,2})[\\/\\-](\\d{4})$/);
  if (mDmy) {
    return mDmy[3] + '-' + ('0' + mDmy[2]).slice(-2) + '-' + ('0' + mDmy[1]).slice(-2);
  }
  return str;
}

function isEmployeeIncomeType(typeVal) {
  var t = normTextForMatch(typeVal);
  return (
    t === 'ايراد' ||
    t === 'income' ||
    t === 'تغذيه عهده' ||
    t === 'رصيد افتتاحي' ||
    t === 'تحويل وارد' ||
    t === 'transfer-in' ||
    t === 'transferin'
  );
}

function isEmployeeExpenseType(typeVal) {
  var t = normTextForMatch(typeVal);
  return (
    t === 'مصروف' ||
    t === 'expense' ||
    t === 'صرف عهده' ||
    t === 'سداد مشتريات' ||
    t === 'سداد مستحقات' ||
    t === 'تحويل صادر' ||
    t === 'transfer-out' ||
    t === 'transferout'
  );
}

function performSafeTransactionUpdate(ss, mainSheet, requestData) {
  var newData = requestData.data || {};
  var rawId = requestData.id !== undefined ? requestData.id
    : (requestData.rowId !== undefined ? requestData.rowId
    : (newData.id !== undefined ? newData.id
    : (newData.rowId !== undefined ? newData.rowId : '')));
  var targetId = String(rawId === null || rawId === undefined ? '' : rawId).trim();

  var explicitFlag = requestData.hasExplicitId !== undefined
    ? Boolean(requestData.hasExplicitId)
    : (newData.hasExplicitId !== undefined ? Boolean(newData.hasExplicitId) : undefined);
  var hasExplicitId = explicitFlag === true || (explicitFlag === undefined && targetId !== '' && !isAutoRowId(targetId));

  var prevDate = normalizeDateForMatch(requestData.previousDate !== undefined ? requestData.previousDate : (newData.previousDate || ''));
  var prevEmpRaw = requestData.previousEmployee !== undefined ? requestData.previousEmployee : (newData.previousEmployee || '');
  var prevEmp = normTextForMatch(prevEmpRaw);
  var prevAmtRaw = requestData.previousAmount !== undefined ? requestData.previousAmount : newData.previousAmount;
  var prevAmt = (prevAmtRaw !== undefined && prevAmtRaw !== null && String(prevAmtRaw).trim() !== '') ? parseAmountForMatch(prevAmtRaw) : NaN;
  var hasPrevAmt = !isNaN(prevAmt);
  var prevDesc = normTextForMatch(requestData.previousDescription !== undefined ? requestData.previousDescription : (newData.previousDescription || ''));
  var prevCat = normTextForMatch(requestData.previousCategory !== undefined ? requestData.previousCategory : (newData.previousCategory || ''));
  var prevBranch = normTextForMatch(requestData.previousBranch !== undefined ? requestData.previousBranch : (newData.previousBranch || ''));
  var hasIdentity = Boolean(prevDate || prevEmp || hasPrevAmt);

  var lastRow = mainSheet.getLastRow();
  if (lastRow <= 1) {
    return { success: false, updated: false, code: 'EMPTY_SHEET', error: 'شيت الحركات فارغ، لا توجد حركة لتعديلها' };
  }

  var hMap = buildHeaderMap(mainSheet);
  var amtCol = findHeaderCol(hMap, TX_AMT_ALIASES);
  var incCol = findHeaderCol(hMap, TX_INC_ALIASES);
  var expCol = findHeaderCol(hMap, TX_EXP_ALIASES);
  var hasSplitAmtCols = (incCol !== -1 || expCol !== -1);
  var lastCol = Math.max(1, mainSheet.getLastColumn());
  var values = mainSheet.getRange(2, 1, lastRow - 1, lastCol).getValues();

  function readRowAmount(r) {
    if (amtCol !== -1 && amtCol <= r.length) {
      var direct = parseAmountForMatch(r[amtCol - 1]);
      if (!isNaN(direct) && direct !== 0) return direct;
      if (!hasSplitAmtCols && !isNaN(direct)) return direct;
    }
    if (hasSplitAmtCols) {
      var inV = (incCol !== -1 && incCol <= r.length) ? (parseAmountForMatch(r[incCol - 1]) || 0) : 0;
      var outV = (expCol !== -1 && expCol <= r.length) ? (parseAmountForMatch(r[expCol - 1]) || 0) : 0;
      if (inV !== 0) return Math.abs(inV);
      if (outV !== 0) return Math.abs(outV);
    }
    return 0;
  }

  function evaluateIdentity(r) {
    var conflicts = 0;
    var score = 0;
    if (prevDate) {
      var rDate = normalizeDateForMatch(getColValue(r, hMap, TX_DATE_ALIASES, ''));
      if (rDate === prevDate) score += 3; else conflicts += 1;
    }
    if (prevEmp) {
      var rEmp = normTextForMatch(getColValue(r, hMap, TX_EMP_ALIASES, ''));
      if (rEmp === prevEmp) score += 3; else conflicts += 1;
    }
    if (hasPrevAmt) {
      if (amountsClose(readRowAmount(r), prevAmt)) score += 3; else conflicts += 1;
    }
    if (prevDesc) {
      if (normTextForMatch(getColValue(r, hMap, TX_DESC_ALIASES, '')) === prevDesc) score += 2;
    }
    if (prevCat) {
      if (normTextForMatch(getColValue(r, hMap, TX_CAT_ALIASES, '')) === prevCat) score += 1;
    }
    if (prevBranch) {
      if (normTextForMatch(getColValue(r, hMap, TX_BRANCH_ALIASES, '')) === prevBranch) score += 1;
    }
    return { ok: conflicts === 0, conflicts: conflicts, score: score };
  }

  var foundIdx = -1;
  var matchedBy = '';

  if (hasExplicitId && targetId !== '') {
    var idMatches = [];
    for (var i = 0; i < values.length; i++) {
      var rowIdVal = String(getColValue(values[i], hMap, TX_ID_ALIASES, '') || '').trim();
      if (rowIdVal === targetId) idMatches.push(i);
    }
    if (idMatches.length === 1) {
      if (!hasIdentity || evaluateIdentity(values[idMatches[0]]).ok) {
        foundIdx = idMatches[0];
        matchedBy = 'id';
      }
    } else if (idMatches.length > 1) {
      var verified = [];
      for (var m = 0; m < idMatches.length; m++) {
        var ev = evaluateIdentity(values[idMatches[m]]);
        if (ev.ok) verified.push({ idx: idMatches[m], score: ev.score });
      }
      if (verified.length === 1) {
        foundIdx = verified[0].idx;
        matchedBy = 'id_disambiguated';
      }
    }
  }

  if (foundIdx === -1) {
    var candSheetRow = NaN;
    var cands = [requestData.sheetRowIndex, newData.sheetRowIndex, requestData.rowIndex, newData.rowIndex];
    for (var sr = 0; sr < cands.length; sr++) {
      var rawCand = cands[sr];
      if (rawCand !== undefined && rawCand !== null && /^\\d+$/.test(String(rawCand).trim())) {
        var parsedCand = parseInt(String(rawCand).trim(), 10);
        if (parsedCand >= 2 && parsedCand <= lastRow) { candSheetRow = parsedCand; break; }
      }
    }
    if (isNaN(candSheetRow)) {
      var rowIdMatch = targetId.match(/^row_(\\d+)$/i);
      if (rowIdMatch) {
        var synRow = parseInt(rowIdMatch[1], 10) + 2;
        if (synRow >= 2 && synRow <= lastRow) candSheetRow = synRow;
      }
    }
    if (!isNaN(candSheetRow) && candSheetRow >= 2 && candSheetRow <= lastRow) {
      var candIdx = candSheetRow - 2;
      if (hasIdentity ? evaluateIdentity(values[candIdx]).ok : !hasExplicitId) {
        foundIdx = candIdx;
        matchedBy = 'sheet_row_verified';
      }
    }
  }

  if (foundIdx === -1 && prevDate && (prevEmp || hasPrevAmt)) {
    var coreMatches = [];
    for (var j = 0; j < values.length; j++) {
      if (evaluateIdentity(values[j]).ok) coreMatches.push(j);
    }
    if (coreMatches.length === 1) {
      foundIdx = coreMatches[0];
      matchedBy = 'identity_unique';
    }
  }

  if (foundIdx === -1) {
    return {
      success: false,
      updated: false,
      code: 'ROW_NOT_FOUND',
      error: 'لم يتم العثور على الحركة المالية المطابقة للتعديل في الشيت دون المخاطرة بتعديل صف خاطئ'
    };
  }

  var foundRow = foundIdx + 2;
  var oldRow = values[foundIdx];
  var existingId = getColValue(oldRow, hMap, TX_ID_ALIASES, '');
  var existingDate = normalizeDateForMatch(getColValue(oldRow, hMap, TX_DATE_ALIASES, ''));
  var existingType = String(getColValue(oldRow, hMap, TX_TYPE_ALIASES, '')).trim();
  var existingCat = String(getColValue(oldRow, hMap, TX_CAT_ALIASES, '')).trim();
  var existingEmp = String(getColValue(oldRow, hMap, TX_EMP_ALIASES, '')).trim();
  var existingAmt = readRowAmount(oldRow);
  var existingDesc = String(getColValue(oldRow, hMap, TX_DESC_ALIASES, '')).trim();
  var existingBranch = String(getColValue(oldRow, hMap, TX_BRANCH_ALIASES, '')).trim();
  var existingRelated = String(getColValue(oldRow, hMap, TX_REF_ALIASES, '')).trim();

  var finalDate = (newData.date !== undefined && String(newData.date).trim() !== '') ? String(newData.date).trim() : existingDate;
  var finalType = (newData.type !== undefined && String(newData.type).trim() !== '')
    ? String(newData.type).trim()
    : existingType;
  var finalCat = (newData.category !== undefined && String(newData.category).trim() !== '')
    ? String(newData.category).trim()
    : existingCat;
  var finalEmp = (newData.employee !== undefined && String(newData.employee).trim() !== '')
    ? String(newData.employee).trim()
    : existingEmp;
  var parsedNewAmt = (newData.amount !== undefined && newData.amount !== null && String(newData.amount).trim() !== '')
    ? parseAmountForMatch(newData.amount)
    : NaN;
  var finalAmt = !isNaN(parsedNewAmt) ? parsedNewAmt : existingAmt;
  var finalDesc = (newData.description !== undefined) ? String(newData.description) : existingDesc;
  var finalBranch = (newData.branch !== undefined && String(newData.branch).trim() !== '')
    ? String(newData.branch).trim()
    : existingBranch;
  var hasNewRelated = (newData.related_id !== undefined || newData.Related_ID !== undefined || newData.relatedId !== undefined || newData.ref !== undefined);
  var finalRelatedId = hasNewRelated ? readRelatedIdFromItem(newData) : existingRelated;

  var updateValidationErr = validateCanonicalTransactionFields({
    date: finalDate,
    employee: finalEmp,
    branch: finalBranch,
    category: finalCat,
    type: finalType,
    amount: finalAmt,
    related_id: finalRelatedId
  });
  if (updateValidationErr) {
    return { success: false, updated: false, code: 'VALIDATION_ERROR', error: updateValidationErr };
  }

  // Safely append optional Description / Related_ID headers if missing before writing
  if (newData.description !== undefined || hasNewRelated) {
    hMap = ensureTransactionOptionalHeaders(mainSheet, hMap);
    lastCol = Math.max(1, mainSheet.getLastColumn());
  }

  function setColByHeader(aliases, val) {
    var colIdx = findHeaderCol(hMap, aliases);
    if (colIdx >= 1 && colIdx <= lastCol) {
      mainSheet.getRange(foundRow, colIdx).setValue(val);
      return true;
    }
    return false;
  }

  if (newData.date) setColByHeader(TX_DATE_ALIASES, finalDate);
  if (newData.type !== undefined && String(newData.type).trim() !== '') setColByHeader(TX_TYPE_ALIASES, finalType);
  if (newData.category !== undefined && String(newData.category).trim() !== '') setColByHeader(TX_CAT_ALIASES, finalCat);
  if (newData.employee !== undefined && String(newData.employee).trim() !== '') setColByHeader(TX_EMP_ALIASES, finalEmp);

  if (!isNaN(parsedNewAmt)) {
    if (amtCol !== -1) mainSheet.getRange(foundRow, amtCol).setValue(finalAmt);
    if (hasSplitAmtCols) {
      var isIn = isEmployeeIncomeType(finalType);
      if (incCol !== -1) mainSheet.getRange(foundRow, incCol).setValue(isIn ? Math.abs(finalAmt) : 0);
      if (expCol !== -1) mainSheet.getRange(foundRow, expCol).setValue(isIn ? 0 : Math.abs(finalAmt));
    }
  }
  if (newData.description !== undefined) setColByHeader(TX_DESC_ALIASES, finalDesc);
  if (newData.branch !== undefined && String(newData.branch).trim() !== '') setColByHeader(TX_BRANCH_ALIASES, finalBranch);
  if (hasNewRelated) setColByHeader(TX_REF_ALIASES, finalRelatedId);
  if (newData.targetMonth !== undefined) setColByHeader(TX_TARGET_MONTH_ALIASES, newData.targetMonth);
  if (newData.vendorName !== undefined) setColByHeader(TX_VENDOR_ALIASES, newData.vendorName);
  if (newData.linkedAccrualId !== undefined) setColByHeader(TX_LINKED_ACCRUAL_ALIASES, newData.linkedAccrualId);
  if (newData.isSettlement !== undefined) setColByHeader(TX_IS_SETTLEMENT_ALIASES, Boolean(newData.isSettlement));

  SpreadsheetApp.flush();
  try {
    var logSheet = getOrCreateSetupLogSheet(ss);
    logAction(logSheet, 'UPDATE_TRANSACTION', 'تعديل الصف ' + foundRow + ' (' + matchedBy + ') | المعرف: ' + (existingId || targetId) + ' | المبلغ: ' + finalAmt, 'نجاح');
  } catch (logErr) {}

  var returnId = (existingId !== undefined && existingId !== null && String(existingId).trim() !== '') ? existingId : targetId;
  return {
    success: true,
    updated: true,
    updatedRow: foundRow,
    matchedBy: matchedBy,
    id: returnId,
    data: {
      id: returnId,
      date: finalDate,
      type: finalType,
      category: finalCat,
      employee: finalEmp,
      amount: finalAmt,
      description: finalDesc,
      branch: finalBranch,
      related_id: finalRelatedId,
      relatedId: finalRelatedId,
      rowIndex: foundRow
    },
    message: 'تم تعديل الحركة المالية وحفظها بنجاح في الشيت'
  };
}

// ----------------------------------------------------
// Header-Mapped Non-Transaction Handlers
// ----------------------------------------------------
function handleUpdateSettings(ss, requestData) {
  var settingsSheet = ss.getSheetByName('Settings');
  if (!settingsSheet) {
    setupSettingsSheet();
    settingsSheet = ss.getSheetByName('Settings');
  }
  var bounds = getSettingsTableBounds(settingsSheet);
  var payload = requestData.settings || requestData;
  var existingRows = Math.max(0, settingsSheet.getLastRow() - 2);

  function writeTable(colStart, colCount, rowsToWrite) {
    if (existingRows > 0) {
      settingsSheet.getRange(3, colStart, existingRows, colCount).clearContent();
    }
    if (rowsToWrite.length > 0) {
      settingsSheet.getRange(3, colStart, rowsToWrite.length, colCount).setValues(rowsToWrite);
    }
  }

  if (Array.isArray(payload.branches) && payload.branches.length > 0) {
    var branchData = payload.branches.map(function(itemB, b) {
      return typeof itemB === 'string'
        ? ['BR-' + (b + 1), itemB, true]
        : [itemB.branchId || itemB.id || ('BR-' + (b + 1)), itemB.name, itemB.isActive !== false];
    });
    writeTable(bounds.branch.id, 3, branchData);
  }
  if (Array.isArray(payload.categories) && payload.categories.length > 0) {
    var catData = payload.categories.map(function(itemC, c) {
      return typeof itemC === 'string'
        ? ['CAT-' + (c + 1), itemC, 'عام', true]
        : [itemC.categoryId || itemC.id || ('CAT-' + (c + 1)), itemC.name, itemC.parentCategory || 'عام', itemC.isActive !== false];
    });
    writeTable(bounds.category.id, 4, catData);
  }
  if (Array.isArray(payload.vendors) && payload.vendors.length > 0) {
    var venData = payload.vendors.map(function(itemV, v) {
      return [itemV.vendorId || itemV.id || ('VEN-' + (v + 1)), itemV.name, itemV.contactInfo || '', itemV.isActive !== false];
    });
    writeTable(bounds.vendor.id, 4, venData);
  }
  if (Array.isArray(payload.employees) && payload.employees.length > 0) {
    var empData = payload.employees.map(function(itemEp, ep) {
      return [itemEp.employeeId || itemEp.id || ('EMP-' + (ep + 1)), itemEp.name, itemEp.role || 'موظف', itemEp.isActive !== false];
    });
    writeTable(bounds.employee.id, 4, empData);
  }

  var logSheet = getOrCreateSetupLogSheet(ss);
  logAction(logSheet, 'UPDATE_SETTINGS', 'تم تحديث جداول الإعدادات بنجاح', 'نجاح');
  return { success: true, message: 'تم تحديث وحفظ الإعدادات بنجاح' };
}

function handleAddEmployee(ss, requestData) {
  var empName = String(requestData.name || '').trim();
  if (!empName) {
    return { success: false, code: 'VALIDATION_ERROR', error: 'اسم الموظف أو الصندوق غير محدد' };
  }
  // Central Transactions-only ledger: never create per-employee custody sheets.

  var settingsSheet = ss.getSheetByName('Settings');
  var assignedEmpId = '';
  if (settingsSheet) {
    var bounds = getSettingsTableBounds(settingsSheet);
    var sLastRow = settingsSheet.getLastRow();
    var existsInSettings = false;
    var nextEmpRow = 3;
    if (sLastRow >= 3) {
      var empColVals = settingsSheet.getRange(3, bounds.employee.name, sLastRow - 2, 1).getValues();
      for (var en = 0; en < empColVals.length; en++) {
        var nm = String(empColVals[en][0] || '').trim();
        if (nm) nextEmpRow = en + 4;
        if (nm === empName) { existsInSettings = true; break; }
      }
    }
    if (!existsInSettings) {
      assignedEmpId = getNextSequentialPrefixedId(settingsSheet, bounds.employee.id, 'EMP-', 3);
      settingsSheet.getRange(nextEmpRow, bounds.employee.id).setValue(assignedEmpId);
      settingsSheet.getRange(nextEmpRow, bounds.employee.name).setValue(empName);
      settingsSheet.getRange(nextEmpRow, bounds.employee.role).setValue('أمين عهدة / مسؤول');
      settingsSheet.getRange(nextEmpRow, bounds.employee.active).setValue(true);
    }
  }

  var logSheet = getOrCreateSetupLogSheet(ss);
  logAction(logSheet, 'ADD_EMPLOYEE', 'تسجيل الموظف / الصندوق في دفتر العمليات المركزي (Settings فقط): ' + empName + (assignedEmpId ? ' (' + assignedEmpId + ')' : ''), 'نجاح');
  return { success: true, id: assignedEmpId || undefined, message: 'تم تسجيل الموظف في الإعدادات المركزية (التسجيل كليا في Transactions): ' + empName };
}

function handleDeleteEmployee(ss, requestData) {
  var empNameToRemove = String(requestData.name || '').trim();
  if (!empNameToRemove) {
    return { success: false, code: 'VALIDATION_ERROR', error: 'اسم الموظف أو الصندوق مطلوب' };
  }
  var settingsSheet = ss.getSheetByName('Settings');
  if (settingsSheet && settingsSheet.getLastRow() >= 3) {
    var bounds = getSettingsTableBounds(settingsSheet);
    var empVals = settingsSheet.getRange(3, bounds.employee.name, settingsSheet.getLastRow() - 2, 1).getValues();
    for (var ep = 0; ep < empVals.length; ep++) {
      if (String(empVals[ep][0] || '').trim() === empNameToRemove) {
        settingsSheet.getRange(ep + 3, bounds.employee.active).setValue(false);
        break;
      }
    }
  }
  var logSheet = getOrCreateSetupLogSheet(ss);
  logAction(logSheet, 'DEACTIVATE_EMPLOYEE', 'تعطيل الموظف ' + empNameToRemove + ' مع حفظ كامل حركاته التاريخية', 'نجاح');
  return { success: true, message: 'تم تعطيل الموظف مع الحفاظ على كافة سجلاته وشيته التاريخي' };
}

function handleArchiveFiscalYear(ss, requestData) {
  var mainSheet = getMainTransactionsSheet(ss);
  if (!mainSheet) return { success: false, error: 'لم يتم العثور على شيت الحركات' };

  var archiveYear = String(requestData.year || new Date().getFullYear());
  var archiveSheetName = 'أرشيف_' + archiveYear;
  var srcMap = buildHeaderMap(mainSheet);
  var srcCols = Math.max(1, mainSheet.getLastColumn());
  var srcHeaders = mainSheet.getRange(1, 1, 1, srcCols).getValues()[0];

  var archiveSheet = ss.getSheetByName(archiveSheetName);
  if (!archiveSheet) {
    archiveSheet = ss.insertSheet(archiveSheetName);
    var archHeaders = srcHeaders.concat(['تاريخ الأرشفة']);
    archiveSheet.getRange(1, 1, 1, archHeaders.length).setValues([archHeaders]);
    archiveSheet.getRange(1, 1, 1, archHeaders.length).setBackground('#334155').setFontColor('#ffffff').setFontWeight('bold');
    try { archiveSheet.setRightToLeft(true); } catch (e) {}
    archiveSheet.setFrozenRows(1);
  }

  var archMap = buildHeaderMap(archiveSheet);
  var archCols = Math.max(1, archiveSheet.getLastColumn());
  var archivedCount = 0;
  var lastRow = mainSheet.getLastRow();

  if (lastRow > 1) {
    var values = mainSheet.getRange(2, 1, lastRow - 1, srcCols).getValues();
    var rowsToArchive = [];
    var nowStr = formatNowTimestamp();

    for (var r = 0; r < values.length; r++) {
      var dateStr = normalizeDateForMatch(getColValue(values[r], srcMap, TX_DATE_ALIASES, ''));
      if (dateStr.indexOf(archiveYear) === 0) {
        var rowOut = [];
        for (var ac = 0; ac < archCols; ac++) rowOut.push('');
        for (var sc = 0; sc < srcHeaders.length; sc++) {
          var hKey = normalizeHeaderKey(srcHeaders[sc]);
          if (hKey && archMap[hKey] !== undefined && archMap[hKey] <= rowOut.length) {
            rowOut[archMap[hKey] - 1] = values[r][sc];
          }
        }
        var archDateCol = findHeaderCol(archMap, ['تاريخ الأرشفة', 'archivedAt']);
        if (archDateCol !== -1 && archDateCol <= rowOut.length) {
          rowOut[archDateCol - 1] = nowStr;
        }
        rowsToArchive.push(rowOut);
        archivedCount++;
      }
    }
    if (rowsToArchive.length > 0) {
      archiveSheet.getRange(archiveSheet.getLastRow() + 1, 1, rowsToArchive.length, archCols).setValues(rowsToArchive);
    }
  }

  var logSheet = getOrCreateSetupLogSheet(ss);
  logAction(logSheet, 'ARCHIVE_YEAR', 'أرشفة ' + archivedCount + ' حركة لسنة ' + archiveYear + ' إلى شيت ' + archiveSheetName, 'نجاح');
  return {
    success: true,
    movedCount: archivedCount,
    archivedCount: archivedCount,
    archiveSheetName: archiveSheetName,
    message: 'تم بنجاح أرشفة وتوثيق ' + archivedCount + ' حركة مالية لسنة ' + archiveYear
  };
}

function handleSaveProfitLoss(ss, requestData) {
  var itemPnl = requestData.data || {};
  var pnlSheet = ss.getSheetByName('ProfitLoss_Reports') || ss.getSheetByName('الارباح_والخسائر') || ss.getSheetByName('الأرباح_والخسائر');
  if (!pnlSheet) {
    setupAllEnterpriseSheets();
    pnlSheet = ss.getSheetByName('ProfitLoss_Reports');
  }
  var hMap = buildHeaderMap(pnlSheet);
  var hCount = Math.max(1, pnlSheet.getLastColumn());
  var pnlYear = itemPnl.year || new Date().getFullYear();
  var pnlMonth = itemPnl.month || (new Date().getMonth() + 1);
  var pnlBranch = itemPnl.branch || 'ALL';
  var pnlId = itemPnl.id || ('PNL-' + pnlYear + '-' + pnlMonth + '-' + pnlBranch);
  var nowStr = formatNowTimestamp();

  var PNL_ID = ['رقم_التقرير', 'id'];
  var PNL_DATE = ['التاريخ', 'date'];
  var PNL_YEAR = ['السنة', 'year'];
  var PNL_MONTH = ['الشهر', 'month'];
  var PNL_BRANCH = ['الفرع', 'branch'];
  var PNL_REV = ['إجمالي_الإيرادات', 'income', 'totalRevenue'];
  var PNL_OPEN = ['مخزون_أول_المدة', 'openingStock', 'openingInventory'];
  var PNL_PURCH = ['مشتريات_الفترة', 'purchases'];
  var PNL_CLOSE = ['مخزون_آخر_المدة', 'closingStock', 'endingInventory'];
  var PNL_COGS = ['تكلفة_البضاعة_COGS', 'cogs'];
  var PNL_GROSS = ['مجمل_الربح', 'grossProfit'];
  var PNL_OPEX = ['المصروفات_التشغيلية', 'opex', 'operatingExpenses'];
  var PNL_ACCR = ['المصروفات_المستحقة', 'accrued', 'accruedExpenses'];
  var PNL_NET = ['صافي_الربح_والخسارة', 'netProfit'];
  var PNL_NOTES = ['ملاحظات_وإيضاحات', 'notes'];
  var PNL_SAVED = ['تاريخ_الاعتماد_والحفظ', 'savedAt'];

  var mappedRow = buildMappedRowObject(hCount, hMap, [
    { aliases: PNL_ID, value: pnlId },
    { aliases: PNL_DATE, value: itemPnl.date || normalizeDateForMatch(new Date()) },
    { aliases: PNL_YEAR, value: pnlYear },
    { aliases: PNL_MONTH, value: pnlMonth },
    { aliases: PNL_BRANCH, value: pnlBranch },
    { aliases: PNL_REV, value: parseFloat(itemPnl.income !== undefined ? itemPnl.income : itemPnl.totalRevenue) || 0 },
    { aliases: PNL_OPEN, value: parseFloat(itemPnl.openingStock !== undefined ? itemPnl.openingStock : itemPnl.openingInventory) || 0 },
    { aliases: PNL_PURCH, value: parseFloat(itemPnl.purchases) || 0 },
    { aliases: PNL_CLOSE, value: parseFloat(itemPnl.closingStock !== undefined ? itemPnl.closingStock : itemPnl.endingInventory) || 0 },
    { aliases: PNL_COGS, value: parseFloat(itemPnl.cogs) || 0 },
    { aliases: PNL_GROSS, value: parseFloat(itemPnl.grossProfit) || 0 },
    { aliases: PNL_OPEX, value: parseFloat(itemPnl.opex !== undefined ? itemPnl.opex : itemPnl.operatingExpenses) || 0 },
    { aliases: PNL_ACCR, value: parseFloat(itemPnl.accrued !== undefined ? itemPnl.accrued : itemPnl.accruedExpenses) || 0 },
    { aliases: PNL_NET, value: parseFloat(itemPnl.netProfit) || 0 },
    { aliases: PNL_NOTES, value: itemPnl.notes || '' },
    { aliases: PNL_SAVED, value: nowStr }
  ]);

  var lastPnlRow = pnlSheet.getLastRow();
  var pnlUpdated = false;
  if (lastPnlRow > 1) {
    var existing = pnlSheet.getRange(2, 1, lastPnlRow - 1, hCount).getValues();
    for (var p = 0; p < existing.length; p++) {
      var exId = String(getColValue(existing[p], hMap, PNL_ID, '')).trim();
      var exY = String(getColValue(existing[p], hMap, PNL_YEAR, '')).trim();
      var exM = String(getColValue(existing[p], hMap, PNL_MONTH, '')).trim();
      var exB = String(getColValue(existing[p], hMap, PNL_BRANCH, '')).trim();
      if (exId === String(pnlId) || (exY === String(pnlYear) && exM === String(pnlMonth) && exB === String(pnlBranch))) {
        pnlSheet.getRange(p + 2, 1, 1, mappedRow.length).setValues([mappedRow]);
        pnlUpdated = true;
        break;
      }
    }
  }
  if (!pnlUpdated) {
    pnlSheet.getRange(lastPnlRow + 1, 1, 1, mappedRow.length).setValues([mappedRow]);
  }
  var logSheet = getOrCreateSetupLogSheet(ss);
  logAction(logSheet, 'SAVE_PNL', 'حفظ أو تحديث تقرير الأرباح والخسائر لشهر ' + pnlMonth + '-' + pnlYear + ' فرع ' + pnlBranch, 'نجاح');
  return { success: true, id: pnlId, updated: pnlUpdated, message: 'تم حفظ تقرير الأرباح والخسائر بنجاح في Google Sheets' };
}

function handleGetProfitLoss(ss) {
  var pnlSheet = ss.getSheetByName('ProfitLoss_Reports') || ss.getSheetByName('الارباح_والخسائر') || ss.getSheetByName('الأرباح_والخسائر');
  if (!pnlSheet || pnlSheet.getLastRow() <= 1) {
    return { success: true, records: [], data: [] };
  }
  var hMap = buildHeaderMap(pnlSheet);
  var hCount = Math.max(1, pnlSheet.getLastColumn());
  var rows = pnlSheet.getRange(2, 1, pnlSheet.getLastRow() - 1, hCount).getValues();
  var records = rows.map(function(rowP) {
    var rev = parseFloat(getColValue(rowP, hMap, ['إجمالي_الإيرادات', 'income', 'totalRevenue'], 0)) || 0;
    var op = parseFloat(getColValue(rowP, hMap, ['مخزون_أول_المدة', 'openingStock', 'openingInventory'], 0)) || 0;
    var cl = parseFloat(getColValue(rowP, hMap, ['مخزون_آخر_المدة', 'closingStock', 'endingInventory'], 0)) || 0;
    var ox = parseFloat(getColValue(rowP, hMap, ['المصروفات_التشغيلية', 'opex', 'operatingExpenses'], 0)) || 0;
    var ac = parseFloat(getColValue(rowP, hMap, ['المصروفات_المستحقة', 'accrued', 'accruedExpenses'], 0)) || 0;
    return {
      id: getColValue(rowP, hMap, ['رقم_التقرير', 'id'], ''),
      date: getColValue(rowP, hMap, ['التاريخ', 'date'], ''),
      year: getColValue(rowP, hMap, ['السنة', 'year'], ''),
      month: getColValue(rowP, hMap, ['الشهر', 'month'], ''),
      branch: getColValue(rowP, hMap, ['الفرع', 'branch'], ''),
      income: rev,
      totalRevenue: rev,
      openingStock: op,
      openingInventory: op,
      purchases: parseFloat(getColValue(rowP, hMap, ['مشتريات_الفترة', 'purchases'], 0)) || 0,
      closingStock: cl,
      endingInventory: cl,
      cogs: parseFloat(getColValue(rowP, hMap, ['تكلفة_البضاعة_COGS', 'cogs'], 0)) || 0,
      grossProfit: parseFloat(getColValue(rowP, hMap, ['مجمل_الربح', 'grossProfit'], 0)) || 0,
      opex: ox,
      operatingExpenses: ox,
      accrued: ac,
      accruedExpenses: ac,
      netProfit: parseFloat(getColValue(rowP, hMap, ['صافي_الربح_والخسارة', 'netProfit'], 0)) || 0,
      notes: getColValue(rowP, hMap, ['ملاحظات_وإيضاحات', 'notes'], ''),
      savedAt: getColValue(rowP, hMap, ['تاريخ_الاعتماد_والحفظ', 'savedAt'], '')
    };
  });
  return { success: true, records: records, data: records };
}

function handleSaveOrder(ss, requestData) {
  var ord = requestData.data || {};
  var ordersSheet = ss.getSheetByName('Orders') || ss.getSheetByName('الطلبيات');
  if (!ordersSheet) {
    setupAllEnterpriseSheets();
    ordersSheet = ss.getSheetByName('Orders');
  }
  var hMap = buildHeaderMap(ordersSheet);
  var hCount = Math.max(1, ordersSheet.getLastColumn());
  var ORD_ID = ['رقم_الطلبية', 'orderNumber', 'id'];
  var ordIdCol = findHeaderCol(hMap, ORD_ID);
  var ordId = String(ord.orderNumber || ord.id || '').trim() || getNextSequentialPrefixedId(ordersSheet, ordIdCol, 'ORD-', 4);
  var amt = parseFloat(ord.amount) || 0;
  var paid = parseFloat(ord.paidAmount) || 0;

  var mappedRow = buildMappedRowObject(hCount, hMap, [
    { aliases: ORD_ID, value: ordId },
    { aliases: ['تاريخ_الإنشاء', 'orderDate'], value: ord.orderDate || normalizeDateForMatch(new Date()) },
    { aliases: ['العنوان_أو_البند', 'title'], value: ord.title || 'طلب توريد وبضاعة' },
    { aliases: ['النوع', 'type'], value: ord.type || 'supply' },
    { aliases: ['العميل_أو_المورد', 'supplierOrCustomer', 'clientName'], value: ord.supplierOrCustomer || ord.clientName || 'عميل نقدي' },
    { aliases: ['الفرع', 'branch'], value: ord.branch || 'الفرع الرئيسي' },
    { aliases: ['تاريخ_التسليم_المحدد', 'deliveryDueDate'], value: ord.deliveryDueDate || '' },
    { aliases: ['إجمالي_المبلغ', 'amount'], value: amt },
    { aliases: ['المدفوع', 'paidAmount'], value: paid },
    { aliases: ['المتبقي', 'remainingAmount'], value: amt - paid },
    { aliases: ['حالة_التنفيذ', 'status'], value: ord.status || 'pending' },
    { aliases: ['الأولوية', 'priority'], value: ord.priority || 'medium' },
    { aliases: ['حالة_الدفع', 'paymentStatus'], value: ord.paymentStatus || 'unpaid' },
    { aliases: ['الموظف_المسؤول', 'assignedEmployee'], value: ord.assignedEmployee || '' },
    { aliases: ['الهاتف', 'contactPhone'], value: ord.contactPhone || '' },
    { aliases: ['الملاحظات_والشروط', 'notes'], value: ord.notes || '' },
    { aliases: ['تفاصيل_البنود_JSON', 'items'], value: typeof ord.items === 'object' ? JSON.stringify(ord.items) : (ord.items || '') },
    { aliases: ['تاريخ_التحديث', 'updatedAt'], value: formatNowTimestamp() }
  ]);

  var lastOrdRow = ordersSheet.getLastRow();
  var ordUpdated = false;
  if (lastOrdRow > 1 && ordIdCol !== -1) {
    var ordIds = ordersSheet.getRange(2, ordIdCol, lastOrdRow - 1, 1).getValues();
    for (var o = 0; o < ordIds.length; o++) {
      if (String(ordIds[o][0] || '').trim() === ordId) {
        ordersSheet.getRange(o + 2, 1, 1, mappedRow.length).setValues([mappedRow]);
        ordUpdated = true;
        break;
      }
    }
  }
  if (!ordUpdated) {
    ordersSheet.getRange(lastOrdRow + 1, 1, 1, mappedRow.length).setValues([mappedRow]);
  }
  var logSheet = getOrCreateSetupLogSheet(ss);
  logAction(logSheet, 'SAVE_ORDER', 'حفظ أو تحديث الطلبية رقم ' + ordId, 'نجاح');
  return { success: true, id: ordId, updated: ordUpdated, message: 'تم حفظ وتحديث الطلبية بنجاح في Google Sheets' };
}

function handleGetOrders(ss) {
  var ordersSheet = ss.getSheetByName('Orders') || ss.getSheetByName('الطلبيات');
  if (!ordersSheet || ordersSheet.getLastRow() <= 1) {
    return { success: true, orders: [] };
  }
  var hMap = buildHeaderMap(ordersSheet);
  var hCount = Math.max(1, ordersSheet.getLastColumn());
  var ordData = ordersSheet.getRange(2, 1, ordersSheet.getLastRow() - 1, hCount).getValues();
  var ordersList = ordData.map(function(ro) {
    var rawItems = getColValue(ro, hMap, ['تفاصيل_البنود_JSON', 'items'], '');
    var itemsParsed = [];
    try { if (rawItems) itemsParsed = JSON.parse(rawItems); } catch (e) {}
    var oId = getColValue(ro, hMap, ['رقم_الطلبية', 'orderNumber', 'id'], '');
    return {
      id: oId,
      orderNumber: oId,
      orderDate: getColValue(ro, hMap, ['تاريخ_الإنشاء', 'orderDate'], ''),
      title: getColValue(ro, hMap, ['العنوان_أو_البند', 'title'], ''),
      type: getColValue(ro, hMap, ['النوع', 'type'], ''),
      supplierOrCustomer: getColValue(ro, hMap, ['العميل_أو_المورد', 'supplierOrCustomer'], ''),
      branch: getColValue(ro, hMap, ['الفرع', 'branch'], ''),
      deliveryDueDate: getColValue(ro, hMap, ['تاريخ_التسليم_المحدد', 'deliveryDueDate'], ''),
      amount: parseFloat(getColValue(ro, hMap, ['إجمالي_المبلغ', 'amount'], 0)) || 0,
      paidAmount: parseFloat(getColValue(ro, hMap, ['المدفوع', 'paidAmount'], 0)) || 0,
      remainingAmount: parseFloat(getColValue(ro, hMap, ['المتبقي', 'remainingAmount'], 0)) || 0,
      status: getColValue(ro, hMap, ['حالة_التنفيذ', 'status'], ''),
      priority: getColValue(ro, hMap, ['الأولوية', 'priority'], ''),
      paymentStatus: getColValue(ro, hMap, ['حالة_الدفع', 'paymentStatus'], ''),
      assignedEmployee: getColValue(ro, hMap, ['الموظف_المسؤول', 'assignedEmployee'], ''),
      contactPhone: getColValue(ro, hMap, ['الهاتف', 'contactPhone'], ''),
      notes: getColValue(ro, hMap, ['الملاحظات_والشروط', 'notes'], ''),
      items: itemsParsed,
      updatedAt: getColValue(ro, hMap, ['تاريخ_التحديث', 'updatedAt'], '')
    };
  });
  return { success: true, orders: ordersList };
}

function handleSaveBudgets(ss, requestData) {
  var bSheet = ss.getSheetByName('Budgets') || ss.getSheetByName('الموازنات');
  if (!bSheet) {
    setupAllEnterpriseSheets();
    bSheet = ss.getSheetByName('Budgets');
  }
  var hMap = buildHeaderMap(bSheet);
  var hCount = Math.max(1, bSheet.getLastColumn());
  var nowStr = formatNowTimestamp();

  var budgetItems = Array.isArray(requestData.data)
    ? requestData.data
    : (Array.isArray(requestData.budgets) ? requestData.budgets : (requestData.data ? [requestData.data] : []));

  var B_YEAR = ['السنة', 'year'];
  var B_MONTH = ['الشهر', 'month'];
  var B_BRANCH = ['الفرع', 'branch'];
  var B_CAT = ['بند_المصروف_أو_التصنيف', 'category'];
  var B_LIMIT = ['سقف_الموازنة_التقديرية', 'limit', 'budgetLimit'];
  var B_ACTUAL = ['المنصرف_الفعلي', 'actual', 'actualSpent'];
  var B_PCT = ['نسبة_الاستهلاك_%', 'variancePct'];
  var B_STATUS = ['الحالة_الرقابية', 'status'];
  var B_AT = ['تاريخ_الاعتماد', 'confirmedAt'];

  for (var i = 0; i < budgetItems.length; i++) {
    var bItem = budgetItems[i];
    var bYear = bItem.year || new Date().getFullYear();
    var bMonth = bItem.month || (new Date().getMonth() + 1);
    var bBranch = bItem.branch || 'ALL';
    var bCat = bItem.category || 'عام';
    var bLimit = parseFloat(bItem.limit !== undefined ? bItem.limit : bItem.budgetLimit) || 0;
    var bActual = parseFloat(bItem.actual !== undefined ? bItem.actual : bItem.actualSpent) || 0;
    var bPct = bLimit > 0 ? ((bActual / bLimit) * 100).toFixed(1) : '0';
    var bStatus = bActual > bLimit ? 'تجاوز وانحراف' : 'ضمن السقف التقديري';

    var mappedRow = buildMappedRowObject(hCount, hMap, [
      { aliases: B_YEAR, value: bYear },
      { aliases: B_MONTH, value: bMonth },
      { aliases: B_BRANCH, value: bBranch },
      { aliases: B_CAT, value: bCat },
      { aliases: B_LIMIT, value: bLimit },
      { aliases: B_ACTUAL, value: bActual },
      { aliases: B_PCT, value: bPct + '%' },
      { aliases: B_STATUS, value: bStatus },
      { aliases: B_AT, value: nowStr }
    ]);

    var lastBRow = bSheet.getLastRow();
    var bUpdated = false;
    if (lastBRow > 1) {
      var existing = bSheet.getRange(2, 1, lastBRow - 1, hCount).getValues();
      for (var bi = 0; bi < existing.length; bi++) {
        if (
          String(getColValue(existing[bi], hMap, B_YEAR, '')) === String(bYear) &&
          String(getColValue(existing[bi], hMap, B_MONTH, '')) === String(bMonth) &&
          String(getColValue(existing[bi], hMap, B_BRANCH, '')) === String(bBranch) &&
          String(getColValue(existing[bi], hMap, B_CAT, '')) === String(bCat)
        ) {
          bSheet.getRange(bi + 2, 1, 1, mappedRow.length).setValues([mappedRow]);
          bUpdated = true;
          break;
        }
      }
    }
    if (!bUpdated) {
      bSheet.getRange(lastBRow + 1, 1, 1, mappedRow.length).setValues([mappedRow]);
    }
  }

  var logSheet = getOrCreateSetupLogSheet(ss);
  logAction(logSheet, 'SAVE_BUDGET', 'حفظ سقوف الموازنات التقديرية بنجاح (' + budgetItems.length + ' بند)', 'نجاح');
  return { success: true, count: budgetItems.length, message: 'تم حفظ أسقف الموازنات التقديرية بنجاح في Google Sheets' };
}

function handleGetBudgets(ss) {
  var bSheet = ss.getSheetByName('Budgets') || ss.getSheetByName('الموازنات');
  if (!bSheet || bSheet.getLastRow() <= 1) {
    return { success: true, budgets: [] };
  }
  var hMap = buildHeaderMap(bSheet);
  var hCount = Math.max(1, bSheet.getLastColumn());
  var bData = bSheet.getRange(2, 1, bSheet.getLastRow() - 1, hCount).getValues();
  var bList = bData.map(function(row) {
    return {
      year: getColValue(row, hMap, ['السنة', 'year'], ''),
      month: getColValue(row, hMap, ['الشهر', 'month'], ''),
      branch: getColValue(row, hMap, ['الفرع', 'branch'], ''),
      category: getColValue(row, hMap, ['بند_المصروف_أو_التصنيف', 'category'], ''),
      limit: parseFloat(getColValue(row, hMap, ['سقف_الموازنة_التقديرية', 'limit', 'budgetLimit'], 0)) || 0,
      actual: parseFloat(getColValue(row, hMap, ['المنصرف_الفعلي', 'actual', 'actualSpent'], 0)) || 0,
      variancePct: getColValue(row, hMap, ['نسبة_الاستهلاك_%', 'variancePct'], ''),
      status: getColValue(row, hMap, ['الحالة_الرقابية', 'status'], ''),
      confirmedAt: getColValue(row, hMap, ['تاريخ_الاعتماد', 'confirmedAt'], '')
    };
  });
  return { success: true, budgets: bList };
}

// ----------------------------------------------------
// Setup, Schema, Formatting & Menu Helpers
// ----------------------------------------------------
function onOpen(e) {
  try {
    var ui = SpreadsheetApp.getUi();
    ui.createMenu('منظومة KWD FINANCE PRO')
      .addItem('ترقية وتنسيق كافة الشيتات (Run All)', 'setupAllEnterpriseSheets')
      .addItem('تنسيق شيت الموظفين والعهد (Employees)', 'formatEmployeesSheetStandalone')
      .addItem('تنسيق شيت الحركات (Transactions)', 'formatTransactionsSheetStandalone')
      .addItem('تهيئة شيت الإعدادات المركزية (Settings)', 'setupSettingsSheet')
      .addItem('التحديث الآمن للأعمدة جهة اليمين (safeSchemaUpdate)', 'safeSchemaUpdate')
      .addToUi();
  } catch (err) {}
}

function setupSettingsSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var settingsSheet = ss.getSheetByName('Settings');
  var logSheet = getOrCreateSetupLogSheet(ss);
  if (!settingsSheet) {
    settingsSheet = ss.insertSheet('Settings');
    logAction(logSheet, 'CREATE_SETTINGS_SHEET', 'تم إنشاء شيت الإعدادات Settings لأول مرة', 'نجاح');
  }
  try { settingsSheet.setRightToLeft(true); } catch (e) {}
  if (settingsSheet.getLastRow() === 0) {
    settingsSheet.getRange('A1:C1').merge().setValue('فروع الشركة (Branches)').setBackground('#1877F2').setFontColor('#ffffff').setFontWeight('bold').setHorizontalAlignment('center');
    settingsSheet.getRange('A2:C2').setValues([['BranchID', 'BranchName', 'IsActive']]).setBackground('#E7F3FF').setFontColor('#1877F2').setFontWeight('bold');
    settingsSheet.getRange('E1:H1').merge().setValue('التصنيفات والبنود (Categories)').setBackground('#0053A0').setFontColor('#ffffff').setFontWeight('bold').setHorizontalAlignment('center');
    settingsSheet.getRange('E2:H2').setValues([['CategoryID', 'CategoryName', 'ParentCategory', 'IsActive']]).setBackground('#EBF3FA').setFontColor('#0053A0').setFontWeight('bold');
    settingsSheet.getRange('J1:M1').merge().setValue('الموردون والشركات (Vendors)').setBackground('#00875A').setFontColor('#ffffff').setFontWeight('bold').setHorizontalAlignment('center');
    settingsSheet.getRange('J2:M2').setValues([['VendorID', 'VendorName', 'ContactInfo', 'IsActive']]).setBackground('#E3FCEF').setFontColor('#00875A').setFontWeight('bold');
    settingsSheet.getRange('O1:R1').merge().setValue('الموظفون والمسؤولون (Employees)').setBackground('#D97706').setFontColor('#ffffff').setFontWeight('bold').setHorizontalAlignment('center');
    settingsSheet.getRange('O2:R2').setValues([['EmployeeID', 'EmployeeName', 'Role', 'IsActive']]).setBackground('#FEF3C7').setFontColor('#92400E').setFontWeight('bold');
    settingsSheet.setFrozenRows(2);
  }
  return { success: true, message: 'تم إعداد شيت Settings والتحقق من الجداول بأمان تام' };
}

function safeSchemaUpdate() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var logSheet = getOrCreateSetupLogSheet(ss);
  var targetSheet = getMainTransactionsSheet(ss);
  if (!targetSheet) return { success: false, error: 'لم يتم العثور على شيت المعاملات' };

  var added = [];
  if (targetSheet.getLastColumn() === 0) {
    var baseHeaders = ['ID', 'Date', 'Employee', 'Branch', 'Type', 'Category', 'Amount', 'Description', 'Related_ID'];
    targetSheet.getRange(1, 1, 1, baseHeaders.length).setValues([baseHeaders]);
    added = baseHeaders;
  } else {
    var hMap = buildHeaderMap(targetSheet);
    var requiredCols = [
      { aliases: TX_DESC_ALIASES, label: 'Description' },
      { aliases: TX_REF_ALIASES, label: 'Related_ID' },
      { aliases: TX_TARGET_MONTH_ALIASES, label: 'targetMonth' },
      { aliases: TX_VENDOR_ALIASES, label: 'vendorName' },
      { aliases: TX_LINKED_ACCRUAL_ALIASES, label: 'linkedAccrualId' },
      { aliases: TX_IS_SETTLEMENT_ALIASES, label: 'isSettlement' }
    ];
    var curLast = targetSheet.getLastColumn();
    for (var i = 0; i < requiredCols.length; i++) {
      if (findHeaderCol(hMap, requiredCols[i].aliases) === -1) {
        curLast++;
        targetSheet.getRange(1, curLast).setValue(requiredCols[i].label);
        added.push(requiredCols[i].label);
      }
    }
  }
  if (added.length > 0) {
    logAction(logSheet, 'APPEND_COLUMN_SAFE', 'إضافة أعمدة آمنة جهة اليمين: ' + added.join(', '), 'نجاح');
  }
  return {
    success: true,
    addedCount: added.length,
    addedColumns: added,
    message: added.length > 0 ? 'تم إضافة الأعمدة جهة اليمين: ' + added.join(', ') : 'كافة الأعمدة المطلوبة موجودة بالفعل'
  };
}

function formatEmployeesSheetStandalone() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  return formatEmployeesSheet(ss, getOrCreateSetupLogSheet(ss));
}

function formatTransactionsSheetStandalone() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  return formatTransactionsSheet(ss, getOrCreateSetupLogSheet(ss));
}

function formatEmployeesSheet(ss, logSheet) {
  var empSheet = ss.getSheetByName('Employees') || ss.getSheetByName('الموظفين') || ss.getSheetByName('العهد');
  if (!empSheet) {
    empSheet = ss.insertSheet('Employees');
    empSheet.getRange(1, 1, 1, 3).setValues([['اسم الموظف / العهدة', 'الرصيد الحالي (د.ك)', 'الحالة']]);
  }
  try { empSheet.setRightToLeft(true); } catch (e) {}
  empSheet.setFrozenRows(1);
  if (logSheet) logAction(logSheet, 'FORMAT_EMPLOYEES', 'تنسيق شيت Employees', 'نجاح');
  return { success: true };
}

function formatTransactionsSheet(ss, logSheet) {
  var txSheet = getMainTransactionsSheet(ss);
  if (!txSheet) return { success: false };
  try { txSheet.setRightToLeft(true); } catch (e) {}
  safeSchemaUpdate();
  txSheet.setFrozenRows(1);
  if (logSheet) logAction(logSheet, 'FORMAT_TRANSACTIONS', 'تنسيق شيت الحركات', 'نجاح');
  return { success: true };
}

function setupAllEnterpriseSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var logSheet = getOrCreateSetupLogSheet(ss);
  formatTransactionsSheet(ss, logSheet);
  formatEmployeesSheet(ss, logSheet);
  setupSettingsSheet();

  var pnlSheet = ss.getSheetByName('ProfitLoss_Reports') || ss.getSheetByName('الارباح_والخسائر') || ss.getSheetByName('الأرباح_والخسائر');
  if (!pnlSheet) {
    var pnlHeaders = [
      'رقم_التقرير', 'التاريخ', 'السنة', 'الشهر', 'الفرع',
      'إجمالي_الإيرادات', 'مخزون_أول_المدة', 'مشتريات_الفترة', 'مخزون_آخر_المدة',
      'تكلفة_البضاعة_COGS', 'مجمل_الربح', 'المصروفات_التشغيلية', 'المصروفات_المستحقة',
      'صافي_الربح_والخسارة', 'ملاحظات_وإيضاحات', 'تاريخ_الاعتماد_والحفظ'
    ];
    pnlSheet = ss.insertSheet('ProfitLoss_Reports');
    pnlSheet.getRange(1, 1, 1, pnlHeaders.length).setValues([pnlHeaders]);
    pnlSheet.setFrozenRows(1);
  }

  var ordersSheet = ss.getSheetByName('Orders') || ss.getSheetByName('الطلبيات');
  if (!ordersSheet) {
    var ordersHeaders = [
      'رقم_الطلبية', 'تاريخ_الإنشاء', 'العنوان_أو_البند', 'النوع', 'العميل_أو_المورد',
      'الفرع', 'تاريخ_التسليم_المحدد', 'إجمالي_المبلغ', 'المدفوع', 'المتبقي',
      'حالة_التنفيذ', 'الأولوية', 'حالة_الدفع', 'الموظف_المسؤول', 'الهاتف',
      'الملاحظات_والشروط', 'تفاصيل_البنود_JSON', 'تاريخ_التحديث'
    ];
    ordersSheet = ss.insertSheet('Orders');
    ordersSheet.getRange(1, 1, 1, ordersHeaders.length).setValues([ordersHeaders]);
    ordersSheet.setFrozenRows(1);
  }

  var budgetSheet = ss.getSheetByName('Budgets') || ss.getSheetByName('الموازنات');
  if (!budgetSheet) {
    var budgetHeaders = [
      'السنة', 'الشهر', 'الفرع', 'بند_المصروف_أو_التصنيف',
      'سقف_الموازنة_التقديرية', 'المنصرف_الفعلي', 'نسبة_الاستهلاك_%', 'الحالة_الرقابية', 'تاريخ_الاعتماد'
    ];
    budgetSheet = ss.insertSheet('Budgets');
    budgetSheet.getRange(1, 1, 1, budgetHeaders.length).setValues([budgetHeaders]);
    budgetSheet.setFrozenRows(1);
  }

  logAction(logSheet, 'SETUP_ALL_ENTERPRISE', 'فحص وترقية كافة شيتات المنظومة بأمان', 'نجاح');
  return { success: true, message: 'تم فحص وترقية كافة شيتات المنظومة دون مساس بأي سجل سابق' };
}

function getOrCreateSetupLogSheet(ss) {
  var logSheet = ss.getSheetByName('SetupLog');
  if (!logSheet) {
    logSheet = ss.insertSheet('SetupLog');
    logSheet.getRange(1, 1, 1, 4).setValues([['التاريخ والوقت', 'نوع الإجراء', 'التفاصيل', 'الحالة']]);
    try { logSheet.setRightToLeft(true); } catch (e) {}
  }
  return logSheet;
}

function logAction(logSheet, action, details, status) {
  try {
    if (!logSheet) return;
    var nextRow = logSheet.getLastRow() + 1;
    logSheet.getRange(nextRow, 1, 1, 4).setValues([[formatNowTimestamp(), action, details, status || 'نجاح']]);
  } catch (e) {}
}

function onEdit(e) {
  try {
    if (!e || !e.range) return;
    var sheet = e.range.getSheet();
    var sheetName = sheet.getName();
    if (sheetName === 'البيانات' || sheetName === 'Transactions' || sheetName === 'Settings' || sheetName === 'Employees') {
      var row = e.range.getRow();
      var oldValue = e.oldValue !== undefined ? e.oldValue : '';
      var newValue = e.value !== undefined ? e.value : '';
      if (row === 1 && !newValue && oldValue) {
        e.range.setValue(oldValue);
      }
    }
  } catch (err) {}
}
`;
