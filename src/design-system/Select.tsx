import React, { useState, useRef, useEffect, useMemo } from 'react';
import { ChevronDown, Check, Search, X } from 'lucide-react';

export interface SelectOption<T = string | number> {
  value: T;
  label: string;
  sublabel?: string;
  icon?: React.ReactNode;
  badge?: string;
  disabled?: boolean;
}

export interface SelectProps<T = string | number> {
  options: SelectOption<T>[];
  value?: T;
  onChange: (value: T) => void;
  placeholder?: string;
  searchable?: boolean;
  disabled?: boolean;
  error?: boolean | string;
  className?: string;
  size?: 'sm' | 'md' | 'lg';
  isClearable?: boolean;
}

export function Select<T extends string | number = string>({
  options,
  value,
  onChange,
  placeholder = 'Select option...',
  searchable = true,
  disabled = false,
  error = false,
  className = '',
  size = 'md',
  isClearable = false,
}: SelectProps<T>) {
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Close on outside click
  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  // Focus search input on open
  useEffect(() => {
    if (isOpen && searchable && searchInputRef.current) {
      searchInputRef.current.focus();
    }
    if (!isOpen) {
      setSearchQuery('');
    }
  }, [isOpen, searchable]);

  // Selected Option
  const selectedOption = useMemo(() => {
    return options.find(o => o.value === value);
  }, [options, value]);

  // Filtered Options
  const filteredOptions = useMemo(() => {
    if (!searchQuery.trim()) return options;
    const q = searchQuery.toLowerCase();
    return options.filter(o => 
      o.label.toLowerCase().includes(q) || 
      (o.sublabel && o.sublabel.toLowerCase().includes(q))
    );
  }, [options, searchQuery]);

  const sizeClasses = {
    sm: 'h-7.5 text-xs px-2.5 rounded-md',
    md: 'h-8.5 text-[13px] px-3 rounded-lg',
    lg: 'h-10 px-3.5 text-sm rounded-xl',
  };

  return (
    <div ref={containerRef} className={`relative w-full ${className}`}>
      {/* Trigger Button */}
      <button
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setIsOpen(!isOpen)}
        className={`
          w-full flex items-center justify-between font-sans text-left transition-all duration-150 outline-none cursor-pointer
          bg-[var(--color-input-bg)] text-[var(--color-input-text)] border border-[var(--color-input-border)] hover:border-[var(--color-border-primary)] shadow-2xs
          focus:border-[var(--color-focus-ring)] focus:ring-2 focus:ring-[#d4af37]/25
          disabled:bg-[var(--color-surface-muted)] disabled:text-[var(--color-text-disabled)] disabled:cursor-not-allowed
          ${error ? '!border-[var(--color-danger-border)]' : ''}
          ${sizeClasses[size]}
        `}
      >
        <div className="flex items-center gap-2 truncate pr-2">
          {selectedOption?.icon && (
            <span className="shrink-0">{selectedOption.icon}</span>
          )}
          {selectedOption ? (
            <span className="truncate font-medium">{selectedOption.label}</span>
          ) : (
            <span className="text-[var(--color-placeholder)] truncate">{placeholder}</span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0 text-[var(--color-text-muted)]">
          {isClearable && value !== undefined && (
            <span
              role="button"
              onClick={(e) => {
                e.stopPropagation();
                onChange('' as unknown as T);
              }}
              className="p-0.5 hover:text-[var(--color-text-primary)] cursor-pointer rounded"
            >
              <X className="w-3.5 h-3.5" />
            </span>
          )}
          <ChevronDown className={`w-4 h-4 transition-transform duration-200 ${isOpen ? 'rotate-180 text-[#d4af37]' : ''}`} />
        </div>
      </button>

      {/* Dropdown Menu (Glassmorphism layered surface) */}
      {isOpen && (
        <div className="sm-dropdown-enter absolute left-0 right-0 mt-1.5 z-50 rounded-xl shadow-[var(--shadow-dropdown)] glass-surface border border-[var(--glass-border)] bg-[var(--color-surface-card)] backdrop-blur-xl overflow-hidden">
          {searchable && options.length > 5 && (
            <div className="p-2 border-b border-[var(--color-border-subtle)]">
              <div className="relative flex items-center">
                <Search className="w-3.5 h-3.5 absolute left-2.5 text-[var(--color-text-muted)] pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter options..."
                  className="w-full h-7 pl-8 pr-3 text-xs bg-[var(--color-input-bg)] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] rounded-lg outline-none border border-[var(--color-input-border)] focus:border-[var(--color-focus-ring)] focus:ring-1 focus:ring-[#d4af37]/30"
                />
              </div>
            </div>
          )}

          <div className="max-h-56 overflow-y-auto p-1 space-y-0.5 scrollbar-thin">
            {filteredOptions.length === 0 ? (
              <div className="py-4 text-center text-xs text-[var(--color-text-muted)]">
                No matching options
              </div>
            ) : (
              filteredOptions.map((option) => {
                const isSelected = option.value === value;
                return (
                  <button
                    key={String(option.value)}
                    type="button"
                    disabled={option.disabled}
                    onClick={() => {
                      onChange(option.value);
                      setIsOpen(false);
                    }}
                    className={`
                      w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium text-left transition-colors cursor-pointer select-none
                      ${isSelected 
                        ? 'bg-[#d4af37]/16 text-[var(--color-gold-accent)] font-semibold' 
                        : 'text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)]'
                      }
                      ${option.disabled ? 'opacity-40 cursor-not-allowed' : ''}
                    `}
                  >
                    <div className="flex items-center gap-2 truncate">
                      {option.icon && <span className="shrink-0">{option.icon}</span>}
                      <div className="flex flex-col truncate">
                        <span className="truncate">{option.label}</span>
                        {option.sublabel && (
                          <span className="text-[10px] text-[var(--color-text-muted)] font-normal truncate">
                            {option.sublabel}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 ml-2">
                      {option.badge && (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)]">
                          {option.badge}
                        </span>
                      )}
                      {isSelected && <Check className="w-4 h-4 text-[#d4af37]" />}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
