import React, { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { UserPlus, CheckCircle2, AlertCircle, Loader2, ShieldCheck, UserCheck, Search, Trash2, Key, Copy, Check, FileSpreadsheet, Lock, CalendarClock, X, Printer, Award } from 'lucide-react';
import { gasService } from '../services/gasService';
import { invalidateCanonicalData } from '../services/canonicalDataService';
import { EmployeeBalance } from '../types';
import { formatKWD } from '../utils/format';
import { exportReportToExcel } from '../utils/excelExport';
import { getKuwaitTodayISO, getKuwaitYearMonth, isSuspenseAccountName } from '../utils/kuwaitTime';
import { GOOGLE_APPS_SCRIPT_FULL_CODE } from '../utils/googleAppsScriptCode';
import VoucherModal, { VoucherData } from './VoucherModal';

interface EmployeeManagerProps {
  balances: EmployeeBalance[];
  onRefresh: () => void;
}

export default function EmployeeManager({ balances, onRefresh }: EmployeeManagerProps) {
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<{ type: 'success' | 'error', message: string } | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [copied, setCopied] = useState(false);

  // Voucher print state for clearance & custody certificates
  const [activeVoucher, setActiveVoucher] = useState<VoucherData | null>(null);
  const [isVoucherModalOpen, setIsVoucherModalOpen] = useState(false);

  // Month-end Cash Box Closing Modal state
  const [closingModal, setClosingModal] = useState<{
    isOpen: boolean;
    employeeName: string;
    bookBalance: number;
  }>({
    isOpen: false,
    employeeName: '',
    bookBalance: 0
  });

  const [closingMonth, setClosingMonth] = useState<string>(() => getKuwaitYearMonth());
  const [actualBalanceInput, setActualBalanceInput] = useState<string>('');
  const [closingNotes, setClosingNotes] = useState<string>('');
  const [isSavingClosing, setIsSavingClosing] = useState<boolean>(false);
  const [pendingDeleteEmployee, setPendingDeleteEmployee] = useState<string | null>(null);

  const handleSaveCashClosing = async () => {
    if (!closingModal.employeeName) return;
    setIsSavingClosing(true);

    const bookBal = closingModal.bookBalance;
    const actualBal = parseFloat(actualBalanceInput) || 0;
    const diff = actualBal - bookBal;

    let type: 'Expense' | 'Income' = 'Expense';
    const category = 'إغلاق وتصفية صندوق';
    let amount = Math.abs(diff);
    let statusText = '';

    if (diff < 0) {
      statusText = `[عجز صندوق: -${Math.abs(diff).toFixed(3)} د.ك]`;
      type = 'Expense';
    } else if (diff > 0) {
      statusText = `[زيادة صندوق: +${diff.toFixed(3)} د.ك]`;
      type = 'Income';
    } else {
      setStatus({
        type: 'success',
        message: `صندوق ${closingModal.employeeName} لشهر ${closingMonth} مطابق للرصيد الفعلي (${actualBal.toFixed(3)} د.ك) ولا توجد تسوية مالية مطلوبة`
      });
      setClosingModal({ isOpen: false, employeeName: '', bookBalance: 0 });
      setIsSavingClosing(false);
      return;
    }

    const description = `إغلاق وتصفية رصيد صندوق شهر ${closingMonth} - الرصيد الدفتري: ${bookBal.toFixed(3)} د.ك | الرصيد الفعلي المجرود: ${actualBal.toFixed(3)} د.ك ${statusText} ${closingNotes ? '- ملاحظات: ' + closingNotes : ''}`;

    const res = await gasService.addTransaction({
      date: getKuwaitTodayISO(),
      employee: closingModal.employeeName,
      branch: 'عام',
      category,
      amount,
      type,
      description,
      related_id: closingMonth
    });

    if (res.success) {
      invalidateCanonicalData();
      setStatus({
        type: 'success',
        message: `تم إغلاق وتصفية صندوق ${closingModal.employeeName} لشهر ${closingMonth} بنجاح بالرصيد الفعلي (${actualBal.toFixed(3)} د.ك)`
      });
      setClosingModal({ isOpen: false, employeeName: '', bookBalance: 0 });
      onRefresh();
    } else {
      setStatus({
        type: 'error',
        message: `حدث خطأ أثناء حفظ التصفية: ${res.error || 'خطأ غير معروف'}`
      });
    }
    setIsSavingClosing(false);
  };

  const gasScriptCode = GOOGLE_APPS_SCRIPT_FULL_CODE;

  const handleCopyCode = () => {
    navigator.clipboard.writeText(gasScriptCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 3000);
  };

  const filteredBalances = balances.filter(emp => 
    emp.name.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    
    setLoading(true);
    setStatus(null);
    
    const result = await gasService.addEmployee(name.trim());
    
    if (result.success) {
      invalidateCanonicalData();
      setStatus({ type: 'success', message: 'تم إضافة الموظف بنجاح إلى قاعدة البيانات' });
      setName('');
      onRefresh();
      setTimeout(() => setStatus(null), 3000);
    } else {
      setStatus({ type: 'error', message: result.error || 'حدث خطأ أثناء الإضافة' });
    }
    setLoading(false);
  };

  const handleConfirmDeleteEmployee = async () => {
    if (!pendingDeleteEmployee) return;
    const empName = pendingDeleteEmployee;
    setPendingDeleteEmployee(null);
    setLoading(true);
    setStatus(null);
    const res = await gasService.deleteEmployee(empName);
    if (res.success) {
      invalidateCanonicalData();
      setStatus({ type: 'success', message: `تم حذف الموظف (${empName}) بنجاح.` });
      onRefresh();
    } else {
      setStatus({ type: 'error', message: `تعذر حذف الموظف (${empName}): ${res.error || 'خطأ غير معروف'}` });
    }
    setLoading(false);
  };

  const handleExportEmployeeBalancesExcel = () => {
    const fileName = `كشف_أرصدة_العهد_والموظفين_${getKuwaitTodayISO()}`;
    
    const headers = [
      'اسم الموظف المسؤول / الحساب',
      'التصنيف',
      'رصيد العهدة النقدية (د.ك)',
      'حالة العهدة (المركز المالي)',
      'تاريخ التحديث'
    ];

    const rows = filteredBalances.map(emp => {
      const bal = typeof emp.balance === 'number' ? emp.balance : (parseFloat(emp.balance) || 0);
      const isSuspense = isSuspenseAccountName(emp.name);
      let statusText = 'عهدة متوازنة (صفر)';
      if (isSuspense) statusText = 'حساب وسيط / مقبوضات (خارج السيولة التشغيلية)';
      else if (bal > 0) statusText = 'رصيد متوفر بالصندوق';
      else if (bal < 0) statusText = 'مستحق للموظف (عجز تغذية)';

      return [
        emp.name,
        isSuspense ? 'حساب وسيط / تسوية' : 'عهدة موظف',
        bal,
        statusText,
        getKuwaitTodayISO()
      ];
    });

    const employeeOnly = filteredBalances.filter(e => !isSuspenseAccountName(e.name));
    const totalBalances = employeeOnly.reduce((acc, emp) => {
      const b = typeof emp.balance === 'number' ? emp.balance : (parseFloat(emp.balance) || 0);
      return acc + b;
    }, 0);

    exportReportToExcel({
      fileName,
      sheetName: 'أرصدة العهد المالي',
      reportTitle: 'كشف أرصدة العهد والذمم المالية للموظفين',
      subtitle: `عدد العهد: ${employeeOnly.length} | تاريخ التصدير: ${getKuwaitTodayISO()}`,
      summaryCards: [
        { label: 'صافي أرصدة العهد البشرية (د.ك)', value: formatKWD(totalBalances) },
        { label: 'إجمالي الحسابات المعروضة', value: `${filteredBalances.length} حساب` },
      ],
      headers,
      rows,
      totalsRow: [
        'المجموع الصافي للعهد البشرية',
        '-',
        totalBalances,
        totalBalances > 0 ? 'رصيد متوفر' : totalBalances < 0 ? 'صافي عجز مستحق للموظفين' : 'متوازن',
        '-'
      ]
    });
  };

  return (
    <div className="max-w-6xl mx-auto space-y-10 pb-12">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
        <div>
          <h2 className="text-4xl font-black text-gray-900 tracking-tight">إدارة الموظفين والعهد</h2>
          <p className="text-gray-500 mt-2 font-medium">إضافة موظفين جدد، متابعة صلاحياتهم، ومراقبة أرصدة العهد النشطة</p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={handleExportEmployeeBalancesExcel}
            className="flex items-center gap-2 px-5 py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-[2rem] font-bold text-xs transition-all shadow-sm cursor-pointer"
          >
            <FileSpreadsheet size={16} />
            تصدير كشف العهد (Excel)
          </button>
          <div className="flex items-center gap-4 bg-white px-6 py-3 rounded-[2rem] border border-gray-100 shadow-sm">
            <div className="p-2 bg-emerald-50 text-emerald-600 rounded-xl">
              <ShieldCheck size={20} />
            </div>
            <div>
              <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest">إجمالي المسجلين</p>
              <p className="text-xl font-black text-gray-900">{balances.length} موظف</p>
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-10">
        {/* Add Employee Form - Hero Style */}
        <div className="lg:col-span-1">
          <motion.div 
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            className="bg-white p-8 rounded-[2.5rem] border border-gray-100 shadow-2xl shadow-gray-200/40 space-y-8 sticky top-8"
          >
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-emerald-500 rounded-2xl flex items-center justify-center text-white shadow-lg shadow-emerald-500/20">
                <UserPlus size={24} />
              </div>
              <div>
                <h3 className="text-xl font-black text-gray-900">إضافة موظف</h3>
                <p className="text-xs font-bold text-gray-400">تسجيل عهدة جديدة</p>
              </div>
            </div>

            <form onSubmit={handleSubmit} className="space-y-6">
              <div className="space-y-2">
                <label className="text-xs font-black text-gray-400 uppercase tracking-widest px-1">الاسم الكامل للموظف</label>
                <input
                  type="text"
                  required
                  placeholder="مثال: محمد أحمد علي..."
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-5 py-4 bg-gray-50 border border-gray-100 rounded-2xl focus:ring-4 focus:ring-emerald-500/10 focus:border-emerald-500 outline-none transition-all font-bold text-gray-900 placeholder:text-gray-300"
                />
              </div>

              <AnimatePresence>
                {status && (
                  <motion.div 
                    initial={{ opacity: 0, scale: 0.95 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.95 }}
                    className={`p-4 rounded-2xl flex items-center gap-3 border ${
                      status.type === 'success' ? 'bg-emerald-50 text-emerald-800 border-emerald-100' : 'bg-red-50 text-red-800 border-red-100'
                    }`}
                  >
                    {status.type === 'success' ? <CheckCircle2 size={18} /> : <AlertCircle size={18} />}
                    <p className="text-xs font-black">{status.message}</p>
                  </motion.div>
                )}
              </AnimatePresence>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-4 bg-gray-900 text-white rounded-[2rem] font-black text-lg hover:bg-emerald-600 transition-all disabled:bg-gray-200 disabled:text-gray-400 flex items-center justify-center gap-3 shadow-xl shadow-gray-900/20 active:scale-95"
              >
                {loading ? <Loader2 size={24} className="animate-spin" /> : <UserPlus size={24} />}
                تأكيد الإضافة
              </button>
            </form>

            <div className="p-4 bg-gray-50 rounded-2xl border border-gray-100">
              <div className="flex gap-3 items-start">
                <AlertCircle size={16} className="text-amber-500 mt-0.5 shrink-0" />
                <p className="text-[10px] font-bold text-gray-500 leading-relaxed">
                  تنبيه: سيتم إنشاء ورقة عمل (Sheet) جديدة لهذا الموظف تلقائياً في النظام لمتابعة حركته المالية.
                </p>
              </div>
            </div>
          </motion.div>

          {/* Excel Users Database Instruction Guide */}
          <motion.div 
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1 }}
            className="mt-6 bg-slate-900 text-slate-100 p-8 rounded-[2.5rem] border border-slate-800 shadow-xl space-y-6"
          >
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-emerald-600 rounded-2xl flex items-center justify-center text-white shadow-lg">
                <Key size={24} />
              </div>
              <div>
                <h3 className="text-xl font-black text-white">ربط قاعدة بيانات Google Sheets</h3>
                <p className="text-xs font-bold text-slate-400">كود Google Apps Script المحدث (المصادقة عبر Firebase Auth)</p>
              </div>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              تتم إدارة الدخول والصلاحيات بشكل آمن عبر Firebase Auth مع التحقق من الصلاحيات، ويقتصر هذا الكود على تشغيل قراءة وكتابة بيانات الشيت وفحص الصحة (<code className="bg-slate-950 px-2 py-1 rounded text-emerald-400 font-bold">action=health</code>) دون تخزين كلمات مرور نصية.
            </p>

            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs font-black text-slate-400 px-1">
                <span>الكود المعتمد لـ Google Apps Script:</span>
                <button 
                  type="button"
                  onClick={handleCopyCode}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg transition-all active:scale-95 cursor-pointer"
                >
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                  {copied ? "تم النسخ!" : "نسخ الكود البرمجي"}
                </button>
              </div>

              <div className="relative">
                <pre className="bg-slate-950 p-4 rounded-2xl text-[10px] font-mono text-emerald-400 overflow-x-auto max-h-60 leading-relaxed border border-slate-800" dir="ltr">
                  {gasScriptCode}
                </pre>
              </div>
            </div>

            <div className="p-4 bg-emerald-500/5 rounded-2xl border border-emerald-500/10">
              <span className="text-[10px] font-bold text-emerald-400 leading-relaxed block">
                احتفظ بنسخة من السكريبت السابق قبل اللصق، ثم انشر إصداراً جديداً بصلاحية Execute as: Me و Who has access: Anyone وانسخ رابط /exec إلى الإعدادات.
              </span>
            </div>
          </motion.div>
        </div>

        {/* Employee List - Hero Style */}
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-white p-4 rounded-[2rem] border border-gray-100 shadow-sm flex items-center gap-4">
            <div className="p-3 bg-gray-50 text-gray-400 rounded-xl">
              <Search size={20} />
            </div>
            <input 
              type="text"
              placeholder="ابحث عن موظف بالاسم..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="flex-1 bg-transparent border-none outline-none font-bold text-gray-900 placeholder:text-gray-300"
            />
          </div>

          <div className="bg-white rounded-[2.5rem] border border-gray-100 shadow-2xl shadow-gray-200/40 overflow-hidden">
            {/* Print Only Official Letterhead */}
            <div className="print-only p-6 border-b-2 border-slate-900">
              <div className="flex justify-between items-start">
                <div className="space-y-1">
                  <h1 className="text-xl font-black text-slate-950">كشف بيان أرصدة العهد والمسؤولين المعتمدين</h1>
                  <p className="text-xs text-slate-600 font-bold">الإدارة المالية والمحاسبية — كشف تدقيق ومطابقة أرصدة الصناديق والعهد المالية</p>
                  <p className="text-[10px] text-slate-500 font-mono">AUTHORIZED CUSTODIANS & CASH BALANCES REGISTER</p>
                </div>
                <div className="text-left space-y-1 text-xs border border-slate-300 p-2.5 rounded-xl bg-slate-50 font-mono">
                  <div><span className="font-bold text-slate-500">تاريخ الكشف: </span><span className="font-black text-slate-900">{new Date().toLocaleDateString('ar-KW')}</span></div>
                  <div><span className="font-bold text-slate-500">إجمالي العهد: </span><span className="font-black text-slate-900">{balances.length} مسؤول</span></div>
                </div>
              </div>
            </div>

            <div className="p-8 border-b border-gray-50 flex items-center justify-between bg-gray-50/30 no-print">
              <div className="flex items-center gap-3">
                <div className="w-2 h-8 bg-emerald-500 rounded-full"></div>
                <h3 className="text-xl font-black text-gray-900">قائمة الموظفين المعتمدين</h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => window.print()}
                  className="px-4 py-2 bg-white border border-gray-300 hover:bg-gray-100 text-gray-900 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all shadow-sm cursor-pointer"
                >
                  <Printer size={14} />
                  طباعة الكشف المعتمد
                </button>
                <button
                  onClick={handleExportEmployeeBalancesExcel}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all shadow-sm cursor-pointer"
                >
                  <FileSpreadsheet size={14} />
                  تصدير إكسيل
                </button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-right">
                <thead>
                  <tr className="text-gray-400 text-xs font-black uppercase tracking-widest border-b border-gray-50">
                    <th className="px-8 py-6">الموظف</th>
                    <th className="px-8 py-6 no-print">حالة الحساب</th>
                    <th className="px-8 py-6">الرصيد التراكمي</th>
                    <th className="px-8 py-6 text-left no-print">إدارة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {filteredBalances.map((emp, i) => (
                    <tr key={i} className="hover:bg-gray-50/50 transition-all group">
                      <td className="px-8 py-6">
                        <div className="flex items-center gap-4">
                          <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center font-black text-lg group-hover:bg-emerald-500 group-hover:text-white transition-all">
                            {emp.name.charAt(0)}
                          </div>
                          <div className="flex flex-col">
                            <span className="font-black text-gray-900 text-lg">{emp.name}</span>
                            <span className="text-[10px] font-bold text-gray-400 uppercase tracking-tighter flex items-center gap-1">
                              <UserCheck size={10} />
                              هوية مالية نشطة
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="px-8 py-6 no-print">
                        <div className="inline-flex items-center gap-2 px-4 py-1.5 bg-emerald-50 text-emerald-600 rounded-xl text-[10px] font-black uppercase tracking-wider border border-emerald-100">
                          <CheckCircle2 size={12} />
                          حساب نشط
                        </div>
                      </td>
                      <td className="px-8 py-6">
                        <div className="flex flex-col">
                          <span className={`text-xl font-black font-mono ${emp.balance < 0 ? 'text-red-600' : emp.balance > 0 ? 'text-emerald-700' : 'text-slate-800'}`}>
                            {emp.balance.toFixed(3)} <span className="text-xs">د.ك</span>
                          </span>
                          <span className={`text-[10px] font-bold ${emp.balance > 0 ? 'text-emerald-600' : emp.balance < 0 ? 'text-rose-600' : 'text-slate-400'}`}>
                            {emp.balance > 0 ? 'رصيد متوفر بالصندوق' : emp.balance < 0 ? 'مستحق للموظف (عجز تغذية)' : 'عهدة متوازنة (صفر)'}
                          </span>
                        </div>
                      </td>
                      <td className="px-8 py-6 text-left no-print">
                        <div className="flex items-center gap-2 justify-end">
                          <button
                            onClick={() => {
                              setActiveVoucher({
                                voucherNo: `CLR-${new Date().toISOString().slice(0,10).replace(/-/g, '')}-${emp.name.replace(/\s+/g, '').slice(0, 4)}`,
                                voucherType: emp.balance >= 0 ? 'Receipt' : 'Payment',
                                date: new Date().toISOString().split('T')[0],
                                amount: Math.abs(emp.balance),
                                beneficiary: emp.balance < 0 ? emp.name : 'الشركة / الخزينة العامة',
                                payer: emp.balance >= 0 ? emp.name : 'الشركة / الخزينة العامة',
                                employee: emp.name,
                                branch: 'كافة الفروع والعمليات',
                                category: 'تسوية وإخلاء طرف عهدة مالية',
                                description: `محضر براءة ذمة واستلام وتسليم عهدة نقدية للموظف: ${emp.name} - الرصيد الحالي المسجل بالمنظومة: ${emp.balance.toFixed(3)} د.ك (${emp.balance >= 0 ? 'متبقي لدى الموظف ويجب توريده للخزينة' : 'مستحق للموظف واجب الصرف'})`,
                                paymentMethod: 'Cash'
                              });
                              setIsVoucherModalOpen(true);
                            }}
                            className="px-3 py-1.5 bg-indigo-50 text-indigo-700 hover:bg-indigo-600 hover:text-white rounded-xl text-xs font-bold border border-indigo-200 transition-all flex items-center gap-1.5 shadow-sm cursor-pointer"
                            title="طباعة محضر براءة ذمة وتسليم عهدة نقدية رسمية"
                          >
                            <Award size={14} />
                            <span>براءة ذمة</span>
                          </button>

                          <button
                            onClick={() => {
                              setClosingModal({
                                isOpen: true,
                                employeeName: emp.name,
                                bookBalance: emp.balance
                              });
                              setActualBalanceInput(emp.balance.toFixed(3));
                              setClosingNotes('');
                            }}
                            className="px-3 py-1.5 bg-teal-50 text-teal-700 hover:bg-teal-600 hover:text-white rounded-xl text-xs font-bold border border-teal-200 transition-all flex items-center gap-1.5 shadow-sm cursor-pointer"
                            title="إغلاق وتصفية رصيد الصندوق بنهاية الشهر بالرصيد الفعلي المجرود"
                          >
                            <Lock size={14} />
                            <span>إغلاق الشهر</span>
                          </button>

                          <button 
                            type="button"
                            onClick={() => setPendingDeleteEmployee(emp.name)}
                            className="p-2 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-xl transition-all cursor-pointer"
                            title="حذف الموظف"
                          >
                            <Trash2 size={18} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {filteredBalances.length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-8 py-20 text-center text-gray-400">
                        <div className="flex flex-col items-center gap-4">
                          <Search size={48} className="opacity-10" />
                          <p className="font-bold text-lg italic">لا توجد نتائج مطابقة للبحث</p>
                        </div>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Printable Signatures Block */}
            <div className="print-signatures-block p-6 mt-4 border-t-2 border-dashed border-gray-300">
              <div className="print-signature-box">
                <span className="block font-black text-xs text-gray-900">إعداد / أمين الصندوق المالي</span>
                <p className="text-[10px] text-gray-500 mt-0.5">التوقيع والتاريخ</p>
                <div className="print-signature-line">اسم الموظف: ....................</div>
              </div>
              <div className="print-signature-box">
                <span className="block font-black text-xs text-gray-900">مراجعة وتدقيق جرد العهد</span>
                <p className="text-[10px] text-gray-500 mt-0.5">التوقيع والتاريخ</p>
                <div className="print-signature-line">المراجع المالي: ....................</div>
              </div>
              <div className="print-signature-box">
                <span className="block font-black text-xs text-gray-900">اعتماد أرصدة الصناديق</span>
                <p className="text-[10px] text-gray-500 mt-0.5">مدير الإدارة المالية / الكفيل</p>
                <div className="print-signature-line">التوقيع والختم: ....................</div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Month-End Cash Box Closing Modal */}
      <AnimatePresence>
        {closingModal.isOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-3xl max-w-lg w-full p-8 shadow-2xl border border-slate-100 space-y-6"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-4">
                <div className="flex items-center gap-3">
                  <div className="p-3 bg-teal-50 text-teal-700 rounded-2xl">
                    <Lock size={24} />
                  </div>
                  <div>
                    <h3 className="font-black text-xl text-slate-900">إغلاق وتصفية الصندوق بنهاية الشهر</h3>
                    <p className="text-xs text-slate-500 font-bold">تسوية صندوق: <span className="text-teal-700 font-black">{closingModal.employeeName}</span></p>
                  </div>
                </div>
                <button
                  onClick={() => setClosingModal({ isOpen: false, employeeName: '', bookBalance: 0 })}
                  className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-xl transition-all"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-bold text-slate-500 mb-1.5 flex items-center gap-1.5">
                    <CalendarClock size={14} />
                    الشهر المستهدف للتصفية
                  </label>
                  <input
                    type="month"
                    value={closingMonth}
                    onChange={(e) => setClosingMonth(e.target.value)}
                    className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl font-bold text-slate-900 outline-none focus:ring-2 focus:ring-teal-500"
                  />
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="p-4 bg-slate-50 rounded-2xl border border-slate-100">
                    <span className="text-xs font-bold text-slate-500 block mb-1">الرصيد الدفتري بالنظام</span>
                    <span className="text-xl font-black font-mono text-slate-800">{closingModal.bookBalance.toFixed(3)} د.ك</span>
                  </div>
                  
                  <div className="p-4 bg-teal-50/60 rounded-2xl border border-teal-100">
                    <label className="text-xs font-bold text-teal-800 block mb-1">الرصيد الفعلي المجرود</label>
                    <input
                      type="number"
                      step="0.001"
                      placeholder="0.000"
                      value={actualBalanceInput}
                      onChange={(e) => setActualBalanceInput(e.target.value)}
                      className="w-full bg-white px-3 py-1.5 border border-teal-200 rounded-xl font-mono font-black text-lg text-teal-900 outline-none focus:ring-2 focus:ring-teal-500"
                    />
                  </div>
                </div>

                {/* Live Math Difference Calculation */}
                {(() => {
                  const actual = parseFloat(actualBalanceInput) || 0;
                  const diff = actual - closingModal.bookBalance;
                  return (
                    <div className={`p-4 rounded-2xl border flex items-center justify-between text-xs font-bold ${
                      diff < 0 ? 'bg-rose-50 border-rose-200 text-rose-800' :
                      diff > 0 ? 'bg-amber-50 border-amber-200 text-amber-800' :
                      'bg-emerald-50 border-emerald-200 text-emerald-800'
                    }`}>
                      <span>نتيجة المطابقة:</span>
                      <span className="text-sm font-black font-mono">
                        {diff === 0 ? 'مطابق 100% (لا يوجد عجز/زيادة)' :
                         diff < 0 ? `عجز بالصندوق: ${Math.abs(diff).toFixed(3)} د.ك` :
                         `زيادة بالصندوق: ${diff.toFixed(3)} د.ك`}
                      </span>
                    </div>
                  );
                })()}

                <div>
                  <label className="block text-xs font-bold text-slate-500 mb-1.5">ملاحظات التصفية (اختياري)</label>
                  <textarea
                    rows={2}
                    value={closingNotes}
                    onChange={(e) => setClosingNotes(e.target.value)}
                    placeholder="مثل: تم استلام المتبقي نقدياً أو ترحيل الفارق لشهر قادم..."
                    className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-medium text-slate-800 outline-none focus:ring-2 focus:ring-teal-500 resize-none"
                  />
                </div>
              </div>

              <div className="flex items-center gap-3 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setClosingModal({ isOpen: false, employeeName: '', bookBalance: 0 })}
                  className="flex-1 py-3 bg-slate-100 text-slate-700 rounded-2xl font-bold text-xs hover:bg-slate-200 transition-all cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="button"
                  disabled={isSavingClosing}
                  onClick={handleSaveCashClosing}
                  className="flex-1 py-3 bg-teal-600 text-white rounded-2xl font-black text-xs hover:bg-teal-700 transition-all shadow-lg shadow-teal-600/20 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {isSavingClosing ? <Loader2 size={16} className="animate-spin" /> : <Lock size={16} />}
                  <span>اعتماد وإغلاق الصندوق</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Guarded Employee Delete Confirmation Modal */}
      <AnimatePresence>
        {pendingDeleteEmployee && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-rose-200 space-y-5"
            >
              <div className="flex items-start gap-3">
                <div className="p-2.5 bg-rose-100 text-rose-700 rounded-2xl shrink-0">
                  <AlertCircle size={22} />
                </div>
                <div className="space-y-1">
                  <h3 className="text-base font-black text-slate-900">تأكيد حذف الموظف / العهدة</h3>
                  <p className="text-xs font-medium text-slate-600 leading-relaxed">
                    هل أنت متأكد من حذف <strong className="text-rose-700">{pendingDeleteEmployee}</strong>؟ سيؤدي هذا الإجراء إلى حذف ورقة العمل المرتبطة بهذا الحساب.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setPendingDeleteEmployee(null)}
                  className="flex-1 min-h-[42px] bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-bold text-xs cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDeleteEmployee}
                  className="flex-1 min-h-[42px] bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-black text-xs cursor-pointer"
                >
                  تأكيد الحذف النهائي
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Official Voucher Print Modal */}
      <VoucherModal
        isOpen={isVoucherModalOpen}
        onClose={() => setIsVoucherModalOpen(false)}
        voucher={activeVoucher}
      />
    </div>
  );
}
