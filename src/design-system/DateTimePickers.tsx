import React from 'react';
import { Calendar, Clock, ArrowRight } from 'lucide-react';
import {
  getDhakaDateNDaysAgoIso,
  getDhakaIsoDate,
  getDhakaLastMonthRange,
  getDhakaMonthRange,
  shiftDhakaIsoDate,
} from '../utils/dhakaDate';

export interface DatePickerProps {
  value?: string;
  onChange: (value: string) => void;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
  min?: string;
  max?: string;
  className?: string;
}

export const DatePicker: React.FC<DatePickerProps> = ({
  value,
  onChange,
  label,
  disabled = false,
  min,
  max,
  className = '',
}) => {
  return (
    <div className={`relative flex flex-col gap-1 ${className}`}>
      {label && (
        <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
          {label}
        </span>
      )}
      <div className="relative flex items-center">
        <Calendar className="w-4 h-4 text-slate-400 dark:text-[#94a3b8] absolute left-3 pointer-events-none" />
        <input
          type="date"
          value={value || ''}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          min={min}
          max={max}
          className="w-full h-8.5 pl-9 pr-3 text-[13px] font-sans rounded-lg bg-white dark:bg-[#111a2e]/85 text-slate-900 dark:text-[#e8ecf5] border border-slate-200 dark:border-white/10 outline-none focus:border-[#d4af37] focus:ring-2 focus:ring-[#d4af37]/25 shadow-2xs transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
        />
      </div>
    </div>
  );
};

// Date Range Picker (From & To dates with quick presets)
export interface DateRangePickerProps {
  startDate?: string;
  endDate?: string;
  onChange: (start: string, end: string) => void;
  className?: string;
}

export const DateRangePicker: React.FC<DateRangePickerProps> = ({
  startDate,
  endDate,
  onChange,
  className = '',
}) => {
  const setPreset = (preset: 'today' | 'yesterday' | '7days' | 'month' | 'lastMonth') => {
    const todayStr = getDhakaIsoDate();

    if (preset === 'today') {
      onChange(todayStr, todayStr);
    } else if (preset === 'yesterday') {
      const yStr = shiftDhakaIsoDate(-1);
      onChange(yStr, yStr);
    } else if (preset === '7days') {
      onChange(getDhakaDateNDaysAgoIso(6), todayStr);
    } else if (preset === 'month') {
      const m = getDhakaMonthRange();
      onChange(m.startIso, todayStr);
    } else if (preset === 'lastMonth') {
      const lm = getDhakaLastMonthRange();
      onChange(lm.startIso, lm.endIso);
    }
  };

  return (
    <div className={`flex flex-col gap-2 p-2.5 bg-slate-50 dark:bg-[#151f36]/75 rounded-xl border border-slate-200 dark:border-white/8 ${className}`}>
      {/* Quick Presets */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-xs font-semibold">
        <span className="text-[11px] text-slate-400 dark:text-[#94a3b8] uppercase mr-1">Quick:</span>
        <button
          type="button"
          onClick={() => setPreset('today')}
          className="px-2 py-1 bg-white dark:bg-[#111a2e]/85 hover:bg-slate-100 dark:hover:bg-[#1c2944] text-slate-700 dark:text-[#e8ecf5] rounded border border-slate-200 dark:border-white/10 cursor-pointer shadow-3xs transition-colors"
        >
          Today
        </button>
        <button
          type="button"
          onClick={() => setPreset('yesterday')}
          className="px-2 py-1 bg-white dark:bg-[#111a2e]/85 hover:bg-slate-100 dark:hover:bg-[#1c2944] text-slate-700 dark:text-[#e8ecf5] rounded border border-slate-200 dark:border-white/10 cursor-pointer shadow-3xs transition-colors"
        >
          Yesterday
        </button>
        <button
          type="button"
          onClick={() => setPreset('7days')}
          className="px-2 py-1 bg-white dark:bg-[#111a2e]/85 hover:bg-slate-100 dark:hover:bg-[#1c2944] text-slate-700 dark:text-[#e8ecf5] rounded border border-slate-200 dark:border-white/10 cursor-pointer shadow-3xs transition-colors"
        >
          Last 7 Days
        </button>
        <button
          type="button"
          onClick={() => setPreset('month')}
          className="px-2 py-1 bg-white dark:bg-[#111a2e]/85 hover:bg-slate-100 dark:hover:bg-[#1c2944] text-slate-700 dark:text-[#e8ecf5] rounded border border-slate-200 dark:border-white/10 cursor-pointer shadow-3xs transition-colors"
        >
          This Month
        </button>
      </div>

      {/* Date Pickers Inline */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <input
            type="date"
            value={startDate || ''}
            onChange={(e) => onChange(e.target.value, endDate || e.target.value)}
            className="w-full h-8 px-2 text-xs font-sans rounded-md bg-white dark:bg-[#111a2e]/85 text-slate-900 dark:text-[#e8ecf5] border border-slate-200 dark:border-white/10 outline-none focus:border-[#d4af37] cursor-pointer"
          />
        </div>
        <ArrowRight className="w-3.5 h-3.5 text-slate-400 dark:text-[#94a3b8] shrink-0" />
        <div className="relative flex-1">
          <input
            type="date"
            value={endDate || ''}
            onChange={(e) => onChange(startDate || e.target.value, e.target.value)}
            className="w-full h-8 px-2 text-xs font-sans rounded-md bg-white dark:bg-[#111a2e]/85 text-slate-900 dark:text-[#e8ecf5] border border-slate-200 dark:border-white/10 outline-none focus:border-[#d4af37] cursor-pointer"
          />
        </div>
      </div>
    </div>
  );
};

// Time Picker Component
export interface TimePickerProps {
  value?: string;
  onChange: (value: string) => void;
  label?: string;
  className?: string;
}

export const TimePicker: React.FC<TimePickerProps> = ({
  value,
  onChange,
  label,
  className = '',
}) => {
  return (
    <div className={`relative flex flex-col gap-1 ${className}`}>
      {label && (
        <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
          {label}
        </span>
      )}
      <div className="relative flex items-center">
        <Clock className="w-4 h-4 text-slate-400 dark:text-[#94a3b8] absolute left-3 pointer-events-none" />
        <input
          type="time"
          value={value || ''}
          onChange={(e) => onChange(e.target.value)}
          className="w-full h-8.5 pl-9 pr-3 text-[13px] font-sans rounded-lg bg-white dark:bg-[#111a2e]/85 text-slate-900 dark:text-[#e8ecf5] border border-slate-200 dark:border-white/10 outline-none focus:border-[#d4af37] focus:ring-2 focus:ring-[#d4af37]/25 shadow-2xs cursor-pointer"
        />
      </div>
    </div>
  );
};
