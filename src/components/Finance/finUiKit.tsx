import React, { useEffect, useRef, useState } from 'react';
import type {
  FinAccountRole,
  FinAccountType,
  FinCategoryGroup,
  FinLedgerEntryType,
  FinNumberDisplayFormat,
} from '../../types';
import { formatBDTAmount, formatDigits } from '../../finance/format';

export const FIN_ACCOUNT_TYPE_BN: Record<FinAccountType, string> = {
  bank: 'ব্যাংক',
  cash: 'ক্যাশ',
  mfs: 'MFS ওয়ালেট',
};

export const FIN_ACCOUNT_ROLE_BN: Record<FinAccountRole, string> = {
  main_bank: 'প্রধান ব্যাংক',
  cash: 'ক্যাশ ড্রয়ার',
  collection_wallet: 'কালেকশন ওয়ালেট',
  reserve: 'রিজার্ভ',
  other: 'অন্যান্য',
};

export const FIN_TYPE_LABELS_BN: Record<FinLedgerEntryType, string> = {
  opening: 'প্রারম্ভিক',
  capital: 'মূলধন',
  income: 'আয়',
  expense: 'ব্যয়',
  loss: 'লস',
  transfer: 'ট্রান্সফার',
  reversal: 'রিভার্সাল',
  sale: 'বিক্রয়',
  advance: 'অগ্রিম',
  courier_settlement: 'কুরিয়ার সেটেলমেন্ট',
  supplier_payment: 'সাপ্লায়ার পেমেন্ট',
  adjustment: 'সমন্বয়',
};

export const FIN_GROUP_LABELS_BN: Record<FinCategoryGroup, string> = {
  expense: 'ব্যয়',
  income: 'আয়',
  loss: 'লস',
};

export function formatCountDisplay(count: number, numberFormat: FinNumberDisplayFormat): string {
  const safe = Number.isFinite(count) ? Math.trunc(count) : 0;
  return formatDigits(String(safe), numberFormat);
}

interface AnimatedMoneyProps {
  value: number;
  format: FinNumberDisplayFormat;
  className?: string;
}

/**
 * Lightweight count-up formatter for Finance KPI cards.
 * Uses rAF with ease-out cubic (~320ms) and respects prefers-reduced-motion.
 */
export const AnimatedMoney: React.FC<AnimatedMoneyProps> = ({
  value,
  format,
  className = '',
}) => {
  const [display, setDisplay] = useState<number>(value);
  const prevRef = useRef<number>(value);

  useEffect(() => {
    const target = Number.isFinite(value) ? value : 0;
    const startVal = Number.isFinite(prevRef.current) ? prevRef.current : 0;
    if (startVal === target) {
      setDisplay(target);
      return;
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reducedMotion || Math.abs(target - startVal) < 0.01) {
      prevRef.current = target;
      setDisplay(target);
      return;
    }

    const duration = 320;
    const startTime = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const next = startVal + (target - startVal) * eased;
      setDisplay(next);
      if (t < 1) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        prevRef.current = target;
        setDisplay(target);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      prevRef.current = target;
    };
  }, [value]);

  return <span className={`tabular-nums ${className}`}>{formatBDTAmount(display, format)}</span>;
};
