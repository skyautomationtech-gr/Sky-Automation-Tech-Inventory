import React from 'react';
import { Clock, Globe, Info } from 'lucide-react';
import {
  type CompanyDateFormat,
  type CompanyDigitLanguage,
  DHAKA_WEEKDAY_LABELS,
  formatCompanyCurrency,
  formatCompanyDate,
  normalizeCurrencySymbol,
  normalizeDateFormat,
  normalizeDigitLanguage,
  normalizeWeekStartDay,
} from '../utils/dhakaDate';

export interface CompanySettingsGeneralModuleProps {
  isSuperAdmin: boolean;
  weekStartDay: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  onChangeWeekStartDay: (day: 0 | 1 | 2 | 3 | 4 | 5 | 6) => void;
  digitLanguage: CompanyDigitLanguage;
  onChangeDigitLanguage: (lang: CompanyDigitLanguage) => void;
  dateFormat: CompanyDateFormat;
  onChangeDateFormat: (fmt: CompanyDateFormat) => void;
  currencySymbol: string;
  onChangeCurrencySymbol: (symbol: string) => void;
}

const CURRENCY_PRESETS = ['৳', 'BDT', '$'] as const;

export const CompanySettingsGeneralModule: React.FC<CompanySettingsGeneralModuleProps> = ({
  isSuperAdmin,
  weekStartDay,
  onChangeWeekStartDay,
  digitLanguage,
  onChangeDigitLanguage,
  dateFormat,
  onChangeDateFormat,
  currencySymbol,
  onChangeCurrencySymbol,
}) => {
  const sampleDate = formatCompanyDate(Date.now(), { dateFormat, digitLanguage });
  const sampleAmount = formatCompanyCurrency(12450, { currencySymbol, digitLanguage });

  return (
    <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-4 cs-module-enter">
      {/* Compact Module Header */}
      <div className="cs-module-header flex items-start gap-3">
        <div
          className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border"
          style={{
            backgroundColor: 'var(--color-surface-card-hover)',
            borderColor: 'var(--color-border-subtle)',
            color: 'var(--color-gold-accent)',
          }}
        >
          <Globe size={17} />
        </div>
        <div className="min-w-0">
          <span
            className="text-[10px] font-mono font-bold uppercase tracking-widest block"
            style={{ color: 'var(--color-gold-accent)' }}
          >
            SECTION 8 • GENERAL &amp; REGIONAL
          </span>
          <h3 className="text-sm font-black mt-0.5" style={{ color: 'var(--color-text-primary)' }}>
            General &amp; Regional Preferences
          </h3>
          <p className="cs-help mt-0.5">
            Configure operational week boundaries, digit script, date format, and currency display symbol.
          </p>
        </div>
      </div>

      {/* Operational Timezone & Week Start Group */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        <div className="cs-sub-surface rounded-xl p-3.5 flex flex-col justify-between gap-2.5">
          <div className="flex items-start gap-2.5">
            <Clock size={15} className="shrink-0 mt-0.5" style={{ color: 'var(--color-gold-accent)' }} />
            <div className="min-w-0">
              <span className="cs-label mb-0.5">Operational Timezone (Fixed)</span>
              <span className="cs-help">
                All daily sales cutoffs, invoices, and reports use Bangladesh Standard Time.
              </span>
            </div>
          </div>
          <div>
            <span
              className="inline-flex px-2.5 py-1.5 rounded-lg border text-xs font-mono font-bold whitespace-nowrap"
              style={{
                backgroundColor: 'var(--color-surface-card)',
                borderColor: 'var(--color-border-primary)',
                color: 'var(--color-text-primary)',
              }}
            >
              Asia/Dhaka (UTC+6)
            </span>
          </div>
        </div>

        <div className="cs-sub-surface rounded-xl p-3.5 flex flex-col justify-between gap-2.5">
          <div>
            <label className="cs-label mb-0.5" htmlFor="cs-week-start">
              Business Week Start Day (Asia/Dhaka)
            </label>
            <span className="cs-help">
              Controls “This Week” and “Previous Week” boundaries on Dhaka reports.
            </span>
          </div>
          <select
            id="cs-week-start"
            aria-label="Business Week Start Day"
            disabled={!isSuperAdmin}
            value={weekStartDay}
            onChange={(e) => onChangeWeekStartDay(normalizeWeekStartDay(Number(e.target.value)))}
            className="cs-input font-semibold"
          >
            {DHAKA_WEEKDAY_LABELS.map((day) => (
              <option key={day.value} value={day.value}>
                {day.label}
                {day.value === 6 ? ' (Default)' : ''}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Regional Format Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
        <div className="cs-sub-surface rounded-xl p-3.5 space-y-2">
          <label className="cs-label mb-0" htmlFor="cs-digit-lang">
            Digit Language
          </label>
          <select
            id="cs-digit-lang"
            aria-label="Digit Language"
            disabled={!isSuperAdmin}
            value={digitLanguage}
            onChange={(e) => onChangeDigitLanguage(normalizeDigitLanguage(e.target.value))}
            className="cs-input font-semibold"
          >
            <option value="en">English Digits (0–9 • Default)</option>
            <option value="bn">বাংলা সংখ্যা (০–৯)</option>
          </select>
          <span className="cs-help">Applies to regional date/currency previews.</span>
        </div>

        <div className="cs-sub-surface rounded-xl p-3.5 space-y-2">
          <label className="cs-label mb-0" htmlFor="cs-date-format">
            Date Format
          </label>
          <select
            id="cs-date-format"
            aria-label="Date Format"
            disabled={!isSuperAdmin}
            value={dateFormat}
            onChange={(e) => onChangeDateFormat(normalizeDateFormat(e.target.value))}
            className="cs-input font-semibold"
          >
            <option value="DD MMM YYYY">DD MMM YYYY (24 Dec 2026)</option>
            <option value="DD/MM/YYYY">DD/MM/YYYY (24/12/2026)</option>
            <option value="YYYY-MM-DD">YYYY-MM-DD (2026-12-24)</option>
          </select>
          <span className="cs-help">Applied in Live Invoice Preview &amp; helpers.</span>
        </div>

        <div className="cs-sub-surface rounded-xl p-3.5 space-y-2">
          <label className="cs-label mb-0" htmlFor="cs-currency-symbol">
            Currency Symbol
          </label>
          <div className="flex items-center gap-1.5">
            <input
              id="cs-currency-symbol"
              aria-label="Currency Symbol"
              type="text"
              maxLength={8}
              disabled={!isSuperAdmin}
              value={currencySymbol}
              onChange={(e) => onChangeCurrencySymbol(e.target.value.slice(0, 8))}
              onBlur={() => onChangeCurrencySymbol(normalizeCurrencySymbol(currencySymbol))}
              placeholder="৳"
              className="cs-input flex-1 min-w-0 font-mono font-bold"
            />
            {CURRENCY_PRESETS.map((preset) => {
              const active = currencySymbol === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  disabled={!isSuperAdmin}
                  onClick={() => onChangeCurrencySymbol(preset)}
                  className="px-2.5 min-h-[36px] rounded-lg text-[11px] font-mono font-bold border cursor-pointer disabled:opacity-50 shrink-0 whitespace-nowrap transition-colors"
                  style={
                    active
                      ? {
                          backgroundColor: 'var(--color-gold-accent)',
                          color: 'var(--color-gold-text-on-accent)',
                          borderColor: 'var(--color-gold-accent)',
                        }
                      : {
                          backgroundColor: 'var(--color-surface-card)',
                          color: 'var(--color-text-secondary)',
                          borderColor: 'var(--color-border-primary)',
                        }
                  }
                >
                  {preset}
                </button>
              );
            })}
          </div>
          <span className="cs-help">Default is ৳ (Bangladeshi Taka).</span>
        </div>
      </div>

      {/* Format Sample & Explanatory Note */}
      <div
        className="rounded-xl p-3.5 border space-y-1.5 text-xs"
        style={{
          backgroundColor: 'var(--color-warning-bg)',
          borderColor: 'var(--color-warning-border)',
          color: 'var(--color-warning-text)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-extrabold">Preview Sample</span>
          <div className="flex flex-wrap items-center gap-3 font-mono font-bold tabular-nums" style={{ color: 'var(--color-text-primary)' }}>
            <span>Date: {sampleDate}</span>
            <span>Amount: {sampleAmount}</span>
          </div>
        </div>
        <p className="text-[11px] flex items-start gap-1.5 leading-relaxed opacity-95">
          <Info size={13} className="shrink-0 mt-0.5" />
          <span>
            Live Invoice Preview applies these regional preferences immediately. Specialized accounting modules (such as Finance &amp; Treasury) keep their own independent ledger format in <code className="font-mono">fin_settings</code> so financial calculations remain untouched.
          </span>
        </p>
      </div>
    </div>
  );
};
