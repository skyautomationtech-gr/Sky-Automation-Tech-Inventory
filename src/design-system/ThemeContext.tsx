import React, { createContext, useContext, useEffect, useState, useMemo, useRef } from 'react';
import { updateUserProfile } from '../firebase/sessionProfile';

export type Theme = 'light' | 'dark';
export type ThemePreference = 'light' | 'dark' | 'system';

interface ThemeContextType {
  theme: Theme;
  themePreference: ThemePreference;
  setThemePreference: (pref: ThemePreference) => Promise<void>;
  toggleTheme: () => Promise<void>;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

interface ThemeProviderProps {
  children: React.ReactNode;
  userId?: string | null;
  initialUserPreference?: ThemePreference;
  onThemePersisted?: (pref: ThemePreference) => void;
}

const STORAGE_KEY = 'sat_theme_preference';

export const ThemeProvider: React.FC<ThemeProviderProps> = ({
  children,
  userId,
  initialUserPreference,
  onThemePersisted,
}) => {
  // Determine initial preference: user profile > localStorage > 'dark'
  const [preference, setPreference] = useState<ThemePreference>(() => {
    if (initialUserPreference) return initialUserPreference;
    if (typeof window !== 'undefined') {
      const stored = localStorage.getItem(STORAGE_KEY) as ThemePreference | null;
      if (stored && ['light', 'dark', 'system'].includes(stored)) {
        return stored;
      }
    }
    return 'dark';
  });

  // Track last persisted preference and serialize writes (never triggers writes from effects/renders)
  const lastPersistedPrefRef = useRef<ThemePreference | undefined>(initialUserPreference);
  const persistQueueRef = useRef<Promise<void>>(Promise.resolve());

  // Track system dark mode query
  const [systemIsDark, setSystemIsDark] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    return true;
  });

  // Keep system query in sync
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => setSystemIsDark(e.matches);
    mediaQuery.addEventListener('change', handler);
    return () => mediaQuery.removeEventListener('change', handler);
  }, []);

  // Detect low-power / data-saver devices to pause ambient gradient animations
  useEffect(() => {
    if (typeof document === 'undefined' || typeof navigator === 'undefined') return;
    const nav = navigator as Navigator & {
      deviceMemory?: number;
      connection?: { saveData?: boolean };
    };
    const isLowPower =
      (typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency <= 4) ||
      (typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 4) ||
      Boolean(nav.connection?.saveData);
    if (isLowPower) {
      document.documentElement.dataset.lowPower = 'true';
    } else {
      delete document.documentElement.dataset.lowPower;
    }
  }, []);

  // Sync local display state when user profile prop updates (never writes back to Firestore)
  useEffect(() => {
    if (initialUserPreference) {
      lastPersistedPrefRef.current = initialUserPreference;
      if (initialUserPreference !== preference) {
        setPreference(initialUserPreference);
      }
    }
  }, [initialUserPreference]);

  // Compute active theme
  const resolvedTheme: Theme = useMemo(() => {
    if (preference === 'system') {
      return systemIsDark ? 'dark' : 'light';
    }
    return preference;
  }, [preference, systemIsDark]);

  // Apply to DOM classList
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    if (resolvedTheme === 'dark') {
      root.classList.add('dark');
      root.style.colorScheme = 'dark';
    } else {
      root.classList.remove('dark');
      root.style.colorScheme = 'light';
    }
  }, [resolvedTheme]);

  // Set and persist preference ONLY on explicit user toggle/selection
  const handleSetPreference = async (newPref: ThemePreference) => {
    setPreference(newPref);
    try {
      localStorage.setItem(STORAGE_KEY, newPref);
    } catch {
      // Ignore local storage error
    }

    if (!userId) return;

    // Serialize writes and skip redundant writes when value matches last persisted preference
    const nextPersist = persistQueueRef.current.then(async () => {
      if (lastPersistedPrefRef.current === newPref) {
        return;
      }
      const prevPersisted = lastPersistedPrefRef.current;
      lastPersistedPrefRef.current = newPref;
      try {
        await updateUserProfile(userId, { themePreference: newPref });
        onThemePersisted?.(newPref);
      } catch (err) {
        lastPersistedPrefRef.current = prevPersisted;
        console.warn('Failed to persist theme preference to user profile:', err);
      }
    });
    persistQueueRef.current = nextPersist.catch(() => {});
    await nextPersist;
  };

  const handleToggle = async () => {
    const nextTheme: Theme = resolvedTheme === 'dark' ? 'light' : 'dark';
    await handleSetPreference(nextTheme);
  };

  return (
    <ThemeContext.Provider
      value={{
        theme: resolvedTheme,
        themePreference: preference,
        setThemePreference: handleSetPreference,
        toggleTheme: handleToggle,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
};

export const useTheme = (): ThemeContextType => {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
};
