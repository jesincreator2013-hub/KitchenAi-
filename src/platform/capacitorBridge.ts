// Cross-platform Capacitor-ready bridge with graceful Web PWA fallbacks.

export type HapticStyle = 'light' | 'medium' | 'success' | 'warning';

export function triggerHaptic(style: HapticStyle = 'light'): void {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try {
      const pattern =
        style === 'success'
          ? [16, 40, 24]
          : style === 'warning'
            ? [35, 30, 35]
            : style === 'medium'
              ? 18
              : 8;
      navigator.vibrate(pattern);
    } catch {
      // No-op if blocked by browser autoplay/user-gesture policy
    }
  }
}

interface WakeLockSentinelLike {
  release: () => Promise<void>;
}

let activeWakeLock: WakeLockSentinelLike | null = null;

export async function requestWakeLock(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return false;
  try {
    const wl = (navigator as unknown as {wakeLock: {request: (t: string) => Promise<WakeLockSentinelLike>}}).wakeLock;
    activeWakeLock = await wl.request('screen');
    return true;
  } catch {
    return false;
  }
}

export async function releaseWakeLock(): Promise<void> {
  if (!activeWakeLock) return;
  try {
    await activeWakeLock.release();
  } catch {
    // Ignore
  } finally {
    activeWakeLock = null;
  }
}

export function playTimerChime(): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as {webkitAudioContext: typeof AudioContext}).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const freqs = [587.33, 880, 1174.66];
    freqs.forEach((f, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = f;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + i * 0.14 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.14 + 0.42);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.14);
      osc.stop(ctx.currentTime + i * 0.14 + 0.45);
    });
  } catch {
    // Audio unavailable
  }
}

export function sendLocalTimerNotification(label: string): void {
  playTimerChime();
  triggerHaptic('warning');
  if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification('KitchenAI Timer Done', {
        body: `${label} is ready — check your stove!`,
        icon: '/icon.svg',
      });
    } catch {
      // Ignore on restricted browsers
    }
  }
}

export function openExternalLink(url: string): void {
  if (typeof window === 'undefined') return;
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

export function isStandalonePWA(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as unknown as {standalone?: boolean}).standalone === true
  );
}
