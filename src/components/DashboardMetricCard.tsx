import React, { useEffect, useRef, useState } from 'react';
import type { FinNumberDisplayFormat } from '../types';
import { formatBDTAmount, formatDigits, formatFinInteger } from '../finance/format';

export type MetricAccentTone =
  | 'gold'
  | 'amber'
  | 'sky'
  | 'rose'
  | 'emerald'
  | 'violet';

export type MetricFormatKind = 'currency' | 'integer' | 'currency_compact';

export interface DashboardMetricCardProps {
  label: string;
  value: number | null;
  kind?: MetricFormatKind;
  numberFormat?: FinNumberDisplayFormat;
  subline?: string | null;
  deltaPercent?: number | null;
  deltaPrefix?: string;
  accent?: MetricAccentTone;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  onClick?: () => void;
  ariaLabel?: string;
  unavailableReason?: string | null;
}

const ACCENT_TOKENS: Record<
  MetricAccentTone,
  {
    topBar: string;
    iconBg: string;
    glow: string;
  }
> = {
  gold: {
    topBar: 'from-amber-400/80 via-[#D4AF37]/80 to-amber-500/30',
    iconBg: 'bg-amber-500/12 text-amber-600 dark:text-[#D4AF37]',
    glow: 'bg-amber-400/10',
  },
  amber: {
    topBar: 'from-amber-500/75 via-orange-400/65 to-amber-300/25',
    iconBg: 'bg-orange-500/12 text-orange-600 dark:text-orange-400',
    glow: 'bg-orange-400/10',
  },
  sky: {
    topBar: 'from-sky-500/75 via-cyan-400/65 to-sky-300/25',
    iconBg: 'bg-sky-500/12 text-sky-600 dark:text-sky-400',
    glow: 'bg-sky-400/10',
  },
  rose: {
    topBar: 'from-rose-500/75 via-pink-400/60 to-rose-300/25',
    iconBg: 'bg-rose-500/12 text-rose-600 dark:text-rose-400',
    glow: 'bg-rose-400/10',
  },
  emerald: {
    topBar: 'from-emerald-500/75 via-teal-400/65 to-emerald-300/25',
    iconBg: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400',
    glow: 'bg-emerald-400/10',
  },
  violet: {
    topBar: 'from-indigo-500/75 via-violet-400/65 to-indigo-300/25',
    iconBg: 'bg-indigo-500/12 text-indigo-600 dark:text-indigo-400',
    glow: 'bg-indigo-400/10',
  },
};

function useCountUpValue(target: number | null, durationMs: number = 420): number | null {
  const [display, setDisplay] = useState<number | null>(target);
  const prevTargetRef = useRef<number | null>(target);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }

    if (target === null || !Number.isFinite(target)) {
      prevTargetRef.current = null;
      setDisplay(null);
      return;
    }

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const startVal =
      prevTargetRef.current !== null && Number.isFinite(prevTargetRef.current)
        ? prevTargetRef.current
        : 0;

    if (prefersReducedMotion || startVal === target || typeof requestAnimationFrame !== 'function') {
      prevTargetRef.current = target;
      setDisplay(target);
      return;
    }

    let startTs: number | null = null;
    const step = (ts: number) => {
      if (startTs === null) startTs = ts;
      const elapsed = ts - startTs;
      const progress = Math.min(1, elapsed / durationMs);
      // Cubic ease-out
      const eased = 1 - Math.pow(1 - progress, 3);
      const current = startVal + (target - startVal) * eased;
      setDisplay(current);
      if (progress < 1) {
        rafRef.current = requestAnimationFrame(step);
      } else {
        prevTargetRef.current = target;
        setDisplay(target);
        rafRef.current = null;
      }
    };

    rafRef.current = requestAnimationFrame(step);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      prevTargetRef.current = target;
    };
  }, [target, durationMs]);

  return display;
}

export function formatMetricDisplayValue(
  value: number | null,
  kind: MetricFormatKind,
  numberFormat: FinNumberDisplayFormat
): string {
  if (value === null || !Number.isFinite(value)) {
    return '—';
  }
  if (kind === 'integer') {
    return formatFinInteger(Math.round(value), numberFormat);
  }
  if (kind === 'currency_compact') {
    const rounded = Math.round(value);
    const absStr = Math.abs(rounded).toLocaleString('en-US');
    const localized = formatDigits(absStr, numberFormat);
    return rounded < 0 ? `-৳${localized}` : `৳${localized}`;
  }
  return formatBDTAmount(value, numberFormat);
}

