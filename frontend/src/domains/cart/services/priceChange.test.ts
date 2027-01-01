import { expect, it } from 'vitest';
import { formatPrice } from '../../../lib/format/price';
import { formatPriceChange } from './priceChange';

it.each([
  [1200, 1500],
  [99.5, 1234567.89],
])('shows %s and %s in the same format as the rest of the store', (oldPrice, newPrice) => {
  expect(formatPriceChange('Maceta', oldPrice, newPrice)).toBe(
    `"Maceta": antes ${formatPrice(oldPrice)}, ahora ${formatPrice(newPrice)}.`,
  );
});
