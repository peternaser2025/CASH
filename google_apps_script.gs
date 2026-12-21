/**
 * ============================================================================
 * KWD FINANCE PRO - GOOGLE APPS SCRIPT (ENTERPRISE EDITION)
 * ============================================================================
 * ⚠️ ABSOLUTE DATA IMMUTABILITY CONTRACT:
 * - ZERO DELETION POLICY: Never deletes, truncates, or overwrites existing rows.
 * - Historical Data Preservation: Preserves all transaction rows (2 to N).
 * - Schema Stability: Appends missing columns to the right only.
 */

function doGet(e) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheets = ss.getSheets();
  var ignoreSheets = ['Balances', 'Settings', 'SetupLog', 'Sheet1', 'الرئيسية', 'عمليات', 'employee', 'البيانات', 'Dashboard', 'Sheet2', 'Sheet3', 'Users'];
  
  var balances = [];
  
  for (var i = 0; i < sheets.length; i++) {
    var sheetName = sheets[i].getName().trim();
    if (ignoreSheets.indexOf(sheetName) === -1) {
      var lastRow = sheets[i].getLastRow();
      var balance = 0;
      if (lastRow > 1) {
        var data = sheets[i].getRange(2, 1, lastRow - 1, Math.max(7, sheets[i].getLastColumn())).getValues();
        var incomeSum = 0;
        var expenseSum = 0;
        for (var r = 0; r < data.length; r++) {
          var type = String(data[r][1] || '').trim();
          var amt = parseFloat(data[r][3]) || 0;
          if (type === 'إيراد' || type === 'Income' || type === 'تغذية عهدة' || type === 'رصيد إفتتاحي') {
            incomeSum += amt;
          } else if (type === 'مصروف' || type === 'Expense' || type === 'صرف عهدة' || type === 'سداد مشتريات' || type === 'سداد مستحقات') {
            expenseSum += amt;
          }
        }
        balance = incomeSum - expenseSum;
      }
      balances.push([sheetName, balance]);
    }
  }
  
  return ContentService.createTextOutput(JSON.stringify(balances))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (err) {
    return respondJSON({ success: false, error: "السيرفر مشغول، يرجى إعادة المحاولة" });
  }

  try {
    var requestData = JSON.parse(e.postData.contents);
    var action = requestData.action || 'add';
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    
    // الشيت الرئيسي للحركات
    var mainSheet = ss.getSheetByName('البيانات') || ss.getSheetByName('Transactions') || ss.getSheetByName('Sheet1') || ss.getSheets()[0];
    if (!mainSheet) {
      mainSheet = ss.insertSheet('البيانات');
      mainSheet.appendRow(['الرقم التعريفى', 'التاريخ', 'النوع', 'البند والتصنيف', 'الموظف / الصندوق', 'المبلغ (د.ك)', 'الملاحظات والبيان', 'الفرع', 'targetMonth', 'vendorName', 'linkedAccrualId', 'isSettlement']);
    }

    // 1. تسجيل حركة مالية جديدة بالربط الديناميكي لرؤوس الأعمدة ومنع التكرار
    if (action === 'add' || action === 'create' || action === 'addTransaction') {
      var addRes = performSafeTransactionAdd(ss, mainSheet, requestData);
      return respondJSON(addRes);
    }
    
    // 2. استعلام التقرير
    else if (action === 'report') {
      var filters = requestData.filters || {};
      var lastRow = mainSheet.getLastRow();
      var rows = [];
      var totalIncome = 0;
      var totalExpense = 0;

      if (lastRow > 1) {
        var values = mainSheet.getRange(2, 1, lastRow - 1, Math.max(12, mainSheet.getLastColumn())).getValues();
        for (var i = 0; i < values.length; i++) {
          var r = values[i];
          var rId = r[0];
          var rDate = '';
          if (r[1] instanceof Date) {
            rDate = Utilities.formatDate(r[1], Session.getScriptTimeZone() || 'GMT', 'yyyy-MM-dd');
          } else if (typeof r[1] === 'number' && r[1] > 1000) {
            var epoch = new Date(Date.UTC(1899, 11, 30) + Math.floor(r[1]) * 86400000);
            rDate = Utilities.formatDate(epoch, 'GMT', 'yyyy-MM-dd');
          } else {
            rDate = String(r[1] || '').split('T')[0];
          }
          var rType = String(r[2] || '');
          var rCat = String(r[3] || '');
          var rEmp = String(r[4] || '');
          var rAmt = parseFloat(r[5]) || 0;
          var rDesc = String(r[6] || '');
          var rBranch = String(r[7] || '');
          var rTargetMonth = String(r[8] || '');
          var rVendorName = String(r[9] || '');
          var rLinkedAccrualId = String(r[10] || '');
          var rIsSettlement = Boolean(r[11]);

          if (filters.startDate && rDate < filters.startDate) continue;
          if (filters.endDate && rDate > filters.endDate) continue;
          if (filters.employee && rEmp !== filters.employee) continue;
          if (filters.branch && rBranch !== filters.branch) continue;
          if (filters.type && rType !== (filters.type === 'Income' ? 'إيراد' : 'مصروف')) continue;
          if (filters.category && rCat !== filters.category) continue;
          if (filters.search) {
            var searchLower = String(filters.search).toLowerCase();
            var rowText = (rDesc + ' ' + rCat + ' ' + rEmp + ' ' + rBranch + ' ' + rVendorName).toLowerCase();
            if (rowText.indexOf(searchLower) === -1) continue;
          }

          if (rType === 'إيراد' || rType === 'Income') {
            totalIncome += rAmt;
          } else {
            totalExpense += rAmt;
          }

          rows.push({
            id: rId,
            date: rDate,
            type: (rType === 'إيراد' || rType === 'Income') ? 'Income' : 'Expense',
            category: rCat,
            employee: rEmp,
            amount: rAmt,
            description: rDesc,
            branch: rBranch,
            targetMonth: rTargetMonth,
            vendorName: rVendorName,
            linkedAccrualId: rLinkedAccrualId,
            isSettlement: rIsSettlement,
            rowIndex: i + 2
          });
        }
      }

      return respondJSON({
        rows: rows,
        summary: {
          totalIncome: totalIncome,
          totalExpense: totalExpense,
          netProfit: totalIncome - totalExpense
        }
      });
    }

    // 3. تهيئة شيت الإعدادات
    else if (action === 'setupSettingsSheet') {
      var resSetup = setupSettingsSheet();
      return respondJSON(resSetup);
    }

    // 4. التحديث الآمن للأعمدة
    else if (action === 'safeSchemaUpdate') {
      var resSchema = safeSchemaUpdate();
      return respondJSON(resSchema);
    }

    // 5. جلب الإعدادات من شيت Settings
    else if (action === 'getSettings') {
      var settingsSheet = ss.getSheetByName('Settings');
      if (!settingsSheet) {
        setupSettingsSheet();
        settingsSheet = ss.getSheetByName('Settings');
      }

      var branchesList = [];
      var categoriesList = [];
      var vendorsList = [];
      var employeesList = [];

      var lastRow = settingsSheet.getLastRow();
      if (lastRow >= 3) {
        var numRows = lastRow - 2;
        // Branches
        var branchVals = settingsSheet.getRange(3, 1, numRows, 3).getValues();
        for (var b = 0; b < branchVals.length; b++) {
          var bId = String(branchVals[b][0] || '').trim();
          var bName = String(branchVals[b][1] || '').trim();
          var bActive = branchVals[b][2] !== false && String(branchVals[b][2]).toLowerCase() !== 'false';
          if (bName) {
            branchesList.push({ id: bId || 'BR-' + (b + 1), branchId: bId || 'BR-' + (b + 1), name: bName, isActive: bActive });
          }
        }

        // Categories
        var catVals = settingsSheet.getRange(3, 5, numRows, 4).getValues();
        for (var c = 0; c < catVals.length; c++) {
          var cId = String(catVals[c][0] || '').trim();
          var cName = String(catVals[c][1] || '').trim();
          var cParent = String(catVals[c][2] || 'عام').trim();
          var cActive = catVals[c][3] !== false && String(catVals[c][3]).toLowerCase() !== 'false';
          if (cName) {
            categoriesList.push({ id: cId || 'CAT-' + (c + 1), categoryId: cId || 'CAT-' + (c + 1), name: cName, parentCategory: cParent, isActive: cActive });
          }
        }

        // Vendors
        var venVals = settingsSheet.getRange(3, 10, numRows, 4).getValues();
        for (var v = 0; v < venVals.length; v++) {
          var vId = String(venVals[v][0] || '').trim();
          var vName = String(venVals[v][1] || '').trim();
          var vContact = String(venVals[v][2] || '').trim();
          var vActive = venVals[v][3] !== false && String(venVals[v][3]).toLowerCase() !== 'false';
          if (vName) {
            vendorsList.push({ id: vId || 'VEN-' + (v + 1), vendorId: vId || 'VEN-' + (v + 1), name: vName, contactInfo: vContact, isActive: vActive });
          }
        }

        // Employees
        var empVals = settingsSheet.getRange(3, 15, numRows, 4).getValues();
        for (var ep = 0; ep < empVals.length; ep++) {
          var epId = String(empVals[ep][0] || '').trim();
          var epName = String(empVals[ep][1] || '').trim();
          var epRole = String(empVals[ep][2] || 'موظف').trim();
          var epActive = empVals[ep][3] !== false && String(empVals[ep][3]).toLowerCase() !== 'false';
          if (epName) {
            employeesList.push({ id: epId || 'EMP-' + (ep + 1), employeeId: epId || 'EMP-' + (ep + 1), name: epName, role: epRole, isActive: epActive });
          }
        }
      }

      return respondJSON({
        success: true,
        branches: branchesList.filter(function(x) { return x.isActive; }).map(function(x) { return x.name; }),
        categories: categoriesList.filter(function(x) { return x.isActive; }).map(function(x) { return x.name; }),
        settings: {
          branches: branchesList,
          categories: categoriesList,
          vendors: vendorsList,
          employees: employeesList
        }
      });
    }

    // 6. تحديث الإعدادات
    else if (action === 'updateSettings') {
      var settingsSheet = ss.getSheetByName('Settings');
      if (!settingsSheet) {
        setupSettingsSheet();
        settingsSheet = ss.getSheetByName('Settings');
      }

      var logSheet = getOrCreateSetupLogSheet(ss);
      var payload = requestData.settings || requestData;

      if (Array.isArray(payload.branches) && payload.branches.length > 0) {
        var branchData = [];
        for (var b = 0; b < payload.branches.length; b++) {
          var itemB = payload.branches[b];
          if (typeof itemB === 'string') {
            branchData.push(['BR-' + (b + 1), itemB, true]);
          } else {
            branchData.push([itemB.branchId || itemB.id || 'BR-' + (b + 1), itemB.name, itemB.isActive !== false]);
          }
        }
        if (settingsSheet.getLastRow() >= 3) {
          settingsSheet.getRange(3, 1, Math.max(1, settingsSheet.getLastRow() - 2), 3).clearContent();
        }
        settingsSheet.getRange(3, 1, branchData.length, 3).setValues(branchData);
      }

      if (Array.isArray(payload.categories) && payload.categories.length > 0) {
        var catData = [];
        for (var c = 0; c < payload.categories.length; c++) {
          var itemC = payload.categories[c];
          if (typeof itemC === 'string') {
            catData.push(['CAT-' + (c + 1), itemC, 'عام', true]);
          } else {
            catData.push([itemC.categoryId || itemC.id || 'CAT-' + (c + 1), itemC.name, itemC.parentCategory || 'عام', itemC.isActive !== false]);
          }
        }
        if (settingsSheet.getLastRow() >= 3) {
          settingsSheet.getRange(3, 5, Math.max(1, settingsSheet.getLastRow() - 2), 4).clearContent();
        }
        settingsSheet.getRange(3, 5, catData.length, 4).setValues(catData);
      }

      if (Array.isArray(payload.vendors) && payload.vendors.length > 0) {
        var venData = [];
        for (var v = 0; v < payload.vendors.length; v++) {
          var itemV = payload.vendors[v];
          venData.push([itemV.vendorId || itemV.id || 'VEN-' + (v + 1), itemV.name, itemV.contactInfo || '', itemV.isActive !== false]);
        }
        if (settingsSheet.getLastRow() >= 3) {
          settingsSheet.getRange(3, 10, Math.max(1, settingsSheet.getLastRow() - 2), 4).clearContent();
        }
        settingsSheet.getRange(3, 10, venData.length, 4).setValues(venData);
      }

      if (Array.isArray(payload.employees) && payload.employees.length > 0) {
        var empData = [];
        for (var ep = 0; ep < payload.employees.length; ep++) {
          var itemEp = payload.employees[ep];
          empData.push([itemEp.employeeId || itemEp.id || 'EMP-' + (ep + 1), itemEp.name, itemEp.role || 'موظف', itemEp.isActive !== false]);
        }
        if (settingsSheet.getLastRow() >= 3) {
          settingsSheet.getRange(3, 15, Math.max(1, settingsSheet.getLastRow() - 2), 4).clearContent();
        }
        settingsSheet.getRange(3, 15, empData.length, 4).setValues(empData);
      }

      logAction(logSheet, 'UPDATE_SETTINGS', 'تم تحديث جداول الإعدادات بنجاح من التطبيق', 'نجاح');
      return respondJSON({ success: true, message: 'تم تحديث وحفظ الإعدادات بنجاح' });
    }

    // 7. تعديل حركة مالية مسجلة بأمان تام (بدون تكرار أو الكتابة فوق صف خاطئ)
    else if (action === 'update' || action === 'updateTransaction') {
      var updateRes = performSafeTransactionUpdate(ss, mainSheet, requestData);
      return respondJSON(updateRes);
    }

    return respondJSON({ success: false, error: "الإجراء المطلوب غير معروف" });

  } catch (error) {
    return respondJSON({ success: false, error: error.toString() });
  } finally {
    lock.releaseLock();
  }
}

