# Product archive, cart availability and current price

Backend first, frontend after: a merge to main publishes the frontend by itself, so the backend that supports it must already be deployed.
Branches: `fix/api-input-hardening` (T0) → `feat/product-archive` (T1-T2) → `feat/cart-current-price` (T3-T4) → `feat/cart-availability-ui` (T5-T6).

## Specs

- **S1** "eliminar" pase a ser **archivar**: sale del catálogo, pero se conservan sus datos. Requires a migration. Archived products are absent from the list, latest, search and public detail (404), and cannot be edited, restocked by the workshop, or used in a new commission request.
- **S2** Cancelling an order still restores the stock of an archived product, without unarchiving it.
- **S3** An archived product stays in the carts that contain it, in `GET /cart` and after a `PUT /cart` that includes it. It can be removed. It cannot be newly added.
- **S4** In the cart it goes "separado del resto y como transparente, abajo del nombre en vez del precio que diga que ya no esta disponible": a separate group, dimmed but legible, with "Ya no está disponible". It adds nothing to the total and does not block buying the rest.
- **S5** "Si existe pero no tiene stock, dice «Sin stock» y vuelve solo cuando se repone." It is treated like S4 while stock is 0. Partial stock keeps the existing `INSUFFICIENT_STOCK` response.
- **S6** "El carrito muestra y cobra siempre el precio vigente."
- **S7** "Si cambió, avisa: «Antes $X, ahora $Y», tanto si subió como si bajó."
- **S8** "Si cambia justo al comprar, no se crea la orden: se muestra el nuevo total y se pide confirmar." `409 { error, code: "PRICE_CHANGED" }`, never an automatic resubmission.
- **S9** "Una vez creada la orden, su precio no cambia más", including idempotent replays.
- **S10** All of it applies to the real API and to the demo.
- **S11** The new backend keeps working with the published frontend: every new request and response field is optional or additive. An order without an expected price is charged at the current price.

## Tasks

- [x] **T0** | inline | `b3c43f19`, `2a105bcb` | Input hardening and ADMIN-only taxonomy writes
- [x] **T1** (S1, S10) | inline | `archived_at` migration, model, boot check, demo slot allowlist
- [x] **T2** (S1, S2) | inline | Repository, use cases and commissions honour the archive; delete archives
- [x] **T3** (S3, S5, S6, S11) | inline | Cart GET/PUT: availability, stock and current-price total
- [x] **T4** (S4-S6, S8-S11) | inline | Real and demo checkout: current price, `PRICE_CHANGED`, skip unavailable lines, OpenAPI
- [x] **T5** (S4, S5, S7) | inline | Cart UI: unavailable group, price notice, mini cart, guest refresh, archive copy
- [x] **T6** (S8) | inline | Checkout UI: reconfirmation in real and demo checkout
- [x] **T7** (S4, S5, S7, S8, S10) | inline | `45163a12` | Restock notice, mini cart links, demo reconfirmation and expiry coverage
- [x] **T8** (S1) | inline | Check concurrent commission creation and archive
- [x] **T9** (S3-S11) | independent verification | Ran on `c78a7cf6`: changes needed, see L19
- [x] **T10** (S3) | inline | Cart save: an archived line removed by another save does not come back
- [x] **T11** (S5, S7, S8, S10) | inline | Checkout UI: no duplicate purchase, no unconfirmed price, no lost price notice, sold-out lines set aside

## Log

