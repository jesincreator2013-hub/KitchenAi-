export const FAST_LOOKUP_TIMEOUT_MS = 5000;
export const AI_PROVIDER_TIMEOUT_MS = 25000;
export const AI_CHAIN_MAX_WAIT_MS = 35000;
export const TIMEOUT_USER_MESSAGE = 'This took too long—try again or switch to Fast effort.';

export interface SafeFetchOptions extends RequestInit {
  timeoutMs?: number;
  expectJson?: boolean;
}

export interface SafeFetchResult<T = unknown> {
  ok: boolean;
  status: number;
  data: T | null;
  timedOut: boolean;
  aborted: boolean;
  error?: string;
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const maybeErr = err as { name?: unknown; code?: unknown; message?: unknown };
  if (maybeErr.name === 'AbortError' || maybeErr.code === 'ABORT_ERR') return true;
  if (typeof maybeErr.message === 'string' && /aborted|abortError/i.test(maybeErr.message)) {
    return true;
  }
  return false;
}

export function isTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const maybeErr = err as { name?: unknown; message?: unknown };
  if (maybeErr.name === 'TimeoutError') return true;
  if (
    typeof maybeErr.message === 'string' &&
    /timed out|timeout|took too long/i.test(maybeErr.message)
  ) {
    return true;
  }
  return false;
}

/**
 * Shared crash-safe fetch helper:
 * - Enforces an AbortController timeout (always cleared inside `finally`)
 * - Distinguishes external cancellation (`aborted: true`) from timeout (`timedOut: true`)
 * - Never throws AbortError or unguarded JSON errors
 */
export async function safeFetch<T = unknown>(
  url: string,
  options: SafeFetchOptions = {}
): Promise<SafeFetchResult<T>> {
  const { timeoutMs = FAST_LOOKUP_TIMEOUT_MS, expectJson = true, signal: externalSignal, ...init } =
    options;

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      status: 0,
      data: null,
      timedOut: false,
      aborted: false,
      error: 'Device is offline.',
    };
  }

  if (externalSignal?.aborted) {
    return {
      ok: false,
      status: 0,
      data: null,
      timedOut: false,
      aborted: true,
    };
  }

  const controller = new AbortController();
  let timedOut = false;
  let abortedByCaller = false;

  const onExternalAbort = () => {
    abortedByCaller = true;
    controller.abort();
  };

  if (externalSignal) {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(100, timeoutMs));

  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
    });

    if (!res) {
      return {
        ok: false,
        status: 0,
        data: null,
        timedOut: false,
        aborted: false,
        error: 'No response received.',
      };
    }

    if (!expectJson) {
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          data: null,
          timedOut: false,
          aborted: false,
          error: `HTTP ${res.status}`,
        };
      }
      const text = await res.text().catch(() => '');
      return {
        ok: true,
        status: res.status,
        data: text as unknown as T,
        timedOut: false,
        aborted: false,
      };
    }

    const contentType = (res.headers?.get('content-type') ?? '').toLowerCase();
    const isJson = contentType.includes('application/json') || contentType.includes('+json');

    if (!isJson) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        status: res.status,
        data: null,
        timedOut: false,
        aborted: false,
        error: text.trimStart().startsWith('<')
          ? `Server returned HTML instead of JSON (HTTP ${res.status || 'unknown'})`
          : `Non-JSON response (HTTP ${res.status || 'unknown'})`,
      };
    }

    let parsed: T | null = null;
    try {
      parsed = (await res.json()) as T;
    } catch {
      return {
        ok: false,
        status: res.status,
        data: null,
        timedOut: false,
        aborted: false,
        error: `Invalid JSON response (HTTP ${res.status}).`,
      };
    }

    if (!res.ok) {
      const errMsg =
        parsed &&
        typeof parsed === 'object' &&
        'error' in parsed &&
        typeof (parsed as { error?: unknown }).error === 'string'
          ? (parsed as { error: string }).error
          : `HTTP ${res.status}`;
      return {
        ok: false,
        status: res.status,
        data: parsed,
        timedOut: false,
        aborted: false,
        error: errMsg,
      };
    }

    return {
      ok: true,
      status: res.status,
      data: parsed ?? null,
      timedOut: false,
      aborted: false,
    };
  } catch (err) {
    if (abortedByCaller || externalSignal?.aborted) {
      return {
        ok: false,
        status: 0,
        data: null,
        timedOut: false,
        aborted: true,
      };
    }
    if (timedOut || isAbortError(err)) {
      return {
        ok: false,
        status: 0,
        data: null,
        timedOut: true,
        aborted: false,
        error: TIMEOUT_USER_MESSAGE,
      };
    }
    return {
      ok: false,
      status: 0,
      data: null,
      timedOut: false,
      aborted: false,
      error: err instanceof Error ? err.message : 'Network request failed.',
    };
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Fast JSON lookup helper (default 5000ms):
 * Aborts cleanly on timeout/offline/failure and returns `null` without throwing.
 */
export async function safeFetchFastJson<T = unknown>(
  url: string,
  options: Omit<SafeFetchOptions, 'expectJson'> = {}
): Promise<T | null> {
  const res = await safeFetch<T>(url, {
    method: 'GET',
    timeoutMs: FAST_LOOKUP_TIMEOUT_MS,
    ...options,
    expectJson: true,
  });
  return res.ok ? res.data : null;
}
