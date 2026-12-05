import type { MenuItem } from '../../shared/src/contracts.ts';

const items: MenuItem[] = [
  { id: 'nasi-lemak-biasa', name: 'Nasi Lemak Biasa', price: 4.50 },
  { id: 'nasi-lemak-ayam', name: 'Nasi Lemak Ayam Berempah', price: 9.50 },
  { id: 'nasi-lemak-rendang', name: 'Nasi Lemak Rendang Daging', price: 11.00 },
  { id: 'nasi-lemak-sotong', name: 'Nasi Lemak Sambal Sotong', price: 10.50 },
  { id: 'telur-mata', name: 'Telur Mata', price: 1.50 },
  { id: 'teh-ais', name: 'Teh Ais', price: 2.50 },
];

export function readMenu(): readonly MenuItem[] {
  for (const item of items) {
    if (!Number.isFinite(item.price) || item.price <= 0) {
      throw new Error(`Invalid price for ${item.id}.`);
    }
  }
  return items;
}
