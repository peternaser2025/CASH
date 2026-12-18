import { auth } from '../firebase';
import { EmployeeBalance, Order, ReportFilter, ReportData } from '../types';

async function getAuthHeaders(extraHeaders: Record<string, string> = {}): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...extraHeaders };
  try {
    const user = auth.currentUser;
    if (user) {
      const token = await user.getIdToken();
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
    }
  } catch (e) {
    console.warn('Could not retrieve Firebase ID token:', e);
  }
  return headers;
}

async function authorizedFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const existingHeaders = (init.headers as Record<string, string>) || {};
  const headers = await getAuthHeaders(existingHeaders);
  return fetch(input, { ...init, headers });
}

export const apiService = {
  // 1. Health & Server Status (Public)
  async getHealth(): Promise<any> {
    try {
      const res = await fetch('/api/health');
      if (!res.ok) return null;
      return await res.json();
    } catch (e) {
      console.warn('Backend health check warning:', e);
      return null;
    }
  },

  async getSessionRole(): Promise<{ email: string; role: 'admin' | 'user'; name: string } | null> {
    try {
      const res = await authorizedFetch('/api/auth/me');
      if (!res.ok) return null;
      const data = await res.json();
      return data.user || null;
    } catch {
      return null;
    }
  },

  // 2. Settings (Branches, Categories, Vendors, Employees)
  async getSettings(): Promise<{ branches: string[]; categories: string[]; vendors?: string[]; employees?: string[]; settings?: any } | null> {
    try {
      const res = await authorizedFetch('/api/settings');
      if (!res.ok) return null;
      return await res.json();
    } catch (e) {
      console.warn('Backend getSettings failed:', e);
      return null;
    }
  },

  async updateSettings(branches: string[], categories: string[]): Promise<boolean> {
    try {
      const res = await authorizedFetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ branches, categories })
      });
      return res.ok;
    } catch (e) {
      console.warn('Backend updateSettings failed:', e);
      return false;
    }
  },

  async updateFullSettings(settings: any): Promise<{ success: boolean; data?: any; error?: string }> {
    try {
      const res = await authorizedFetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings })
      });
      const data = await res.json();
      return { success: res.ok && data.success, data, error: data.error };
    } catch (e: any) {
      console.warn('Backend updateFullSettings failed:', e);
      return { success: false, error: e.message || 'خطأ في تحديث الإعدادات' };
    }
  },

  async checkReferentialIntegrity(type: 'branch' | 'category' | 'vendor' | 'employee', name: string, id?: string): Promise<{ canDelete: boolean; linkedCount: number; sampleTransactions?: any[]; reason?: string }> {
    try {
      const res = await authorizedFetch('/api/settings/check-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, name, id })
      });
      if (!res.ok) {
        return { canDelete: false, linkedCount: 0, reason: 'تعذر التحقق من السيرفر' };
      }
      return await res.json();
    } catch (e) {
      console.warn('checkReferentialIntegrity failed:', e);
      return { canDelete: false, linkedCount: 0, reason: 'خطأ في الاتصال' };
    }
  },

  async deleteSettingItem(type: string, id: string, forceSoftDelete = false): Promise<{ success: boolean; softDeleted?: boolean; hardDeleted?: boolean; error?: string; message?: string }> {
    try {
      const res = await authorizedFetch(`/api/settings/${type}/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceSoftDelete })
      });
      return await res.json();
    } catch (e: any) {
      return { success: false, error: e.message || 'فشل حذف البند' };
    }
  },

  // 3. Transactions CRUD
  async getTransactions(filters?: Partial<ReportFilter>): Promise<ReportData | null> {
    try {
      const params = new URLSearchParams();
      if (filters?.branch) params.append('branch', filters.branch);
      if (filters?.employee) params.append('employee', filters.employee);
      if (filters?.category) params.append('category', filters.category);
      if (filters?.department) params.append('department', filters.department);
      if (filters?.startDate) params.append('startDate', filters.startDate);
      if (filters?.endDate) params.append('endDate', filters.endDate);

      const res = await authorizedFetch(`/api/transactions?${params.toString()}`);
      if (!res.ok) return null;
      const data = await res.json();
      return {
        rows: data.rows || [],
        total: data.total || (data.rows ? data.rows.length : 0)
      };
    } catch (e) {
      console.warn('Backend getTransactions failed:', e);
      return null;
    }
  },

  async addTransaction(transaction: any): Promise<{ success: boolean; id?: string; error?: string }> {
    try {
      const res = await authorizedFetch('/api/transactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(transaction)
      });
      return await res.json();
    } catch (e: any) {
      return { success: false, error: e.message || 'خطأ في الاتصال بالخادم' };
    }
  },

  async updateTransaction(id: string, data: any): Promise<{ success: boolean; error?: string }> {
    try {
      const res = await authorizedFetch(`/api/transactions/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
      return await res.json();
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  },

  async deleteTransaction(id: string): Promise<{ success: boolean; error?: string }> {
    try {
      const res = await authorizedFetch(`/api/transactions/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      });
      return await res.json();
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  },

  // 4. Balances
  async getBalances(): Promise<EmployeeBalance[] | null> {
    try {
      const res = await authorizedFetch('/api/balances');
      if (!res.ok) return null;
      const data = await res.json();
      return data.balances || [];
    } catch (e) {
      console.warn('Backend getBalances failed:', e);
      return null;
    }
  },

  // 5. Employees
  async getEmployees(): Promise<{ name: string; balance: number }[] | null> {
    try {
      const res = await authorizedFetch('/api/employees');
      if (!res.ok) return null;
      const data = await res.json();
      return data.employees || [];
    } catch (e) {
      return null;
    }
  },

  async addEmployee(name: string): Promise<{ success: boolean; error?: string }> {
    try {
      const res = await authorizedFetch('/api/employees', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name })
      });
      return await res.json();
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  },

  async deleteEmployee(name: string): Promise<{ success: boolean; error?: string }> {
    try {
      const res = await authorizedFetch(`/api/employees/${encodeURIComponent(name)}`, {
        method: 'DELETE'
      });
      return await res.json();
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  },

  // 6. Orders
  async getOrders(): Promise<Order[]> {
    try {
      const res = await authorizedFetch('/api/orders');
      if (!res.ok) return [];
      const data = await res.json();
      return data.orders || [];
    } catch (e) {
      return [];
    }
  },

  async saveOrder(order: Partial<Order>): Promise<{ success: boolean; order?: Order; error?: string }> {
    try {
      if (order.id) {
        const res = await authorizedFetch(`/api/orders/${encodeURIComponent(order.id)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(order)
        });
        return await res.json();
      } else {
        const res = await authorizedFetch('/api/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(order)
        });
        return await res.json();
      }
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  },

  async deleteOrder(id: string): Promise<{ success: boolean; error?: string }> {
    try {
      const res = await authorizedFetch(`/api/orders/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      });
      return await res.json();
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  },

  // 7. Budgets
  async getBudgets(): Promise<any[]> {
    try {
      const res = await authorizedFetch('/api/budgets');
      if (!res.ok) return [];
      const data = await res.json();
      return data.budgets || [];
    } catch (e) {
      return [];
    }
  },

  async saveBudgets(budgets: any[]): Promise<boolean> {
    try {
      const res = await authorizedFetch('/api/budgets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ budgets })
      });
      return res.ok;
    } catch (e) {
      return false;
    }
  },

  // 8. Settlements
  async getSettlements(): Promise<any[]> {
    try {
      const res = await authorizedFetch('/api/settlements');
      if (!res.ok) return [];
      const data = await res.json();
      return data.settlements || [];
    } catch (e) {
      return [];
    }
  },

  async saveSettlement(settlement: any): Promise<{ success: boolean; settlement?: any }> {
    try {
      const res = await authorizedFetch('/api/settlements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settlement)
      });
      return await res.json();
    } catch (e) {
      return { success: false };
    }
  },

  // 9. Full Sync
  async syncAll(payload: {
    transactions?: any[];
    employees?: any[];
    orders?: any[];
    settings?: { branches?: string[]; categories?: string[] };
  }): Promise<any> {
    try {
      const res = await authorizedFetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) return null;
      return await res.json();
    } catch (e) {
      console.warn('Backend sync failed:', e);
      return null;
    }
  },

  // 9.1 Upload Excel Directly to Supabase in Exact Original Order
  async uploadExcelToSupabase(rows: any[]): Promise<{ success: boolean; message?: string; totalInserted?: number; error?: string }> {
    try {
      const res = await authorizedFetch('/api/supabase/upload-excel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rows })
      });
      return await res.json();
    } catch (e: any) {
      return { success: false, error: e.message || 'فشل الاتصال بالخادم لرفع الإكسيل' };
    }
  },

  // 10. Gemini AI Financial Auditor (Server-Side)
  async requestAiAudit(params: {
    branch?: string;
    month?: string;
    balances?: EmployeeBalance[];
    transactions?: any[];
    prompt?: string;
  }): Promise<{ success: boolean; analysis?: string; error?: string }> {
    try {
      const res = await authorizedFetch('/api/ai/audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params)
      });
      return await res.json();
    } catch (e: any) {
      return { success: false, error: e.message || 'خطأ في الاتصال بخدمة الذكاء الاصطناعي' };
    }
  },

  // 11. Reconciliation Engine
  async getReconciliation(): Promise<any> {
    const res = await authorizedFetch('/api/reconciliation');
    if (!res.ok) {
      throw new Error(`تعذر تحميل تقرير المطابقة المحاسبية (HTTP ${res.status})`);
    }
    const data = await res.json();
    if (!data?.report && !data?.data) {
      throw new Error('لم تُرجع بيانات المطابقة المحاسبية من الخادم');
    }
    return data.report || data.data;
  },

  async reconcileAll(): Promise<any> {
    try {
      const res = await authorizedFetch('/api/reconciliation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      return await res.json();
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  },

  // 12. Audit Trail Logs
  async getAuditLogs(options?: { entityType?: string; limit?: number }): Promise<any[]> {
    const params = new URLSearchParams();
    if (options?.entityType) params.append('entityType', options.entityType);
    if (options?.limit) params.append('limit', String(options.limit));

    const res = await authorizedFetch(`/api/audit-logs?${params.toString()}`);
    if (!res.ok) {
      throw new Error(`تعذر تحميل سجل التعديلات (HTTP ${res.status})`);
    }
    const data = await res.json();
    return data.logs || data.data || [];
  },

  // 13. System Health & Diagnostic Test Suite
  async getTestSuiteDiagnostic(): Promise<any> {
    const res = await authorizedFetch('/api/health/test-suite');
    if (!res.ok) {
      throw new Error(`تعذر تشغيل فحوصات الدقة الحسابية (HTTP ${res.status})`);
    }
    return await res.json();
  }
};