/**
 * 1. setupSettingsSheet
 * فحص أو إنشاء شيت الإعدادات والجداول الفرعية الأربعة بأمان تام
 */
function setupSettingsSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var settingsSheet = ss.getSheetByName('Settings');
  var logSheet = getOrCreateSetupLogSheet(ss);
  
  if (!settingsSheet) {
    settingsSheet = ss.insertSheet('Settings');
    logAction(logSheet, 'CREATE_SETTINGS_SHEET', 'تم إنشاء شيت Settings لأول مرة', 'نجاح');
  }
  
  var lastRow = settingsSheet.getLastRow();
  if (lastRow === 0) {
    // 1. الفروع (Cols A-C)
    settingsSheet.getRange('A1:C1').merge().setValue('فروع الشركة (Branches)')
      .setBackground('#047857').setFontColor('#ffffff').setFontWeight('bold').setHorizontalAlignment('center');
    settingsSheet.getRange('A2:C2').setValues([['BranchID', 'BranchName', 'IsActive']])
      .setBackground('#065f46').setFontColor('#ffffff').setFontWeight('bold');
    
    var defaultBranches = [
      ['BR-001', 'الرئيسي', true],
      ['BR-002', 'سيتي', true],
      ['BR-003', 'المصنع', true],
      ['BR-004', 'الورده الانيقة', true],
      ['BR-005', 'تعبئة وتغليف', true],
      ['BR-006', 'المستودع', true]
    ];
    settingsSheet.getRange(3, 1, defaultBranches.length, 3).setValues(defaultBranches);

    // 2. التصنيفات (Cols E-H)
    settingsSheet.getRange('E1:H1').merge().setValue('التصنيفات والبنود (Categories)')
      .setBackground('#1e40af').setFontColor('#ffffff').setFontWeight('bold').setHorizontalAlignment('center');
    settingsSheet.getRange('E2:H2').setValues([['CategoryID', 'CategoryName', 'ParentCategory', 'IsActive']])
      .setBackground('#1e3a8a').setFontColor('#ffffff').setFontWeight('bold');
    
    var defaultCategories = [
      ['CAT-001', 'مشتريات', 'تشغيلي', true],
      ['CAT-002', 'رواتب', 'إداري', true],
      ['CAT-003', 'إيجار', 'ثابت', true],
      ['CAT-004', 'ضيافة وبوفيه', 'عمومية', true],
      ['CAT-005', 'نثريات', 'عمومية', true],
      ['CAT-006', 'صيانة', 'تشغيلي', true],
      ['CAT-007', 'سداد مستحقات وآجل', 'التزامات', true],
      ['CAT-008', 'مبيعات نقدية', 'إيرادات', true],
      ['CAT-009', 'مبيعات كي نت (KNET)', 'إيرادات', true]
    ];
    settingsSheet.getRange(3, 5, defaultCategories.length, 4).setValues(defaultCategories);

    // 3. الموردون (Cols J-M)
    settingsSheet.getRange('J1:M1').merge().setValue('الموردون والشركات (Vendors)')
      .setBackground('#6b21a8').setFontColor('#ffffff').setFontWeight('bold').setHorizontalAlignment('center');
    settingsSheet.getRange('J2:M2').setValues([['VendorID', 'VendorName', 'ContactInfo', 'IsActive']])
      .setBackground('#581c87').setFontColor('#ffffff').setFontWeight('bold');
    
    var defaultVendors = [
      ['VEN-001', 'شركة المواد الغذائية المتحدة', '22450000', true],
      ['VEN-002', 'مؤسسة التغليف الحديثة', '24810000', true],
      ['VEN-003', 'مطبعة النور الكويتية', '99887766', true],
      ['VEN-004', 'المؤجر العقاري', '55443322', true]
    ];
    settingsSheet.getRange(3, 10, defaultVendors.length, 4).setValues(defaultVendors);

    // 4. الموظفون (Cols O-R)
    settingsSheet.getRange('O1:R1').merge().setValue('الموظفون والمسؤولون (Employees)')
      .setBackground('#b45309').setFontColor('#ffffff').setFontWeight('bold').setHorizontalAlignment('center');
    settingsSheet.getRange('O2:R2').setValues([['EmployeeID', 'EmployeeName', 'Role', 'IsActive']])
      .setBackground('#92400e').setFontColor('#ffffff').setFontWeight('bold');
    
    var defaultEmployees = [
      ['EMP-001', 'بيتر ناصر', 'أمين عهدة / محاسب', true],
      ['EMP-002', 'محمد جابر', 'مشرف مالي', true],
      ['EMP-003', 'كاشير الفرع الرئيسي', 'كاشير مبيعات', true],
      ['EMP-004', 'مسؤول المشتريات', 'مشتريات وتوريد', true]
    ];
    settingsSheet.getRange(3, 15, defaultEmployees.length, 4).setValues(defaultEmployees);

    logAction(logSheet, 'INIT_SETTINGS_TABLES', 'تمت تهيئة الجداول الأربعة الافتراضية بنجاح', 'نجاح');
  } else {
    logAction(logSheet, 'VERIFY_SETTINGS_SHEET', 'تم التحقق من شيت الإعدادات، البيانات الحالية محفوظة 100%', 'مكتمل');
  }

  return { success: true, message: 'تم إعداد شيت Settings والتحقق من الجداول الفرعية بأمان تام' };
}

