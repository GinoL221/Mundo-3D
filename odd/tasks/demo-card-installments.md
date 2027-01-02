# Demo card selection and installments

Objective: choose a fictitious card, credit or debit, and installments in the demo checkout.
Branch: `feat/demo-card-installments` from `b1334dc0`; delivery: ask-on-risk; runners: backend and frontend package scripts, demo Playwright specs.

## Specs

- S1: User request: "no hay simulacion de elegir una tarjeta, si elegir debito o credito, elegir las cuotas / depues posriamos sumar eso".
- S2: "Tarjetas ficticias ya cargadas": "Elige entre cuatro tarjetas inventadas, dos de crédito y dos de débito. No se escribe ningún número."
- S3: "Hasta 3 sin interés, 6 y 12 con interés": "Muestra el valor de cada cuota y el total financiado, con un interés inventado. El total del pedido no cambia: el interés lo cobraría el banco." Debit: "El débito siempre va en un pago; las cuotas solo aparecen con crédito."
- S4: "Dejar el selector actual": "Quien prueba sigue eligiendo el resultado, con cualquier tarjeta y cantidad de cuotas." It moves to the gateway (S7).
- S5 (compatibility, project rule): old clients and stored payments keep working with the new backend. The new frontend needs the new backend, which is deployed first.
- S7: User correction: "no implementes la simulacion de pago contarjeta en la misma pagina que esta seleccion de pago, deberia ser una pasarela".
- S6 (idempotency, existing contract): replaying a key with a different card or installments is a conflict, like any other changed field.

## Tasks

- T0 [S1-S6] route=gentle-ai-explore; done; evidence L4.
- T1 [S2-S7] backend: cards, plans, journal storage and the gateway endpoint; done; commits `474c776d`, `4e77bece`; evidence L5, L8.
- T2 [S1-S7] separate gateway page, checkout and order detail, refined with Impeccable; done; commits `af087ae7`, `aa7ba03a`; evidence L6, L8.
- T3 [S1-S7] browser tests, docs, full checks and review; done; evidence L8, L9. Publishing and deploying not authorized yet.

## Log

- L1 2027-01-01, original request: "no hay simulacion de elegir una tarjeta, si elegir debito o credito, elegir las cuotas / depues posriamos sumar eso". Authorization: "si" to "¿Arranco con el pago de la demo?".
- L2 User chose the three recommended options quoted in S2-S4.
- L3 Publishing, merging and deploying are not authorized yet. The interest rates are an engineering choice, to be shown as fictitious.
- L4 The card is stored inside the existing attempts journal, so no slot migration is needed. Accepted cost: an older backend cannot read card payments of open demo sessions after a rollback (docs/RUNBOOKS.md). The demo checkout has no OpenAPI paths today; none were added.
- L5 Backend: tests written first (7 failing), then 2042 unit tests, 21 on disposable MySQL, lint, types, architecture and OpenAPI check passed.
- L6 Frontend: 882 unit tests, lint, types and quality check; 52 mocked demo browser tests in Chromium, including 4 new ones and the one for a backend without cards (S5). Rendered at 375 and 1280 px, light and dark.
- L7 2027-01-02, user correction quoted in S7. S4 and S5 rewritten, T1 and T2 reopened. New design: the checkout creates a pending card order, a separate page `/demo-pay` chooses card, installments and result, and a new endpoint pays the pending attempt. The card fields added to the checkout and the retry were removed before publishing.
- L8 Backend after the change: 2041 unit tests, 21 on disposable MySQL, lint, types and architecture passed. Frontend: 883 unit tests, lint and types; 54 mocked demo browser tests in Chromium. Gateway rendered at 375 and 1280 px, light and dark.
- L9 Native review of the whole branch approved (review-efda741d33259a6e, 9 advisories). Corrected: a failed card list no longer hides a payment that was read, the reload button waits for its answer, two weak tests, a stale comment, a misleading selector and the deployment order. Left as is: placeholder nodes in the card picker, and cards removed from the catalogue while a payment uses them.
- L10 User approved the gateway in a local copy ("si, me parece correcta la pasarela ahora"), chose to change the footer to light gray in this delivery, and authorized opening a draft PR and building, testing and publishing the backend image. Merging is asked separately. Pages that already end in mist keep a white footer, so it always contrasts. Checked on 17 pages, at 375 and 1280 px, light and dark.
- L11 User, on the footer: "esta bien, pero el de la home quedo blanco, tendria que coincidir". The home footer is now gray and its last band continues in white. Visual references of the home updated: the unchanged part matches within the existing tolerance (the original references pass on the same machine with the original styles).
- L12 Delivery split in two because merging publishes the storefront: PR #401 (backend, issue #400, all checks passed on `8c94d0ec`) and then the gateway and footer, after the backend is deployed.
- L13 Backend merged in `0c24a153` with the user's authorization. Image tested on a disposable TiDB (103 checks: version in production, upgrade without migration, rollback) and published as `gino948/mundo-3d-backend@sha256:e31f5ed6c37f5a33215bfb0cbdb6296072189b06a079a3ea91c1e2d0ccaba595`. Not deployed yet.
- L14 Review of the second slice approved (review-003b0a3302989db2). Its two advisories described one real gap, now fixed with a test: trying another card while the card list is unavailable offers to load it again instead of an empty form.
