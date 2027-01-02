// Fictitious cards of the demo checkout, as offered by the backend. There is no card number.
export interface DemoCard {
  id: string;
  name: string;
  type: 'credit' | 'debit';
  lastDigits: string;
}

export interface DemoInstallmentPlan {
  installments: number;
  interestRate: number;
}

export interface DemoCardChoice {
  id: string;
  installments: number;
}

/** Card and plan of a registered payment; the amounts come from the backend. */
export interface DemoCardView extends DemoCard {
  installments: number;
  installmentAmount: number;
  financedTotal: number;
}

export interface DemoCardOptions {
  cards: DemoCard[];
  installmentPlans: DemoInstallmentPlan[];
}

type Formatter = (amount: number) => string;

const fields = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

const isInstallments = (value: unknown): boolean => Number.isInteger(value) && Number(value) >= 1;

function isCard(value: unknown): value is DemoCard {
  const { id, name, type, lastDigits } = fields(value);
  return (
    [id, name, lastDigits].every((text) => typeof text === 'string' && text !== '') &&
    (type === 'credit' || type === 'debit')
  );
}

function isPlan(value: unknown): value is DemoInstallmentPlan {
  const { installments, interestRate } = fields(value);
  return isInstallments(installments) && Number.isFinite(interestRate) && Number(interestRate) >= 0;
}

function isDemoCardChoice(value: unknown): value is DemoCardChoice {
  const { id, installments } = fields(value);
  return typeof id === 'string' && id !== '' && isInstallments(installments);
}

export function isDemoCardView(value: unknown): value is DemoCardView {
  const { installmentAmount, financedTotal } = fields(value);
  return (
    isCard(value) &&
    isDemoCardChoice(value) &&
    Number.isFinite(installmentAmount) &&
    Number.isFinite(financedTotal)
  );
}

/** Empty when the cards cannot be read; the gateway then offers to load them again. */
export function parseDemoCardOptions(body: unknown): DemoCardOptions {
  const { cards, installmentPlans } = fields(body);
  const valid =
    Array.isArray(cards) &&
    Array.isArray(installmentPlans) &&
    cards.length > 0 &&
    cards.every(isCard) &&
    installmentPlans.every(isPlan) &&
    installmentPlans.some((plan) => plan.installments === 1);
  return valid ? { cards, installmentPlans } : { cards: [], installmentPlans: [] };
}

/** Debit is always a single payment. */
export function plansFor(options: DemoCardOptions, card: DemoCard): DemoInstallmentPlan[] {
  return options.installmentPlans.filter(
    ({ installments }) => card.type === 'credit' || installments === 1,
  );
}

/** Preview of a plan, rounded like the backend does. */
export function financePlan(
  { installments, interestRate }: DemoInstallmentPlan,
  total: number,
): Pick<DemoCardView, 'installments' | 'installmentAmount' | 'financedTotal'> {
  const financed = Math.round(total * 100 * (1 + interestRate));
  return {
    installments,
    installmentAmount: Math.round(financed / installments) / 100,
    financedTotal: financed / 100,
  };
}

export function demoCardLabel({ name, lastDigits }: DemoCard): string {
  return `${name}, terminada en ${lastDigits}`;
}

export interface PlanText {
  /** Option label. */
  amount: string;
  /** What financing adds to the order total. */
  cost: string;
  /** Value of a «Cuotas» row. */
  summary: string;
  /** Only when the plan has interest. */
  financed?: string;
}

export function describePlan(
  plan: Pick<DemoCardView, 'installments' | 'installmentAmount' | 'financedTotal'>,
  total: number,
  format: Formatter,
): PlanText {
  // Keeps the currency sign next to its amount when a line wraps.
  const money = (amount: number): string => format(amount).replaceAll(' ', '\u00a0');
  const { installments, installmentAmount, financedTotal } = plan;
  if (installments === 1) {
    return { amount: `1 pago de ${money(total)}`, cost: '', summary: '1 pago' };
  }
  const each = money(installmentAmount);
  const amount = `${installments} cuotas de ${each}`;
  const summary = `${installments} de ${each}`;
  if (financedTotal <= total) {
    return { amount, cost: 'Sin interés', summary: `${summary} sin interés` };
  }
  const financed = money(financedTotal);
  return { amount, cost: `Con interés: ${financed} en total`, summary, financed };
}

/** Where a card order is paid; null when nothing is left to pay there. */
export function demoGatewayPath(payment: {
  orderId: number;
  method: string;
  status: string;
  card?: DemoCardView;
}): string | null {
  const { orderId, method, status, card } = payment;
  return method === 'card' && status === 'pending' && !card ? `/demo-pay?id=${orderId}` : null;
}
