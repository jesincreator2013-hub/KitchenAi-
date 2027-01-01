export const TURNSTILE_FAILED_MESSAGE = 'Security check failed. Please try again.';

const TURNSTILE_SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const DEFAULT_TIMEOUT_MS = 5000;

let warnedMissingSecret = false;

export interface TurnstileVerifyResult {
  ok: boolean;
  skipped: boolean;
  message?: string;
}

export interface VerifyTurnstileParams {
  token?: unknown;
  remoteIp?: string;
  secretKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function normalizeSecretKey(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || trimmed.includes('...') || trimmed.includes('[') || trimmed.length < 10) {
    return '';
  }
  return trimmed;
}

export async function verifyTurnstileToken({
  token,
  remoteIp,
  secretKey,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}: VerifyTurnstileParams): Promise<TurnstileVerifyResult> {
  const rawSecret = secretKey !== undefined ? secretKey : process.env.TURNSTILE_SECRET_KEY;
  const secret = normalizeSecretKey(rawSecret);

  if (!secret) {
    if (!warnedMissingSecret) {
      warnedMissingSecret = true;
      console.warn(
        '[Turnstile] TURNSTILE_SECRET_KEY is not configured; skipping Turnstile verification.'
      );
    }
    return {ok: true, skipped: true};
  }

  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!cleanToken) {
    return {ok: false, skipped: false, message: TURNSTILE_FAILED_MESSAGE};
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const payload: {secret: string; response: string; remoteip?: string} = {
      secret,
      response: cleanToken,
    };
    const cleanIp = typeof remoteIp === 'string' ? remoteIp.trim() : '';
    if (cleanIp && cleanIp !== 'unknown') {
      payload.remoteip = cleanIp;
    }

    const res = await fetchImpl(TURNSTILE_SITEVERIFY_URL, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!res.ok) {
      return {ok: false, skipped: false, message: TURNSTILE_FAILED_MESSAGE};
    }

    const data = (await res.json()) as {success?: unknown} | null;
    if (data && data.success === true) {
      return {ok: true, skipped: false};
    }

    return {ok: false, skipped: false, message: TURNSTILE_FAILED_MESSAGE};
  } catch {
    return {ok: false, skipped: false, message: TURNSTILE_FAILED_MESSAGE};
  } finally {
    clearTimeout(timer);
  }
}

export function resetTurnstileWarningForTest(): void {
  warnedMissingSecret = false;
}
