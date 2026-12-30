import { useEffect } from 'react';

let activeLockCount = 0;
let savedBodyOverflow = '';

interface EscapeStackEntry {
  id: number;
  handler: () => void;
  canClose?: () => boolean;
  getContainer?: () => HTMLElement | null;
}

let nextEscapeId = 1;
const escapeStack: EscapeStackEntry[] = [];
let escapeListenerAttached = false;

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function getFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.getAttribute('aria-hidden') === 'true') return false;
    return el.offsetParent !== null || el === document.activeElement;
  });
}

function handleGlobalKeyDown(e: KeyboardEvent) {
  if (escapeStack.length === 0) return;
  const top = escapeStack[escapeStack.length - 1];

  if (e.key === 'Escape') {
    if (top.canClose && !top.canClose()) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    top.handler();
    return;
  }

  if (e.key === 'Tab' && top.getContainer && typeof document !== 'undefined') {
    const container = top.getContainer();
    if (!container) return;
    const focusables = getFocusableElements(container);
    if (focusables.length === 0) {
      e.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const activeEl = document.activeElement as HTMLElement | null;

    if (e.shiftKey) {
      if (!activeEl || activeEl === first || !container.contains(activeEl)) {
        e.preventDefault();
        last.focus();
      }
    } else {
      if (!activeEl || activeEl === last || !container.contains(activeEl)) {
        e.preventDefault();
        first.focus();
      }
    }
  }
}

function ensureGlobalEscapeListener() {
  if (escapeListenerAttached || typeof window === 'undefined') return;
  window.addEventListener('keydown', handleGlobalKeyDown, false);
  escapeListenerAttached = true;
}

function teardownGlobalEscapeListenerIfEmpty() {
  if (!escapeListenerAttached || escapeStack.length > 0 || typeof window === 'undefined') return;
  window.removeEventListener('keydown', handleGlobalKeyDown, false);
  escapeListenerAttached = false;
}

/**
 * Reference-counted body scroll lock.
 * Saves the original `document.body.style.overflow` only on the 0 -> 1 transition
 * and restores it only when the last locked modal unmounts/closes (1 -> 0).
 */
export function lockBodyScroll(): void {
  if (typeof document === 'undefined' || !document.body) return;
  if (activeLockCount === 0) {
    savedBodyOverflow = document.body.style.overflow || '';
    document.body.style.overflow = 'hidden';
  }
  activeLockCount += 1;
}

export function unlockBodyScroll(): void {
  if (typeof document === 'undefined' || !document.body) return;
  if (activeLockCount <= 0) {
    activeLockCount = 0;
    return;
  }
  activeLockCount -= 1;
  if (activeLockCount === 0) {
    document.body.style.overflow = savedBodyOverflow;
    savedBodyOverflow = '';
  }
}

export function getBodyScrollLockCount(): number {
  return activeLockCount;
}

export function resetBodyScrollLockForTests(): void {
  activeLockCount = 0;
  savedBodyOverflow = '';
  if (typeof document !== 'undefined' && document.body) {
    document.body.style.overflow = '';
  }
}

/**
 * React hook that locks body scroll while `locked` is true and always
 * decrements the lock count during cleanup (even on abrupt unmount or error).
 */
export function useBodyScrollLock(locked: boolean): void {
  useEffect(() => {
    if (!locked) return;
    lockBodyScroll();
    return () => {
      unlockBodyScroll();
    };
  }, [locked]);
}

/**
 * Register a modal Escape (and optional Tab focus-trap) handler onto the shared LIFO stack
 * so pressing Esc closes only the topmost open modal and Tab stays trapped inside it.
 */
export function registerModalEscape(
  handler: () => void,
  canClose?: () => boolean,
  getContainer?: () => HTMLElement | null
): () => void {
  const id = nextEscapeId++;
  escapeStack.push({ id, handler, canClose, getContainer });
  ensureGlobalEscapeListener();

  return () => {
    const idx = escapeStack.findIndex((entry) => entry.id === id);
    if (idx !== -1) {
      escapeStack.splice(idx, 1);
    }
    teardownGlobalEscapeListenerIfEmpty();
  };
}

export function getModalEscapeStackSize(): number {
  return escapeStack.length;
}

export type ModalCloseAttemptResult = 'closed' | 'blocked' | 'none';

/**
 * Attempts to close the topmost modal on the shared LIFO Escape stack.
 * Distinguishes between no modal open ('none'), a non-closable busy modal ('blocked'),
 * and a modal that was closed ('closed').
 */
export function tryCloseTopModal(): ModalCloseAttemptResult {
  if (escapeStack.length === 0) return 'none';
  const top = escapeStack[escapeStack.length - 1];
  if (top.canClose && !top.canClose()) {
    return 'blocked';
  }
  top.handler();
  return 'closed';
}

/**
 * Dispatches an Escape close action against the topmost stack entry.
 * Returns true if a handler was invoked, false otherwise.
 */
export function dispatchTopModalEscape(): boolean {
  return tryCloseTopModal() === 'closed';
}

export function resetModalEscapeStackForTests(): void {
  escapeStack.length = 0;
  teardownGlobalEscapeListenerIfEmpty();
}

/**
 * React hook subscribing a modal's Escape handler to the shared modal stack.
 */
export function useModalEscape(
  isOpen: boolean,
  onClose: () => void,
  disableClose: boolean = false
): void {
  useEffect(() => {
    if (!isOpen) return;
    return registerModalEscape(onClose, () => !disableClose);
  }, [isOpen, onClose, disableClose]);
}
