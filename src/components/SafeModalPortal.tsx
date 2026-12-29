import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import ErrorBoundary from './ErrorBoundary';
import { registerModalEscape, useBodyScrollLock } from '../hooks/useBodyScrollLock';

export interface SafeModalPortalProps {
  isOpen: boolean;
  onClose: () => void;
  disableClose?: boolean;
  fallbackTitle?: string;
  children: React.ReactNode;
}

/**
 * SafeModalPortal:
 * - Portals modal overlays directly to `document.body` so ancestor transforms/filters/overflow
 *   never clip or trap `position: fixed` backdrops.
 * - Uses reference-counted body scroll locking that always releases on close/unmount.
 * - Registers on the shared LIFO Escape stack so Esc closes only the topmost open modal.
 * - Wraps children in an ErrorBoundary whose fallback preserves a clickable Close action so
 *   a runtime error inside a modal can never leave the screen frozen behind a dim backdrop.
 */
export const SafeModalPortal: React.FC<SafeModalPortalProps> = ({
  isOpen,
  onClose,
  disableClose = false,
  fallbackTitle = 'দুঃখিত, এই অংশটি দেখানো যায়নি',
  children,
}) => {
  const onCloseRef = useRef(onClose);
  const disableCloseRef = useRef(disableClose);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const previousFocusedRef = useRef<HTMLElement | null>(null);
  onCloseRef.current = onClose;
  disableCloseRef.current = disableClose;

  useBodyScrollLock(isOpen);

  useEffect(() => {
    if (!isOpen) return;
    if (typeof document !== 'undefined') {
      previousFocusedRef.current = document.activeElement as HTMLElement | null;
    }
    const unregister = registerModalEscape(
      () => onCloseRef.current(),
      () => !disableCloseRef.current,
      () => containerRef.current
    );
    return () => {
      unregister();
      const prev = previousFocusedRef.current;
      if (prev && typeof prev.focus === 'function' && typeof document !== 'undefined' && document.contains(prev)) {
        window.setTimeout(() => prev.focus(), 0);
      }
      previousFocusedRef.current = null;
    };
  }, [isOpen]);

  if (!isOpen || typeof document === 'undefined') return null;

  const content = (
    <div ref={containerRef} style={{ display: 'contents' }}>
      <ErrorBoundary
        compact
        fallbackTitle={fallbackTitle}
        onReset={() => onCloseRef.current()}
        onClose={() => onCloseRef.current()}
        overlayFallback
      >
        {children}
      </ErrorBoundary>
    </div>
  );

  return createPortal(content, document.body);
};

export default SafeModalPortal;