- **L1** User: "1. es responsabilidad de admin, creo que es lo correcto [...] 2. bien lo informamos, o mostramos el producto en el carrito pero separado del resto y como transparente, abajo del nombre ne vez del precio que diga que ya no esta disponilble, parecido a como lo resuelve mercado libre y siguiendo con la logica de negocio, como manejamos que un producto del carrito cambie de precio? 3. si"
- **L2** User, approving archive and current price with confirmation: "1. si 2. deberiamos habernos manejado asi desde un principio 3. si"
- **L3** Decision: archived products still block deleting their category or franchise, because the foreign key keeps them linked.
- **L4** Not requested, not built: restoring an archived product.
- **L5** Deploy order for T1: migrate the main database and every demo slot (`db:sandbox:bootstrap`, with the demo disabled) before starting the new backend. Its queries read `archived_at`.
- **L6** `development` config ignores `DB_PORT`. Point `DB_HOST` at the disposable container's own IP; `127.0.0.1:3306` can be another project's database.
- **L7** T1-T2 evidence: backend 2020 tests, 58 integration tests on a disposable MySQL 8.4, 21 demo isolation tests on MySQL 8.0. Until T4, a cart holding an archived product gets `INSUFFICIENT_STOCK` with `available: 0` at checkout.
- **L8** T1-T2 corrected in `8a8f0c8c`: an edit racing with an archive no longer writes, and the catalogue sync skips archived products.
- **L9** Checkout contract: the order contains the confirmed lines. Lines that are not available may be left out and stay in the cart; a confirmed line that is no longer available gives `INSUFFICIENT_STOCK` with `available: 0`, which the published frontend already shows. Without `items`, the whole cart is ordered, as before.
- **L10** T3-T4 evidence: backend 2033 tests, 59 integration tests on a disposable MySQL 8.4, 21 demo tests on MySQL 8.0.
- **L11** Deploy T1-T4 together. A rollback after archiving would put archived products back on sale.
- **L12** The independent verification of T3-T4 did not run: the verifier's provider reached its usage limit. Native review approved them. It is pending a user request.
- **L13** Guests have no server cart: `/cart` checks their rows against `GET /api/products`. An archived row a guest had is dropped from the server cart after login, because S3 does not let archived products be added.
- **L14** T5-T6 evidence: frontend 861 unit tests; 74 browser tests with a mocked API (`cart-availability`, `cart-notice`, `demo-checkout*`, `header-mobile`); screenshots at 375 and 1280 px, light and dark. The full e2e suite against a real backend was not run.
- **L15** Local commits: T1-T2 `83c3d597`, `8a8f0c8c`; T3-T4 `6d47d416`, `dbdc35e6`; T5-T6 `78562e66` (native review approved). Keep branch boundaries for review: the aggregate exceeds 400 lines. No publication authorized.
- **L16** T7: 864 frontend tests, lint, formatting, Astro check, 24 repeated expiry cases and 75 mocked browser cases passed. Earlier runs failed (73/75, 74/75); the trace showed network changes and mixed origins. The successful run used `localhost:4459` for both app and API without changing timeouts. Independent verification and the commission race remain open.
- **L17** T8: creating a commission locks the unarchived product row and inserts in the same transaction. The real-database test failed before the fix (`created`) and passes after it. Backend 2034 tests, 61 integration tests on a disposable MySQL. It belongs to S1, so it ships with the backend, before the UI.
- **L18** Full e2e suite against a real backend and an isolated database: 221 passed. The first run was 220/221, because `demo-buyer.spec.ts` still expected an order without `unitPrice`. This closes the gap noted in L14. Native review approved T8 (`a54a6fc2`); its one suggestion is open: the concurrency test waits a fixed 300 ms and does not assert that the request is still pending.
- **L19** The independent verification (user: "la hacemos") found two high and three medium problems, all inferred from the code. Each one was reproduced with a failing test before its fix. High: removing an unavailable line while an order was unresolved opened a new attempt and could buy the same pieces twice; a registered checkout read prices after waiting for the cart to save, so it could send one the buyer had not seen. Medium: a concurrent cart save restored an archived line; `CART_CHANGED` and login dropped price changes; a line that sold out while buying kept blocking the rest.
- **L20** Behavior changes: a registered checkout asks to confirm again if the cart changes while it is being saved, as the demo already did. After login the cart keeps the price the guest saw until `/cart` announces the current one.
- **L21** Left as is (low): order totals are multiplied without rounding (`0.1 * 3`), and a confirmed price is compared in cents. No overcharge was found with two-decimal prices.
- **L22** T10-T11 evidence: frontend 872 tests, backend 2034, 62 integration tests on a disposable MySQL. The cart race test fails without the check.
- **L23** Corrections committed as `931cb795` and `d61a1e0a`: 221 e2e tests passed against a real backend and native review approved them. Known minor limit: an unavailable line removed while an order is unresolved can reappear in the cart if the buyer reloads, or if the retry is rejected. It can be removed again and is never charged.
