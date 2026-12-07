import React, { useEffect, useState } from 'react';
import { FinNumberDisplayFormat } from '../../types';
import { formatNumberPlain, parseFlexibleNumber } from '../../finance/format';

export interface NumberInputProps {
  value: number | null;
  onChange: (next: number | null) => void;
  format?: FinNumberDisplayFormat;
  allowNull?: boolean;
  min?: number;
  disabled?: boolean;
  placeholder?: string;
  id?: string;
  className?: string;
  prefix?: string;
  ariaLabel?: string;
}

export const NumberInput: React.FC<NumberInputProps> = ({
  value,
  onChange,
  format: formatProp = 'bn',
  allowNull = false,
  min = 0,
  disabled = false,
  placeholder,
  id,
  className = '',
  prefix = '৳',
  ariaLabel,
}) => {
  const format: FinNumberDisplayFormat = formatProp === 'en' ? 'en' : 'bn';
  const [focused, setFocused] = useState(false);
  const [rawText, setRawText] = useState<string>(() =>
    value === null || value === undefined ? '' : formatNumberPlain(value, format)
  );

  useEffect(() => {
    if (!focused) {
      setRawText(value === null || value === undefined ? '' : formatNumberPlain(value, format));
    }
  }, [value, format, focused]);

  const handleFocus = () => {
    setFocused(true);
    if (value === null || value === undefined) {
      setRawText('');
    } else {
      setRawText(String(value));
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const text = e.target.value;
    setRawText(text);

    if (!text.trim()) {
      onChange(allowNull ? null : 0);
      return;
    }

    const parsed = parseFlexibleNumber(text);
    if (parsed === null) return;
    const clamped = min !== undefined && parsed < min ? min : parsed;
    onChange(clamped);
  };

  const handleBlur = () => {
    setFocused(false);
    if (!rawText.trim()) {
      if (allowNull) {
        onChange(null);
        setRawText('');
      } else {
        onChange(0);
        setRawText(formatNumberPlain(0, format));
      }
      return;
    }
    const parsed = parseFlexibleNumber(rawText);
    if (parsed === null) {
      setRawText(value === null || value === undefined ? '' : formatNumberPlain(value, format));
      return;
    }
    const clamped = min !== undefined && parsed < min ? min : parsed;
    onChange(clamped);
    setRawText(formatNumberPlain(clamped, format));
  };

  return (
    <div className="relative flex items-center w-full">
      {prefix && (
        <span className="pointer-events-none absolute left-2.5 text-xs font-mono font-semibold text-slate-500 dark:text-slate-400">
          {prefix}
        </span>
      )}
      <input
        id={id}
        type="text"
        inputMode="decimal"
        disabled={disabled}
        aria-label={ariaLabel}
        value={rawText}
        onFocus={handleFocus}
        onChange={handleChange}
        onBlur={handleBlur}
        placeholder={placeholder ?? (allowNull ? 'Empty' : formatNumberPlain(0, format))}
        className={`w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950/80 ${
          prefix ? 'pl-6 pr-2.5' : 'px-2.5'
        } py-1.5 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-[#D4AF37]/60 focus:border-[#D4AF37] disabled:opacity-60 disabled:cursor-not-allowed transition-colors ${className}`}
      />
    </div>
  );
};
