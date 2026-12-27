import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Loader2, Plus, Search } from 'lucide-react';
import { normalizeAttributeCompareKey, normalizeAttributeName } from '../utils/productVariants';

export interface AttributeOption {
  id: string;
  name: string;
}

interface AttributeComboboxProps {
  value: string;
  options: AttributeOption[];
  builtinDefault?: string;
  placeholder?: string;
  searchPlaceholder?: string;
  hasError?: boolean;
  disabled?: boolean;
  onChange: (value: string) => void;
  onCreateNew: (name: string) => Promise<AttributeOption | string | void>;
}

export default function AttributeCombobox({
  value,
  options,
  builtinDefault,
  placeholder = 'Select or type...',
  searchPlaceholder = 'Type to search or add...',
  hasError = false,
  disabled = false,
  onChange,
  onCreateNew,
}: AttributeComboboxProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        setQuery('');
        setCreateError('');
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [isOpen]);

  // Merge builtin default + options + current value cleanly without case-insensitive duplicates
  const mergedOptions = useMemo(() => {
    const map = new Map<string, AttributeOption>();
    if (builtinDefault) {
      const defClean = normalizeAttributeName(builtinDefault);
      if (defClean) {
        map.set(normalizeAttributeCompareKey(defClean), {
          id: `__builtin_${defClean.toLowerCase()}`,
          name: defClean,
        });
      }
    }
    for (const opt of options || []) {
      const clean = normalizeAttributeName(opt.name);
      if (!clean) continue;
      const key = normalizeAttributeCompareKey(clean);
      if (!map.has(key)) {
        map.set(key, { ...opt, name: clean });
      }
    }
    const currentClean = normalizeAttributeName(value);
    if (currentClean) {
      const key = normalizeAttributeCompareKey(currentClean);
      if (!map.has(key)) {
        map.set(key, { id: `__val_${key}`, name: currentClean });
      }
    }
    return Array.from(map.values());
  }, [options, builtinDefault, value]);

  const trimmedQuery = normalizeAttributeName(query);
  const queryKey = normalizeAttributeCompareKey(trimmedQuery);

  const filteredOptions = useMemo(() => {
    if (!queryKey) return mergedOptions;
    return mergedOptions.filter((opt) =>
      normalizeAttributeCompareKey(opt.name).includes(queryKey)
    );
  }, [mergedOptions, queryKey]);

  const exactMatch = useMemo(
    () =>
      queryKey
        ? mergedOptions.find((opt) => normalizeAttributeCompareKey(opt.name) === queryKey)
        : undefined,
    [mergedOptions, queryKey]
  );

  const canCreateNew = Boolean(trimmedQuery && !exactMatch);

  const handleSelect = (name: string) => {
    onChange(name);
    setIsOpen(false);
    setQuery('');
    setCreateError('');
  };

  const handleCreate = async () => {
    if (!trimmedQuery || exactMatch || creating) return;
    setCreating(true);
    setCreateError('');
    try {
      const created = await onCreateNew(trimmedQuery);
      const finalName =
        typeof created === 'string'
          ? created
          : created && typeof created === 'object' && created.name
          ? created.name
          : trimmedQuery;
      onChange(finalName);
      setIsOpen(false);
      setQuery('');
    } catch (err: any) {
      setCreateError(err?.message || 'Could not add attribute.');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setIsOpen((prev) => !prev)}
        className={`mt-1 w-full h-9 flex items-center justify-between gap-2 bg-[var(--color-input-bg)] border rounded-xl px-3 text-xs text-left transition-colors cursor-pointer disabled:opacity-50 ${
          hasError
            ? 'border-[var(--color-danger-border)] focus:ring-2 focus:ring-rose-400/25'
            : isOpen
            ? 'border-[var(--color-focus-ring)] ring-2 ring-[var(--color-focus-ring)]/25'
            : 'border-[var(--color-input-border)] hover:border-gold-500/45'
        }`}
      >
        <span
          className={
            value
              ? 'text-[var(--color-input-text)] font-medium truncate'
              : 'text-[var(--color-placeholder)] truncate'
          }
        >
          {value || placeholder}
        </span>
        <ChevronDown
          size={14}
          className={`shrink-0 text-[var(--color-text-muted)] transition-transform ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>

      {isOpen && (
        <div className="sm-dropdown-enter absolute left-0 right-0 mt-1 z-40 rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)]/95 backdrop-blur-xl shadow-2xl overflow-hidden">
          <div className="p-2 border-b border-[var(--color-border-subtle)] flex items-center gap-1.5 bg-[var(--color-surface-muted)]/45">
            <Search size={13} className="text-[var(--color-text-muted)] shrink-0 ml-1" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (createError) setCreateError('');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (canCreateNew && filteredOptions.length === 0) {
                    void handleCreate();
                  } else if (exactMatch) {
                    handleSelect(exactMatch.name);
                  } else if (filteredOptions.length > 0 && !canCreateNew) {
                    handleSelect(filteredOptions[0].name);
                  } else if (canCreateNew) {
                    void handleCreate();
                  }
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsOpen(false);
                }
              }}
              placeholder={searchPlaceholder}
              className="w-full bg-transparent text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-none py-0.5"
            />
          </div>

          <div className="max-h-48 overflow-y-auto divide-y divide-[var(--color-border-subtle)]">
            {filteredOptions.map((opt) => {
              const isSelected =
                normalizeAttributeCompareKey(opt.name) === normalizeAttributeCompareKey(value);
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleSelect(opt.name)}
                  className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-[var(--color-warning-bg)] text-[var(--color-app-gold-hover)] font-bold'
                      : 'text-[var(--color-text-primary)] hover:bg-[var(--color-table-row-hover)]'
                  }`}
                >
                  <span className="truncate">{opt.name}</span>
                  {isSelected && <Check size={13} className="shrink-0 text-gold-500" />}
                </button>
              );
            })}

            {filteredOptions.length === 0 && !canCreateNew && (
              <div className="px-3 py-3 text-center text-xs text-[var(--color-text-muted)]">
                No matching values
              </div>
            )}

            {canCreateNew && (
              <button
                type="button"
                disabled={creating}
                onClick={() => void handleCreate()}
                className="w-full px-3 py-2.5 text-left text-xs font-bold text-[var(--color-warning-text)] bg-[var(--color-warning-bg)] hover:opacity-90 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {creating ? (
                  <Loader2 size={13} className="animate-spin shrink-0" />
                ) : (
                  <Plus size={13} className="shrink-0" />
                )}
                <span className="truncate">
                  {creating ? `Adding "${trimmedQuery}"...` : `+ Add "${trimmedQuery}"`}
                </span>
              </button>
            )}
          </div>

          {createError && (
            <div className="px-3 py-1.5 bg-[var(--color-danger-bg)] text-[11px] font-semibold text-[var(--color-danger-text)] border-t border-[var(--color-danger-border)]">
              {createError}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
