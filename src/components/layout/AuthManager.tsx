import React, { useState } from 'react';
import { 
  Lock, 
  Mail, 
  Key, 
  AlertCircle, 
  CheckCircle2, 
  Wallet,
  RefreshCw,
  FileSpreadsheet
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { GasHealthCheckResult } from '../../services/gasService';
import { formatKuwaitDateTime } from '../../utils/kuwaitTime';

interface AuthManagerProps {
  onEmailAuth: (email: string, pass: string, isSignUp: boolean) => Promise<{ success: boolean; error?: string; message?: string }>;
  onGoogleLogin: () => Promise<void>;
  gasConnected: boolean | null;
  gasChecking: boolean;
  gasHealth?: GasHealthCheckResult | null;
  onRetryGas: () => void;
}

export default function AuthManager({
  onEmailAuth,
  onGoogleLogin,
  gasConnected,
  gasChecking,
  gasHealth,
  onRetryGas
}: AuthManagerProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isSignUp, setIsSignUp] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSuccess, setAuthSuccess] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthSuccess(null);
    setAuthLoading(true);

    try {
      const res = await onEmailAuth(email, password, isSignUp);
      if (res.success) {
        if (res.message) setAuthSuccess(res.message);
      } else {
        setAuthError(res.error || 'فشلت عملية المصادقة');
      }
    } catch (err: any) {
      setAuthError(err.message || 'حدث خطأ غير متوقع أثناء تسجيل الدخول');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleGoogleClick = async () => {
    setAuthError(null);
    setAuthSuccess(null);
    setAuthLoading(true);
    try {
      await onGoogleLogin();
    } catch (err: any) {
      setAuthError(err?.message || 'فشل تسجيل الدخول باستخدام Google');
    } finally {
      setAuthLoading(false);
    }
  };

  const lastReadLabel = gasHealth?.lastReadAt
    ? formatKuwaitDateTime(new Date(gasHealth.lastReadAt))
    : gasHealth?.checkedAt
    ? formatKuwaitDateTime(new Date(gasHealth.checkedAt))
    : null;

  return (
    <div className="min-h-dvh bg-[#F0F2F5] flex flex-col justify-center items-center p-4 relative overflow-x-hidden font-sans" dir="rtl">
      <motion.div 
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-md bg-white border border-[#E4E6EB] rounded-2xl p-5 sm:p-7 lg:p-8 shadow-sm relative z-10 space-y-5 sm:space-y-6"
      >
        {/* Brand Header */}
        <div className="flex flex-col items-center text-center">
          <div className="w-14 h-14 bg-[#1877F2] rounded-2xl flex items-center justify-center shadow-sm shadow-[#1877F2]/20 mb-3">
            <Wallet size={28} className="text-white" />
          </div>
          <h1 className="fluid-section-title font-black text-[#050505] tracking-tight bidi-ltr">KWD Finance Pro</h1>
          <p className="text-xs font-bold text-[#65676B] mt-1 leading-relaxed">منظومة الإدارة المالية والتدقيق الرقابي للشركات</p>
          
          {/* Read-Only Cloud Health Status */}
          <div className="mt-3.5 w-full">
            {gasChecking ? (
              <div className="w-full text-[11px] font-bold text-[#65676B] bg-[#F0F2F5] px-3.5 py-2.5 rounded-xl border border-[#E4E6EB] flex items-center justify-center gap-2">
                <RefreshCw size={13} className="animate-spin text-[#1877F2] shrink-0" />
                <span>جاري فحص الاتصال بشيت جوجل (قراءة فقط)...</span>
              </div>
            ) : gasConnected ? (
              <div className="w-full bg-[#E3FCEF] border border-[#ABF5D1] rounded-xl p-3 text-right space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-black text-[#00875A] flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-[#00875A] shrink-0"></span>
                    <span>شيت جوجل متصل وجاهز للمزامنة</span>
                  </span>
                  {gasHealth?.latencyMs !== undefined && (
                    <span className="text-[10px] font-mono font-bold text-[#006644] bg-white/80 px-2 py-0.5 rounded-md bidi-ltr">
                      {gasHealth.latencyMs}ms
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-bold text-[#006644]">
                  {gasHealth?.expectedSheetsPresent !== undefined && (
                    <span className="flex items-center gap-1">
                      <FileSpreadsheet size={11} className="shrink-0" />
                      الشيتات المتوقعة: <span className="bidi-ltr font-mono">{gasHealth.expectedSheetsPresent}/{gasHealth.expectedSheetsTotal}</span>
                    </span>
                  )}
                  {gasHealth?.totalRows !== undefined && (
                    <span>
                      الصفوف: <span className="bidi-ltr font-mono">{gasHealth.totalRows}</span>
                    </span>
                  )}
                  {lastReadLabel && (
                    <span>
                      آخر قراءة: <span className="bidi-ltr font-mono">{lastReadLabel}</span>
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div className="w-full bg-[#FFF7ED] border border-[#FDBA74] rounded-xl p-3 text-right space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-black text-[#9A3412] flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-[#EA580C] shrink-0"></span>
                    <span>تعذر التحقق من شيت جوجل حالياً</span>
                  </span>
                  <button 
                    type="button"
                    onClick={onRetryGas}
                    disabled={gasChecking}
                    aria-label="إعادة فحص الاتصال بشيت جوجل"
                    className="min-h-[34px] px-2.5 py-1 bg-white hover:bg-[#FFEDD5] border border-[#FDBA74] rounded-lg text-[11px] font-black text-[#9A3412] flex items-center gap-1 cursor-pointer shrink-0 disabled:opacity-50"
                  >
                    <RefreshCw size={11} />
                    <span>إعادة فحص</span>
                  </button>
                </div>
                {gasHealth?.error && (
                  <p className="text-[11px] font-bold text-[#7C2D12] leading-relaxed">
                    {gasHealth.error}
                  </p>
                )}
                {gasHealth?.actionRequiredAr && (
                  <p className="text-[10px] font-bold text-[#9A3412]/90 leading-relaxed bg-white/70 p-2 rounded-lg border border-[#FED7AA]">
                    {gasHealth.actionRequiredAr}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Notifications */}
        <AnimatePresence mode="wait">
          {authError && (
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="p-3.5 bg-[#FEE2E2] text-[#DC2626] border border-[#FECACA] rounded-xl flex items-center gap-3 text-xs font-bold"
            >
              <AlertCircle className="shrink-0 text-[#DC2626]" size={18} />
              <p className="leading-relaxed">{authError}</p>
            </motion.div>
          )}
          {authSuccess && (
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="p-3.5 bg-[#E3FCEF] text-[#00875A] border border-[#ABF5D1] rounded-xl flex items-center gap-3 text-xs font-bold"
            >
              <CheckCircle2 className="shrink-0 text-[#00875A]" size={18} />
              <p className="leading-relaxed">{authSuccess}</p>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Primary Recommended Google Sign-In */}
        <button 
          type="button"
          onClick={handleGoogleClick}
          disabled={authLoading}
          aria-label="تسجيل الدخول بحساب Google"
          className="w-full min-h-[44px] py-2.5 px-4 bg-white hover:bg-[#F0F2F5] text-[#050505] font-black rounded-xl transition-all flex items-center justify-center gap-2.5 text-xs border border-[#CCD0D5] cursor-pointer shadow-2xs disabled:opacity-50"
        >
          <img src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg" className="w-4 h-4 shrink-0" alt="Google" />
          <span>تسجيل الدخول بحساب Google المعتمد</span>
        </button>

        {/* Divider */}
        <div className="relative my-3 flex items-center justify-center">
          <div className="w-full border-t border-[#E4E6EB]"></div>
          <span className="absolute bg-white px-3 text-[10px] font-bold text-[#65676B] whitespace-nowrap">أو بالبريد الإلكتروني وكلمة المرور</span>
        </div>

        {/* Email Password Form via Firebase Auth */}
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-[#050505] block">البريد الإلكتروني</label>
            <div className="relative">
              <Mail className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[#65676B]" size={17} />
              <input 
                type="email"
                required
                autoComplete="email"
                dir="ltr"
                placeholder="name@company.com"
                value={email}
                onChange={e => setEmail(e.target.value)}
                className="w-full min-h-[44px] pr-11 pl-4 py-2.5 bg-[#F0F2F5] border border-[#CCD0D5] rounded-xl focus:bg-white focus:border-[#1877F2] focus:ring-2 focus:ring-[#1877F2]/15 outline-none text-[#050505] text-xs font-bold text-left transition-all"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-[#050505] block">كلمة المرور</label>
            <div className="relative">
              <Lock className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[#65676B]" size={17} />
              <input 
                type="password"
                required
                autoComplete={isSignUp ? 'new-password' : 'current-password'}
                dir="ltr"
                placeholder="••••••••"
                value={password}
                onChange={e => setPassword(e.target.value)}
                className="w-full min-h-[44px] pr-11 pl-4 py-2.5 bg-[#F0F2F5] border border-[#CCD0D5] rounded-xl focus:bg-white focus:border-[#1877F2] focus:ring-2 focus:ring-[#1877F2]/15 outline-none text-[#050505] text-xs font-bold text-left transition-all"
              />
            </div>
          </div>

          <button 
            type="submit"
            disabled={authLoading}
            className="w-full min-h-[44px] py-3 px-4 bg-[#1877F2] hover:bg-[#166FE5] text-white font-black text-xs rounded-xl transition-all shadow-xs flex items-center justify-center gap-2 active:scale-[0.98] disabled:opacity-50 cursor-pointer"
          >
            {authLoading ? (
              <div className="w-4 h-4 border-2 border-white border-b-transparent rounded-full animate-spin"></div>
            ) : (
              <>
                <Key size={15} />
                <span>{isSignUp ? "إنشاء حساب مستخدم جديد" : "تسجيل الدخول للنظام"}</span>
              </>
            )}
          </button>
        </form>

        {/* Toggle between Sign In & Sign Up */}
        <div className="text-center pt-1">
          <button
            type="button"
            onClick={() => {
              setIsSignUp(!isSignUp);
              setAuthError(null);
              setAuthSuccess(null);
            }}
            className="min-h-[40px] px-3 text-xs text-[#1877F2] hover:underline font-bold transition-colors cursor-pointer"
          >
            {isSignUp ? "هل لديك حساب بالفعل؟ تسجيل الدخول" : "ليس لديك حساب؟ إنشاء حساب جديد"}
          </button>
        </div>

        <p className="text-[11px] text-[#65676B] text-center leading-relaxed pt-1 border-t border-[#E4E6EB]">
          تتم المصادقة حصرياً عبر Firebase Authentication، وتُحدد صلاحيات المدير من الخادم وقواعد الأمان.
        </p>
      </motion.div>
    </div>
  );
}
