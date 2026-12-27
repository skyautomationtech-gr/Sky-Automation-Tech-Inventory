import React from 'react';
import { PreOrderPaymentState, PreOrderStatus, SubBrand } from '../../types';
import { PRE_ORDER_STATUS_META } from '../../preOrders/constants';
import { formatBrandBadgeMeta } from '../../utils/subBrands';

export const PreOrderStatusBadge: React.FC<{
  status: PreOrderStatus;
  size?: 'xs' | 'sm';
  className?: string;
}> = ({ status, size = 'sm', className = '' }) => {
  const meta = PRE_ORDER_STATUS_META[status] || {
    label: status,
    badgeClass:
      'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] border-[var(--color-border-primary)]',
    dotClass: 'bg-slate-400',
  };

  const sizeClass =
    size === 'xs'
      ? 'text-[11px] px-2 py-0.5 rounded gap-1.5'
      : 'text-xs px-2.5 py-0.5 rounded-md gap-1.5';

  return (
    <span
      className={`inline-flex items-center font-sans font-semibold border whitespace-nowrap shrink-0 ${sizeClass} ${meta.badgeClass} ${className}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${meta.dotClass}`} />
      {meta.label}
    </span>
  );
};

export const OverdueTag: React.FC<{ className?: string }> = ({ className = '' }) => (
  <span
    className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide bg-rose-600 text-white dark:bg-rose-500/90 shrink-0 ${className}`}
  >
    Overdue
  </span>
);

export const PartiallyReceivedTag: React.FC<{
  receivedQty?: number;
  totalQty?: number;
  className?: string;
}> = ({ receivedQty, totalQty, className = '' }) => (
  <span
    className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)] whitespace-nowrap shrink-0 ${className}`}
  >
    Partially Received
    {typeof receivedQty === 'number' && typeof totalQty === 'number'
      ? ` (${receivedQty}/${totalQty})`
      : ''}
  </span>
);

export const SubBrandBadge: React.FC<{
  subBrand?: string | null;
  subBrands?: SubBrand[] | null;
  showFullName?: boolean;
  className?: string;
}> = ({ subBrand, subBrands, showFullName = false, className = '' }) => {
  const meta = formatBrandBadgeMeta(subBrand, subBrands);

  return (
    <span
      style={meta.badgeStyle}
      title={meta.label}
      className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-mono font-bold border tracking-wider shrink-0 whitespace-nowrap ${className}`}
    >
      {showFullName ? meta.label : meta.shortLabel}
    </span>
  );
};

export const PaymentStateBadge: React.FC<{
  state: PreOrderPaymentState;
  className?: string;
}> = ({ state, className = '' }) => {
  const map: Record<PreOrderPaymentState, { label: string; cls: string }> = {
    unpaid: {
      label: 'Unpaid',
      cls: 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] border-[var(--color-border-primary)]',
    },
    partially_paid: {
      label: 'Partially Paid',
      cls: 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]',
    },
    fully_paid: {
      label: 'Fully Paid',
      cls: 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]',
    },
    refunded: {
      label: 'Refunded',
      cls: 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]',
    },
  };
  const cfg = map[state] || map.unpaid;

  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold border whitespace-nowrap ${cfg.cls} ${className}`}
    >
      {cfg.label}
    </span>
  );
};