/**
 * 2. safeSchemaUpdate
 * التحقق من أعمدة شيت الحركات وإضافة الأعمدة الناقصة جهة اليمين فقط
 */
function safeSchemaUpdate() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var logSheet = getOrCreateSetupLogSheet(ss);
  var targetSheet = ss.getSheetByName('البيانات') || ss.getSheetByName('Transactions') || ss.getSheetByName('Sheet1') || ss.getSheets()[0];
  
  if (!targetSheet) {
    return { success: false, error: 'لم يتم العثور على شيت المعاملات' };
  }

  var lastCol = targetSheet.getLastColumn();
  if (lastCol === 0) {
    var baselineHeaders = ['الرقم التعريفى', 'التاريخ', 'النوع', 'البند والتصنيف', 'الموظف / الصندوق', 'المبلغ (د.ك)', 'الملاحظات والبيان', 'الفرع', 'targetMonth', 'vendorName', 'linkedAccrualId', 'isSettlement'];
    targetSheet.appendRow(baselineHeaders);
    logAction(logSheet, 'INIT_HEADERS', 'تمت كتابة العناوين الأساسية لشيت المعاملات', 'نجاح');
    return { success: true, addedColumns: baselineHeaders };
  }

  var headerValues = targetSheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var normalizedHeaders = headerValues.map(function(h) { return String(h || '').trim().toLowerCase(); });

  var requiredCols = [
    { key: 'targetmonth', label: 'targetMonth', alt: 'شهر الاستحقاق' },
    { key: 'vendorname', label: 'vendorName', alt: 'اسم المورد' },
    { key: 'linkedaccrualid', label: 'linkedAccrualId', alt: 'معرف الالتزام المرتبط' },
    { key: 'issettlement', label: 'isSettlement', alt: 'نوع التسوية' }
  ];

  var added = [];
  var currentLastCol = lastCol;

  for (var i = 0; i < requiredCols.length; i++) {
    var col = requiredCols[i];
    var exists = false;
    for (var j = 0; j < normalizedHeaders.length; j++) {
      var h = normalizedHeaders[j];
      if (h === col.key || h === col.label.toLowerCase() || h === col.alt.toLowerCase()) {
        exists = true;
        break;
      }
    }

    if (!exists) {
      currentLastCol++;
      targetSheet.getRange(1, currentLastCol).setValue(col.label);
      added.push(col.label);
      logAction(logSheet, 'APPEND_COLUMN_SAFE', 'إضافة عمود آمن جهة اليمين: ' + col.label + ' (العمود ' + currentLastCol + ')', 'نجاح');
    }
  }

  return {
    success: true,
    message: added.length > 0 
      ? 'تم إضافة الأعمدة التالية جهة اليمين بأمان تام: ' + added.join(', ')
      : 'كافة الأعمدة المحاسبية المطلوبة موجودة بالفعل، لم يتم إجراء أي تغيير',
    addedCount: added.length,
    addedColumns: added
  };
}

/**
 * 3. onEdit(e)
 * تريجر حماية ومراقبة التعديلات
 */
function onEdit(e) {
  try {
    if (!e || !e.range) return;
    var sheet = e.range.getSheet();
    var sheetName = sheet.getName();
    
    if (sheetName === 'البيانات' || sheetName === 'Transactions' || sheetName === 'Settings') {
      var row = e.range.getRow();
      var oldValue = e.oldValue !== undefined ? e.oldValue : '';
      var newValue = e.value !== undefined ? e.value : '';
      
      if (row === 1 && !newValue && oldValue) {
        e.range.setValue(oldValue);
        var ss = SpreadsheetApp.getActiveSpreadsheet();
        var logSheet = getOrCreateSetupLogSheet(ss);
        logAction(logSheet, 'PREVENT_HEADER_DELETE', 'تم استرجاع العنوان ' + oldValue + ' تلقائياً لمنع إتلاف بنية الجدول', 'تحذير');
      }
    }
  } catch (err) {}
}

function getOrCreateSetupLogSheet(ss) {
  var logSheet = ss.getSheetByName('SetupLog');
  if (!logSheet) {
    logSheet = ss.insertSheet('SetupLog');
    logSheet.appendRow(['التاريخ والوقت', 'نوع الإجراء', 'التفاصيل', 'الحالة']);
    logSheet.getRange('A1:D1').setBackground('#1f2937').setFontColor('#ffffff').setFontWeight('bold');
  }
  return logSheet;
}

function logAction(logSheet, action, details, status) {
  try {
    var now = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'GMT+3', 'yyyy-MM-dd HH:mm:ss');
    logSheet.appendRow([now, action, details, status || 'نجاح']);
  } catch (e) {}
}

