import { GoogleAuthProvider, signInWithPopup, Auth } from 'firebase/auth';

// Strict in-memory OAuth token cache (never written to localStorage or sessionStorage)
let cachedAccessToken: string | null = null;

export const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/tasks',
  'https://www.googleapis.com/auth/calendar.events'
] as const;

export const workspaceService = {
  setAccessToken(token: string | null) {
    cachedAccessToken = token;
    // Purge any legacy persisted OAuth token if present
    try {
      sessionStorage.removeItem('google_oauth_token');
    } catch {}
  },

  getAccessToken(): string | null {
    return cachedAccessToken;
  },

  hasActiveToken(): boolean {
    return !!cachedAccessToken;
  },

  async connectGoogle(auth: Auth): Promise<string> {
    const provider = new GoogleAuthProvider();
    WORKSPACE_SCOPES.forEach(scope => provider.addScope(scope));

    try {
      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      if (!credential?.accessToken) {
        throw new Error('فشل الحصول على رمز الوصول لخدمات Google Workspace');
      }
      this.setAccessToken(credential.accessToken);
      return credential.accessToken;
    } catch (error) {
      console.error('Error connecting to Google Workspace:', error);
      throw error;
    }
  },

  handleUnauthorized(res: Response) {
    if (res.status === 401) {
      this.setAccessToken(null);
      throw new Error('انتهت صلاحية جلسة Google Workspace. يرجى إعادة الاتصال.');
    }
  },

  // 1. GOOGLE SHEETS API
  async listSpreadsheets(): Promise<any[]> {
    const token = this.getAccessToken();
    if (!token) throw new Error('يرجى الاتصال بـ Google أولاً');

    const res = await fetch(
      "https://www.googleapis.com/drive/v3/files?q=mimeType='application/vnd.google-apps.spreadsheet' and trashed=false&pageSize=20&fields=files(id,name,webViewLink,modifiedTime)",
      { headers: { Authorization: `Bearer ${token}` } }
    );
    this.handleUnauthorized(res);
    if (!res.ok) throw new Error('فشل جلب جداول البيانات من Google');
    const data = await res.json();
    return data.files || [];
  },

  async createSpreadsheet(title: string): Promise<any> {
    const token = this.getAccessToken();
    if (!token) throw new Error('يرجى الاتصال بـ Google أولاً');

    const res = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ properties: { title } })
    });
    this.handleUnauthorized(res);
    if (!res.ok) throw new Error('فشل إنشاء جدول بيانات جديد');
    return await res.json();
  },

  async appendRowToSheet(spreadsheetId: string, sheetName: string, values: any[][]): Promise<any> {
    const token = this.getAccessToken();
    if (!token) throw new Error('يرجى الاتصال بـ Google أولاً');

    const range = `${sheetName}!A1`;
    const res = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ values })
      }
    );
    this.handleUnauthorized(res);
    if (!res.ok) throw new Error('فشل إضافة السطور لجدول البيانات');
    return await res.json();
  },

  async getSheetValues(spreadsheetId: string, range: string): Promise<any[][]> {
    const token = this.getAccessToken();
    if (!token) throw new Error('يرجى الاتصال بـ Google أولاً');

    const res = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    this.handleUnauthorized(res);
    if (!res.ok) throw new Error('فشل جلب قيم جدول البيانات');
    const data = await res.json();
    return data.values || [];
  },

  // 2. GOOGLE DRIVE API (least-privilege drive.file scope)
  async listDriveFiles(): Promise<any[]> {
    const token = this.getAccessToken();
    if (!token) throw new Error('يرجى الاتصال بـ Google أولاً');

    const res = await fetch(
      'https://www.googleapis.com/drive/v3/files?q=trashed=false&pageSize=15&fields=files(id,name,mimeType,webViewLink,iconLink,thumbnailLink,size,modifiedTime)&orderBy=modifiedTime desc',
      { headers: { Authorization: `Bearer ${token}` } }
    );
    this.handleUnauthorized(res);
    if (!res.ok) throw new Error('فشل جلب ملفات Google Drive');
    const data = await res.json();
    return data.files || [];
  },

  async uploadFileToDrive(name: string, content: string, mimeType: string = 'text/plain'): Promise<any> {
    const token = this.getAccessToken();
    if (!token) throw new Error('يرجى الاتصال بـ Google أولاً');

    const metadataRes = await fetch('https://www.googleapis.com/drive/v3/files', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ name, mimeType })
    });
    this.handleUnauthorized(metadataRes);
    if (!metadataRes.ok) throw new Error('فشل إنشاء ملف على Google Drive');
    const file = await metadataRes.json();

    const mediaRes = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(file.id)}?uploadType=media`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': mimeType
      },
      body: content
    });
    this.handleUnauthorized(mediaRes);
    if (!mediaRes.ok) throw new Error('فشل رفع محتوى الملف لـ Google Drive');
    return await mediaRes.json();
  },

  async deleteDriveFile(fileId: string): Promise<void> {
    const token = this.getAccessToken();
    if (!token) throw new Error('يرجى الاتصال بـ Google أولاً');

    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` }
    });
    this.handleUnauthorized(res);
    if (!res.ok) throw new Error('فشل حذف الملف من Google Drive');
  },

  // 3. GOOGLE DOCS API
  async createDocReport(title: string, bodyText: string): Promise<any> {
    const token = this.getAccessToken();
    if (!token) throw new Error('يرجى الاتصال بـ Google أولاً');

    const createRes = await fetch('https://docs.googleapis.com/v1/documents', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ title })
    });
    this.handleUnauthorized(createRes);
    if (!createRes.ok) throw new Error('فشل إنشاء مستند Google Docs');
    const doc = await createRes.json();

    const updateRes = await fetch(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(doc.documentId)}:batchUpdate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        requests: [{ insertText: { text: bodyText, location: { index: 1 } } }]
      })
    });
    this.handleUnauthorized(updateRes);
    if (!updateRes.ok) throw new Error('فشل تحديث محتوى مستند Google Docs');
    return doc;
  },

  // 4. GOOGLE TASKS API
  async listTaskLists(): Promise<any[]> {
    const token = this.getAccessToken();
    if (!token) throw new Error('يرجى الاتصال بـ Google أولاً');

    const res = await fetch('https://tasks.googleapis.com/v1/users/@me/lists', {
      headers: { Authorization: `Bearer ${token}` }
    });
    this.handleUnauthorized(res);
    if (!res.ok) throw new Error('فشل جلب قوائم المهام');
    const data = await res.json();
    return data.items || [];
  },

  async listTasks(listId: string): Promise<any[]> {
    const token = this.getAccessToken();
    if (!token) throw new Error('يرجى الاتصال بـ Google أولاً');

    const res = await fetch(`https://tasks.googleapis.com/v1/lists/${encodeURIComponent(listId)}/tasks`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    this.handleUnauthorized(res);
    if (!res.ok) throw new Error('فشل جلب المهام');
    const data = await res.json();
    return data.items || [];
  },

  async createGoogleTask(listId: string, title: string, notes?: string, due?: string): Promise<any> {
    const token = this.getAccessToken();
    if (!token) throw new Error('يرجى الاتصال بـ Google أولاً');

    const res = await fetch(`https://tasks.googleapis.com/v1/lists/${encodeURIComponent(listId)}/tasks`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        title,
        notes,
        due: due ? new Date(due).toISOString() : undefined
      })
    });
    this.handleUnauthorized(res);
    if (!res.ok) throw new Error('فشل إنشاء مهمة جديدة');
    return await res.json();
  },

  async completeGoogleTask(listId: string, taskId: string): Promise<void> {
    const token = this.getAccessToken();
    if (!token) throw new Error('يرجى الاتصال بـ Google أولاً');

    const res = await fetch(`https://tasks.googleapis.com/v1/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ status: 'completed' })
    });
    this.handleUnauthorized(res);
    if (!res.ok) throw new Error('فشل تحديث حالة المهمة');
  },

  // 5. GOOGLE CALENDAR API (calendar.events scope)
  async listCalendarEvents(calendarId: string = 'primary'): Promise<any[]> {
    const token = this.getAccessToken();
    if (!token) throw new Error('يرجى الاتصال بـ Google أولاً');

    const res = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?maxResults=25&orderBy=startTime&singleEvents=true&timeMin=${encodeURIComponent(new Date().toISOString())}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    this.handleUnauthorized(res);
    if (!res.ok) {
      throw new Error('تعذر قراءة أحداث التقويم بصلاحية النطاق المحدد (calendar.events)');
    }
    const data = await res.json();
    return data.items || [];
  },

  async createCalendarEvent(calendarId: string = 'primary', eventData: {
    summary: string;
    description?: string;
    startDate: string;
    endDate?: string;
  }): Promise<any> {
    const token = this.getAccessToken();
    if (!token) throw new Error('يرجى الاتصال بـ Google أولاً');

    const res = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          summary: eventData.summary,
          description: eventData.description,
          start: { date: eventData.startDate },
          end: { date: eventData.endDate || eventData.startDate },
          reminders: {
            useDefault: false,
            overrides: [
              { method: 'popup', minutes: 1440 },
              { method: 'email', minutes: 1440 },
              { method: 'popup', minutes: 180 }
            ]
          }
        })
      }
    );

    this.handleUnauthorized(res);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || 'فشل إضافة الموعد إلى تقويم Google');
    }
    return await res.json();
  }
};
