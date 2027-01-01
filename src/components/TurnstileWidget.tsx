import {useEffect, useRef, useState} from 'react';

const TURNSTILE_SCRIPT_SRC =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const TURNSTILE_FAILED_MESSAGE = 'Security check failed. Please try again.';

interface TurnstileRenderOptions {
  sitekey: string;
  theme?: 'light' | 'dark' | 'auto';
  size?: 'normal' | 'compact' | 'flexible';
  retry?: 'auto' | 'never';
  action?: string;
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: (errorCode?: string | number) => boolean | void;
}

interface TurnstileGlobal {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileGlobal;
  }
}

let turnstileScriptPromise: Promise<boolean> | null = null;

export function getTurnstileSiteKey(): string {
  try {
    const env = (import.meta as {env?: Record<string, string | undefined>}).env;
    const raw = (env?.VITE_TURNSTILE_SITE_KEY ?? '').trim();
    if (!raw || raw.includes('...') || raw.includes('[') || raw.length < 10) {
      return '';
    }
    return raw;
  } catch {
    return '';
  }
}

export function isTurnstileConfigured(): boolean {
  return Boolean(getTurnstileSiteKey());
}

function loadTurnstileScript(): Promise<boolean> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(false);
  }
  if (window.turnstile && typeof window.turnstile.render === 'function') {
    return Promise.resolve(true);
  }
  if (turnstileScriptPromise) {
    return turnstileScriptPromise;
  }

  turnstileScriptPromise = new Promise<boolean>((resolve) => {
    try {
      const existing = document.querySelector<HTMLScriptElement>(
        `script[src="${TURNSTILE_SCRIPT_SRC}"]`
      );
      if (existing) {
        if (window.turnstile && typeof window.turnstile.render === 'function') {
          resolve(true);
          return;
        }
        existing.addEventListener('load', () => resolve(Boolean(window.turnstile)), {once: true});
        existing.addEventListener('error', () => {
          turnstileScriptPromise = null;
          resolve(false);
        }, {once: true});
        return;
      }

      const script = document.createElement('script');
      script.src = TURNSTILE_SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      script.addEventListener('load', () => resolve(Boolean(window.turnstile)), {once: true});
      script.addEventListener('error', () => {
        turnstileScriptPromise = null;
        resolve(false);
      }, {once: true});
      document.head.appendChild(script);
    } catch {
      turnstileScriptPromise = null;
      resolve(false);
    }
  });

  return turnstileScriptPromise;
}

export async function verifyClientTurnstileToken(
  token: string,
  action: string
): Promise<{ok: boolean; message?: string}> {
  if (!isTurnstileConfigured()) {
    return {ok: true};
  }
  if (!token.trim()) {
    return {ok: false, message: 'Please complete the security check before submitting.'};
  }

  try {
    const res = await fetch('/api/security/verify-turnstile', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({turnstileToken: token.trim(), action}),
    });
    if (res.ok) {
      return {ok: true};
    }
    const data = (await res.json().catch(() => null)) as {error?: string} | null;
    return {
      ok: false,
      message: data?.error || TURNSTILE_FAILED_MESSAGE,
    };
  } catch {
    return {ok: false, message: TURNSTILE_FAILED_MESSAGE};
  }
}

export interface TurnstileWidgetProps {
  onVerify: (token: string) => void;
  onExpire?: () => void;
  onError?: () => void;
  resetKey?: number;
  action?: string;
  className?: string;
}

export function TurnstileWidget({
  onVerify,
  onExpire,
  onError,
  resetKey = 0,
  action,
  className,
}: TurnstileWidgetProps) {
  const siteKey = getTurnstileSiteKey();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const callbacksRef = useRef({onVerify, onExpire, onError});
  const lastResetKeyRef = useRef<number>(resetKey);
  const [widgetNotice, setWidgetNotice] = useState<string | null>(null);

  callbacksRef.current = {onVerify, onExpire, onError};

  useEffect(() => {
    if (!siteKey) return;
    let cancelled = false;
    setWidgetNotice(null);

    void loadTurnstileScript().then((loaded) => {
      if (cancelled || !loaded || !containerRef.current || !window.turnstile) {
        if (!cancelled && !loaded) {
          callbacksRef.current.onError?.();
        }
        return;
      }

      try {
        if (widgetIdRef.current) {
          window.turnstile.remove(widgetIdRef.current);
          widgetIdRef.current = null;
        }
        widgetIdRef.current = window.turnstile.render(containerRef.current, {
          sitekey: siteKey,
          theme: 'light',
          size: 'compact',
          retry: 'never',
          ...(action ? {action} : {}),
          callback: (token: string) => {
            setWidgetNotice(null);
            callbacksRef.current.onVerify(token);
          },
          'expired-callback': () => {
            callbacksRef.current.onExpire?.();
          },
          'error-callback': (errorCode?: string | number) => {
            if (String(errorCode || '').startsWith('110200')) {
              setWidgetNotice('Cloudflare Turnstile is not allowlisted for this preview host yet.');
            }
            callbacksRef.current.onError?.();
            return true;
          },
        });
      } catch {
        callbacksRef.current.onError?.();
      }
    });

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // Ignore cleanup errors from third-party script
        }
        widgetIdRef.current = null;
      }
    };
  }, [siteKey, action]);

  useEffect(() => {
    if (!siteKey || resetKey === lastResetKeyRef.current) return;
    lastResetKeyRef.current = resetKey;
    setWidgetNotice(null);
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        // Ignore reset errors from third-party script
      }
    }
  }, [siteKey, resetKey]);

  if (!siteKey) {
    return null;
  }

  return (
    <div className={className}>
      <div ref={containerRef} />
      {widgetNotice && (
        <p className="mt-1 text-[11px] text-[#92400E]">{widgetNotice}</p>
      )}
    </div>
  );
}
