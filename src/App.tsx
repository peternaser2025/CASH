import React, { useState, useEffect, useMemo } from 'react';
import { 
  PlusCircle, 
  RefreshCw, 
  Search, 
  BellRing, 
  Menu 
} from 'lucide-react';
import { 
  onAuthStateChanged, 
  signInWithPopup, 
  GoogleAuthProvider, 
  signOut,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  User 
} from 'firebase/auth';
import { auth } from './firebase';
import { motion, AnimatePresence } from 'motion/react';
import { gasService, GasHealthCheckResult } from './services/gasService';
import { apiService } from './services/apiService';
import { invalidateCanonicalData, fetchCanonicalBalances } from './services/canonicalDataService';
import { BRANCHES, CATEGORIES } from './constants';
import { EmployeeBalance } from './types';
import { workspaceService } from './services/workspaceService';
import { formatKuwaitDateLabel } from './utils/kuwaitTime';

// Layout & Authentication
import Sidebar, { TabId } from './components/layout/Sidebar';
import AuthManager from './components/layout/AuthManager';

// Feature Components
import Dashboard from './components/Dashboard';
import TransactionForm from './components/TransactionForm';
import ReportViewer from './components/ReportViewer';
import DailyJournal from './components/DailyJournal';
import EmployeeManager from './components/EmployeeManager';
import GoogleTools from './components/GoogleTools';
import ProfitLoss from './components/ProfitLoss';
import CostControl from './components/CostControl';
import AccrualLedger from './components/AccrualLedger';
import GlobalSearch from './components/GlobalSearch';
import DataIntegrityPanel from './components/DataIntegrityPanel';
import SettlementsManager from './components/SettlementsManager';
import JournalEntries from './components/JournalEntries';
import BudgetManager from './components/BudgetManager';
import OrdersManager from './components/OrdersManager';
import SettingsManager from './components/SettingsManager';

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [userRole, setUserRole] = useState<'admin' | 'user' | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<TabId>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // App Data State
  const [balances, setBalances] = useState<EmployeeBalance[]>([]);
  const [branches, setBranches] = useState<string[]>(BRANCHES);
  const [categories, setCategories] = useState<string[]>(CATEGORIES);
  const [loadingData, setLoadingData] = useState(false);
  const [hasLoadedBalances, setHasLoadedBalances] = useState(false);
  const [dataLoadError, setDataLoadError] = useState<string | null>(null);
  const [balancesSourceLabel, setBalancesSourceLabel] = useState<string | null>(null);
  const [balancesLedgerRowCount, setBalancesLedgerRowCount] = useState<number>(0);
  const [balancesDerivedFromLedger, setBalancesDerivedFromLedger] = useState<boolean>(false);
  const [prefilledEmployee, setPrefilledEmployee] = useState<string | undefined>(undefined);

  // Custody Alert Threshold & Counter
  const activeCustodyAlertsCount = useMemo(() => {
    if (!hasLoadedBalances || balances.length === 0) return 0;
    let savedThreshold = 50;
    try {
      const saved = localStorage.getItem('custody_alert_threshold');
      if (saved) savedThreshold = parseFloat(saved);
    } catch {}
    return balances.filter(b => b.balance <= savedThreshold).length;
  }, [balances, hasLoadedBalances]);

  // Live read-only connection health status with Google Sheets
  const [gasConnected, setGasConnected] = useState<boolean | null>(null);
  const [gasChecking, setGasChecking] = useState<boolean>(false);
  const [gasHealth, setGasHealth] = useState<GasHealthCheckResult | null>(null);

  const checkGasConnection = async () => {
    setGasChecking(true);
    try {
      const health = await gasService.checkHealthReadOnly();
      setGasHealth(health);
      setGasConnected(health.connected);
    } catch (err: any) {
      console.warn('GAS connection check failed:', err);
      setGasHealth({
        success: false,
        connected: false,
        status: 'network_error',
        reasonCode: 'CORS_OR_NETWORK',
        readOnly: true,
        checkedAt: new Date().toISOString(),
        error: err?.message || 'تعذر التحقق من اتصال Google Sheets حالياً.'
      });
      setGasConnected(false);
    } finally {
      setGasChecking(false);
    }
  };

  // Monitor Authentication State cleanly via Firebase Auth only
  useEffect(() => {
    checkGasConnection();

    // Purge any stale legacy unverified session keys
    try {
      localStorage.removeItem('gas_user_session');
    } catch {}

    const unsubscribe = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      if (u) {
        const profile = await apiService.getSessionRole();
        setUserRole(profile?.role || 'user');
      } else {
        workspaceService.setAccessToken(null);
        setUserRole(null);
      }
      setLoading(false);
    });
    return unsubscribe;
  }, []);

  // Fetch data via canonical read-only service
  const fetchData = async (forceRefresh: boolean = false) => {
    setLoadingData(true);
    setDataLoadError(null);
    try {
      if (forceRefresh) {
        invalidateCanonicalData();
      }
      const canonical = await fetchCanonicalBalances(forceRefresh);
      setBalances(canonical.balances);
      setBalancesSourceLabel(canonical.meta.sourceLabelAr);
      setBalancesLedgerRowCount(Number(canonical.meta.ledgerRowCount || 0));
      setBalancesDerivedFromLedger(Boolean(canonical.meta.derivedFromLedger));
      if (canonical.meta.error) {
        setDataLoadError(canonical.meta.error);
      }

      const settings = await gasService.getSettings();
      if (settings.branches && settings.branches.length > 0) {
        setBranches(settings.branches);
      }
      if (settings.categories && settings.categories.length > 0) {
        setCategories(settings.categories);
      }
    } catch (err: any) {
      console.error('Error fetching data:', err);
      setDataLoadError(err?.message || 'تعذر جلب أرصدة العهد من Google Sheets أو الخادم.');
      setBalancesSourceLabel('غير متاح / فشل التحميل');
    } finally {
      setHasLoadedBalances(true);
      setLoadingData(false);
    }
  };

  useEffect(() => {
    if (user) {
      fetchData();
    }
  }, [user]);

  // Google Login Handler (basic authentication only — least privilege)
  const handleGoogleLogin = async () => {
    const provider = new GoogleAuthProvider();
    try {
      await signInWithPopup(auth, provider);
    } catch (error: any) {
      console.error("Google login failed", error);
      let errMsg = "فشل تسجيل الدخول باستخدام Google (" + (error.code || error.message) + ").";
      if (error.code === 'auth/unauthorized-domain') {
        errMsg = "نطاق التطبيق (Domain) غير مضاف في قائمة النطاقات المصرح بها لـ Google OAuth في Firebase Console.";
      } else if (error.code === 'auth/popup-blocked') {
        errMsg = "تم حظر نافذة تسجيل الدخول المنبثقة من قبل المتصفح. يرجى السماح بالنوافذ المنبثقة أو استخدام البريد الإلكتروني.";
      }
      throw new Error(errMsg);
    }
  };

  // Email / Password Authentication Handler (strictly Firebase Auth)
  const handleEmailAuth = async (emailInput: string, passwordInput: string, isSignUpMode: boolean): Promise<{ success: boolean; error?: string; message?: string }> => {
    const trimmedEmail = emailInput.trim();
    if (!trimmedEmail || !passwordInput.trim()) {
      return { success: false, error: "يرجى كتابة البريد الإلكتروني وكلمة المرور" };
    }

    try {
      if (isSignUpMode) {
        await createUserWithEmailAndPassword(auth, trimmedEmail, passwordInput);
        return { success: true, message: "تم إنشاء الحساب بنجاح وتسجيل الدخول." };
      } else {
        await signInWithEmailAndPassword(auth, trimmedEmail, passwordInput);
        return { success: true };
      }
    } catch (error: any) {
      console.error("Email auth failed", error);
      let msg = "حدث خطأ أثناء تسجيل الدخول. يرجى المحاولة مرة أخرى.";
      if (error.code === 'auth/wrong-password' || error.code === 'auth/invalid-credential') {
        msg = "البريد الإلكتروني أو كلمة المرور غير صحيحة.";
      } else if (error.code === 'auth/user-not-found') {
        msg = "البريد الإلكتروني غير مسجل في النظام.";
      } else if (error.code === 'auth/email-already-in-use') {
        msg = "البريد الإلكتروني مستخدم بالفعل.";
      } else if (error.code === 'auth/weak-password') {
        msg = "كلمة المرور ضعيفة جداً (يجب أن لا تقل عن 6 خانات).";
      } else if (error.code === 'auth/invalid-email') {
        msg = "صيغة البريد الإلكتروني غير صحيحة.";
      }
      return { success: false, error: msg };
    }
  };

  // Logout Handler
  const handleLogout = () => {
    workspaceService.setAccessToken(null);
    setBalances([]);
    setHasLoadedBalances(false);
    setDataLoadError(null);
    setBalancesLedgerRowCount(0);
    setBalancesDerivedFromLedger(false);
    signOut(auth).then(() => {
      setUser(null);
      setUserRole(null);
    }).catch(() => {
      setUser(null);
      setUserRole(null);
    });
  };

  const employeeNames = useMemo(() => balances.map(b => b.name), [balances]);

  const navigateTo = (tab: TabId) => {
    setActiveTab(tab);
    setMobileMenuOpen(false);
  };

  if (loading) {
    return (
      <div className="h-dvh w-screen flex flex-col items-center justify-center bg-gray-50" dir="rtl">
        <div className="animate-spin rounded-full h-12 w-12 border-b-4 border-emerald-600 mb-4"></div>
        <p className="text-gray-600 font-bold">جاري التحقق من الجلسة وتحميل النظام المالي...</p>
      </div>
    );
  }

  // Require verified sign-in before rendering financial data
  if (!user) {
    return (
      <AuthManager 
        onEmailAuth={handleEmailAuth}
        onGoogleLogin={handleGoogleLogin}
        gasConnected={gasConnected}
        gasChecking={gasChecking}
        gasHealth={gasHealth}
        onRetryGas={checkGasConnection}
      />
    );
  }

  const getSectionTitle = () => {
    switch (activeTab) {
      case 'dashboard': return 'المركز المالي الشامل وأرصدة العهد';
      case 'new-transaction': return 'تسجيل حركة مالية جديدة';
      case 'daily-journal': return 'دفتر اليومية المجمعة وحركة الصناديق';
      case 'reports': return 'كشف الحساب والعمليات التفصيلية';
      case 'settlements': return 'محاضر جرد وتصفية العهد النقدية';
      case 'orders': return 'إدارة ومتابعة طلبيات الموردين والعملاء';
      case 'journal-entries': return 'دفتر ومولد القيود المحاسبية اليومية المزدوجة';
      case 'budgets': return 'سقف الموازنات التقديرية وضبط الانحرافات';
      case 'employees': return 'إدارة الموظفين وصلاحيات العهد';
      case 'settings': return 'الإعدادات المركزية وبيانات المنشأة';
      case 'profit-loss': return 'حساب ومطابقة الأرباح والخسائر للفروع';
      case 'cost-control': return 'رادار ضبط التكاليف وكشف الهدر المالي';
      case 'accruals': return 'دفتر المشتريات الآجلة والالتزامات المستحقة';
      case 'global-search': return 'محرك البحث والتدقيق المالي الشامل';
      case 'data-integrity': return 'أمان وحفظ البيانات والنسخ الاحتياطي';
      case 'google-tools': return 'أدوات ومستندات Google Workspace السحابية';
      default: return 'النظام المالي والمحاسبي';
    }
  };

  const getSectionCategory = () => {
    if (['dashboard', 'new-transaction', 'reports', 'settlements', 'orders', 'daily-journal'].includes(activeTab)) return 'العمليات والتقارير';
    if (['journal-entries', 'budgets', 'profit-loss', 'cost-control', 'accruals', 'global-search'].includes(activeTab)) return 'الرقابة والتحليل';
    return 'النظام والإدارة';
  };

  return (
    <div className="flex min-h-dvh h-dvh w-full max-w-full bg-[#F0F2F5] overflow-hidden print:h-auto print:min-h-0 print:overflow-visible" dir="rtl">
      <Sidebar
        activeTab={activeTab}
        onNavigate={navigateTo}
        mobileMenuOpen={mobileMenuOpen}
        onCloseMobileMenu={() => setMobileMenuOpen(false)}
        user={{ ...user, role: userRole }}
        onLogout={handleLogout}
        activeCustodyAlertsCount={activeCustodyAlertsCount}
        balancesCount={balances.length}
        gasConnected={gasConnected}
      />

      <main className="flex-1 flex flex-col min-w-0 max-w-full bg-[#F0F2F5] overflow-y-auto overflow-x-hidden print:bg-white print:overflow-visible">
        <header className="min-h-16 h-auto py-2.5 bg-white border-b border-[#E4E6EB] flex flex-wrap items-center justify-between gap-2.5 px-3 sm:px-6 lg:px-8 sticky top-0 z-40 no-print shrink-0 shadow-xs w-full max-w-full">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
            <button
              onClick={() => setMobileMenuOpen(true)}
              aria-label="فتح القائمة الجانبية"
              className="md:hidden min-w-[40px] min-h-[40px] flex items-center justify-center p-2 text-[#050505] hover:bg-[#F0F2F5] rounded-xl cursor-pointer shrink-0"
            >
              <Menu size={20} />
            </button>
            <div className="w-1.5 h-6 bg-[#1877F2] rounded-full shrink-0"></div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                <span className="text-[11px] font-black text-[#1877F2] bg-[#E7F3FF] px-2.5 py-0.5 rounded-md whitespace-nowrap shrink-0">
                  {getSectionCategory()}
                </span>
                <span className="text-[10px] text-[#8A8D91] font-bold shrink-0">/</span>
                <h2 className="text-sm sm:text-base lg:text-lg font-black text-[#050505] leading-snug whitespace-normal break-words min-w-0">
                  {getSectionTitle()}
                </h2>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 shrink-0 max-w-full">
            {activeTab !== 'new-transaction' && (
              <button
                onClick={() => setActiveTab('new-transaction')}
                aria-label="تسجيل حركة مالية جديدة"
                className="flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[40px] bg-[#1877F2] hover:bg-[#166FE5] active:scale-95 text-white text-xs font-black rounded-xl transition-all shadow-xs cursor-pointer whitespace-nowrap shrink-0"
              >
                <PlusCircle size={15} />
                <span>حركة جديدة</span>
              </button>
            )}

            {activeTab !== 'global-search' && (
              <button
                onClick={() => setActiveTab('global-search')}
                aria-label="البحث والتدقيق المالي"
                className="px-3.5 py-2 min-h-[40px] bg-[#F0F2F5] hover:bg-[#E4E6EB] text-[#050505] text-xs font-bold rounded-full transition-all flex items-center justify-center gap-2 cursor-pointer border border-[#CCD0D5]/50 whitespace-nowrap shrink-0"
                title="البحث والتدقيق الشامل"
              >
                <Search size={15} className="text-[#65676B] shrink-0" />
                <span>بحث وتدقيق مالي</span>
              </button>
            )}

            {gasConnected === true ? (
              <div className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] bg-[#E3FCEF] text-[#00875A] rounded-full border border-[#ABF5D1] text-[11px] font-black whitespace-nowrap shrink-0">
                <span className="relative flex h-2 w-2 shrink-0">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#00875A] opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-[#00875A]"></span>
                </span>
                <span>سحابة Google متصلة</span>
              </div>
            ) : gasConnected === false ? (
              <button 
                onClick={checkGasConnection}
                aria-label="إعادة فحص الاتصال بسحابة Google"
                className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 min-h-[40px] bg-[#FFF0B3] hover:bg-[#FFE380] text-[#974F0C] rounded-full border border-[#FFE380] text-[11px] font-black transition-all cursor-pointer whitespace-nowrap shrink-0"
              >
                ⚠️ إعادة فحص الاتصال
              </button>
            ) : (
              <div className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 bg-[#F0F2F5] text-[#65676B] rounded-full border border-[#E4E6EB] text-[11px] font-bold animate-pulse whitespace-nowrap shrink-0">
                جاري الفحص...
              </div>
            )}

            {loadingData && (
              <div className="flex items-center gap-2 text-xs text-[#65676B] font-bold bg-[#F0F2F5] px-3 py-1.5 min-h-[36px] rounded-full border border-[#E4E6EB] animate-pulse whitespace-nowrap shrink-0">
                <RefreshCw size={12} className="animate-spin text-[#1877F2] shrink-0" />
                <span>جاري التحديث...</span>
              </div>
            )}

            <button
              onClick={() => setActiveTab('dashboard')}
              aria-label="رادار تنبيهات العهد"
              className="relative min-w-[40px] min-h-[40px] flex items-center justify-center p-2.5 bg-[#F0F2F5] hover:bg-[#E4E6EB] text-[#050505] rounded-full transition-all cursor-pointer group shrink-0"
              title="رادار تنبيهات العهد"
            >
              <BellRing size={17} className={hasLoadedBalances && !loadingData && activeCustodyAlertsCount > 0 ? 'text-[#E41E3F] animate-pulse' : 'text-[#65676B]'} />
              {hasLoadedBalances && !loadingData && activeCustodyAlertsCount > 0 && (
                <span className="absolute -top-1 -right-1 px-1.5 py-0.2 bg-[#E41E3F] text-white text-[9px] font-black rounded-full border-2 border-white flex items-center justify-center bidi-ltr">
                  {activeCustodyAlertsCount}
                </span>
              )}
            </button>

            <div className="hidden xl:block text-left pr-2 border-r border-[#E4E6EB] shrink-0">
              <p className="text-[9px] font-bold text-[#8A8D91]">اليوم (توقيت الكويت)</p>
              <p className="text-xs font-black text-[#050505] mt-0.5 bidi-ltr">
                {formatKuwaitDateLabel()}
              </p>
            </div>
          </div>
        </header>

        <div className="p-3 sm:p-5 lg:p-8 max-w-7xl w-full min-w-0 mx-auto flex-1 print:p-0 print:max-w-none">
          <AnimatePresence mode="wait">
            <motion.div
              key={activeTab}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              transition={{ duration: 0.2 }}
              className="min-w-0 max-w-full print:p-0"
            >
              {activeTab === 'dashboard' && (
                <Dashboard 
                  balances={balances} 
                  loading={loadingData || (!hasLoadedBalances && !dataLoadError)} 
                  loadError={dataLoadError}
                  sourceLabel={balancesSourceLabel}
                  ledgerRowCount={balancesLedgerRowCount}
                  derivedFromLedger={balancesDerivedFromLedger}
                  onRefresh={() => fetchData(true)}
                  onFeedCustody={(emp) => {
                    setPrefilledEmployee(emp);
                    setActiveTab('new-transaction');
                  }}
                  onViewReport={(emp) => {
                    setPrefilledEmployee(emp);
                    setActiveTab('reports');
                  }}
                />
              )}
              {activeTab === 'new-transaction' && (
                <TransactionForm 
                  onComplete={() => {
                    setPrefilledEmployee(undefined);
                    setActiveTab('reports');
                    fetchData(true);
                  }} 
                  employees={employeeNames} 
                  balances={balances}
                  branches={branches} 
                  categories={categories}
                  initialEmployee={prefilledEmployee}
                  initialType={prefilledEmployee ? 'Transfer' : 'Expense'}
                />
              )}
              {activeTab === 'daily-journal' && (
                <DailyJournal 
                  balances={balances} 
                  branches={branches} 
                  categories={categories} 
                  employees={employeeNames} 
                  onRefresh={() => fetchData(true)}
                  onViewReport={(emp) => {
                    setPrefilledEmployee(emp);
                    setActiveTab('reports');
                  }}
                />
              )}
              {activeTab === 'reports' && (
                <ReportViewer 
                  employees={employeeNames} 
                  balances={balances} 
                  branches={branches} 
                  categories={categories} 
                  initialEmployee={prefilledEmployee}
                  onRefreshBalances={() => fetchData(true)}
                />
              )}
              {activeTab === 'settlements' && (
                <SettlementsManager 
                  balances={balances}
                  branches={branches}
                  categories={categories}
                  employees={employeeNames}
                  onRefresh={() => fetchData(true)}
                />
              )}
              {activeTab === 'orders' && (
                <OrdersManager 
                  branches={branches}
                  employees={employeeNames}
                  onRefresh={() => fetchData(true)}
                />
              )}
              {activeTab === 'journal-entries' && (
                <JournalEntries 
                  balances={balances}
                  branches={branches}
                  categories={categories}
                  employees={employeeNames}
                  onRefresh={() => fetchData(true)}
                />
              )}
              {activeTab === 'budgets' && (
                <BudgetManager 
                  branches={branches}
                  categories={categories}
                  onRefresh={() => fetchData(true)}
                />
              )}
              {activeTab === 'employees' && (
                <EmployeeManager 
                  balances={balances} 
                  onRefresh={() => fetchData(true)} 
                />
              )}
              {activeTab === 'settings' && (
                <SettingsManager 
                  onRefreshParentState={() => fetchData(true)} 
                />
              )}
              {activeTab === 'profit-loss' && (
                <ProfitLoss 
                  branches={branches} 
                  categories={categories} 
                  balances={balances} 
                  onRefresh={() => fetchData(true)} 
                />
              )}
              {activeTab === 'cost-control' && (
                <CostControl 
                  branches={branches} 
                  categories={categories} 
                  onRefresh={() => fetchData(true)} 
                />
              )}
              {activeTab === 'accruals' && (
                <AccrualLedger 
                  branches={branches} 
                  categories={categories} 
                  employees={employeeNames} 
                  onRefresh={() => fetchData(true)} 
                />
              )}
              {activeTab === 'global-search' && (
                <GlobalSearch 
                  branches={branches} 
                  categories={categories} 
                  employees={employeeNames} 
                />
              )}
              {activeTab === 'data-integrity' && (
                <DataIntegrityPanel />
              )}
              {activeTab === 'google-tools' && (
                <GoogleTools 
                  balances={balances} 
                  onRefresh={() => fetchData(true)} 
                />
              )}
            </motion.div>
          </AnimatePresence>
        </div>
      </main>
    </div>
  );
}
