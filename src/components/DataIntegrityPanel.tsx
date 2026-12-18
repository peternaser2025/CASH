import React, { useState, useEffect } from 'react';
import { 
  ShieldCheck, 
  Scale, 
  History, 
  FileCode2, 
  Download, 
  Upload, 
  RefreshCw, 
  CheckCircle2, 
  AlertTriangle, 
  XCircle, 
  PlusCircle, 
  Edit3, 
  Trash2, 
  Play, 
  Database, 
  Search, 
  FileSpreadsheet, 
  UploadCloud 
} from 'lucide-react';
import * as xlsx from 'xlsx';
import { apiService } from '../services/apiService';
import { normalizeExcelDate } from '../utils/format';
import { SafeStorage } from '../utils/dataSafety';

export default function DataIntegrityPanel() {
  const [activeTab, setActiveTab] = useState<'reconciliation' | 'audit' | 'diagnostics' | 'backups' | 'excel-import'>('reconciliation');

  // 0. Excel Upload State
  const [excelUploading, setExcelUploading] = useState(false);
  const [excelParsedRows, setExcelParsedRows] = useState<any[]>([]);
  const [excelFileName, setExcelFileName] = useState<string>('');
  const [excelUploadResult, setExcelUploadResult] = useState<any>(null);

  // 1. Reconciliation State
  const [reconciliationReport, setReconciliationReport] = useState<any>(null);
  const [reconciliationLoading, setReconciliationLoading] = useState(false);
  const [reconciliationError, setReconciliationError] = useState<string | null>(null);
  const [reconcileActionLoading, setReconcileActionLoading] = useState(false);

  // 2. Audit Trail State
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditActionFilter, setAuditActionFilter] = useState<string>('all');
  const [auditSearchQuery, setAuditSearchQuery] = useState<string>('');

  // 3. Diagnostics State
  const [diagnosticData, setDiagnosticData] = useState<any>(null);
  const [diagnosticLoading, setDiagnosticLoading] = useState(false);
  const [diagnosticError, setDiagnosticError] = useState<string | null>(null);

  // Status Toast/Banner
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  const showStatus = (type: 'success' | 'error' | 'info', text: string) => {
    setStatusMessage({ type, text });
    setTimeout(() => setStatusMessage(null), 5000);
  };

  // Load Reconciliation
  const loadReconciliation = async () => {
    setReconciliationLoading(true);
    setReconciliationError(null);
    try {
      const data = await apiService.getReconciliation();
      setReconciliationReport(data);
    } catch (err: any) {
      console.error('Error fetching reconciliation:', err);
      const msg = err?.message || 'تعذر تحميل تقرير المطابقة المحاسبية من الخادم';
      setReconciliationError(msg);
      showStatus('error', msg);
    } finally {
      setReconciliationLoading(false);
    }
  };

  // Run Auto-Reconciliation Action
  const handleRunAutoReconcile = async () => {
    if (!window.confirm('هل تود مطابقة أرصدة كافة الموظفين تلقائياً مع مجموع حركاتهم الفعلية وتسجيل حركة تدقيق؟')) {
      return;
    }
    setReconcileActionLoading(true);
    try {
      const res = await apiService.reconcileAll();
      if (res.success) {
        setReconciliationReport(res.report);
        setReconciliationError(null);
        showStatus('success', 'تمت المطابقة المحاسبية بنجاح وإعادة التوازن لكافة السجلات!');
        loadAuditLogs();
      } else {
        showStatus('error', res.error || 'فشلت عملية المطابقة');
      }
    } catch (err: any) {
      showStatus('error', err.message || 'خطأ في الاتصال بالخادم');
    } finally {
      setReconcileActionLoading(false);
    }
  };

  // Load Audit Logs
  const loadAuditLogs = async () => {
    setAuditLoading(true);
    setAuditError(null);
    try {
      const logs = await apiService.getAuditLogs({ limit: 100 });
      setAuditLogs(logs);
    } catch (err: any) {
      console.error('Error loading audit logs:', err);
      const msg = err?.message || 'تعذر تحميل سجل تتبّع التعديلات من الخادم';
      setAuditError(msg);
      showStatus('error', msg);
    } finally {
      setAuditLoading(false);
    }
  };

  // Run Diagnostics Tests
  const runDiagnostics = async () => {
    setDiagnosticLoading(true);
    setDiagnosticError(null);
    try {
      const diag = await apiService.getTestSuiteDiagnostic();
      setDiagnosticData(diag);
    } catch (err: any) {
      const msg = err?.message || 'فشل تشغيل فحص الدقة الحسابية';
      setDiagnosticError(msg);
      showStatus('error', msg);
    } finally {
      setDiagnosticLoading(false);
    }
  };

  useEffect(() => {
    loadReconciliation();
    loadAuditLogs();
    runDiagnostics();
  }, []);

  // Filtered Audit Logs
  const filteredAuditLogs = auditLogs.filter(log => {
    if (auditActionFilter !== 'all' && log.action !== auditActionFilter) return false;
    if (auditSearchQuery) {
      const q = auditSearchQuery.toLowerCase();
      const matchActor = log.actor?.toLowerCase().includes(q);
      const matchDesc = log.description?.toLowerCase().includes(q);
      const matchId = log.entityId?.toLowerCase().includes(q);
      return matchActor || matchDesc || matchId;
    }
    return true;
  });

  return (
    <div className="space-y-6 sm:space-y-8 max-w-7xl mx-auto pb-12 sm:pb-16 min-w-0">
      {/* Top Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-gradient-to-l from-slate-900 via-indigo-950 to-slate-900 p-5 sm:p-8 rounded-2xl sm:rounded-3xl text-white shadow-xl">
        <div className="space-y-2 min-w-0">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-indigo-500/20 text-indigo-300 text-xs font-black border border-indigo-500/30">
            <ShieldCheck size={14} className="shrink-0" />
            <span>نظام التحقق المالي والرقابة المحاسبية</span>
          </div>
          <h1 className="fluid-section-title font-black tracking-tight">سلامة البيانات والمطابقة وسجل التغييرات</h1>
          <p className="text-slate-300 text-xs sm:text-sm font-medium leading-relaxed">
            Single Source of Truth، دقة الأرقام بالفلس، المطابقة الدورية، وتتبّع سجل التعديلات
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            onClick={() => {
              loadReconciliation();
              loadAuditLogs();
              runDiagnostics();
            }}
            className="min-h-[42px] flex items-center justify-center gap-2 px-5 py-2.5 bg-white/10 hover:bg-white/20 border border-white/10 rounded-2xl font-bold text-xs transition-all cursor-pointer text-white whitespace-nowrap"
          >
            <RefreshCw size={16} className={reconciliationLoading || auditLoading ? 'animate-spin' : ''} />
            تحديث شامل
          </button>
        </div>
      </div>

      {/* Status Notification Banner */}
      {statusMessage && (
        <div className={`p-4 rounded-2xl font-bold text-sm flex items-center justify-between gap-3 border ${
          statusMessage.type === 'success' 
            ? 'bg-emerald-50 text-emerald-800 border-emerald-200' 
            : statusMessage.type === 'error' 
            ? 'bg-rose-50 text-rose-800 border-rose-200' 
            : 'bg-blue-50 text-blue-800 border-blue-200'
        }`}>
          <div className="flex items-center gap-2 min-w-0">
            {statusMessage.type === 'success' ? <CheckCircle2 size={18} className="shrink-0" /> : <AlertTriangle size={18} className="shrink-0" />}
            <span className="leading-relaxed">{statusMessage.text}</span>
          </div>
        </div>
      )}

      {/* Tabs Bar */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 p-1.5 bg-gray-100 rounded-2xl border border-gray-200">
        {[
          { id: 'reconciliation', label: 'المطابقة المحاسبية (Reconciliation)', icon: Scale },
          { id: 'excel-import', label: 'رفع شيت الإكسيل بنفس الترتيب (Supabase)', icon: FileSpreadsheet },
          { id: 'audit', label: 'سجل تتبّع التعديلات (Audit Trail)', icon: History },
          { id: 'diagnostics', label: 'فحوصات الدقة واختبارات النظام', icon: FileCode2 },
          { id: 'backups', label: 'النسخ الاحتياطي والأمان', icon: Database }
        ].map(tab => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`w-full min-w-0 min-h-[44px] flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl font-black text-xs text-center whitespace-normal leading-snug transition-all cursor-pointer ${
                isActive 
                  ? 'bg-white text-indigo-950 shadow-md border border-gray-200' 
                  : 'text-gray-500 hover:text-gray-900 hover:bg-white/50'
              }`}
            >
              <Icon size={16} className={`shrink-0 ${isActive ? 'text-indigo-600' : 'text-gray-400'}`} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: Reconciliation Check */}
      {activeTab === 'reconciliation' && (
        <div className="space-y-6">
          {/* Summary Metric Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
            <div className="p-4 sm:p-6 bg-white rounded-2xl sm:rounded-3xl border border-gray-100 shadow-sm min-w-0">
              <span className="text-xs font-black text-gray-400 block mb-1">حالة توازن النظام المالي</span>
              {reconciliationLoading && !reconciliationReport ? (
                <div className="flex items-center gap-3 mt-2">
                  <div className="w-10 h-10 bg-gray-100 rounded-2xl animate-pulse shrink-0"></div>
                  <div className="space-y-1.5 flex-1">
                    <div className="h-5 bg-gray-100 rounded w-36 animate-pulse"></div>
                    <div className="h-3.5 bg-gray-100 rounded w-28 animate-pulse"></div>
                  </div>
                </div>
              ) : reconciliationError || !reconciliationReport ? (
                <div className="flex items-center justify-between gap-3 mt-1">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="p-3 bg-rose-50 text-rose-600 rounded-2xl shrink-0">
                      <AlertTriangle size={24} />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-base sm:text-lg font-black text-rose-700">تعذر تحميل تقرير المطابقة</h3>
                      <p className="text-xs text-rose-600 font-bold break-words">{reconciliationError || 'لم يتم استلام بيانات المطابقة'}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={loadReconciliation}
                    className="min-h-[38px] px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-black shrink-0 cursor-pointer"
                  >
                    إعادة المحاولة
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-3">
                  {reconciliationReport.isSystemBalanced ? (
                    <>
                      <div className="p-3 bg-emerald-50 text-emerald-600 rounded-2xl shrink-0">
                        <CheckCircle2 size={24} />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-lg sm:text-xl font-black text-emerald-700">متطابق وموزون 100%</h3>
                        <p className="text-xs text-gray-500 font-bold">لا يوجد أي انحراف بالفلس</p>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="p-3 bg-rose-50 text-rose-600 rounded-2xl shrink-0">
                        <AlertTriangle size={24} />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-lg sm:text-xl font-black text-rose-700">يوجد فرق محاسبي</h3>
                        <p className="text-xs text-rose-600 font-bold">
                          إجمالي الفرق: <span className="bidi-ltr">{reconciliationReport.totalDiscrepancyKWD?.toFixed(3) || '0.000'}</span> د.ك
                        </p>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>

            <div className="p-4 sm:p-6 bg-white rounded-2xl sm:rounded-3xl border border-gray-100 shadow-sm min-w-0">
              <span className="text-xs font-black text-gray-400 block mb-1">المعاملات التي تم تدقيقها</span>
              {reconciliationLoading && !reconciliationReport ? (
                <div className="h-9 w-24 bg-gray-100 rounded-xl animate-pulse my-1"></div>
              ) : (
                <h3 className="fluid-kpi-lg font-black text-gray-900 bidi-ltr">
                  {reconciliationError || !reconciliationReport ? '—' : reconciliationReport.totalTransactionsEvaluated}
                </h3>
              )}
              <p className="text-xs text-gray-500 font-bold mt-1">
                {reconciliationError ? 'تعذر التحقق من عدد الحركات' : 'حركات مالية مسجلة وموثقة في السيرفر'}
              </p>
            </div>

            <div className="sm:col-span-2 lg:col-span-1 p-4 sm:p-6 bg-white rounded-2xl sm:rounded-3xl border border-gray-100 shadow-sm flex flex-col justify-between min-w-0">
              <div>
                <span className="text-xs font-black text-gray-400 block mb-1">التسوية التلقائية للمنظومة</span>
                <p className="text-xs text-gray-500 font-medium leading-relaxed">مزامنة الأرصدة المخزنة فوراً مع ناتج الحركات الحسابي الدقيق</p>
              </div>
              <button
                onClick={handleRunAutoReconcile}
                disabled={reconcileActionLoading || reconciliationLoading || Boolean(reconciliationError) || !reconciliationReport}
                className="mt-3 w-full min-h-[42px] py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs transition-all shadow-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw size={14} className={reconcileActionLoading ? 'animate-spin' : ''} />
                إجراء تسوية ومطابقة فورية
              </button>
            </div>
          </div>

          {/* Reconciliation Table */}
          <div className="bg-white rounded-2xl sm:rounded-3xl border border-gray-100 shadow-sm overflow-hidden">
            <div className="p-4 sm:p-6 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="font-black text-gray-900 text-base sm:text-lg">جدول المطابقة المحاسبية التفصيلي للعهد</h3>
                <p className="text-xs text-gray-500 font-medium mt-0.5">
                  مقارنة الرصيد المحسوب من واقع الحركات بالفلس مقابل الرصيد الدفتري المخزن
                </p>
              </div>
              <span className="text-xs text-gray-400 font-mono whitespace-nowrap">
                آخر فحص: <span className="bidi-ltr">{reconciliationReport?.timestamp ? new Date(reconciliationReport.timestamp).toLocaleTimeString('ar-KW') : '—'}</span>
              </span>
            </div>

            <div className="overflow-x-auto max-w-full">
              <table className="w-full text-right border-collapse sticky-table">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-100 text-xs font-black text-gray-500">
                    <th className="py-3.5 px-4 sm:px-6 whitespace-nowrap sticky-th bg-gray-50">المسؤول / أمين العهدة</th>
                    <th className="py-3.5 px-4 sm:px-6 whitespace-nowrap sticky-th bg-gray-50">إجمالي التوريدات (+)</th>
                    <th className="py-3.5 px-4 sm:px-6 whitespace-nowrap sticky-th bg-gray-50">إجمالي المصروفات (-)</th>
                    <th className="py-3.5 px-4 sm:px-6 whitespace-nowrap sticky-th bg-gray-50">الرصيد المحسوب (د.ك)</th>
                    <th className="py-3.5 px-4 sm:px-6 whitespace-nowrap sticky-th bg-gray-50">الرصيد المخزن (د.ك)</th>
                    <th className="py-3.5 px-4 sm:px-6 whitespace-nowrap sticky-th bg-gray-50">الفرق (Discrepancy)</th>
                    <th className="py-3.5 px-4 sm:px-6 whitespace-nowrap sticky-th bg-gray-50">الحالة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 text-xs sm:text-sm font-medium">
                  {reconciliationLoading && !reconciliationReport ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-gray-400 font-bold">
                        جاري جلب بيانات المطابقة المحاسبية...
                      </td>
                    </tr>
                  ) : reconciliationError ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center">
                        <div className="inline-flex flex-col items-center gap-3 text-rose-700 font-bold">
                          <span>{reconciliationError}</span>
                          <button
                            type="button"
                            onClick={loadReconciliation}
                            className="min-h-[38px] px-4 py-1.5 bg-rose-600 text-white rounded-xl text-xs font-black cursor-pointer"
                          >
                            إعادة المحاولة
                          </button>
                        </div>
                      </td>
                    </tr>
                  ) : !reconciliationReport?.items?.length ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-gray-400 font-bold">
                        لا توجد سجلات مطابقة معروضة حالياً.
                      </td>
                    </tr>
                  ) : (
                    reconciliationReport.items.map((item: any) => {
                      const isBalanced = item.status === 'balanced';
                      return (
                        <tr key={item.id} className="hover:bg-gray-50/50 transition-colors">
                          <td className="py-3.5 px-4 sm:px-6 font-black text-gray-900 whitespace-normal min-w-[140px]">{item.name}</td>
                          <td className="py-3.5 px-4 sm:px-6 text-emerald-600 font-mono whitespace-nowrap"><span className="bidi-ltr">{item.totalIncomeFils ? (item.totalIncomeFils / 1000).toFixed(3) : '0.000'}</span> د.ك</td>
                          <td className="py-3.5 px-4 sm:px-6 text-rose-600 font-mono whitespace-nowrap"><span className="bidi-ltr">{item.totalExpenseFils ? (item.totalExpenseFils / 1000).toFixed(3) : '0.000'}</span> د.ك</td>
                          <td className="py-3.5 px-4 sm:px-6 font-mono font-bold text-slate-900 whitespace-nowrap"><span className="bidi-ltr">{item.calculatedBalanceKWD.toFixed(3)}</span> د.ك</td>
                          <td className="py-3.5 px-4 sm:px-6 font-mono font-bold text-slate-700 whitespace-nowrap"><span className="bidi-ltr">{item.storedBalanceKWD.toFixed(3)}</span> د.ك</td>
                          <td className={`py-3.5 px-4 sm:px-6 font-mono font-bold whitespace-nowrap ${item.discrepancyFils === 0 ? 'text-gray-400' : 'text-rose-600'}`}>
                            <span className="bidi-ltr">{item.discrepancyKWD.toFixed(3)}</span> د.ك
                          </td>
                          <td className="py-3.5 px-4 sm:px-6 whitespace-nowrap">
                            {isBalanced ? (
                              <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-50 text-emerald-700 rounded-full text-xs font-black border border-emerald-200 whitespace-nowrap">
                                <CheckCircle2 size={12} />
                                مطابق تماماً
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-rose-50 text-rose-700 rounded-full text-xs font-black border border-rose-200 whitespace-nowrap">
                                <AlertTriangle size={12} />
                                يوجد فرق
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Audit Trail */}
      {activeTab === 'audit' && (
        <div className="space-y-6">
          {/* Audit Filter Controls */}
          <div className="bg-white p-4 sm:p-6 rounded-2xl sm:rounded-3xl border border-gray-100 shadow-sm flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4">
            <div className="relative w-full lg:w-96 min-w-0">
              <Search className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" size={18} />
              <input
                type="text"
                value={auditSearchQuery}
                onChange={e => setAuditSearchQuery(e.target.value)}
                placeholder="بحث في سجل التعديلات بالوصف أو الفاعل..."
                className="w-full min-h-[42px] pr-11 pl-4 py-2.5 bg-gray-50 border border-gray-200 rounded-2xl text-xs font-bold text-gray-800 focus:outline-none focus:border-indigo-500 transition-all"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
              <span className="text-xs font-bold text-gray-400 ml-1 whitespace-nowrap">الإجراء:</span>
              {[
                { id: 'all', label: 'الكل' },
                { id: 'CREATE', label: 'إضافة (+)' },
                { id: 'UPDATE', label: 'تعديل (✎)' },
                { id: 'DELETE', label: 'حذف (🗑)' },
                { id: 'RECONCILE', label: 'تسوية (⚖)' }
              ].map(f => (
                <button
                  key={f.id}
                  onClick={() => setAuditActionFilter(f.id)}
                  className={`min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-black transition-all cursor-pointer whitespace-nowrap ${
                    auditActionFilter === f.id 
                      ? 'bg-slate-900 text-white' 
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {/* Audit Logs List */}
          <div className="bg-white rounded-2xl sm:rounded-3xl border border-gray-100 shadow-sm overflow-hidden">
            <div className="p-4 sm:p-6 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="font-black text-gray-900 text-base sm:text-lg">سجل تتبّع العمليات المالية التاريخي</h3>
                <p className="text-xs text-gray-500 font-medium mt-0.5">
                  توثيق دقيق لكل عملية إضافة، تعديل، حذف، أو تسوية جرت في المنظومة
                </p>
              </div>
              <span className="text-xs font-bold text-indigo-600 bg-indigo-50 px-3 py-1 rounded-full whitespace-nowrap shrink-0">
                <span className="bidi-ltr">{filteredAuditLogs.length}</span> سجل تاريخي
              </span>
            </div>

            {auditLoading ? (
              <div className="p-8 space-y-3">
                {[1, 2, 3].map(i => (
                  <div key={i} className="h-16 bg-gray-100 rounded-2xl animate-pulse" />
                ))}
              </div>
            ) : auditError ? (
              <div className="p-10 text-center space-y-3">
                <p className="text-rose-700 font-black text-sm">{auditError}</p>
                <button
                  type="button"
                  onClick={loadAuditLogs}
                  className="min-h-[40px] px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-black cursor-pointer inline-flex items-center gap-2"
                >
                  <RefreshCw size={14} />
                  <span>إعادة محاولة التحميل</span>
                </button>
              </div>
            ) : filteredAuditLogs.length === 0 ? (
              <div className="p-12 text-center text-gray-400 font-bold">
                {auditLogs.length === 0
                  ? 'لا توجد سجلات تتبّع مسجلة بعد.'
                  : 'لا توجد سجلات تتبّع تطابق معايير البحث الحالية.'}
              </div>
            ) : (
              <div className="divide-y divide-gray-100">
                {filteredAuditLogs.map(log => {
                  let badgeColor = 'bg-gray-100 text-gray-700';
                  let Icon = Edit3;

                  if (log.action === 'CREATE') {
                    badgeColor = 'bg-emerald-50 text-emerald-700 border-emerald-200';
                    Icon = PlusCircle;
                  } else if (log.action === 'UPDATE') {
                    badgeColor = 'bg-blue-50 text-blue-700 border-blue-200';
                    Icon = Edit3;
                  } else if (log.action === 'DELETE') {
                    badgeColor = 'bg-rose-50 text-rose-700 border-rose-200';
                    Icon = Trash2;
                  } else if (log.action === 'RECONCILE') {
                    badgeColor = 'bg-indigo-50 text-indigo-700 border-indigo-200';
                    Icon = Scale;
                  }

                  return (
                    <div key={log.id} className="p-4 sm:p-6 hover:bg-gray-50/50 transition-all flex flex-col md:flex-row md:items-center justify-between gap-4">
                      <div className="flex items-start gap-3.5 sm:gap-4 min-w-0">
                        <div className={`p-3 rounded-2xl border shrink-0 ${badgeColor}`}>
                          <Icon size={18} />
                        </div>
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`text-[10px] font-black px-2 py-0.5 rounded-md border uppercase ${badgeColor}`}>
                              {log.action}
                            </span>
                            <span className="text-xs font-black text-gray-500 bg-gray-100 px-2 py-0.5 rounded-md">
                              {log.entityType}
                            </span>
                            <span className="text-xs font-black text-gray-800">بواسطة: {log.actor}</span>
                          </div>
                          <p className="text-sm font-bold text-gray-900 break-words leading-relaxed">{log.description}</p>
                        </div>
                      </div>

                      <div className="text-right md:text-left font-mono text-xs text-gray-400 whitespace-nowrap shrink-0">
                        <span className="bidi-ltr">{new Date(log.timestamp).toLocaleString('ar-KW')}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Diagnostics & Tests */}
      {activeTab === 'diagnostics' && (
        <div className="space-y-6">
          <div className="bg-white p-4 sm:p-6 lg:p-8 rounded-2xl sm:rounded-3xl border border-gray-100 shadow-sm space-y-6">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-gray-100 pb-6">
              <div className="min-w-0">
                <h3 className="fluid-section-title font-black text-gray-900">فحوصات الدقة الحسابية واختبارات الوحدة (Unit Tests)</h3>
                <p className="text-xs text-gray-500 font-medium mt-1 leading-relaxed">
                  التحقق من تفادي خطأ IEEE-754 (0.1 + 0.2)، وقواعد التحقق من الصحة عبر Zod، وتوازن السجلات
                </p>
              </div>
              <button
                onClick={runDiagnostics}
                disabled={diagnosticLoading}
                className="min-h-[42px] flex items-center justify-center gap-2 px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-2xl font-bold text-xs transition-all shadow-md cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Play size={14} className={diagnosticLoading ? 'animate-spin' : ''} />
                إعادة تشغيل الاختبارات الآلية
              </button>
            </div>

            {diagnosticLoading ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {[1, 2, 3, 4].map(i => (
                  <div key={i} className="h-20 bg-gray-100 rounded-2xl animate-pulse" />
                ))}
              </div>
            ) : diagnosticError ? (
              <div className="p-6 bg-rose-50 border border-rose-200 rounded-2xl text-center space-y-3">
                <p className="text-rose-800 font-black text-sm">{diagnosticError}</p>
                <button
                  type="button"
                  onClick={runDiagnostics}
                  className="min-h-[40px] px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-black cursor-pointer inline-flex items-center gap-2"
                >
                  <RefreshCw size={14} />
                  <span>إعادة تشغيل الفحص</span>
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {diagnosticData?.tests?.map((t: any, idx: number) => (
                  <div key={idx} className="p-4 sm:p-5 bg-gray-50/70 rounded-2xl border border-gray-200 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className={`p-2 rounded-xl shrink-0 ${t.passed ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}`}>
                        {t.passed ? <CheckCircle2 size={18} /> : <XCircle size={18} />}
                      </div>
                      <div className="min-w-0">
                        <h4 className="text-sm font-black text-gray-800 break-words">{t.name}</h4>
                        <p className="text-xs text-gray-500 font-medium">{t.passed ? 'النتيجة صحيحة ومطابقة للمعايير' : 'فشل الاختبار'}</p>
                      </div>
                    </div>
                    <span className={`text-xs font-black px-3 py-1 rounded-full whitespace-nowrap shrink-0 ${t.passed ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-rose-50 text-rose-700 border border-rose-200'}`}>
                      {t.passed ? 'ناجح (PASS)' : 'فاشل (FAIL)'}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="p-4 bg-indigo-50/60 border border-indigo-100 rounded-2xl text-xs font-medium text-indigo-900 leading-relaxed">
              💡 <strong>معلومة هندسية:</strong> يتم حفظ ومحاسبة كافة المبالغ داخلياً بوحدة "الفلس" كأرقام صحيحة (Integers)، مما يحمي النظام من الفروقات الناتجة عن التقريب الثنائي، ويضمن أن كل دينار وكامل تفاصيله العشرية الثلاثية دقيقة 100%.
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Backups */}
      {activeTab === 'backups' && (
        <div className="bg-white p-4 sm:p-6 lg:p-8 rounded-2xl sm:rounded-3xl border border-gray-100 shadow-sm space-y-6">
          <div>
            <h3 className="fluid-section-title font-black text-gray-900">النسخ الاحتياطي وتأمين البيانات</h3>
            <p className="text-xs text-gray-500 font-medium mt-1">تصدير واستيراد قواعد البيانات كملفات JSON مستقلة</p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6 pt-2">
            <div className="p-5 sm:p-6 bg-gray-50 rounded-2xl border border-gray-200 space-y-3 flex flex-col justify-between">
              <div className="space-y-1.5">
                <h4 className="font-black text-gray-800 text-sm">تصدير ملف النسخة الاحتياطية (JSON)</h4>
                <p className="text-xs text-gray-500 leading-relaxed">حفظ نسخة كاملة من بيانات النظام على جهازك المحلي فوراً بصيغة JSON.</p>
              </div>
              <button
                onClick={() => {
                  SafeStorage.exportDataToFile(
                    { exportedAt: new Date().toISOString(), system: 'Financial Pro' },
                    `financial_backup_${new Date().toISOString().slice(0, 10)}.json`
                  );
                  showStatus('success', 'تم بدء تصدير النسخة الاحتياطية');
                }}
                className="w-full min-h-[44px] py-3 px-4 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold text-xs flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
              >
                <Download size={16} />
                تصدير نسخة احتياطية (JSON)
              </button>
            </div>

            <div className="p-5 sm:p-6 bg-gray-50 rounded-2xl border border-gray-200 space-y-3 flex flex-col justify-between">
              <div className="space-y-1.5">
                <h4 className="font-black text-gray-800 text-sm">استيراد نسخة احتياطية</h4>
                <p className="text-xs text-gray-500 leading-relaxed">استعادة أو دمج بيانات من ملف JSON تم تصديره مسبقاً.</p>
              </div>
              <label className="w-full min-h-[44px] py-3 px-4 bg-white border border-gray-300 hover:bg-gray-100 text-gray-700 rounded-xl font-bold text-xs flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap">
                <Upload size={16} />
                اختيار ملف JSON للاستيراد
                <input
                  type="file"
                  accept=".json"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    try {
                      await SafeStorage.importDataFromFile(file);
                      showStatus('success', 'تم استيراد الملف بنجاح!');
                    } catch (err: any) {
                      showStatus('error', err.message || 'فشل الاستيراد');
                    }
                  }}
                />
              </label>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: In-Order Excel Uploader to Supabase */}
      {activeTab === 'excel-import' && (
        <div className="bg-white p-4 sm:p-6 lg:p-8 rounded-2xl sm:rounded-3xl border border-gray-100 shadow-sm space-y-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2.5 py-1 bg-emerald-100 text-emerald-800 text-[10px] font-black rounded-lg uppercase">Supabase Direct</span>
                <span className="px-2.5 py-1 bg-blue-100 text-blue-800 text-[10px] font-black rounded-lg">100% In-Order Guarantee</span>
              </div>
              <h3 className="fluid-section-title font-black text-gray-900 mt-2">رفع شيت الإكسيل في قاعدة البيانات بنفس الترتيب 1:1</h3>
              <p className="text-xs text-gray-500 font-medium mt-1 leading-relaxed">
                يقوم هذا المعالج بقراءة شيت الإكسيل وتثبيت رقم السطر الأصلي (<code className="font-mono bg-gray-100 px-1 py-0.5 rounded">row_index</code>) وتخزينه في جدول <code className="font-mono bg-gray-100 px-1 py-0.5 rounded">excel_raw_ledger</code> دون أي إعادة خلط أو تغيير في الترتيب.
              </p>
            </div>

            {excelParsedRows.length > 0 && (
              <button
                onClick={async () => {
                  setExcelUploading(true);
                  setExcelUploadResult(null);
                  try {
                    const res = await apiService.uploadExcelToSupabase(excelParsedRows);
                    setExcelUploadResult(res);
                    if (res.success) {
                      showStatus('success', res.message || 'تم الرفع بالترتيب بنجاح!');
                    } else {
                      showStatus('error', res.error || 'فشل الرفع إلى Supabase');
                    }
                  } catch (e: any) {
                    showStatus('error', e.message || 'حدث خطأ غير متوقع');
                  } finally {
                    setExcelUploading(false);
                  }
                }}
                disabled={excelUploading}
                className="min-h-[44px] flex items-center justify-center gap-2 px-5 py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl font-black text-xs shadow-lg shadow-emerald-600/20 transition-all cursor-pointer disabled:opacity-50 shrink-0 whitespace-nowrap"
              >
                {excelUploading ? (
                  <RefreshCw size={16} className="animate-spin" />
                ) : (
                  <UploadCloud size={16} />
                )}
                <span>{excelUploading ? 'جارٍ الرفع بالترتيب الدقيق...' : `تأكيد ورفع (${excelParsedRows.length}) صف للقاعدة الآن`}</span>
              </button>
            )}
          </div>

          {/* Upload Dropzone */}
          <div className="p-5 sm:p-8 border-2 border-dashed border-emerald-200 hover:border-emerald-400 bg-emerald-50/30 rounded-2xl sm:rounded-3xl text-center space-y-4 transition-all">
            <div className="w-16 h-16 mx-auto bg-emerald-100 text-emerald-700 rounded-2xl flex items-center justify-center shadow-inner">
              <FileSpreadsheet size={32} />
            </div>
            <div>
              <h4 className="font-black text-gray-900 text-base">اختر ملف الإكسيل (.xlsx أو .xls أو .csv)</h4>
              <p className="text-xs text-gray-500 mt-1 max-w-lg mx-auto leading-relaxed">
                سيتم مسح الأسطر من السطر الأول حتى الأخير تلقائياً، مع الاحتفاظ بـ ID المعاملة، التاريخ، الموظف، الفرع، القسم، المبالغ، والترتيب التسلسلي.
              </p>
            </div>

            <label className="min-h-[44px] inline-flex items-center justify-center gap-2 px-6 py-3 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-black text-xs cursor-pointer shadow-md transition-all">
              <Upload size={16} />
              <span>{excelFileName ? `تغيير الملف (${excelFileName})` : 'اختيار ملف الإكسيل من جهازك'}</span>
              <input
                type="file"
                accept=".xlsx, .xls, .csv"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  setExcelFileName(file.name);
                  setExcelUploadResult(null);

                  try {
                    const buffer = await file.arrayBuffer();
                    const wb = xlsx.read(buffer, { type: 'array' });
                    const sheetName = wb.SheetNames[0];
                    const ws = wb.Sheets[sheetName];

                    // Convert to JSON with row index preserved
                    const rawData: any[] = xlsx.utils.sheet_to_json(ws, { defval: '', raw: true });

                    const mapped = rawData.map((row, idx) => ({
                      rowIndex: idx + 2, // Excel row numbering starts at row 2
                      id: row.ID || row.id || row['رقم المعاملة'] || `TX-${idx + 1}`,
                      date: normalizeExcelDate(row.Date ?? row.date ?? row['التاريخ'] ?? row['تاريخ'] ?? row.time ?? row.timestamp ?? ''),
                      employee: row.Employee || row.employee || row['الموظف'] || row['اسم الموظف'] || '',
                      branch: row.Branch || row.branch || row['الفرع'] || '',
                      department: row.Department || row.department || row['القسم'] || '',
                      type: row.Type || row.type || row['النوع'] || 'Expense',
                      category: row.Category || row.category || row['البند'] || row['التصنيف'] || '',
                      amount: row.Amount || row.amount || row['المبلغ'] || row['المبلغ (د.ك)'] || 0,
                      description: row.Description || row.description || row['البيان'] || row['الملاحظات'] || '',
                      relatedId: row.Related_ID || row.related_id || row['سند مرتبط'] || '',
                      timestamp: row.Timestamp || row.timestamp || row['الوقت'] || '',
                      computerNumber: row['رقم الكمبيوتر'] || row.computerNumber || ''
                    }));

                    setExcelParsedRows(mapped);
                    showStatus('success', `تمت قراءة ${mapped.length} صف من الشيت بالترتيب الأصلي بنجاح`);
                  } catch (err: any) {
                    console.error('Failed to parse excel:', err);
                    showStatus('error', 'فشل قراءة ملف الإكسيل: ' + err.message);
                  }
                }}
              />
            </label>
          </div>

          {/* Success Banner */}
          {excelUploadResult && (
            <div className={`p-4 sm:p-5 rounded-2xl border font-bold text-xs flex items-center justify-between ${
              excelUploadResult.success 
                ? 'bg-emerald-50 text-emerald-900 border-emerald-300' 
                : 'bg-rose-50 text-rose-900 border-rose-300'
            }`}>
              <div className="flex items-center gap-3 min-w-0">
                {excelUploadResult.success ? <CheckCircle2 size={20} className="text-emerald-600 shrink-0" /> : <AlertTriangle size={20} className="text-rose-600 shrink-0" />}
                <div className="min-w-0">
                  <h4 className="font-black text-sm">{excelUploadResult.message || (excelUploadResult.success ? 'تم الرفع بنجاح' : 'فشل الرفع')}</h4>
                  {excelUploadResult.totalInserted && (
                    <p className="text-[11px] opacity-80 mt-0.5">عدد السجلات المدرجة بجدول excel_raw_ledger: <span className="bidi-ltr">{excelUploadResult.totalInserted}</span></p>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Live Preview of Rows in Exact Order */}
          {excelParsedRows.length > 0 && (
            <div className="space-y-3 pt-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="font-black text-gray-800 text-sm flex flex-wrap items-center gap-2">
                  <span>معاينة البيانات بالترتيب التسلسلي الفعلي</span>
                  <span className="px-2 py-0.5 bg-gray-100 text-gray-700 rounded-md text-xs font-mono"><span className="bidi-ltr">{excelParsedRows.length}</span> صف</span>
                </h4>
                <span className="text-[11px] text-gray-500">الترتيب من السطر رقم 2 تصاعدياً</span>
              </div>

              <div className="border border-gray-200 rounded-2xl overflow-x-auto max-w-full max-h-96 overflow-y-auto">
                <table className="w-full text-right text-xs sticky-table">
                  <thead className="bg-gray-100 text-gray-700 font-black sticky top-0 z-10 border-b border-gray-200">
                    <tr>
                      <th className="p-3 w-16 text-center font-mono whitespace-nowrap sticky-th bg-gray-100"># السطر</th>
                      <th className="p-3 whitespace-nowrap sticky-th bg-gray-100">التاريخ</th>
                      <th className="p-3 whitespace-nowrap sticky-th bg-gray-100">الموظف</th>
                      <th className="p-3 whitespace-nowrap sticky-th bg-gray-100">الفرع</th>
                      <th className="p-3 whitespace-nowrap sticky-th bg-gray-100">النوع</th>
                      <th className="p-3 whitespace-nowrap sticky-th bg-gray-100">البند</th>
                      <th className="p-3 text-left whitespace-nowrap sticky-th bg-gray-100">المبلغ (د.ك)</th>
                      <th className="p-3 whitespace-nowrap sticky-th bg-gray-100">البيان</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 font-medium">
                    {excelParsedRows.slice(0, 50).map((row) => (
                      <tr key={row.rowIndex} className="hover:bg-emerald-50/40 transition-colors">
                        <td className="p-3 text-center font-mono font-bold text-gray-500 bg-gray-50/50 whitespace-nowrap"><span className="bidi-ltr">{row.rowIndex}</span></td>
                        <td className="p-3 text-gray-700 whitespace-nowrap"><span className="bidi-ltr">{row.date}</span></td>
                        <td className="p-3 font-bold text-gray-900 whitespace-nowrap">{row.employee}</td>
                        <td className="p-3 text-gray-700 whitespace-nowrap">
                          <span>{row.branch}</span>
                          {row.department && (
                            <span className="mr-1.5 px-1.5 py-0.5 bg-amber-100 text-amber-900 rounded text-[10px] font-black">{row.department}</span>
                          )}
                        </td>
                        <td className="p-3 whitespace-nowrap">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-black ${
                            row.type === 'Income' || row.type === 'إيراد'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-rose-100 text-rose-800'
                          }`}>
                            {row.type}
                          </span>
                        </td>
                        <td className="p-3 text-gray-600 whitespace-nowrap">{row.category}</td>
                        <td className="p-3 text-left font-mono font-black text-gray-900 whitespace-nowrap" dir="ltr">
                          <span className="bidi-ltr">{Number(row.amount).toFixed(3)}</span>
                        </td>
                        <td className="p-3 text-gray-500 min-w-[180px] max-w-md whitespace-normal break-words">{row.description}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {excelParsedRows.length > 50 && (
                <p className="text-center text-[11px] text-gray-400 font-medium">يتم عرض أول 50 صف للمعاينة السريعة، وسيتم رفع كافة الـ <span className="bidi-ltr">{excelParsedRows.length}</span> صف بالكامل للقاعدة.</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
