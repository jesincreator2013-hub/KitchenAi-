import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import express from 'express';
import {checkSlidingWindowRateLimit} from '../src/utils/formSecurity';

// Server-side gate for all /api/ai/* routes:
// 1. Same-origin tripwire header (cheap bot filter)
// 2. Per-IP sliding-window rate limit
// 3. Firebase ID token verification via Google Identity Toolkit (no extra dependency)
// 4. Role resolution via Firestore REST using the caller's own verified token
//    Verified accounts and roles are cached in-memory for 10 minutes.

const FIREBASE_LOOKUP_URL = 'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=';
const TOKEN_CACHE_TTL_MS = 10 * 60_000;
const TOKEN_CACHE_MAX = 500;
const AI_IP_RATE_LIMIT = 40;
const AI_IP_RATE_WINDOW_MS = 60_000;

export const AI_CLIENT_HEADER = 'x-kitchenai-client';
export const AI_CLIENT_HEADER_VALUE = 'web-app';

export const AI_SIGNIN_REQUIRED_MESSAGE = 'Sign in to use the AI chef features.';

export type AiUserRole = 'member' | 'editor' | 'admin';

export interface VerifiedAiUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  disabled: boolean;
  role: AiUserRole;
  expiresAt: number;
}

interface FirebaseConfigFile {
  apiKey?: string;
  projectId?: string;
  firestoreDatabaseId?: string;
}

let cachedConfig: FirebaseConfigFile | null = null;

function readFirebaseConfig(): FirebaseConfigFile {
  if (cachedConfig) return cachedConfig;
  try {
    cachedConfig = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'firebase-applet-config.json'), 'utf8')
    ) as FirebaseConfigFile;
  } catch {
    cachedConfig = {};
  }
  return cachedConfig;
}

const verifiedTokenCache = new Map<string, VerifiedAiUser>();

function cacheVerified(fingerprint: string, user: VerifiedAiUser): void {
  if (verifiedTokenCache.size >= TOKEN_CACHE_MAX) {
    const oldest = verifiedTokenCache.keys().next().value;
    if (oldest) verifiedTokenCache.delete(oldest);
  }
  verifiedTokenCache.set(fingerprint, user);
}

export function resetVerifiedTokenCacheForTest(): void {
  verifiedTokenCache.clear();
}

export function normalizeAiRole(rawRole: unknown): AiUserRole {
  const role = String(rawRole || '').trim().toLowerCase();
  return role === 'admin' || role === 'editor' ? role : 'member';
}

export function parseFirestoreRoleDoc(payload: unknown): AiUserRole {
  const doc = payload as {fields?: {role?: {stringValue?: unknown}}} | null;
  return normalizeAiRole(doc?.fields?.role?.stringValue);
}

export async function verifyFirebaseIdToken(
  idToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<VerifiedAiUser | null> {
  const cleanToken = idToken.trim();
  if (!cleanToken || cleanToken.length > 2400) return null;

  const fingerprint = crypto.createHash('sha256').update(cleanToken).digest('hex');
  const cached = verifiedTokenCache.get(fingerprint);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }
  if (cached) verifiedTokenCache.delete(fingerprint);

  const {apiKey, projectId, firestoreDatabaseId} = readFirebaseConfig();
  const webKey = process.env.FIREBASE_WEB_API_KEY?.trim() || apiKey || '';
  if (!webKey) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetchImpl(`${FIREBASE_LOOKUP_URL}${webKey}`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({idToken: cleanToken}),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const payload = (await res.json()) as {
      users?: Array<{
        localId?: string;
        email?: string;
        emailVerified?: boolean;
        disabled?: boolean;
      }>;
    };
    const account = payload.users?.[0];
    if (!account?.localId) return null;

    let role: AiUserRole = 'member';
    if (projectId && firestoreDatabaseId) {
      try {
        const roleUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${firestoreDatabaseId}/documents/users/${account.localId}`;
        const roleRes = await fetchImpl(roleUrl, {
          method: 'GET',
          headers: {Authorization: `Bearer ${cleanToken}`},
          signal: controller.signal,
        });
        if (roleRes.ok) {
          role = parseFirestoreRoleDoc(await roleRes.json());
        }
      } catch {
        // Least privilege: default to member when role lookup fails
      }
    }

    const verified: VerifiedAiUser = {
      uid: account.localId.slice(0, 128),
      email: String(account.email || '').slice(0, 160),
      emailVerified: Boolean(account.emailVerified),
      disabled: Boolean(account.disabled),
      role,
      expiresAt: Date.now() + TOKEN_CACHE_TTL_MS,
    };
    cacheVerified(fingerprint, verified);
    return verified;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function getVerifiedAiUser(req: express.Request): VerifiedAiUser | null {
  const authHeader = req.headers.authorization || '';
  return authHeader.startsWith('Bearer ')
    ? ((req as express.Request & {verifiedAiUser?: VerifiedAiUser | null}).verifiedAiUser ?? null)
    : null;
}

function extractBearerToken(req: express.Request): string {
  const authHeader = req.headers.authorization || '';
  return authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
}

async function verifyAndAttach(req: express.Request): Promise<VerifiedAiUser | null> {
  const idToken = extractBearerToken(req);
  const user = idToken ? await verifyFirebaseIdToken(idToken) : null;
  (req as express.Request & {verifiedAiUser?: VerifiedAiUser | null}).verifiedAiUser = user;
  return user;
}

export function aiRequestGuard(): express.RequestHandler {
  return async (req, res, next) => {
    if (req.headers[AI_CLIENT_HEADER] !== AI_CLIENT_HEADER_VALUE) {
      res.status(403).json({ok: false, error: 'Request blocked.'});
      return;
    }

    const clientIp = req.headers['x-forwarded-for']
      ? String(req.headers['x-forwarded-for']).split(',')[0].trim().slice(0, 80)
      : String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 80);
    const rate = checkSlidingWindowRateLimit(`ai-endpoint:${clientIp}`, {
      maxRequests: AI_IP_RATE_LIMIT,
      windowMs: AI_IP_RATE_WINDOW_MS,
    });
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        error: rate.message || 'Too many AI requests right now. Please wait a moment and try again.',
      });
      return;
    }

    const user = await verifyAndAttach(req);
    if (!user) {
      res.status(401).json({ok: false, error: AI_SIGNIN_REQUIRED_MESSAGE, authRequired: true});
      return;
    }
    if (user.disabled) {
      res.status(403).json({ok: false, error: 'This account has been disabled.'});
      return;
    }

    next();
  };
}

export function requireAiRole(minimumRole: 'editor' | 'admin'): express.RequestHandler {
  return async (req, res, next) => {
    const existing = getVerifiedAiUser(req);
    const user = existing ?? (await verifyAndAttach(req));
    if (!user) {
      res.status(401).json({ok: false, error: AI_SIGNIN_REQUIRED_MESSAGE, authRequired: true});
      return;
    }
    const allowed =
      minimumRole === 'admin' ? user.role === 'admin' : user.role === 'admin' || user.role === 'editor';
    if (!allowed) {
      res.status(403).json({ok: false, error: 'You do not have permission for this feature.'});
      return;
    }
    next();
  };
}
