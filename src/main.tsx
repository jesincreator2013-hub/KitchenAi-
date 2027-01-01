import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';

function isBenignViteHmrError(reason: unknown): boolean {
  if (!reason) return false;
  const message =
    reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : String(reason);
  const stack = reason instanceof Error ? reason.stack || '' : '';
  return (
    /WebSocket closed without opened/i.test(message) &&
    (stack.includes('/@vite/client') || message.includes('WebSocket'))
  );
}

// Single global runtime error listeners — prevent duplicate logs and ignore benign dev HMR disconnects
if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => {
    if (isBenignViteHmrError(event.error || event.message)) {
      return;
    }
    console.error('[KitchenAI runtime error]', event.error || event.message);
  });

  window.addEventListener('unhandledrejection', (event) => {
    if (isBenignViteHmrError(event.reason)) {
      event.preventDefault();
      return;
    }
    console.error('[KitchenAI unhandled rejection]', event.reason);
    event.preventDefault();
  });
}

// Clean up any previously registered offline service workers or Workbox caches.
if (typeof window !== 'undefined') {
  try {
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker
        .getRegistrations()
        .then((registrations) => {
          for (const reg of registrations) {
            void reg.unregister();
          }
        })
        .catch(() => {
          // Ignore cleanup errors
        });
    }
    if ('caches' in window) {
      void window.caches
        .keys()
        .then((keys) => {
          for (const key of keys) {
            if (/workbox|precache|google-fonts-cache|gstatic-fonts-cache/i.test(key)) {
              void window.caches.delete(key);
            }
          }
        })
        .catch(() => {
          // Ignore cache cleanup errors
        });
    }
  } catch {
    // Ignore restricted frame errors
  }
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <ErrorBoundary sectionName="KitchenAI App">
      <App />
    </ErrorBoundary>
  );
} else {
  console.error('[KitchenAI] Missing #root mount element.');
}
