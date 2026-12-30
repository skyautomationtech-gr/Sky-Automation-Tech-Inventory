import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { tryCloseTopModal, type ModalCloseAttemptResult } from '../hooks/useBodyScrollLock';

export const BACK_EXIT_WINDOW_MS = 2000;
export const BACK_EXIT_TOAST_MESSAGE = 'বের হতে আবার চাপুন';

export type BackButtonAction =
  | 'close_print'
  | 'close_modal'
  | 'blocked_modal'
  | 'close_overlay'
  | 'step_auth'
  | 'navigate_back'
  | 'exit_toast'
  | 'exit_app';

export interface BackButtonDecisionInput {
  /** Handles active print/PDF generation abort+close. Returns true if handled. */
  tryClosePrint?: () => boolean;
  /** Attempts to close topmost SafeModalPortal/Modal/Drawer modal. */
  tryCloseModal?: () => ModalCloseAttemptResult;
  /** Attempts to close non-portal overlays like mobile sidebar or notification panel. */
  tryCloseOverlay?: () => boolean;
  /** Attempts to step back inside Login/OTP/Forgot/Signup flow. Returns true if stepped back. */
  tryStepAuthBack?: () => boolean;
  /** Whether app has internal page history or is on a non-home tab (when signed in). */
  canNavigateBack: boolean;
  /** Navigates one step back inside the app. */
  onNavigateBack?: () => void;
  /** Called on first Back press on home/root screen to show 2s exit prompt toast. */
  onShowExitToast?: (message: string) => void;
  /** Called on second Back press within BACK_EXIT_WINDOW_MS to exit native app. */
  onExitApp?: () => void;
  /** Current timestamp in ms (injectable for unit tests). */
  now?: number;
  /** Custom double-back exit window in ms (defaults to 2000ms). */
  exitWindowMs?: number;
}

export interface BackPressCoordinator {
  handleBack: (nowOverride?: number) => BackButtonAction;
  resetExitTimer: () => void;
  getLastExitPromptAt: () => number | null;
}

/**
 * Pure, testable Android Back button coordinator enforcing exact priority order:
 * 1. Cancel/close active print or PDF generation
 * 2. Close topmost SafeModalPortal/Modal/Drawer (or block if non-closable while saving)
 * 3. Close mobile sidebar / notification dropdown overlay
 * 4. Step back inside Login/OTP/Forgot/Signup flow
 * 5. Step back in app internal page history
 * 6. Double-back within 2 seconds on home/root -> show toast first, then exit app
 */
export function createBackPressCoordinator(
  deps: Omit<BackButtonDecisionInput, 'now'>
): BackPressCoordinator {
  const exitWindowMs = deps.exitWindowMs ?? BACK_EXIT_WINDOW_MS;
  let lastExitPromptAt: number | null = null;

  const resetExitTimer = () => {
    lastExitPromptAt = null;
  };

  const handleBack = (nowOverride?: number): BackButtonAction => {
    const now = typeof nowOverride === 'number' ? nowOverride : Date.now();

    // 1. Active invoice print / PDF generation cancellation
    if (deps.tryClosePrint && deps.tryClosePrint()) {
      resetExitTimer();
      return 'close_print';
    }

    // 2. Topmost modal/drawer registered via SafeModalPortal / useModalEscape
    if (deps.tryCloseModal) {
      const modalResult = deps.tryCloseModal();
      if (modalResult === 'closed') {
        resetExitTimer();
        return 'close_modal';
      }
      if (modalResult === 'blocked') {
        resetExitTimer();
        return 'blocked_modal';
      }
    }

    // 3. Non-portal mobile overlays (sidebar drawer, notification dropdown)
    if (deps.tryCloseOverlay && deps.tryCloseOverlay()) {
      resetExitTimer();
      return 'close_overlay';
    }

    // 4. Auth screen sub-steps (OTP -> credentials, Forgot/Signup steps)
    if (deps.tryStepAuthBack && deps.tryStepAuthBack()) {
      resetExitTimer();
      return 'step_auth';
    }

    // 5. Internal app page history
    if (deps.canNavigateBack) {
      resetExitTimer();
      deps.onNavigateBack?.();
      return 'navigate_back';
    }

    // 6. Home/root double-back exit guard
    if (lastExitPromptAt !== null && now - lastExitPromptAt <= exitWindowMs) {
      resetExitTimer();
      deps.onExitApp?.();
      return 'exit_app';
    }

    lastExitPromptAt = now;
    deps.onShowExitToast?.(BACK_EXIT_TOAST_MESSAGE);
    return 'exit_toast';
  };

  return {
    handleBack,
    resetExitTimer,
    getLastExitPromptAt: () => lastExitPromptAt,
  };
}

// ---------------------------------------------------------------------------
// Native-only LIFO interceptor registries (no-op on web unless native platform)
// ---------------------------------------------------------------------------

type BackHandlerFn = () => boolean;

interface StackHandlerEntry {
  id: number;
  handler: BackHandlerFn;
}

let nextHandlerId = 1;
const printHandlerStack: StackHandlerEntry[] = [];
const overlayHandlerStack: StackHandlerEntry[] = [];
const authHandlerStack: StackHandlerEntry[] = [];

