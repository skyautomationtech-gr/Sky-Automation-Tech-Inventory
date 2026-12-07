import { FinOrderReservedFinancials } from '../types';
import { roundMoney2 } from './format';

/**
 * Reserved financial calculations for Prompt 3 (Sales & Courier Settlement Integration).
 * Defined here in Prompt 1 Foundation so schemas & courier rules align without modifying
 * existing Orders, Invoices, or Checkout screens yet.
 */
export interface ReservedOrderFinancialInput {
  invoiceTotal: number;
  deliveryChargeBilled: number;
  courierFeeActual?: number;
  prepaid: number;
  isOwnDelivery?: boolean;
}

export function calculateReservedOrderFinancials(
  input: ReservedOrderFinancialInput
): FinOrderReservedFinancials {
  const invoiceTotal = roundMoney2(Math.max(0, input.invoiceTotal));
  const deliveryChargeBilled = roundMoney2(Math.max(0, input.deliveryChargeBilled));
  const isOwnDelivery = Boolean(input.isOwnDelivery);
  const courierFeeActual = isOwnDelivery
    ? 0
    : roundMoney2(Math.max(0, input.courierFeeActual ?? deliveryChargeBilled));
  const prepaid = roundMoney2(Math.max(0, input.prepaid));

  const codAmount = roundMoney2(Math.max(0, invoiceTotal - prepaid));

  if (isOwnDelivery) {
    // Sky Express (own delivery): courierFeeActual = 0, billed delivery charge is our Delivery Income,
    // COD collected directly into cash/wallet, no courier receivable.
    return {
      invoiceTotal,
      deliveryChargeBilled,
      courierFeeActual: 0,
      prepaid,
      codAmount,
      courierRemit: 0,
      courierShortfallPayable: 0,
      deliveryMargin: 0,
      deliveryIncome: deliveryChargeBilled,
      isOwnDelivery: true,
    };
  }

  const rawRemit = roundMoney2(codAmount - courierFeeActual);
  const courierRemit = rawRemit >= 0 ? rawRemit : 0;
  const courierShortfallPayable = rawRemit < 0 ? roundMoney2(Math.abs(rawRemit)) : 0;
  const deliveryMargin = roundMoney2(deliveryChargeBilled - courierFeeActual);

  return {
    invoiceTotal,
    deliveryChargeBilled,
    courierFeeActual,
    prepaid,
    codAmount,
    courierRemit,
    courierShortfallPayable,
    deliveryMargin,
    deliveryIncome: 0,
    isOwnDelivery: false,
  };
}