export function formatMetricDeltaText(
  deltaPercent: number | null | undefined,
  numberFormat: FinNumberDisplayFormat,
  prefix: string = 'গতকালের তুলনায় '
): { text: string; toneClass: string } | null {
  if (deltaPercent === null || deltaPercent === undefined || !Number.isFinite(deltaPercent)) {
    return null;
  }
  const rounded = Math.round(deltaPercent);
  const sign = rounded > 0 ? '+' : '';
  const localizedPct = formatDigits(`${sign}${rounded}%`, numberFormat);
  const toneClass =
    rounded > 0
      ? 'text-emerald-600 dark:text-emerald-400'
      : rounded < 0
      ? 'text-rose-600 dark:text-rose-400'
      : 'text-slate-500 dark:text-slate-400';
  return {
    text: `${prefix}${localizedPct}`,
    toneClass,
  };
}

export default function DashboardMetricCard({
  label,
  value,
  kind = 'integer',
  numberFormat = 'bn',
  subline = null,
  deltaPercent = null,
  deltaPrefix = 'গতকালের তুলনায় ',
  accent = 'gold',
  icon: Icon,
  onClick,
  ariaLabel,
  unavailableReason = null,
}: DashboardMetricCardProps) {
  const animatedValue = useCountUpValue(value);
  const formatted = formatMetricDisplayValue(animatedValue, kind, numberFormat);
  const deltaInfo = formatMetricDeltaText(deltaPercent, numberFormat, deltaPrefix);
  const tokens = ACCENT_TOKENS[accent];
  const tooltipText = formatted === '—' && unavailableReason ? unavailableReason : undefined;

  return (
    <button
      type="button"
      onClick={onClick}
      title={tooltipText}
      aria-label={
        ariaLabel ||
        `${label}: ${formatted}${tooltipText ? ` (${tooltipText})` : ''}`
      }
      className="group relative w-full h-full min-h-[108px] text-left rounded-2xl overflow-hidden bg-white/75 dark:bg-slate-900/65 backdrop-blur-md border border-slate-200/80 dark:border-white/10 shadow-[0_2px_10px_-3px_rgba(15,23,42,0.06)] dark:shadow-[0_2px_12px_-3px_rgba(0,0,0,0.45)] hover:bg-white/95 dark:hover:bg-slate-900/85 hover:border-slate-300/90 dark:hover:border-white/20 hover:shadow-[0_12px_24px_-8px_rgba(15,23,42,0.12)] dark:hover:shadow-[0_14px_28px_-8px_rgba(0,0,0,0.65)] hover:-translate-y-0.5 active:translate-y-0 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37] transition-all duration-200 ease-out cursor-pointer flex flex-col justify-between p-3.5"
    >
      {/* Hairline top gradient accent */}
      <span
        aria-hidden="true"
        className={`absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r ${tokens.topBar} opacity-70 group-hover:opacity-100 transition-opacity`}
      />
      {/* Subtle corner frosted depth glow */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute -right-5 -top-5 w-16 h-16 rounded-full blur-xl ${tokens.glow} opacity-60 group-hover:opacity-100 transition-opacity`}
      />

      {/* Top row: micro icon + concise delta / status */}
      <div className="relative flex items-center justify-between gap-2">
        <span
          className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105 ${tokens.iconBg}`}
        >
          <Icon size={13} />
        </span>

        {deltaInfo ? (
          <span className={`text-[10px] font-semibold tabular-nums truncate ${deltaInfo.toneClass}`}>
            {deltaInfo.text}
          </span>
        ) : subline ? (
          <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400 tabular-nums truncate">
            {subline}
          </span>
        ) : null}
      </div>

      {/* Bottom block: Large tabular figure + short concise label */}
      <div className="relative mt-2.5">
        <div
          className={`text-lg sm:text-[19px] font-black tracking-tight tabular-nums leading-tight truncate ${
            formatted === '—'
              ? 'text-slate-400 dark:text-slate-500'
              : 'text-slate-900 dark:text-white'
          }`}
          title={tooltipText || formatted}
        >
          {formatted}
        </div>
        <div className="mt-1 flex items-center justify-between gap-1.5">
          <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 truncate leading-snug">
            {label}
          </span>
        </div>
        {deltaInfo && subline && (
          <div className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
            {subline}
          </div>
        )}
      </div>
    </button>
  );
}
