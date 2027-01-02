/** Fictitious cards of the demo checkout: there is no number, and nothing is charged. */
export interface DemoCard {
  readonly id: string;
  readonly name: string;
  readonly type: 'credit' | 'debit';
  readonly lastDigits: string;
}

export interface DemoInstallmentPlan {
  readonly installments: number;
  /** Invented rate over the whole plan: 0.15 finances 100 as 115. */
  readonly interestRate: number;
}

/** What the buyer chose, as stored with each payment attempt. */
export interface DemoCardChoice {
  readonly id: string;
  readonly installments: number;
}

export interface DemoCardView extends DemoCard {
  installments: number;
  installmentAmount: number;
  financedTotal: number;
}

export const DEMO_CARDS: readonly DemoCard[] = [
  { id: 'aurora-credit', name: 'Crédito Aurora', type: 'credit', lastDigits: '4021' },
  { id: 'litoral-credit', name: 'Crédito Litoral', type: 'credit', lastDigits: '7305' },
  { id: 'aurora-debit', name: 'Débito Aurora', type: 'debit', lastDigits: '1184' },
  { id: 'litoral-debit', name: 'Débito Litoral', type: 'debit', lastDigits: '6650' },
];

export const DEMO_INSTALLMENT_PLANS: readonly DemoInstallmentPlan[] = [
  { installments: 1, interestRate: 0 },
  { installments: 3, interestRate: 0 },
  { installments: 6, interestRate: 0.15 },
  { installments: 12, interestRate: 0.35 },
];

/** A known card with a plan it accepts: debit is always a single payment. */
export function isDemoCardChoice(value: unknown): value is DemoCardChoice {
  if (typeof value !== 'object' || value === null) return false;
  const { id, installments } = value as Record<string, unknown>;
  const card = DEMO_CARDS.find((item) => item.id === id);
  return (
    !!card &&
    DEMO_INSTALLMENT_PLANS.some((plan) => plan.installments === installments) &&
    (card.type === 'credit' || installments === 1)
  );
}

/**
 * The card and its plan for `total`. The interest is what the bank would charge, so it
 * never changes the order. Undefined when the card or plan is no longer offered.
 */
export function describeDemoCard(choice: DemoCardChoice, total: number): DemoCardView | undefined {
  const card = DEMO_CARDS.find((item) => item.id === choice.id);
  const plan = DEMO_INSTALLMENT_PLANS.find((item) => item.installments === choice.installments);
  if (!card || !plan) return undefined;
  const financed = Math.round(total * 100 * (1 + plan.interestRate));
  return {
    ...card,
    installments: plan.installments,
    installmentAmount: Math.round(financed / plan.installments) / 100,
    financedTotal: financed / 100,
  };
}