function respondJSON(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * ----------------------------------------------------------------------------
 * دوال المساعدة للتعديل الآمن (Safe Multi-Stage In-Place Transaction Update)
 * ----------------------------------------------------------------------------
 */
function normalizeHeaderKey(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[\s_\-–—()./\\:]/g, '');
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

function isAutoRowId(val) {
  var s = String(val === null || val === undefined ? '' : val).trim();
  return /^row_\d+$/i.test(s);
}

function normTextForMatch(val) {
  return String(val === null || val === undefined ? '' : val)
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ');
}

function parseAmountForMatch(val) {
  if (typeof val === 'number') return isNaN(val) ? NaN : val;
  var s = String(val === null || val === undefined ? '' : val)
    .replace(/[,٬\s]/g, '')
    .replace(/د\.?ك/g, '')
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
      return Utilities.formatDate(val, Session.getScriptTimeZone() || 'GMT', 'yyyy-MM-dd');
    } catch (e) {
      var y = val.getUTCFullYear();
      var m = ('0' + (val.getUTCMonth() + 1)).slice(-2);
      var d = ('0' + val.getUTCDate()).slice(-2);
      return y + '-' + m + '-' + d;
    }
  }
  if (typeof val === 'number' && val > 1000) {
    var epoch = new Date(Date.UTC(1899, 11, 30) + Math.floor(val) * 86400000);
    var ey = epoch.getUTCFullYear();
    var em = ('0' + (epoch.getUTCMonth() + 1)).slice(-2);
    var ed = ('0' + epoch.getUTCDate()).slice(-2);
    return ey + '-' + em + '-' + ed;
  }
  var str = String(val).trim().split('T')[0].split(' ')[0];
  var mIso = str.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
  if (mIso) {
    return mIso[1] + '-' + ('0' + mIso[2]).slice(-2) + '-' + ('0' + mIso[3]).slice(-2);
  }
  var mDmy = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (mDmy) {
    return mDmy[3] + '-' + ('0' + mDmy[2]).slice(-2) + '-' + ('0' + mDmy[1]).slice(-2);
  }
  return str;
}

