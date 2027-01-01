// Pure, reusable input validation, bot protection, rate limiting, and safe error helpers.
// Zero UI dependencies — safe to use in both browser components and Node tests.

export const MIN_FORM_SUBMIT_DELAY_MS = 2000;
export const DEFAULT_RATE_LIMIT_MAX = 5;
export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const PHONE_CHARS_REGEX = /^[0-9+\-\s()]+$/;
export const PRICE_TEXT_CHARS_REGEX = /^[0-9.,\sA-Za-z₹$£€]+$/;

export function trimText(value: unknown, maxLen?: number): string {
  const clean = typeof value === 'string' ? value.trim() : String(value ?? '').trim();
  return typeof maxLen === 'number' && maxLen >= 0 ? clean.slice(0, maxLen) : clean;
}

export function isValidEmail(email: string): boolean {
  const clean = trimText(email);
  return clean.length >= 5 && clean.length <= 120 && EMAIL_REGEX.test(clean);
}

export function isValidPhone(phone: string, allowEmpty = false): boolean {
  const clean = trimText(phone);
  if (!clean) return allowEmpty;
  if (clean.length > 30 || !PHONE_CHARS_REGEX.test(clean)) return false;
  const digits = clean.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

export function isValidEmailOrPhone(contact: string): boolean {
  const clean = trimText(contact);
  if (clean.length < 5 || clean.length > 120) return false;
  return isValidEmail(clean) || isValidPhone(clean, false);
}

export function isValidHttpUrl(url: string, allowEmpty = true): boolean {
  const clean = trimText(url);
  if (!clean) return allowEmpty;
  if (clean.length > 500) return false;
  if (clean.startsWith('//') || /\s/.test(clean)) return false;
  try {
    const parsed = new URL(clean);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isValidNonNegativePriceNumber(value: unknown): boolean {
  if (value === '' || value === null || value === undefined) return false;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 && num <= 10_000_000;
}

export function isValidNonNegativePriceText(priceText: string, allowEmpty = true): boolean {
  const clean = trimText(priceText);
  if (!clean) return allowEmpty;
  if (clean.length > 40) return false;
  // Reject any negative sign or parentheses-wrapped negative amounts
  if (clean.includes('-') || /^\(.*\)$/.test(clean)) return false;
  if (!PRICE_TEXT_CHARS_REGEX.test(clean)) return false;
  const numericMatches = clean.match(/\d+(?:[.,]\d+)?/g);
  if (!numericMatches || numericMatches.length === 0) return false;
  return true;
}

export interface BotCheckResult {
  allowed: boolean;
  blockedSilently: boolean;
  message: string | null;
}

export function checkBotProtection(params: {
  honeypotValue?: string | null;
  formLoadedAtMs?: number | null;
  nowMs?: number;
  minDelayMs?: number;
}): BotCheckResult {
  const honeypot = trimText(params.honeypotValue ?? '');
  if (honeypot.length > 0) {
    // Honeypot filled — silently block without tipping off bots
    return {
      allowed: false,
      blockedSilently: true,
      message: null,
    };
  }

  const now = typeof params.nowMs === 'number' ? params.nowMs : Date.now();
  const minDelay =
    typeof params.minDelayMs === 'number' ? params.minDelayMs : MIN_FORM_SUBMIT_DELAY_MS;
  const loadedAt = typeof params.formLoadedAtMs === 'number' ? params.formLoadedAtMs : 0;

  if (loadedAt > 0 && now - loadedAt < minDelay) {
    return {
      allowed: false,
      blockedSilently: false,
      message: 'Please wait a moment before submitting the form.',
    };
  }

  return {
    allowed: true,
    blockedSilently: false,
    message: null,
  };
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  message: string | null;
}

const sessionBuckets = new Map<string, number[]>();

export function checkSlidingWindowRateLimit(
  bucketKey: string,
  options?: {
    nowMs?: number;
    maxRequests?: number;
    windowMs?: number;
    store?: Map<string, number[]>;
  }
): RateLimitResult {
  const store = options?.store ?? sessionBuckets;
  const now = typeof options?.nowMs === 'number' ? options.nowMs : Date.now();
  const maxRequests = options?.maxRequests ?? DEFAULT_RATE_LIMIT_MAX;
  const windowMs = options?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS;

  const existing = store.get(bucketKey) ?? [];
  const active = existing.filter((ts) => now - ts < windowMs);

  if (active.length >= maxRequests) {
    const oldest = active[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    store.set(bucketKey, active);
    return {
      allowed: false,
      retryAfterSeconds,
      message: `Too many submissions right now. Please wait ${retryAfterSeconds} second${retryAfterSeconds === 1 ? '' : 's'} and try again.`,
    };
  }

  active.push(now);
  store.set(bucketKey, active);

  // Opportunistic cleanup to keep memory bounded
  if (store.size > 500) {
    for (const [k, timestamps] of store.entries()) {
      const stillActive = timestamps.filter((ts) => now - ts < windowMs);
      if (stillActive.length === 0) store.delete(k);
      else store.set(k, stillActive);
    }
  }

  return {
    allowed: true,
    retryAfterSeconds: 0,
    message: null,
  };
}

export function resetRateLimitStore(store: Map<string, number[]> = sessionBuckets): void {
  store.clear();
}

export function toSafeErrorMessage(
  err: unknown,
  fallback = 'Something went wrong. Please try again.'
): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const cleaned = raw.trim();
  if (!cleaned) return fallback;

  // Unwrap structured JSON diagnostic payloads without exposing internal keys or stacks
  if (cleaned.startsWith('{') && cleaned.endsWith('}')) {
    try {
      const parsed = JSON.parse(cleaned) as { error?: string; message?: string };
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        return toSafeErrorMessage(parsed.error, fallback);
      }
      if (typeof parsed.message === 'string' && parsed.message.trim()) {
        return toSafeErrorMessage(parsed.message, fallback);
      }
    } catch {
      return fallback;
    }
  }

  if (/permission[-_ ]denied|missing or insufficient permissions/i.test(cleaned)) {
    return 'You do not have permission to perform this action.';
  }
  if (/network|failed to fetch|offline/i.test(cleaned)) {
    return 'Unable to connect right now. Check your internet connection and try again.';
  }
  if (/timeout|timed out/i.test(cleaned)) {
    return 'This took too long. Please try again in a moment.';
  }
  if (/quota|rate[- ]?limit|too[- ]?many[- ]?requests|429/i.test(cleaned)) {
    return 'Too many requests right now. Please wait a moment and try again.';
  }
  if (/invalid[-_ ]credential|wrong[-_ ]password|user[-_ ]not[-_ ]found/i.test(cleaned)) {
    return 'Invalid email or password.';
  }
  if (/operation[-_ ]not[-_ ]allowed/i.test(cleaned)) {
    return 'This sign-in method is not enabled yet.';
  }

  // Never leak stack traces, SQLite internals, file paths, or raw Firebase/API codes
  if (
    /\bat\s+\w+\s*\(|\bSQLITE_\w+|\bFirebaseError\b|\bECONN\w+|\bERR_\w+|\/app\/|node_modules/i.test(
      cleaned
    ) ||
    cleaned.includes('\n')
  ) {
    return fallback;
  }

  return cleaned.length > 180 ? `${cleaned.slice(0, 177)}...` : cleaned;
}
