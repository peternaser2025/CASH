import crypto from 'crypto';
import type express from 'express';
import fs from 'fs';
import path from 'path';

// Load Firebase Project ID from applet config
let FIREBASE_PROJECT_ID = 'gen-lang-client-0010089493';
try {
  const cfgPath = path.join(process.cwd(), 'firebase-applet-config.json');
  if (fs.existsSync(cfgPath)) {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
    if (raw.projectId) FIREBASE_PROJECT_ID = String(raw.projectId);
  }
} catch {
  // Fallback to provisioned projectId
}

export const ADMIN_EMAILS = new Set([
  'daralsalam2factory@gmail.com',
  'peter_naser@yahoo.com'
]);

export interface VerifiedAuthUser {
  uid: string;
  email: string;
  name: string;
  role: 'admin' | 'user';
  emailVerified: boolean;
}

declare global {
  namespace Express {
    interface Request {
      authUser?: VerifiedAuthUser;
    }
  }
}

const GOOGLE_CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
let cachedCerts: Record<string, string> = {};
let certsExpiresAt = 0;

async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (now < certsExpiresAt && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }

  const response = await fetch(GOOGLE_CERTS_URL);
  if (!response.ok) {
    throw new Error(`Failed to fetch Firebase public certificates (${response.status})`);
  }

  const cacheControl = response.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? parseInt(maxAgeMatch[1], 10) : 3600;

  cachedCerts = (await response.json()) as Record<string, string>;
  certsExpiresAt = now + maxAgeSec * 1000;
  return cachedCerts;
}

function decodeBase64Url(segment: string): Buffer {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4;
  const padded = pad === 0 ? normalized : normalized + '='.repeat(4 - pad);
  return Buffer.from(padded, 'base64');
}

export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedAuthUser> {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed token');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  const header = JSON.parse(decodeBase64Url(headerB64).toString('utf8'));
  const payload = JSON.parse(decodeBase64Url(payloadB64).toString('utf8'));

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported token algorithm');
  }

  const certs = await getFirebasePublicCerts();
  const certPem = certs[header.kid];
  if (!certPem) {
    throw new Error('Unknown token key ID');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();

  const signature = decodeBase64Url(signatureB64);
  const isValidSignature = verifier.verify(certPem, signature);
  if (!isValidSignature) {
    throw new Error('Invalid token signature');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.aud !== FIREBASE_PROJECT_ID) {
    throw new Error('Invalid token audience');
  }
  if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) {
    throw new Error('Invalid token issuer');
  }
  if (typeof payload.sub !== 'string' || !payload.sub.trim()) {
    throw new Error('Missing subject');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Token expired');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Token issued in the future');
  }

  const email = String(payload.email || '').trim().toLowerCase();
  const role: 'admin' | 'user' = email && ADMIN_EMAILS.has(email) ? 'admin' : 'user';

  return {
    uid: payload.sub,
    email,
    name: String(payload.name || email || 'مستخدم مسجل'),
    role,
    emailVerified: Boolean(payload.email_verified)
  };
}

/**
 * Fail-closed Firebase Bearer authentication middleware for /api/* routes.
 */
export async function requireAuth(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      error: 'يجب تسجيل الدخول عبر الحساب المعتمد للوصول إلى النظام المالي'
    });
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return res.status(401).json({
      success: false,
      error: 'رمز التحقق غير موجود'
    });
  }

  try {
    req.authUser = await verifyFirebaseIdToken(token);
    return next();
  } catch (err: any) {
    return res.status(401).json({
      success: false,
      error: 'انتهت صلاحية الجلسة أو رمز التحقق غير صالح. يرجى إعادة تسجيل الدخول.'
    });
  }
}

/**
 * Requires verified Admin role for privileged mutations & configuration edits.
 */
export function requireAdmin(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  if (!req.authUser) {
    return res.status(401).json({
      success: false,
      error: 'مصادقة مطلوبة'
    });
  }
  if (req.authUser.role !== 'admin') {
    return res.status(403).json({
      success: false,
      error: 'هذه العملية محصورة بصلاحية المدير العام فقط'
    });
  }
  return next();
}