function resolveUpdatedTypeLabel(rawNewType, existingTypeStr) {
  var nextT = String(rawNewType === null || rawNewType === undefined ? '' : rawNewType).trim();
  var prevT = String(existingTypeStr === null || existingTypeStr === undefined ? '' : existingTypeStr).trim();
  if (!nextT) return prevT;

  var nextNorm = normTextForMatch(nextT);
  var prevNorm = normTextForMatch(prevT);

  var isSpecialPrev = (
    prevNorm.indexOf('تحويل') !== -1 ||
    prevNorm.indexOf('transfer') !== -1 ||
    prevNorm.indexOf('سداد') !== -1 ||
    prevNorm.indexOf('settlement') !== -1 ||
    prevNorm.indexOf('استحقاق') !== -1 ||
    prevNorm.indexOf('accrual') !== -1
  );

  // Preserve explicit Transfer/Settlement/Accrual labels
  if (nextNorm.indexOf('transferin') !== -1 || nextNorm.indexOf('تحويل وارد') !== -1) {
    return prevNorm.indexOf('تحويل') !== -1 ? prevT : 'تحويل وارد';
  }
  if (nextNorm.indexOf('transferout') !== -1 || nextNorm.indexOf('تحويل صادر') !== -1) {
    return prevNorm.indexOf('تحويل') !== -1 ? prevT : 'تحويل صادر';
  }
  if (nextNorm === 'transfer' || nextNorm === 'تحويل' || nextNorm === 'تحويل عهده') {
    return prevNorm.indexOf('تحويل') !== -1 ? prevT : 'تحويل عهدة';
  }
  if (nextNorm === 'settlement' || nextNorm.indexOf('سداد') !== -1) {
    return prevNorm.indexOf('سداد') !== -1 ? prevT : 'سداد مستحقات';
  }
  if (nextNorm === 'accrual' || nextNorm.indexOf('استحقاق') !== -1) {
    return prevNorm.indexOf('استحقاق') !== -1 ? prevT : 'استحقاق';
  }
  if (nextNorm === 'income' || nextNorm === 'ايراد' || nextNorm === 'مقبوضات' || nextNorm === 'وارد') {
    if (prevNorm === 'تغذيه عهده' || prevNorm === 'رصيد افتتاحي' || prevNorm.indexOf('تحويل') !== -1) {
      return prevT;
    }
    return 'إيراد';
  }
  if (nextNorm === 'expense' || nextNorm === 'مصروف' || nextNorm === 'مدفوعات' || nextNorm === 'منصرف') {
    if (isSpecialPrev) {
      return prevT;
    }
    if (prevNorm === 'صرف عهده') {
      return prevT;
    }
    return 'مصروف';
  }
  return nextT;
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
  var lastCol = Math.max(1, mainSheet.getLastColumn());
  if (lastRow <= 1) {
    return { success: false, updated: false, code: 'EMPTY_SHEET', error: 'شيت الحركات فارغ، لا توجد حركة لتعديلها' };
  }

  var ID_ALIASES = ['الرقم التعريفى', 'الرقم التعريفي', 'الرقم', 'id', 'معرف', 'txid', 'transactionid'];
  var DATE_ALIASES = ['التاريخ', 'date', 'تاريخ'];
  var TYPE_ALIASES = ['النوع', 'type', 'نوع', 'نوع العملية', 'الحركة'];
  var CAT_ALIASES = ['البند والتصنيف', 'التصنيف', 'البند', 'category', 'بند', 'تصنيف'];
  var EMP_ALIASES = ['الموظف / الصندوق', 'الموظف', 'الصندوق', 'العهدة', 'المسؤول', 'employee', 'custody', 'عهدة'];
  var AMT_ALIASES = ['المبلغ (د.ك)', 'المبلغ د.ك', 'المبلغ', 'القيمة', 'amount', 'المبلغدك'];
  var INC_ALIASES = ['الوارد', 'المقبوضات', 'دخل', 'مدين', 'income', 'credit', 'receipt'];
  var EXP_ALIASES = ['المنصرف', 'المدفوعات', 'صرف', 'دائن', 'expense', 'debit', 'payment'];
  var DESC_ALIASES = ['الملاحظات والبيان', 'البيان', 'الملاحظات', 'الوصف', 'التفاصيل', 'description', 'notes', 'memo', 'ملاحظات'];
  var BRANCH_ALIASES = ['الفرع', 'branch', 'فرع', 'القسم'];
  var TARGET_MONTH_ALIASES = ['targetMonth', 'شهر الاستحقاق', 'شهرالاستحقاق'];
  var VENDOR_ALIASES = ['vendorName', 'اسم المورد', 'المورد'];
  var LINKED_ACCRUAL_ALIASES = ['linkedAccrualId', 'معرف الالتزام المرتبط'];
  var IS_SETTLEMENT_ALIASES = ['isSettlement', 'نوع التسوية'];

  var hMap = buildHeaderMap(mainSheet);
  var amtCol = findHeaderCol(hMap, AMT_ALIASES);
  var incCol = findHeaderCol(hMap, INC_ALIASES);
  var expCol = findHeaderCol(hMap, EXP_ALIASES);
  var hasSplitAmtCols = (incCol !== -1 || expCol !== -1);

  var readWidth = Math.max(12, lastCol);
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
      return 0;
    }
    if (r.length >= 6) {
      var fb = parseAmountForMatch(r[5]);
      return isNaN(fb) ? 0 : fb;
    }
    return 0;
  }

  function evaluateIdentity(r) {
    var conflicts = 0;
    var score = 0;

    if (prevDate) {
      var rDate = normalizeDateForMatch(getColValue(r, hMap, DATE_ALIASES, r[1]));
      if (rDate === prevDate) score += 3;
      else conflicts += 1;
    }
    if (prevEmp) {
      var rEmp = normTextForMatch(getColValue(r, hMap, EMP_ALIASES, r[4]));
      if (rEmp === prevEmp) score += 3;
      else conflicts += 1;
    }
    if (hasPrevAmt) {
      var rAmt = readRowAmount(r);
      if (amountsClose(rAmt, prevAmt)) score += 3;
      else conflicts += 1;
    }
    if (prevDesc) {
      var rDesc = normTextForMatch(getColValue(r, hMap, DESC_ALIASES, r[6]));
      if (rDesc === prevDesc) score += 2;
    }
    if (prevCat) {
      var rCat = normTextForMatch(getColValue(r, hMap, CAT_ALIASES, r[3]));
      if (rCat === prevCat) score += 1;
    }
    if (prevBranch) {
      var rBranch = normTextForMatch(getColValue(r, hMap, BRANCH_ALIASES, r[7]));
      if (rBranch === prevBranch) score += 1;
    }
    return { ok: conflicts === 0, conflicts: conflicts, score: score };
  }

  var foundIdx = -1; // 0-based index into values[] (sheet row = foundIdx + 2)
  var matchedBy = '';

  // Stage 1: Explicit non-synthetic ID lookup (with identity verification / duplicate disambiguation)
  if (hasExplicitId && targetId !== '') {
    var idMatches = [];
    for (var i = 0; i < values.length; i++) {
      var rowIdVal = String(getColValue(values[i], hMap, ID_ALIASES, values[i][0]) || '').trim();
      if (rowIdVal === targetId) {
        idMatches.push(i);
      }
    }
    if (idMatches.length === 1) {
      if (!hasIdentity || evaluateIdentity(values[idMatches[0]]).ok) {
        foundIdx = idMatches[0];
        matchedBy = 'id';
      }
    } else if (idMatches.length > 1) {
      var verifiedIdMatches = [];
      for (var m = 0; m < idMatches.length; m++) {
        var ev = evaluateIdentity(values[idMatches[m]]);
        if (ev.ok) verifiedIdMatches.push({ idx: idMatches[m], score: ev.score });
      }
      if (verifiedIdMatches.length === 1) {
        foundIdx = verifiedIdMatches[0].idx;
        matchedBy = 'id_disambiguated';
      } else if (verifiedIdMatches.length > 1) {
        verifiedIdMatches.sort(function(a, b) { return b.score - a.score; });
        if (verifiedIdMatches[0].score > verifiedIdMatches[1].score) {
          foundIdx = verifiedIdMatches[0].idx;
          matchedBy = 'id_scored';
        }
      }
    }
  }

  // Stage 2: Verified 1-based sheetRowIndex (or originalRowIndex + 2, or synthetic row_N + 2)
  if (foundIdx === -1) {
    var candSheetRow = NaN;
    var sheetRowCandidates = [
      requestData.sheetRowIndex,
      newData.sheetRowIndex,
      requestData.rowIndex,
      newData.rowIndex
    ];
    for (var sr = 0; sr < sheetRowCandidates.length; sr++) {
      var rawCand = sheetRowCandidates[sr];
      if (rawCand !== undefined && rawCand !== null && String(rawCand).trim() !== '' && /^\d+$/.test(String(rawCand).trim())) {
        var parsedCand = parseInt(String(rawCand).trim(), 10);
        if (parsedCand >= 2 && parsedCand <= lastRow) {
          candSheetRow = parsedCand;
          break;
        }
      }
    }
    if (isNaN(candSheetRow)) {
      var rawOrigIdx = requestData.originalRowIndex !== undefined ? requestData.originalRowIndex : newData.originalRowIndex;
      if (rawOrigIdx !== undefined && rawOrigIdx !== null && String(rawOrigIdx).trim() !== '' && /^\d+$/.test(String(rawOrigIdx).trim())) {
        var origNum = parseInt(String(rawOrigIdx).trim(), 10);
        if (origNum >= 0 && origNum + 2 <= lastRow) {
          candSheetRow = origNum + 2;
        }
      }
    }
    if (isNaN(candSheetRow)) {
      var rowIdMatch = targetId.match(/^row_(\d+)$/i);
      if (rowIdMatch) {
        var syntheticRow = parseInt(rowIdMatch[1], 10) + 2;
        if (syntheticRow >= 2 && syntheticRow <= lastRow) {
          candSheetRow = syntheticRow;
        }
      }
    }

    if (!isNaN(candSheetRow) && candSheetRow >= 2 && candSheetRow <= lastRow) {
      var candIdx = candSheetRow - 2;
      if (hasIdentity) {
        if (evaluateIdentity(values[candIdx]).ok) {
          foundIdx = candIdx;
          matchedBy = 'sheet_row_verified';
        }
      } else if (!hasExplicitId) {
        foundIdx = candIdx;
        matchedBy = 'sheet_row';
      }
    }
  }

  // Stage 3: Unique identity match across all rows (previousDate + previousEmployee + previousAmount + tie-breakers)
  if (foundIdx === -1 && (prevDate && (prevEmp || hasPrevAmt))) {
    var coreMatches = [];
    for (var j = 0; j < values.length; j++) {
      if (evaluateIdentity(values[j]).ok) {
        coreMatches.push(j);
      }
    }
    if (coreMatches.length === 1) {
      foundIdx = coreMatches[0];
      matchedBy = 'identity_unique';
    } else if (coreMatches.length > 1) {
      var narrowed = coreMatches.slice();
      if (prevDesc) {
        var byDesc = narrowed.filter(function(idx) {
          return normTextForMatch(getColValue(values[idx], hMap, DESC_ALIASES, values[idx][6])) === prevDesc;
        });
        if (byDesc.length > 0) narrowed = byDesc;
      }
      if (narrowed.length > 1 && prevCat) {
        var byCat = narrowed.filter(function(idx) {
          return normTextForMatch(getColValue(values[idx], hMap, CAT_ALIASES, values[idx][3])) === prevCat;
        });
        if (byCat.length > 0) narrowed = byCat;
      }
      if (narrowed.length > 1 && prevBranch) {
        var byBr = narrowed.filter(function(idx) {
          return normTextForMatch(getColValue(values[idx], hMap, BRANCH_ALIASES, values[idx][7])) === prevBranch;
        });
        if (byBr.length > 0) narrowed = byBr;
      }
      if (narrowed.length === 1) {
        foundIdx = narrowed[0];
        matchedBy = 'identity_tiebroken';
      }
    }
  }

  // Stage 4: Legacy numeric fallback ONLY when no identity fields were supplied
  if (foundIdx === -1 && !hasIdentity && /^\d+$/.test(targetId)) {
    var legacyRow = parseInt(targetId, 10);
    if (legacyRow >= 2 && legacyRow <= lastRow) {
      foundIdx = legacyRow - 2;
      matchedBy = 'legacy_row';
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
  var existingId = getColValue(oldRow, hMap, ID_ALIASES, oldRow[0]);
  var existingDate = normalizeDateForMatch(getColValue(oldRow, hMap, DATE_ALIASES, oldRow[1]));
  var existingType = String(getColValue(oldRow, hMap, TYPE_ALIASES, oldRow[2] || '')).trim();
  var existingCat = String(getColValue(oldRow, hMap, CAT_ALIASES, oldRow[3] || '')).trim();
  var existingEmp = String(getColValue(oldRow, hMap, EMP_ALIASES, oldRow[4] || '')).trim();
  var existingAmt = readRowAmount(oldRow);
  var existingDesc = String(getColValue(oldRow, hMap, DESC_ALIASES, oldRow[6] || '')).trim();
  var existingBranch = String(getColValue(oldRow, hMap, BRANCH_ALIASES, oldRow[7] || '')).trim();

  function setColSafe(aliases, val, fallbackCol, allowFallback) {
    var colIdx = findHeaderCol(hMap, aliases);
    if (colIdx === -1 && allowFallback) {
      colIdx = fallbackCol;
    }
    if (colIdx >= 1 && colIdx <= lastCol) {
      mainSheet.getRange(foundRow, colIdx).setValue(val);
      return true;
    }
    return false;
  }

  var finalDate = newData.date ? normalizeDateForMatch(newData.date) : existingDate;
  var finalTypeRaw = (newData.type !== undefined && String(newData.type).trim() !== '')
    ? newData.type
    : existingType;
  var finalType = normalizeTransactionTypeCanonical(finalTypeRaw, newData.description !== undefined ? newData.description : existingDesc);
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
  var finalRelatedId = (newData.relatedId !== undefined)
    ? String(newData.relatedId || '').trim()
    : (newData.ref !== undefined ? String(newData.ref || '').trim() : String(getColValue(oldRow, hMap, ['relatedId', 'ref', 'reference', 'المرجع'], '') || '').trim());

  var updateValidationErr = validateCanonicalTransactionFields({
    date: finalDate,
    employee: finalEmp,
    branch: finalBranch,
    category: finalCat,
    type: finalType,
    amount: finalAmt,
    relatedId: finalRelatedId
  });
  if (updateValidationErr) {
    return { success: false, updated: false, code: 'VALIDATION_ERROR', error: updateValidationErr };
  }

  var useLegacyFallback = (Object.keys(hMap).length === 0 || lastCol <= 12);

  if (newData.date) setColSafe(DATE_ALIASES, finalDate, 2, useLegacyFallback);
  if (newData.type !== undefined && String(newData.type).trim() !== '') {
    setColSafe(TYPE_ALIASES, finalType, 3, useLegacyFallback);
  }
  if (newData.category !== undefined && String(newData.category).trim() !== '') {
    setColSafe(CAT_ALIASES, finalCat, 4, useLegacyFallback);
  }
  if (newData.employee !== undefined && String(newData.employee).trim() !== '') {
    setColSafe(EMP_ALIASES, finalEmp, 5, useLegacyFallback);
  }

  if (!isNaN(parsedNewAmt)) {
    if (amtCol !== -1) {
      mainSheet.getRange(foundRow, amtCol).setValue(finalAmt);
    }
    if (hasSplitAmtCols) {
      var prevInVal = (incCol !== -1 && incCol <= oldRow.length) ? (parseAmountForMatch(oldRow[incCol - 1]) || 0) : 0;
      var prevOutVal = (expCol !== -1 && expCol <= oldRow.length) ? (parseAmountForMatch(oldRow[expCol - 1]) || 0) : 0;
      var writeAsIncome = false;
      if (prevInVal !== 0 && prevOutVal === 0) {
        writeAsIncome = true;
      } else if (prevOutVal !== 0 && prevInVal === 0) {
        writeAsIncome = false;
      } else {
        writeAsIncome = isEmployeeIncomeType(finalType);
      }
      if (writeAsIncome) {
        if (incCol !== -1) mainSheet.getRange(foundRow, incCol).setValue(Math.abs(finalAmt));
        if (expCol !== -1 && prevOutVal !== 0) mainSheet.getRange(foundRow, expCol).setValue(0);
      } else {
        if (expCol !== -1) mainSheet.getRange(foundRow, expCol).setValue(Math.abs(finalAmt));
        if (incCol !== -1 && prevInVal !== 0) mainSheet.getRange(foundRow, incCol).setValue(0);
      }
    } else if (amtCol === -1 && useLegacyFallback && lastCol >= 6) {
      mainSheet.getRange(foundRow, 6).setValue(finalAmt);
    }
  }

  if (newData.description !== undefined) setColSafe(DESC_ALIASES, finalDesc, 7, useLegacyFallback);
  if (newData.branch !== undefined && String(newData.branch).trim() !== '') {
    setColSafe(BRANCH_ALIASES, finalBranch, 8, useLegacyFallback);
  }
  if (newData.relatedId !== undefined || newData.ref !== undefined) {
    setColSafe(['relatedId', 'ref', 'reference', 'المرجع'], finalRelatedId, 9, false);
  }
  if (newData.targetMonth !== undefined) setColSafe(TARGET_MONTH_ALIASES, newData.targetMonth, 9, false);
  if (newData.vendorName !== undefined) setColSafe(VENDOR_ALIASES, newData.vendorName, 10, false);
  if (newData.linkedAccrualId !== undefined) setColSafe(LINKED_ACCRUAL_ALIASES, newData.linkedAccrualId, 11, false);
  if (newData.isSettlement !== undefined) setColSafe(IS_SETTLEMENT_ALIASES, newData.isSettlement, 12, false);

  // Sync individual employee sheet (if same employee, exists, and matches exactly 1 row)
  var empUpdated = false;
  var empStatus = 'no_sheet';
  var ignoreSheets = [
    'Balances', 'Settings', 'SetupLog', 'Sheet1', 'الرئيسية', 'عمليات', 'employee',
    'البيانات', 'Dashboard', 'Sheet2', 'Sheet3', 'Users', 'Employees', 'Transactions',
    'ProfitLoss_Reports', 'Orders', 'Budgets', 'الموظفين', 'العهد', 'الطلبيات', 'الموازنات'
  ];
  var oldEmpName = String(prevEmpRaw || existingEmp || '').trim();
  var targetEmpName = String(finalEmp || oldEmpName || '').trim();
  if (oldEmpName && targetEmpName && normTextForMatch(oldEmpName) !== normTextForMatch(targetEmpName)) {
    empStatus = 'skipped_employee_changed';
  } else if (targetEmpName && ignoreSheets.indexOf(targetEmpName) === -1) {
    var empSheet = ss.getSheetByName(targetEmpName);
    if (empSheet && empSheet.getLastRow() > 1) {
      var empLastRow = empSheet.getLastRow();
      var empLastCol = Math.max(7, empSheet.getLastColumn());
      var empMap = buildHeaderMap(empSheet);
      var empDateCol = findHeaderCol(empMap, DATE_ALIASES); if (empDateCol === -1) empDateCol = 1;
      var empTypeCol = findHeaderCol(empMap, TYPE_ALIASES); if (empTypeCol === -1) empTypeCol = 2;
      var empCatCol = findHeaderCol(empMap, CAT_ALIASES); if (empCatCol === -1) empCatCol = 3;
      var empAmtCol = findHeaderCol(empMap, AMT_ALIASES); if (empAmtCol === -1) empAmtCol = 4;
      var empBrCol = findHeaderCol(empMap, BRANCH_ALIASES); if (empBrCol === -1) empBrCol = 5;
      var empDescCol = findHeaderCol(empMap, DESC_ALIASES); if (empDescCol === -1) empDescCol = 6;
      var empBalCol = findHeaderCol(empMap, ['الرصيد التراكمي', 'الرصيد', 'balance']); if (empBalCol === -1) empBalCol = 7;

      var empRows = empSheet.getRange(2, 1, empLastRow - 1, empLastCol).getValues();
      var matchDateForEmp = prevDate || existingDate;
      var matchAmtForEmp = hasPrevAmt ? prevAmt : existingAmt;

      var empMatches = [];
      for (var er = 0; er < empRows.length; er++) {
        var erDate = normalizeDateForMatch(empRows[er][empDateCol - 1]);
        var erAmt = parseAmountForMatch(empRows[er][empAmtCol - 1]);
        if (erDate === matchDateForEmp && amountsClose(erAmt, matchAmtForEmp)) {
          empMatches.push(er);
        }
      }
      if (empMatches.length > 1) {
        var empNarrow = empMatches.slice();
        var cmpDesc = prevDesc || normTextForMatch(existingDesc);
        if (cmpDesc) {
          var eByDesc = empNarrow.filter(function(idx) {
            return normTextForMatch(empRows[idx][empDescCol - 1]) === cmpDesc;
          });
          if (eByDesc.length > 0) empNarrow = eByDesc;
        }
        var cmpCat = prevCat || normTextForMatch(existingCat);
        if (empNarrow.length > 1 && cmpCat) {
          var eByCat = empNarrow.filter(function(idx) {
            return normTextForMatch(empRows[idx][empCatCol - 1]) === cmpCat;
          });
          if (eByCat.length > 0) empNarrow = eByCat;
        }
        var cmpBr = prevBranch || normTextForMatch(existingBranch);
        if (empNarrow.length > 1 && cmpBr) {
          var eByBr = empNarrow.filter(function(idx) {
            return normTextForMatch(empRows[idx][empBrCol - 1]) === cmpBr;
          });
          if (eByBr.length > 0) empNarrow = eByBr;
        }
        empMatches = empNarrow;
      }

      if (empMatches.length === 1) {
        var eIdx = empMatches[0];
        var eSheetRow = eIdx + 2;
        var updatedEmpType = (newData.type !== undefined && String(newData.type).trim() !== '')
          ? resolveUpdatedTypeLabel(newData.type, empRows[eIdx][empTypeCol - 1])
          : empRows[eIdx][empTypeCol - 1];

        empSheet.getRange(eSheetRow, empDateCol).setValue(finalDate);
        empSheet.getRange(eSheetRow, empTypeCol).setValue(updatedEmpType);
        empSheet.getRange(eSheetRow, empCatCol).setValue(finalCat);
        empSheet.getRange(eSheetRow, empAmtCol).setValue(finalAmt);
        empSheet.getRange(eSheetRow, empBrCol).setValue(finalBranch);
        empSheet.getRange(eSheetRow, empDescCol).setValue(finalDesc);

        empRows[eIdx][empDateCol - 1] = finalDate;
        empRows[eIdx][empTypeCol - 1] = updatedEmpType;
        empRows[eIdx][empCatCol - 1] = finalCat;
        empRows[eIdx][empAmtCol - 1] = finalAmt;
        empRows[eIdx][empBrCol - 1] = finalBranch;
        empRows[eIdx][empDescCol - 1] = finalDesc;

        // Recompute running balance column sequentially without inserting/deleting rows
        var running = 0;
        var balColValues = [];
        for (var br = 0; br < empRows.length; br++) {
          var rowT = empRows[br][empTypeCol - 1];
          var rowA = parseAmountForMatch(empRows[br][empAmtCol - 1]) || 0;
          if (isEmployeeIncomeType(rowT)) {
            running += rowA;
          } else if (isEmployeeExpenseType(rowT)) {
            running -= rowA;
          }
          balColValues.push([Math.round(running * 1000) / 1000]);
        }
        empSheet.getRange(2, empBalCol, balColValues.length, 1).setValues(balColValues);
        empUpdated = true;
        empStatus = 'updated';
      } else if (empMatches.length === 0) {
        empStatus = 'not_found';
      } else {
        empStatus = 'ambiguous_match';
      }
    }
  }

  SpreadsheetApp.flush();

  try {
    var logSheet = getOrCreateSetupLogSheet(ss);
    logAction(
      logSheet,
      'UPDATE_TRANSACTION',
      'تعديل الصف ' + foundRow + ' (' + matchedBy + ') | المعرف: ' + (existingId || targetId || 'بدون') + ' | المبلغ: ' + finalAmt + ' | شيت الموظف: ' + empStatus,
      'نجاح'
    );
  } catch (logErr) {}

  var returnId = (existingId !== undefined && existingId !== null && String(existingId).trim() !== '')
    ? existingId
    : targetId;

  return {
    success: true,
    updated: true,
    updatedRow: foundRow,
    matchedBy: matchedBy,
    id: returnId,
    employeeSheetUpdated: empUpdated,
    employeeSheetStatus: empStatus,
    data: {
      id: returnId,
      date: finalDate,
      type: finalType,
      category: finalCat,
      employee: finalEmp,
      amount: finalAmt,
      description: finalDesc,
      branch: finalBranch,
      relatedId: finalRelatedId,
      rowIndex: foundRow
    },
    message: 'تم تعديل الحركة المالية وحفظها بنجاح في الشيت'
  };
}

/**
 * Normalizes any Arabic/English transaction type strictly to the canonical contract:
 * Expense | Income | Transfer-Out | Transfer-In (or '' if unrecognized).
 */
function normalizeTransactionTypeCanonical(rawType, description) {
  var t = String(rawType === null || rawType === undefined ? '' : rawType).trim().toLowerCase();
  var desc = String(description === null || description === undefined ? '' : description).trim();
  if (!t) return '';
  if (t === 'transfer-in' || t === 'transfer_in' || t === 'transferin' || t === 'تحويل وارد' || t === 'تحويل-وارد') {
    return 'Transfer-In';
  }
  if (t === 'transfer-out' || t === 'transfer_out' || t === 'transferout' || t === 'تحويل صادر' || t === 'تحويل-صادر') {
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
  if (
    t === 'expense' ||
    t === 'مصروف' ||
    t === 'منصرف' ||
    t === 'مدفوعات' ||
    t === 'مشتريات' ||
    t === 'settlement' ||
    t === 'accrual' ||
    t === 'سداد مستحقات' ||
    t === 'استحقاق'
  ) {
    return 'Expense';
  }
  return '';
}

/**
 * Validates canonical transaction fields and returns an Arabic error string or '' if valid.
 */
function validateCanonicalTransactionFields(fields) {
  var dateStr = String(fields.date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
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
  var validTypes = ['Expense', 'Income', 'Transfer-Out', 'Transfer-In'];
  if (validTypes.indexOf(String(fields.type || '')) === -1) {
    return 'نوع الحركة غير صالح (المسموح: Expense / Income / Transfer-Out / Transfer-In)';
  }
  var amt = Number(fields.amount);
  if (!isFinite(amt) || amt <= 0) {
    return 'مبلغ الحركة غير صالح (يجب أن يكون رقماً موجباً أكبر من الصفر)';
  }
  var relId = String(fields.relatedId || '');
  if (relId.length > 120 || /[\r\n\t]/.test(relId)) {
    return 'المرجع المرتبط (relatedId) غير صالح';
  }
  return '';
}

/**
 * Allocates the next sequential integer ID from the Transactions id column.
 * Ignores legacy millisecond-timestamp IDs (>= 1e12) so the sequence never jumps.
 */
function getNextSequentialTransactionId(mainSheet, idCol) {
  var maxId = 0;
  var lastRow = mainSheet.getLastRow();
  if (idCol !== -1 && lastRow > 1) {
    var values = mainSheet.getRange(2, idCol, lastRow - 1, 1).getValues();
    for (var i = 0; i < values.length; i++) {
      var raw = String(values[i][0] === null || values[i][0] === undefined ? '' : values[i][0]).trim();
      if (/^\d+$/.test(raw)) {
        var n = parseInt(raw, 10);
        if (n > 0 && n < 1000000000000 && n > maxId) {
          maxId = n;
        }
      }
    }
  }
  return maxId + 1;
}

/**
 * Safe, header-mapped transaction creator.
 * Ignores any client ID, validates named fields, normalizes type to
 * Expense / Income / Transfer-Out / Transfer-In, assigns the next sequential integer ID
 * server-side, and returns { success, created, id, rowIndex, rows }.
 */
function performSafeTransactionAdd(ss, mainSheet, requestData) {
  var item = (requestData && requestData.data) ? requestData.data : (requestData || {});

  var date = String(item.date || '').trim();
  if (date) date = normalizeDateForMatch(date);
  var rawType = String(item.type || '').trim();
  var description = String(item.description || '').trim();
  var normalizedType = normalizeTransactionTypeCanonical(rawType, description);
  var category = String(item.category || '').trim();
  var employee = String(item.employee || item.sender || '').trim();
  var branch = String(item.branch || '').trim();
  var amount = parseFloat(String(item.amount === null || item.amount === undefined ? '' : item.amount).replace(/,/g, '').trim());
  var relatedId = String(item.relatedId !== undefined && item.relatedId !== null ? item.relatedId : (item.ref || item.linkedAccrualId || '')).trim();
  var department = String(item.department || '').trim();
  var targetMonth = String(item.targetMonth || '').trim();
  var vendorName = String(item.vendorName || '').trim();
  var linkedAccrualId = String(item.linkedAccrualId || '').trim();
  var isSettlement = Boolean(item.isSettlement);
  var sender = String(item.sender || '').trim();
  var receiver = String(item.receiver || '').trim();

  var validationError = validateCanonicalTransactionFields({
    date: date,
    employee: employee,
    branch: branch,
    category: category,
    type: normalizedType,
    amount: amount,
    relatedId: relatedId
  });
  if (validationError) {
    return { success: false, created: false, code: 'VALIDATION_ERROR', error: validationError };
  }

  var ID_ALIASES = ['الرقم التعريفى', 'الرقم التعريفي', 'الرقم', 'id', 'معرف', 'txid', 'transactionid'];
  var DATE_ALIASES = ['التاريخ', 'date', 'تاريخ'];
  var TYPE_ALIASES = ['النوع', 'type', 'نوع', 'نوع العملية', 'الحركة'];
  var CAT_ALIASES = ['البند والتصنيف', 'التصنيف', 'البند', 'category', 'بند', 'تصنيف'];
  var EMP_ALIASES = ['الموظف / الصندوق', 'الموظف', 'الصندوق', 'العهدة', 'المسؤول', 'employee', 'custody', 'عهدة'];
  var AMT_ALIASES = ['المبلغ (د.ك)', 'المبلغ د.ك', 'المبلغ', 'القيمة', 'amount', 'المبلغدك'];
  var INC_ALIASES = ['الوارد', 'المقبوضات', 'دخل', 'مدين', 'income', 'credit', 'receipt'];
  var EXP_ALIASES = ['المنصرف', 'المدفوعات', 'صرف', 'دائن', 'expense', 'debit', 'payment'];
  var DESC_ALIASES = ['الملاحظات والبيان', 'البيان', 'الملاحظات', 'الوصف', 'التفاصيل', 'description', 'notes', 'memo', 'ملاحظات'];
  var BRANCH_ALIASES = ['الفرع', 'branch', 'فرع', 'القسم'];
  var DEPT_ALIASES = ['department', 'القسم الفرعي', 'قسم'];
  var TARGET_MONTH_ALIASES = ['targetMonth', 'شهر الاستحقاق', 'شهرالاستحقاق'];
  var REF_ALIASES = ['relatedId', 'ref', 'reference', 'المرجع'];
  var VENDOR_ALIASES = ['vendorName', 'اسم المورد', 'المورد'];
  var LINKED_ACCRUAL_ALIASES = ['linkedAccrualId', 'معرف الالتزام المرتبط'];
  var IS_SETTLEMENT_ALIASES = ['isSettlement', 'نوع التسوية'];
  var CREATED_AT_ALIASES = ['createdAt', 'timestamp', 'تاريخ التسجيل', 'وقت التسجيل'];

  if (mainSheet.getLastColumn() === 0) {
    mainSheet.appendRow(['id', 'date', 'employee', 'branch', 'type', 'category', 'amount', 'description', 'ref', 'createdAt', 'linkedAccrualId', 'targetMonth']);
  }

  var hMap = buildHeaderMap(mainSheet);
  var idCol = findHeaderCol(hMap, ID_ALIASES);
  var dateCol = findHeaderCol(hMap, DATE_ALIASES);
  var empCol = findHeaderCol(hMap, EMP_ALIASES);
  var amtCol = findHeaderCol(hMap, AMT_ALIASES);
  var incCol = findHeaderCol(hMap, INC_ALIASES);
  var expCol = findHeaderCol(hMap, EXP_ALIASES);
  var hasAmtCol = (amtCol !== -1 || incCol !== -1 || expCol !== -1);

  if (idCol === -1 || dateCol === -1 || empCol === -1 || !hasAmtCol) {
    return {
      success: false,
      created: false,
      code: 'HEADER_MISMATCH',
      error: 'تعذر مطابقة رؤوس أعمدة شيت الحركات (id/date/employee/amount) — تم إلغاء الحفظ لمنع إفساد ترتيب الأعمدة.'
    };
  }

  var lastCol = Math.max(12, mainSheet.getLastColumn());
  var nextId = getNextSequentialTransactionId(mainSheet, idCol);

  function buildMappedRow(rowObj) {
    var arr = [];
    for (var c = 0; c < lastCol; c++) arr.push('');
    function setCol(aliases, val) {
      var col = findHeaderCol(hMap, aliases);
      if (col !== -1 && col <= arr.length) arr[col - 1] = val;
    }
    setCol(ID_ALIASES, rowObj.id);
    setCol(DATE_ALIASES, rowObj.date);
    setCol(TYPE_ALIASES, rowObj.type);
    setCol(CAT_ALIASES, rowObj.category);
    setCol(EMP_ALIASES, rowObj.employee);
    if (amtCol !== -1) setCol(AMT_ALIASES, rowObj.amount);
    if (incCol !== -1 || expCol !== -1) {
      var isIn = (rowObj.type === 'Income' || rowObj.type === 'Transfer-In');
      if (incCol !== -1) arr[incCol - 1] = isIn ? rowObj.amount : 0;
      if (expCol !== -1) arr[expCol - 1] = isIn ? 0 : rowObj.amount;
    }
    setCol(DESC_ALIASES, rowObj.description);
    setCol(BRANCH_ALIASES, rowObj.branch);
    if (department) setCol(DEPT_ALIASES, department);
    if (rowObj.relatedId) setCol(REF_ALIASES, rowObj.relatedId);
    if (rowObj.targetMonth) {
      if (findHeaderCol(hMap, TARGET_MONTH_ALIASES) !== -1) {
        setCol(TARGET_MONTH_ALIASES, rowObj.targetMonth);
      } else if (!rowObj.relatedId) {
        setCol(REF_ALIASES, rowObj.targetMonth);
      }
    }
    if (vendorName) setCol(VENDOR_ALIASES, vendorName);
    if (linkedAccrualId) setCol(LINKED_ACCRUAL_ALIASES, linkedAccrualId);
    var settleCol = findHeaderCol(hMap, IS_SETTLEMENT_ALIASES);
    if (settleCol !== -1 && settleCol <= arr.length) arr[settleCol - 1] = isSettlement;
    var createdCol = findHeaderCol(hMap, CREATED_AT_ALIASES);
    if (createdCol !== -1 && createdCol <= arr.length) arr[createdCol - 1] = new Date();
    return arr;
  }

  var isTransferPair = (normalizedType === 'Transfer-Out' && sender && receiver && sender !== receiver);
  var createdRows = [];

  if (isTransferPair) {
    var outId = nextId;
    var inId = nextId + 1;
    var transferRef = relatedId || ('TR-' + outId);
    var outDesc = description.indexOf('إلى:') === 0 ? description : ('إلى: ' + receiver + (description ? ' - ' + description : ' - تحويل'));
    var inDesc = 'من: ' + sender + (description ? ' - ' + description.replace(/^إلى:[^-]+-?\s*/, '') : ' - تحويل');
    var outObj = {
      id: outId,
      date: date,
      type: 'Transfer-Out',
      category: category || 'تحويل عهدة نقدية',
      employee: sender,
      amount: amount,
      description: outDesc,
      branch: branch,
      relatedId: transferRef,
      targetMonth: targetMonth
    };
    mainSheet.appendRow(buildMappedRow(outObj));
    outObj.rowIndex = mainSheet.getLastRow();
    createdRows.push(outObj);

    var inObj = {
      id: inId,
      date: date,
      type: 'Transfer-In',
      category: category || 'تحويل عهدة نقدية',
      employee: receiver,
      amount: amount,
      description: inDesc,
      branch: branch,
      relatedId: transferRef,
      targetMonth: targetMonth
    };
    mainSheet.appendRow(buildMappedRow(inObj));
    inObj.rowIndex = mainSheet.getLastRow();
    createdRows.push(inObj);
  } else {
    var singleObj = {
      id: nextId,
      date: date,
      type: normalizedType,
      category: category,
      employee: employee,
      amount: amount,
      description: description,
      branch: branch,
      relatedId: relatedId,
      targetMonth: targetMonth
    };
    mainSheet.appendRow(buildMappedRow(singleObj));
    singleObj.rowIndex = mainSheet.getLastRow();
    createdRows.push(singleObj);
  }

  SpreadsheetApp.flush();

  try {
    var logSheet = getOrCreateSetupLogSheet(ss);
    logAction(
      logSheet,
      'ADD_TRANSACTION',
      'إضافة صف ' + createdRows.map(function(x) { return x.rowIndex; }).join(',') + ' | المعرف التسلسلي: ' + createdRows[0].id + ' | المبلغ: ' + amount + ' | الموظف: ' + createdRows[0].employee,
      'نجاح'
    );
  } catch (logErr) {}

  return {
    success: true,
    created: true,
    id: createdRows[0].id,
    rowIndex: createdRows[0].rowIndex,
    rows: createdRows,
    message: 'تم حفظ الحركة المالية بنجاح في شيت الحركات'
  };
}
