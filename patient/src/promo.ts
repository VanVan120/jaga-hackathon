export const PROMO_CODE = 'SAMBAL10';

export function applyPromo(priceInCents: number, promoCode?: string): number {
  return promoCode?.trim().toUpperCase() === PROMO_CODE
    ? Math.round(priceInCents * 0.9)
    : priceInCents;
}
