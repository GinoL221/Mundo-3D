// Pure downward re-export facade (design.md D6, task 3.8). The real
// implementations moved to `frontend/src/lib/http/*` — `layer()` in
// `backend/tools/architecture/engine.js` treats `frontend/src/lib/**` as
// unconstrained, so that tree can freely house cross-domain HTTP helpers
// without the `frontend.domain.locality` rule applying. `config.ts` stays
// the one import specifier every `domains/**` file is allowed to reach
// outside its own folder, so no existing `../../../config` import needs to
// change.
export { API_URL } from './lib/http/apiBase';
export { safeMercadoPagoUrl } from './lib/http/demoPaymentRedirect';
export {
  demoCardLabel,
  demoGatewayPath,
  describePlan,
  isDemoCardView,
  parseDemoCardOptions,
  type DemoCardChoice,
  type DemoCardOptions,
  type DemoCardView,
} from './lib/demoCards';
export {
  BACKEND_SLEEPING_CODE,
  readBackendSleepingInfo,
  sanitizeExternalHttpUrl,
} from './lib/http/backendWake';
export type { BackendSleepingInfo } from './lib/http/backendWake';
export {
  expireClientReadableSessionCookies,
  getSessionUser,
  isOperationalRole,
  parseApiResponse,
  readApiErrorMessage,
  readCsrfToken,
  withCredentials,
} from './lib/http/credentials';
export type { APIErrorBody, APIFieldError, SessionUser } from './lib/http/credentials';
export { apiFetch, authFetch } from './lib/http/authFetch';
export {
  checkDemoAvailability,
  endDemoSession,
  hydrateDemoSession,
  startDemoSession,
  switchDemoRole,
} from './lib/http/demoSessionClient';
export type {
  HydrateDemoSessionResult,
  StartDemoSessionResult,
  SwitchDemoRoleResult,
} from './lib/http/demoSessionClient';
export {
  clearDemoSession,
  DEMO_BROADCAST_CHANNEL,
  DEMO_SESSION_EVENT,
  demoRoleToId,
  getDemoSession,
  isDemoSessionActive,
  demoCredentialGeneration,
  hasLiveDemoLease,
  saveDemoSession,
} from './lib/http/demoSessionState';
export type {
  DemoChangeReason,
  DemoRole,
  DemoSessionChangedMessage,
  DemoSessionLease,
  DemoSessionState,
  DemoSessionUser,
} from './lib/http/demoSessionState';
export { ensureRefreshed } from './lib/http/refreshSingleFlight';