function registerStackHandler(stack: StackHandlerEntry[], handler: BackHandlerFn): () => void {
  const id = nextHandlerId++;
  stack.push({ id, handler });
  return () => {
    const idx = stack.findIndex((entry) => entry.id === id);
    if (idx !== -1) {
      stack.splice(idx, 1);
    }
  };
}

function runTopStackHandler(stack: StackHandlerEntry[]): boolean {
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    if (stack[i].handler()) {
      return true;
    }
  }
  return false;
}

/**
 * Registers a handler to cancel/close active print or PDF generation on native Back.
 * Strictly no-op on web (Vercel).
 */
export function registerNativePrintBackHandler(handler: BackHandlerFn): () => void {
  if (!isNativeAndroidPlatform()) return () => {};
  return registerStackHandler(printHandlerStack, handler);
}

/**
 * Registers a handler to close mobile overlays (sidebar, notification panel) on native Back.
 * Strictly no-op on web (Vercel).
 */
export function registerNativeOverlayBackHandler(handler: BackHandlerFn): () => void {
  if (!isNativeAndroidPlatform()) return () => {};
  return registerStackHandler(overlayHandlerStack, handler);
}

/**
 * Registers a handler to step back inside Login/OTP/Forgot/Signup flow on native Back.
 * Strictly no-op on web (Vercel).
 */
export function registerNativeAuthBackHandler(handler: BackHandlerFn): () => void {
  if (!isNativeAndroidPlatform()) return () => {};
  return registerStackHandler(authHandlerStack, handler);
}

export function isNativeAndroidPlatform(): boolean {
  try {
    return typeof Capacitor !== 'undefined' && Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export interface AttachNativeBackButtonOptions {
  canNavigateBack: () => boolean;
  onNavigateBack: () => void;
  onShowExitToast: (message: string) => void;
  /** Injectable platform check for unit tests (defaults to Capacitor.isNativePlatform()). */
  isNative?: () => boolean;
  /** Injectable listener installer for unit tests (defaults to CapacitorApp.addListener). */
  addBackListener?: (callback: () => void) => Promise<{ remove: () => Promise<void> | void }>;
  /** Injectable exit callback for unit tests (defaults to CapacitorApp.exitApp). */
  exitApp?: () => Promise<void> | void;
  /** Optional override for modal close check (defaults to tryCloseTopModal). */
  tryCloseModal?: () => ModalCloseAttemptResult;
}

let activeNativeBackCleanup: (() => void) | null = null;

/**
 * Attaches a single Capacitor Android `backButton` listener guarded by `Capacitor.isNativePlatform()`.
 * - Returns immediately with a no-op cleanup on web (Vercel).
 * - Guarantees at most one active listener at any time (never duplicates).
 * - Safely cleans up even if unmounted before the async addListener promise resolves.
 */
export function attachNativeBackButtonListener(
  options: AttachNativeBackButtonOptions
): () => void {
  const isNative = options.isNative ? options.isNative() : isNativeAndroidPlatform();
  if (!isNative) {
    return () => {};
  }

  // Prevent duplicate listeners if re-mounted or called twice
  if (activeNativeBackCleanup) {
    activeNativeBackCleanup();
    activeNativeBackCleanup = null;
  }

  const exitAppFn = options.exitApp ?? (() => CapacitorApp.exitApp());
  const addListenerFn =
    options.addBackListener ??
    ((cb: () => void) => CapacitorApp.addListener('backButton', () => cb()));

  const coordinator = createBackPressCoordinator({
    tryClosePrint: () => runTopStackHandler(printHandlerStack),
    tryCloseModal: options.tryCloseModal ?? tryCloseTopModal,
    tryCloseOverlay: () => runTopStackHandler(overlayHandlerStack),
    tryStepAuthBack: () => runTopStackHandler(authHandlerStack),
    get canNavigateBack() {
      return options.canNavigateBack();
    },
    onNavigateBack: options.onNavigateBack,
    onShowExitToast: options.onShowExitToast,
    onExitApp: () => {
      void exitAppFn();
    },
  });

  let disposed = false;
  let listenerHandle: { remove: () => Promise<void> | void } | null = null;

  Promise.resolve(addListenerFn(() => coordinator.handleBack()))
    .then((handle) => {
      if (disposed) {
        void handle.remove();
        return;
      }
      listenerHandle = handle;
    })
    .catch(() => {
      // Gracefully ignore plugin unavailability outside Android runtime
    });

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    coordinator.resetExitTimer();
    if (listenerHandle) {
      const handle = listenerHandle;
      listenerHandle = null;
      void handle.remove();
    }
    if (activeNativeBackCleanup === cleanup) {
      activeNativeBackCleanup = null;
    }
  };

  activeNativeBackCleanup = cleanup;
  return cleanup;
}

export function resetNativeBackHandlersForTests(): void {
  printHandlerStack.length = 0;
  overlayHandlerStack.length = 0;
  authHandlerStack.length = 0;
  if (activeNativeBackCleanup) {
    activeNativeBackCleanup();
    activeNativeBackCleanup = null;
  }
}
