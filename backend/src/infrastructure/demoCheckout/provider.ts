import type { DemoCheckoutProviderPort } from '../../domain/ports/DemoCheckoutPorts';

export const disabledDemoCheckoutProvider: DemoCheckoutProviderPort = {
  isEnabled: () => false,
  createCheckout: async () => {
    throw new Error('Demo checkout provider is disabled');
  },
};

let active = disabledDemoCheckoutProvider;

/** Composition seam for the optional test-mode provider adapter. */
export function setDemoCheckoutProvider(provider: DemoCheckoutProviderPort): void {
  active = provider;
}

export function getDemoCheckoutProvider(): DemoCheckoutProviderPort {
  return active;
}
