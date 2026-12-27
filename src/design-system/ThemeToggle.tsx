import React from 'react';
import { Sun, Moon, Laptop } from 'lucide-react';
import { useTheme } from './ThemeContext';

export interface ThemeToggleProps {
  className?: string;
  showLabel?: boolean;
  variant?: 'button' | 'segmented';
}

export const ThemeToggle: React.FC<ThemeToggleProps> = ({
  className = '',
  showLabel = false,
  variant = 'button',
}) => {
  const { theme, themePreference, setThemePreference, toggleTheme } = useTheme();

  if (variant === 'segmented') {
    return (
      <div
        className={`inline-flex items-center p-1 rounded-xl bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] shadow-2xs ${className}`}
        role="group"
        aria-label="Theme selector"
      >
        <button
          type="button"
          onClick={() => setThemePreference('light')}
          className={`flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
            themePreference === 'light'
              ? 'bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shadow-2xs'
              : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
          }`}
          title="Light theme"
        >
          <Sun size={14} className="text-amber-500" />
          {showLabel && <span>Light</span>}
        </button>

        <button
          type="button"
          onClick={() => setThemePreference('dark')}
          className={`flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
            themePreference === 'dark'
              ? 'bg-[var(--color-surface-card)] text-[var(--color-gold-accent)] shadow-2xs'
              : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
          }`}
          title="Dark theme"
        >
          <Moon size={14} className="text-[#d4af37]" />
          {showLabel && <span>Dark</span>}
        </button>

        <button
          type="button"
          onClick={() => setThemePreference('system')}
          className={`flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
            themePreference === 'system'
              ? 'bg-[var(--color-surface-card)] text-[var(--color-text-primary)] shadow-2xs'
              : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
          }`}
          title="System preference"
        >
          <Laptop size={14} />
          {showLabel && <span>System</span>}
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => toggleTheme()}
      className={`sm-btn-press relative inline-flex items-center justify-center w-9 h-9 rounded-xl text-[var(--color-text-secondary)] hover:text-[var(--color-gold-accent)] bg-[var(--color-surface-card)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-primary)] shadow-2xs cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#d4af37]/40 ${className}`}
      title={
        theme === 'dark'
          ? 'Switch to light mode (currently dark)'
          : 'Switch to dark mode (currently light)'
      }
      aria-label="Toggle theme"
    >
      {theme === 'dark' ? (
        <Sun size={16} className="text-amber-400 transition-transform hover:rotate-45" />
      ) : (
        <Moon size={16} className="text-[var(--color-text-primary)] transition-transform hover:-rotate-12" />
      )}
      {showLabel && (
        <span className="ml-2 text-xs font-bold capitalize">
          {theme === 'dark' ? 'Light' : 'Dark'}
        </span>
      )}
    </button>
  );
};
