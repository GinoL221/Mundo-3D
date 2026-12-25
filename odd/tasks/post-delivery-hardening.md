# Post-delivery hardening

Consolidate Mundo-3D before maintenance mode. Branch `fix/checkout-consistency`, based on `origin/main` 4f6a6d9.
Push, pull requests, merges, and any VPS action need separate user approval.

## Specs

- S1 (P1): "Lo corregiría y agregaría pruebas de regresión para sincronizaciones lentas, rechazadas y fallidas." Checkout must not create an order until the server confirmed the cart the buyer sees.
- S2 (P2): "Mejoraría el ciclo de vida de esa clave y probaría específicamente el escenario de **pedido confirmado en el servidor con respuesta perdida**." The key must survive 5xx responses, a page reload, and an unreadable success response.
- S3 (P3): "Haría una última validación con: Dos visitantes simultáneos y aislados. Flujo de comprador, taller y administrador. Creación y gestión de pedidos. Expiración y reinicialización de sesiones. Recuperación ante interrupciones. Persistencia y disponibilidad de imágenes."
- S4 (P4): "Revisaría qué corresponde integrar y qué es material exclusivamente local. También confirmaría la restauración de respaldos antes de considerar cerrada la migración de almacenamiento."
- S5 (P5): "Revisión final de documentación y presentación profesional"

## Tasks

- [x] T1 (S1, S2): cart confirmation and checkout key lifecycle. Route: inline, one coupled unit. Commit: `fix(checkout): confirm the cart and keep the key of unresolved orders`, `fix(checkout): send cart changes made during confirmation`, `fix(checkout): reject orders that differ from the visible cart`.
- [ ] T2 (S3): validate the demo end to end. Route: inline; needs a confirmed disposable database or approval for the public demo. Commit: none expected.
- [ ] T3 (S4): classify local changes and check backup restoration. Route: inline; VPS access needs approval. Commit: pending.
- [x] T4 (S5): final documentation review. Route: inline. Commit: `docs: describe the public demo and current limits`.

## Log

- L1 (user request, verbatim): "bien, lo hacemos". It approves the P1 to P5 plan quoted in the specs above.
- D1: a cart change starts a new checkout attempt. Replaying the old key would return an order with the old contents.
- D2: a retry of an unresolved, unchanged attempt skips the cart PUT. If the order was already committed, that PUT would recreate the purchased cart.
- E1 (T1): 10 new frontend tests and 1 backend test failed on the previous code. After the change: frontend 603 passed, backend unit 1706 passed; lint, types, Astro check, formatting, and architecture passed. Real-database integration and Playwright were not run locally.
- E2 (T1): native review `review-10d3a300b23eadc1` found one blocking defect (a cart change during confirmation was not sent). Fixed in `fix(checkout): send cart changes made during confirmation`; review approved and closed.
- E3 (T1): the independent verifier reproduced more cases with a fake server. `POST /api/orders` now receives the visible cart, and the server rejects a mismatch with `CART_CHANGED`. This covers checkout before hydration, another tab, dropped products, and an unreadable server cart. The attempt also ends when the server shows an active cart, and login no longer merges the cart of an unresolved order.
- E4 (T1): remaining limit: if the buyer changes the cart after a lost response, the next checkout is a new order (D1). The message asks to retry without changing the cart.
- E5 (T1): native review `review-843378599a76855f` approved the third commit. Open suggestions: test the 15 s cart timeout, test a failed refresh after `CART_CHANGED`, and explain an `EMPTY_CART` answer better when the buyer still sees items.
- E6 (T1): real-database integration passed 57 of 57 and all migrations applied, on a disposable MySQL 8.0 container.
- E7 (T2, read-only requests to https://mundo-3d.pages.dev): home, catalogue, and `/api/demo/status` answered 200, and all 26 product images loaded. No demo session was opened.
- E8 (T3): the daily Garage media backup last ran on 2026-12-21. Its timers and configuration do not exist on the current PC system. The restic repository keeps 8 snapshots. No restore was run, because the repository password file is not on this system.
