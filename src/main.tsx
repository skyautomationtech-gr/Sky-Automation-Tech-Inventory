import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { ErrorBoundary } from './components/ErrorBoundary';
import { registerSW } from 'virtual:pwa-register';

// Register PWA service worker for offline support and clean updates
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  try {
    const updateSW = registerSW({
      immediate: true,
      onNeedRefresh() {
        updateSW(true);
      },
      onOfflineReady() {
        // Ready for offline app-shell load
      },
    });
  } catch (e) {
    console.debug('[PWA notice]:', e);
  }
}

// Keep ONLY a narrow filter for harmless Vite HMR WebSocket noise in the AI Studio preview environment.
// All real Firebase Auth, EmailJS, and Firestore errors pass through untouched.
if (typeof window !== 'undefined') {
  const originalConsoleError = console.error;
  console.error = function (...args) {
    const isHarmlessPreviewHmrNoise = args.some((arg) => {
      if (!arg) return false;
      try {
        const str =
          typeof arg === 'string'
            ? arg
            : arg instanceof Error
            ? arg.message
            : '';
        const lower = str.toLowerCase();
        return (
          lower.includes('[vite] failed to connect to websocket') ||
          lower.includes('websocket closed without opened') ||
          (lower.includes('[vite]') && lower.includes('websocket'))
        );
      } catch {
        return false;
      }
    });

    if (!isHarmlessPreviewHmrNoise) {
      originalConsoleError.apply(console, args);
    }
  };
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary fallbackTitle="Application Root">
      <App />
    </ErrorBoundary>
  </StrictMode>
);
