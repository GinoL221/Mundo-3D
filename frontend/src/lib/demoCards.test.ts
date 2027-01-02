import { describe, expect, it } from 'vitest';
import {
  describePlan,
  financePlan,
  isDemoCardView,
  parseDemoCardOptions,
  plansFor,
  type DemoCard,
} from './demoCards';

const CREDIT: DemoCard = {
  id: 'aurora-credit',
  name: 'Crédito Aurora',
  type: 'credit',
  lastDigits: '4021',
};
const DEBIT: DemoCard = { ...CREDIT, id: 'aurora-debit', type: 'debit' };
const PLANS = [
  { installments: 1, interestRate: 0 },
  { installments: 3, interestRate: 0 },
  { installments: 6, interestRate: 0.15 },
];
const OPTIONS = { cards: [CREDIT, DEBIT], installmentPlans: PLANS };
const format = (amount: number) => `$${amount}`;

describe('demo cards', () => {
  it('offers nothing when the backend does not describe valid cards', () => {
    expect(parseDemoCardOptions({ mercadoPago: true, ...OPTIONS })).toEqual(OPTIONS);
    for (const body of [
      null,
      { mercadoPago: false },
      { ...OPTIONS, cards: [] },
      { ...OPTIONS, cards: [{ ...CREDIT, type: 'prepaid' }] },
      { ...OPTIONS, installmentPlans: [{ installments: 3, interestRate: 0 }] },
      { ...OPTIONS, installmentPlans: [{ installments: 0, interestRate: 0 }] },
    ]) {
      expect(parseDemoCardOptions(body)).toEqual({ cards: [], installmentPlans: [] });
    }
  });

  it('keeps debit in a single payment', () => {
    expect(plansFor(OPTIONS, CREDIT)).toEqual(PLANS);
    expect(plansFor(OPTIONS, DEBIT)).toEqual([PLANS[0]]);
  });

  it('explains each plan without changing the order total', () => {
    const describe = (index: number) => describePlan(financePlan(PLANS[index], 5000), 5000, format);
    expect([0, 1, 2].map(describe)).toEqual([
      { amount: '1 pago de $5000', cost: '', summary: '1 pago' },
      {
        amount: '3 cuotas de $1666.67',
        cost: 'Sin interés',
        summary: '3 de $1666.67 sin interés',
      },
      {
        amount: '6 cuotas de $958.33',
        cost: 'Con interés: $5750 en total',
        summary: '6 de $958.33',
        financed: '$5750',
      },
    ]);
  });

  it('never separates the currency sign from its amount', () => {
    const spaced = (amount: number) => `$ ${amount}`;
    const text = describePlan(financePlan(PLANS[2], 5000), 5000, spaced);
    expect(text.cost).toBe('Con interés: $\u00a05750 en total');
  });

  it('recognizes only a complete card of a registered payment', () => {
    const view = { ...CREDIT, installments: 3, installmentAmount: 10, financedTotal: 30 };
    expect(isDemoCardView(view)).toBe(true);
    expect(isDemoCardView(undefined)).toBe(false);
    expect(isDemoCardView({ ...view, financedTotal: '30' })).toBe(false);
  });
});
