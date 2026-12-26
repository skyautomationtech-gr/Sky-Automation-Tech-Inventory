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
          bg-white text-slate-900 border border-slate-200 hover:border-slate-300 shadow-2xs
          focus:border-[#d4af37] focus:ring-2 focus:ring-[#d4af37]/25
          dark:bg-[#111a2e]/85 dark:text-[#e8ecf5] dark:border-white/10 dark:hover:border-white/18
          disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed
          dark:disabled:bg-[#0f172b]/60 dark:disabled:text-[#64748b]
          ${error ? '!border-rose-500 dark:!border-rose-400' : ''}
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
            <span className="text-slate-400 dark:text-[#94a3b8]/75 truncate">{placeholder}</span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0 text-slate-400">
          {isClearable && value !== undefined && (
            <span
              role="button"
              onClick={(e) => {
                e.stopPropagation();
                onChange('' as unknown as T);
              }}
              className="p-0.5 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer rounded"
            >
              <X className="w-3.5 h-3.5" />
            </span>
          )}
          <ChevronDown className={`w-4 h-4 transition-transform duration-200 ${isOpen ? 'rotate-180 text-[#D4AF37]' : ''}`} />
        </div>
      </button>

      {/* Dropdown Menu (Glassmorphism layered surface) */}
      {isOpen && (
        <div className="sm-dropdown-enter absolute left-0 right-0 mt-1.5 z-50 rounded-xl shadow-2xl glass-surface border border-slate-200/80 dark:border-white/10 bg-white/95 dark:bg-[#151f36]/95 backdrop-blur-xl overflow-hidden">
          {searchable && options.length > 5 && (
            <div className="p-2 border-b border-slate-100 dark:border-white/8">
              <div className="relative flex items-center">
                <Search className="w-3.5 h-3.5 absolute left-2.5 text-slate-400 dark:text-[#94a3b8] pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter options..."
                  className="w-full h-7 pl-8 pr-3 text-xs bg-slate-50 dark:bg-[#0f172b]/85 text-slate-900 dark:text-[#e8ecf5] placeholder:text-slate-400 dark:placeholder:text-[#94a3b8]/75 rounded-lg outline-none border border-transparent dark:border-white/8 focus:border-[#d4af37] focus:ring-1 focus:ring-[#d4af37]/30"
                />
              </div>
            </div>
          )}

          <div className="max-h-56 overflow-y-auto p-1 space-y-0.5 scrollbar-thin">
            {filteredOptions.length === 0 ? (
              <div className="py-4 text-center text-xs text-slate-400 dark:text-[#94a3b8]">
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
                        ? 'bg-[#d4af37]/16 text-[#93741e] dark:text-[#e6c35a] font-semibold' 
                        : 'text-slate-700 dark:text-[#e8ecf5] hover:bg-slate-100 dark:hover:bg-white/6'
                      }
                      ${option.disabled ? 'opacity-40 cursor-not-allowed' : ''}
                    `}
                  >
                    <div className="flex items-center gap-2 truncate">
                      {option.icon && <span className="shrink-0">{option.icon}</span>}
                      <div className="flex flex-col truncate">
                        <span className="truncate">{option.label}</span>
                        {option.sublabel && (
                          <span className="text-[10px] text-slate-400 dark:text-slate-500 font-normal truncate">
                            {option.sublabel}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 ml-2">
                      {option.badge && (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          {option.badge}
                        </span>
                      )}
                      {isSelected && <Check className="w-4 h-4 text-[#D4AF37]" />}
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
