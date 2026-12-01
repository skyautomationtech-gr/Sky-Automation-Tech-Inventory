import React, { useMemo } from 'react';
import { CompanySettings, SubBrand } from '../../types';
import {
  getSellingSubBrands,
  PARENT_COMPANY_NAME,
  SHARED_ACCOUNTING_TAG,
} from '../../utils/subBrands';

interface AccountingBrandSelectProps {
  value: string;
  onChange: (value: string) => void;
  subBrands?: SubBrand[] | null;
  companySettings?: CompanySettings | null;
  label?: string;
  required?: boolean;
  className?: string;
  disabled?: boolean;
}

export const AccountingBrandSelect: React.FC<AccountingBrandSelectProps> = ({
  value,
  onChange,
  subBrands,
  companySettings,
  label = 'ব্র্যান্ড / খাত (Brand) *',
  required = true,
  className = '',
  disabled = false,
}) => {
  const activeSellingBrands = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: false, companySettings }),
    [subBrands, companySettings]
  );

  const normalizedValue = (value || '').trim();

  return (
    <div>
      {label && (
        <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
          {label}
        </label>
      )}
      <select
        value={normalizedValue}
        onChange={(e) => onChange(e.target.value)}
        required={required}
        disabled={disabled}
        className={`w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-slate-100 font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500 ${className}`}
      >
        <option value={SHARED_ACCOUNTING_TAG}>
          Shared (all brands) — {PARENT_COMPANY_NAME}
        </option>
        {activeSellingBrands.map((sb) => (
          <option key={sb.shortCode} value={sb.shortCode}>
            {sb.name} ({sb.shortCode})
          </option>
        ))}
      </select>
    </div>
  );
};
