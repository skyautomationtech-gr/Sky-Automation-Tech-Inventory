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
  staggerIndex?: number;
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
    topBar: 'from-gold-500/90 via-gold-400/75 to-amber-500/20',
    iconBg: 'bg-gold-500/15 text-gold-600 dark:text-[var(--color-app-gold-hover)] border border-gold-500/25',
    glow: 'bg-gold-500/14',
  },
  amber: {
    topBar: 'from-amber-400/85 via-orange-400/65 to-amber-400/20',
    iconBg: 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)]',
    glow: 'bg-amber-400/12',
  },
  sky: {
    topBar: 'from-sky-400/85 via-cyan-400/60 to-sky-400/20',
    iconBg: 'bg-[var(--color-info-bg)] text-[var(--color-info-text)] border border-[var(--color-info-border)]',
    glow: 'bg-sky-400/12',
  },
  rose: {
    topBar: 'from-rose-400/85 via-pink-400/60 to-rose-400/20',
    iconBg: 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)]',
    glow: 'bg-rose-400/12',
  },
  emerald: {
    topBar: 'from-emerald-400/85 via-teal-400/60 to-emerald-400/20',
    iconBg: 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border border-[var(--color-success-border)]',
    glow: 'bg-emerald-400/12',
  },
  violet: {
    topBar: 'from-violet-400/85 via-indigo-400/65 to-violet-400/20',
    iconBg: 'bg-violet-500/15 text-violet-600 dark:text-violet-300 border border-violet-400/30',
    glow: 'bg-violet-400/12',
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
      ? 'text-[var(--color-success-text)]'
      : rounded < 0
      ? 'text-[var(--color-danger-text)]'
      : 'text-[var(--color-text-muted)]';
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
  staggerIndex = 0,
}: DashboardMetricCardProps) {
  const animatedValue = useCountUpValue(value);
  const formatted = formatMetricDisplayValue(animatedValue, kind, numberFormat);
  const deltaInfo = formatMetricDeltaText(deltaPercent, numberFormat, deltaPrefix);
  const tokens = ACCENT_TOKENS[accent];
  const tooltipText = formatted === '—' && unavailableReason ? unavailableReason : undefined;
  const delayMs = Math.min(Math.max(staggerIndex, 0) * 32, 320);

  return (
    <button
      type="button"
      onClick={onClick}
      title={tooltipText}
      aria-label={
        ariaLabel ||
        `${label}: ${formatted}${tooltipText ? ` (${tooltipText})` : ''}`
      }
      style={{ '--sm-delay': `${delayMs}ms` } as React.CSSProperties}
      className="sm-stagger-item sm-glass-card group relative w-full h-full min-h-[96px] text-left rounded-2xl overflow-hidden backdrop-blur-md hover:border-gold-500/45 hover:shadow-[0_14px_30px_-10px_rgba(15,23,42,0.16),0_6px_16px_-6px_rgba(212,175,55,0.22)] dark:hover:shadow-[0_16px_34px_-10px_rgba(2,6,23,0.68),0_4px_18px_-6px_rgba(212,175,55,0.26)] hover:scale-[1.018] hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.985] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--color-focus-ring)] transition-[scale,translate,box-shadow,border-color] duration-200 ease-out motion-reduce:transition-none motion-reduce:hover:scale-100 motion-reduce:hover:translate-y-0 cursor-pointer flex flex-col justify-between p-3"
    >
      {/* Hairline top gradient accent */}
      <span
        aria-hidden="true"
        className={`absolute inset-x-0 top-0 h-[1.5px] bg-gradient-to-r ${tokens.topBar} opacity-70 group-hover:opacity-100 transition-opacity`}
      />
      {/* Subtle corner frosted depth glow */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute -right-5 -top-5 w-16 h-16 rounded-full blur-xl ${tokens.glow} opacity-55 group-hover:opacity-100 transition-opacity`}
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
          <span className="text-[10px] font-medium text-[var(--color-text-muted)] tabular-nums truncate">
            {subline}
          </span>
        ) : null}
      </div>

      {/* Bottom block: Crisp tabular figure + concise label */}
      <div className="relative mt-2">
        <div
          className={`text-[17px] sm:text-[18px] font-black tracking-tight tabular-nums leading-tight truncate ${
            formatted === '—'
              ? 'text-[var(--color-text-disabled)]'
              : 'text-[var(--color-text-primary)]'
          }`}
          title={tooltipText || formatted}
        >
          {formatted}
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-1.5">
          <span className="text-[11px] font-semibold text-[var(--color-text-secondary)] truncate leading-snug">
            {label}
          </span>
        </div>
        {deltaInfo && subline && (
          <div className="mt-0.5 text-[10px] text-[var(--color-text-muted)] tabular-nums truncate">
            {subline}
          </div>
        )}
      </div>
    </button>
  );
}
