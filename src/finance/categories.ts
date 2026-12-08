import type { FinCategory, FinCategoryGroup } from '../types';

export const EXPENSE_CATEGORIES_DEFAULT: FinCategory[] = [
  {
    id: 'exp_marketing',
    name: 'Marketing',
    group: 'expense',
    coaCode: '5500',
    active: true,
    isDefault: true,
    sortOrder: 10,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'exp_transport',
    name: 'Transport',
    group: 'expense',
    coaCode: '5200',
    active: true,
    isDefault: true,
    sortOrder: 20,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'exp_packaging',
    name: 'Packaging',
    group: 'expense',
    coaCode: '5300',
    active: true,
    isDefault: true,
    sortOrder: 30,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'exp_office_supplies',
    name: 'Office supplies',
    group: 'expense',
    coaCode: '5400',
    active: true,
    isDefault: true,
    sortOrder: 40,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'exp_payment_card',
    name: 'Payment/Card',
    group: 'expense',
    coaCode: '5100',
    active: true,
    isDefault: true,
    sortOrder: 50,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'exp_courier',
    name: 'Courier',
    group: 'expense',
    coaCode: '5250',
    active: true,
    isDefault: true,
    sortOrder: 60,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'exp_return_courier',
    name: 'Return courier cost',
    group: 'expense',
    coaCode: '5260',
    active: true,
    isDefault: true,
    sortOrder: 65,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'exp_salary',
    name: 'Salary',
    group: 'expense',
    coaCode: '5600',
    active: true,
    isDefault: true,
    sortOrder: 70,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'exp_rent',
    name: 'Rent',
    group: 'expense',
    coaCode: '5650',
    active: true,
    isDefault: true,
    sortOrder: 80,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'exp_utilities',
    name: 'Utilities',
    group: 'expense',
    coaCode: '5700',
    active: true,
    isDefault: true,
    sortOrder: 90,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'exp_mfs_transfer_charge',
    name: 'MFS transfer charge',
    group: 'expense',
    coaCode: '5150',
    active: true,
    isDefault: true,
    sortOrder: 100,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'exp_other',
    name: 'Other',
    group: 'expense',
    coaCode: '5900',
    active: true,
    isDefault: true,
    sortOrder: 110,
    createdAt: 0,
    updatedAt: 0,
  },
];

export const INCOME_CATEGORIES_DEFAULT: FinCategory[] = [
  {
    id: 'inc_other_income',
    name: 'Other income',
    group: 'income',
    coaCode: '4900',
    active: true,
    isDefault: true,
    sortOrder: 10,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'inc_refund_received',
    name: 'Refund received',
    group: 'income',
    coaCode: '4910',
    active: true,
    isDefault: true,
    sortOrder: 20,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'inc_supplier_refund',
    name: 'Supplier refund',
    group: 'income',
    coaCode: '4920',
    active: true,
    isDefault: true,
    sortOrder: 30,
    createdAt: 0,
    updatedAt: 0,
  },
];

export const LOSS_CATEGORIES_DEFAULT: FinCategory[] = [
  {
    id: 'los_damaged_stock',
    name: 'Damaged stock',
    group: 'loss',
    coaCode: '6100',
    active: true,
    isDefault: true,
    sortOrder: 10,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'los_lost_stolen',
    name: 'Lost/stolen',
    group: 'loss',
    coaCode: '6200',
    active: true,
    isDefault: true,
    sortOrder: 20,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'los_printer_equipment',
    name: 'Printer/equipment loss',
    group: 'loss',
    coaCode: '6300',
    active: true,
    isDefault: true,
    sortOrder: 30,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'los_sales_loss',
    name: 'Sales loss',
    group: 'loss',
    coaCode: '6400',
    active: true,
    isDefault: true,
    sortOrder: 40,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'los_courier_shortfall',
    name: 'Courier shortfall',
    group: 'loss',
    coaCode: '6450',
    active: true,
    isDefault: true,
    sortOrder: 45,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'los_other',
    name: 'Other',
    group: 'loss',
    coaCode: '6000',
    active: true,
    isDefault: true,
    sortOrder: 50,
    createdAt: 0,
    updatedAt: 0,
  },
];

export const DEFAULT_FIN_CATEGORIES: FinCategory[] = [
  ...EXPENSE_CATEGORIES_DEFAULT,
  ...INCOME_CATEGORIES_DEFAULT,
  ...LOSS_CATEGORIES_DEFAULT,
];

export function mergeCategoriesWithDefaults(customDocs: FinCategory[]): FinCategory[] {
  const byId = new Map<string, FinCategory>();
  for (const def of DEFAULT_FIN_CATEGORIES) {
    byId.set(def.id, { ...def });
  }
  for (const doc of customDocs) {
    byId.set(doc.id, { ...doc });
  }
  return Array.from(byId.values()).sort((a, b) => {
    if (a.group !== b.group) return a.group.localeCompare(b.group);
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.name.localeCompare(b.name);
  });
}

export function getDefaultCoaForCategoryGroup(group: FinCategoryGroup): string {
  if (group === 'income') return '4900';
  if (group === 'loss') return '6000';
  return '5900';
}
