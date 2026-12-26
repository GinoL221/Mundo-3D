import { Role } from '../domains/auth/adapters/auth.adapter';

// Decorative portraits for the fictitious demo accounts, one per role.
const DEMO_PORTRAITS = new Map<number, string>([
  [Role.USER, '/img/users/demo-buyer.webp'],
  [Role.STAFF, '/img/users/demo-staff.webp'],
  [Role.ADMIN, '/img/users/demo-admin.webp'],
]);

export function demoPortraitForRole(idRole: number): string | undefined {
  return DEMO_PORTRAITS.get(idRole);
}
