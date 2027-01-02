// Card and installments radios of the simulated gateway.
import {
  describePlan,
  financePlan,
  plansFor,
  type DemoCard,
  type DemoCardChoice,
  type DemoCardOptions,
  type PlanText,
} from './demoCards';
import { formatPrice } from './format/price';

function option(name: string, value: string, title: string, detail: string, className: string) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  const text = document.createElement('span');
  label.className = className;
  Object.assign(input, { type: 'radio', name, value });
  text.append(title);
  if (detail) {
    const small = document.createElement('small');
    small.textContent = detail;
    text.append(' ', small);
  }
  label.append(input, text);
  return label;
}

/** `cards` and `plans` are fieldsets with a `[data-options]` container each. */
export function mountDemoCardPicker(
  cards: HTMLFieldSetElement | null,
  plans: HTMLFieldSetElement | null,
  optionClass: string,
) {
  let options: DemoCardOptions = { cards: [], installmentPlans: [] };
  const inputs = (group: HTMLFieldSetElement | null): HTMLInputElement[] => [
    ...(group?.querySelectorAll<HTMLInputElement>('input') ?? []),
  ];
  const checked = (group: HTMLFieldSetElement | null): string | undefined =>
    inputs(group).find((input) => input.checked)?.value;
  const check = (group: HTMLFieldSetElement | null, value: string | undefined): void => {
    const all = inputs(group);
    const target = all.find((input) => input.value === value) ?? all[0];
    if (target) target.checked = true;
  };
  const selectedCard = (): DemoCard | undefined =>
    options.cards.find((card) => card.id === checked(cards));

  function setOptions(next: DemoCardOptions): void {
    options = next;
    const row = (name: string, value: string, title: string, detail: string) =>
      option(name, value, title, detail, optionClass);
    cards
      ?.querySelector('[data-options]')
      ?.replaceChildren(
        ...next.cards.map(({ id, name, lastDigits }) =>
          row('card', id, name, `Terminada en ${lastDigits}`),
        ),
      );
    // The amounts depend on the total, so `update` writes them.
    plans
      ?.querySelector('[data-options]')
      ?.replaceChildren(
        ...next.installmentPlans.map(({ installments }) =>
          row('installments', String(installments), '', ' '),
        ),
      );
    // Defaults, so resetting the form returns to them.
    for (const first of [inputs(cards)[0], inputs(plans)[0]]) {
      if (first) first.defaultChecked = true;
    }
  }

  /** Shows the plans of the chosen card with their amounts for `total`. */
  function update(total: number, disabled: boolean): void {
    const card = selectedCard();
    const offered = card ? plansFor(options, card) : [];
    if (cards) cards.disabled = disabled;
    if (plans) {
      plans.hidden = offered.length < 2;
      plans.disabled = disabled;
    }
    // Debit drops the previous plan; the request must not carry it.
    if (offered.length < 2) check(plans, '1');
    for (const plan of options.installmentPlans) {
      const input = inputs(plans).find(({ value }) => value === String(plan.installments));
      const text = input?.nextElementSibling;
      if (!text) continue;
      const { amount, cost } = describePlan(financePlan(plan, total), total, formatPrice);
      const small = text.querySelector('small');
      text.firstChild!.textContent = amount;
      if (small) {
        small.textContent = cost;
        small.hidden = cost === '';
      }
    }
  }

  function read(): DemoCardChoice | undefined {
    const card = selectedCard();
    return card && { id: card.id, installments: Number(checked(plans) ?? 1) };
  }

  /** The chosen plan for `total`; undefined without a card or in a single payment. */
  function plan(total: number): PlanText | undefined {
    const choice = read();
    const chosen = options.installmentPlans.find(
      ({ installments }) => installments === choice?.installments,
    );
    if (!chosen || chosen.installments === 1) return undefined;
    return describePlan(financePlan(chosen, total), total, formatPrice);
  }

  return { setOptions, update, read, plan };
}
