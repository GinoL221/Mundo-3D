# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

**Primary: technical evaluators.** Recruiters, hiring managers, and engineers who open this project to judge how its author builds. They arrive from a CV, a repository link, or a conversation, and they are deciding something about the author, not buying a figurine. They skim, they poke at edges, and they leave quickly if nothing earns more attention. What they are actually doing is looking for evidence of judgement.

**Secondary: the shopper the storefront serves.** Someone browsing 3D-printed collectibles, or commissioning a custom piece. This persona is not currently transacting with real money, but the storefront must behave as if they were — an evaluator reads a hollow flow as a hollow project. Every buyer-facing decision is made honestly, then judged by the primary user.

The two audiences are not in conflict, but the primary one decides ties.

## Product Purpose

Mundo-3D is a portfolio project in the form of a working e-commerce for 3D-printed products: pre-made collectibles from known franchises, and custom commissions. Its target deliverable is a public, interactive web demo that a recruiter can explore through a link without installing tools or configuring an environment.

It exists to demonstrate engineering and design judgement through something complete rather than described. Success is an evaluator concluding that the author builds carefully — not a sales figure or the number of features. The interface is part of the deliverable: a well-argued architecture behind a careless surface reads as an unfinished project.

Public availability of a visitor-isolated demo is a product goal. Hosting manifests and deployment runbooks exist in the repository, but verified public demo isolation and automated state recovery are assessed separately from basic deployment.

## Positioning

What a neighbouring project could not truthfully copy is the depth behind the storefront. This is not a template with seeded rows: session handling, refresh-token rotation with reuse detection, CSRF, role separation, real-database integration tests, and a documented specification trail are all present and verifiable in the repository.

The product's claim is therefore not "an online store" but **a storefront whose insides survive inspection**. The design's job is to make that claim legible to someone who has not read the code, and never to contradict it.

## Operating Context

Evaluation happens on a laptop, in minutes, often with several tabs of other candidates open. It starts from a public demo link or the repository README and must not require a local setup. Mobile viewing is plausible but secondary to that first desktop pass.

The shopping context the storefront depicts is ordinary consumer browsing: catalogue, product detail, cart, simulated checkout, and order history. An optional short guide should explain what to try and what each flow demonstrates, without forcing visitors through a tutorial or turning the storefront into a technical presentation.

## Target Demo Experience

This section defines the intended experience, not the current implementation status.

- **Immediate entry:** browse the catalogue, product details, and cart without registration.
- **Interactive buyer access:** use a safe demo session to create a clearly simulated order and inspect its history, without registration friction or real payment.
- **Interactive STAFF access:** inspect workshop orders (read-only) and custom-commission requests, and manage catalogue items and stock without deleting pieces or touching payments/users.
- **Interactive ADMIN access:** inside the visitor's isolated sandbox, switch to `ADMIN` to experience all three roles end-to-end — confirming payment or cancelling orders (with automatic restock), deleting catalogue pieces (DB-only inside the slot), managing categories and franchises, and inspecting the slot's 3 synthetic user accounts without affecting any other visitor or real data.
- **Safe exploration:** use fictitious data, backend-enforced permissions and usage limits, isolation between visitors, and a recoverable demo state. Shared credentials that let visitors interfere with one another are not an acceptable shortcut.
- **Visible engineering evidence:** provide discoverable links to the repository, architecture, and verification records while keeping shopping flows focused on the shopper.

### Demo Acceptance Criteria

The target demo is ready when an evaluator can:

1. Open a public URL and browse without installing tools, configuring services, or registering.
2. Complete a simulated buyer flow from catalogue to cart, order creation, and order history, with no real charge.
3. Try the STAFF role and observe its real backend-enforced permission boundaries (cannot delete products, touch payments, or view user accounts) without affecting another visitor's session or data.
4. Try the ADMIN role inside the same isolated slot to confirm payment or cancel an order (restocking items), delete catalogue items, and inspect slot-scoped users/categories/franchises without affecting any other visitor.
5. Submit a fictitious custom-commission request and inspect it through the intended workshop flow, without sending real email or implying a quote or order was created.
6. Explore a usable, recoverable dataset with clear loading, empty, validation, and failure states, without exposing real personal data or secrets.
7. Find the repository and supporting engineering evidence without following a mandatory guided tour.

Delivery priority: Buyer interaction first, public STAFF interaction second, and public ADMIN interaction only after ADMIN operational UI and per-slot isolation are fully built and verified. These criteria do not authorize deployment or database changes.

## Capabilities and Constraints

**Implemented capabilities** (repository functionality; deploying the stack alone does not verify public demo visitor isolation or automatic reset):

- Catalogue with categories and franchises (26 seeded products in `backend/src/database/data/products.json`), plus product detail pages with Web Share / link copy.
- Registration and login with email confirmation (`confirm-email.astro`, Brevo HTTPS / SMTP via `MAIL_DRIVER`), JWT in an `httpOnly` cookie, signed double-submit CSRF, refresh-token rotation with family-wide reuse detection, and per-IP plus per-account login throttling.
- Three-role model: `ADMIN` (1), `USER` (2), `STAFF` (3). See **Roles and responsibilities** below for each role's purpose, tools, and deliberate boundaries. Shopper vs. operational separation is enforced on both backend (`403` for `STAFF`/`ADMIN` on cart, checkout, and `/orders/mine` in real and demo APIs) and frontend (hidden header cart and `Mis pedidos`, workshop stock/edit panel on `/product`, operational notices on `/cart` and `/orders`).
- Read-only self-profile (`/profile`, backed by `GET /api/users/me` and `GET /api/demo/users/me`) for all authenticated roles, showing account details, active role, permitted scope, demo note when applicable, and role-appropriate shortcuts.
- Product administration with stock and images (`frontend/src/pages/admin/products/`), workshop order management (`frontend/src/pages/admin/orders.astro`: read-only for `STAFF`, plus payment confirmation and cancellation with automatic restock for `ADMIN`), category and franchise CRUD (`frontend/src/pages/admin/taxonomy.astro`, `ADMIN`-only), read-only user listing (`frontend/src/pages/admin/users.astro`, `ADMIN`-only, exposing no password hashes), and custom-commission request review (`frontend/src/pages/admin/commission-requests.astro`).
- Visitor-isolated Demo Sandbox wired end-to-end in the repository (`backend/src/infrastructure/routes/api/demo.ts`, `DemoSessionBar.astro`) with per-slot MySQL schemas, 3 synthetic slot-scoped accounts (`Comprador` / `USER`, `Taller` / `STAFF`, `Admin` / `ADMIN`), pre-seeded catalogue, orders, and 2 active commission requests per slot (Demo Seed v5), CSRF/rate-limit/role guards, automatic slot reset verification, and an interactive `Comprador | Taller | Admin` role switcher. Public live availability and production isolation still require deployment-level verification separate from repository implementation.
- Local cart with Nanostores, synchronised to the API for authenticated users. It shows and charges the current price: a price that changed is announced, and one that changes while buying creates no order until the buyer confirms the new total. Out-of-stock and archived products stay in a separate group that adds nothing to the total.
- Deleting a product archives it: it leaves the catalogue, and the carts and orders that contain it keep its data.
- Orders and order history. Registered buyers keep the original simulated checkout. In an isolated **Comprador** demo session, add a piece to the cart and choose **Finalizar compra**. Review the total with free pickup or simulated shipping (ARS 3,500 to a fictional address). Cash requires pickup; transfers and cash start pending. Card orders are registered as pending and paid on a separate simulated gateway (`/demo-pay`). There, visitors choose one of four fictitious cards, credit or debit, and never type a number. Credit offers 1 or 3 installments without interest and 6 or 12 with an invented rate: the gateway shows each installment and the financed total, while the order total stays the same. They also choose whether the payment is approved, rejected or left pending. Leaving without paying keeps the order, which links back to the gateway. A rejected payment can be retried on the same order and total, with the same method or another one valid for its delivery (card, bank transfer or QR; cash only with pickup). Mercado Pago orders keep their method. Buyers, registered or demo, can cancel their own unpaid orders, which returns the pieces to stock. In the demo, the workshop sees the payment method and its real result; ADMIN may still confirm an order whose payment was rejected, after a warning, and the rejection stays visible.
- Informational pages: shopper help (`/ayuda`, redirected from `/faq`), project overview (`/proyecto`, redirected from `/step-by-step` and `/aboutUs`), and unified legal disclosures (`/legal`, redirected from `/terms` and `/privacy`).
- Hybrid custom commission request intake (`/encargos`, redirected from `/help`): visitors can submit without an account (collecting name, email, optional phone, idea, and optional catalog-product association), while authenticated buyers (`USER`) automatically bind their server-verified account and can inspect their active submissions in `/my-commissions` (`Mis encargos`, backed by `GET /api/custom-commission-requests/mine` and `GET /api/demo/custom-commission-requests/mine`). Requests are available for `STAFF`/`ADMIN` review in `/admin/commission-requests` and expire after 30 days; physical purge runs hourly while the backend is active or at its next startup. No automated contact or transaction is implied.
- Deployment stack and container configuration: self-managed VPS backend (Docker + Caddy), Cloudflare Pages `/api/*` reverse proxy (`frontend/functions/api/[[path]].ts`), R2/Cloudinary storage drivers (`STORAGE_DRIVER`), and operational runbooks (`docs/RUNBOOKS.md`).
- Light/dark theme.

Public live deployment and operational verification of the visitor-isolated demo remain assessed separately from repository implementation.

**Technical constraints:**

- Astro frontend, Express/TypeScript backend in hexagonal layers, Sequelize over MySQL/MariaDB, pnpm workspace monorepo.
- Architecture rule `frontend.domain.locality`: a file under `frontend/src/domains/**` may import only from its own domain or from `frontend/src/config.ts`.
- CSS has no build step; tokens live in `frontend/src/styles/tokens/` and are consumed by component stylesheets.
- Helmet CSP is explicit and stricter than defaults; no inline scripts in backend-served HTML.

**Scope boundaries and exclusions:**

- **Custom commissions are part of the product.** The supported slice is request submission and staff review, not quoting, commission-order tracking, or payment. The catalogue contains pre-made franchise pieces and leads the home page; commissions follow as a secondary banner or featured section.
- **Pago con QR** is a simulation. From the pending order, a computer shows the code to scan with a phone; on a phone, a button opens the wallet and the code stays folded for use with another device. Anyone with the temporary link can see the order number and amount and approve or reject that attempt once, without signing in. The wallet does not grant access to the cart or order history. Do not share the link. The order checks for updates while visible. If the code expires, check the order before generating a new one. Both devices must be able to reach the storefront; `localhost` on a phone points to the phone itself.
- The simulator is the default. The optional Mercado Pago integration is restricted to test mode. Never request real payment or delivery details. Demo copy must make clear that no money changes hands and no goods ship.
- Standard account registration currently supports email confirmation when `MAIL_DRIVER` is configured. The target public demo must not require real registration, send real email to visitors, or collect real personal data; `ADMIN` actions in the demo sandbox are strictly isolated to the visitor's slot database and never touch real users, external file storage, or real mail.
- Real commercial operations, live payment capture, automated commission email, and new quoting or tracking workflows are outside the agreed demo scope. They require separate product decisions.
- Operational verification of live public deployment and reset monitoring stays separate from repository implementation.

**Pending future initiatives (not implemented yet, in planned order):**

1. **Profile editing (post-ADMIN):** Allow authenticated users to edit basic profile details/password (with appropriate demo safeguards).
2. **External sandbox validation:** Verify the optional Mercado Pago test integration against the provider before enabling it for visitors. Local simulated payments and mocked notifications do not prove external delivery or return from hosted checkout.

## Brand Commitments

- **Name:** Mundo 3D.
- **Voice:** Rioplatense Spanish, informal second person (_vos_). Present throughout the existing copy ("Recibí tu pedido", "Estamos para vos"). Binding.
- **The franchise catalogue is the business,** not placeholder data. Mario, Captain America, Batman, Iron Man, Joker, Spider-Man, Sonic. Confirmed as non-negotiable.
- **The home page leads with the catalogue.** Custom commissions follow as a secondary banner or featured section. Binding.
- **The three-role model is non-negotiable**, including STAFF's deliberate inability to delete products. It reflects how the product is meant to be operated.

**Visual identity:** brand authority is `docs/diseno/manual-identidad.md` (v0.2). Its five normative PNG identity assets plus three faithful web/favicon SVG derivations are approved. _Tienda de taller_ aesthetic: studio white, cool workshop mist, dark graphite bands, fixed brand blue `#2F6BFF`, and self-hosted Chivo typography. The home page leads with the catalogue and a commission banner. `DESIGN.md` is the technical translation and records implementation status.

## Evidence on Hand

- Real product imagery for the 26 seeded catalogue items, under `frontend/public/img/products/`.
- A verifiable engineering trail: `odd/tasks/` (current per-feature requirements, decisions, and verification evidence), the frozen `openspec/` archive (specifications and closed change cycles through September 2026; some describe the earlier visual identity), and tests across unit, real-database, and Playwright tiers. Current execution results belong in verification records, not in a fixed test-count claim here.
- `README.md` documents setup, architecture, and testing strategy; `docs/RUNBOOKS.md` documents the VPS deployment stack, Render fallback, and operational checks.

**Absences that must not be fabricated:** no customers, no testimonials, no sales figures, no press, no case studies, no pricing tiers, no delivery guarantees, no real payment processing. Prices exist on catalogue items as seed data only.

## Roles and responsibilities

The three-role model (`ADMIN = 1`, `USER = 2`, `STAFF = 3`) plus unauthenticated visitors is fixed product truth. Each role has a distinct purpose and backend-enforced limits. UI layout, navigation menus, and route structure for each role are specified in `DESIGN.md`.

| Role                                         | Purpose                                                                                                                                                  | Capabilities                                                                                                                                                                                                                                                                  | Deliberate limits                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Visitor (unauthenticated)**                | Explore the storefront without registration friction.                                                                                                    | Browse catalogue and product details, build a local cart, submit custom commission requests, enter the interactive demo.                                                                                                                                                      | Cannot complete checkout or view any orders or workshop data until signed in (or in a demo session).                                                                                                                                                                                                                                                                                               |
| **USER (buyer · UI: `Comprador`)**           | Shop collectibles, simulate purchases, and follow own orders and commissions.                                                                            | All visitor browsing + synchronized cart, simulated checkout, own order history (`/orders`) with cancellation of unpaid orders, own custom commission requests (`/my-commissions`), and read-only self-profile (`/profile`).                                                  | Only role intended to purchase. Can read only own orders and own bound commission requests; no access to workshop tools or other users.                                                                                                                                                                                                                                                            |
| **STAFF (workshop operator · UI: `Taller`)** | Keep the catalogue and stock accurate, know what was sold to prepare pieces, and review incoming custom commission requests.                             | Create/edit products, adjust stock and filter low/out-of-stock items, view customer orders in read-only mode, review incoming commission requests, and read-only self-profile.                                                                                                | Operational account — does not hold a shopping cart, place orders, or access `/my-commissions` (backend `403`). Cannot delete products, confirm payments, cancel orders, or access user accounts. In workshop orders, sees customers only as first name + last-name initial + id (never email or full last name). Categories and franchises are read-only, in the real API and in the public demo. |
| **ADMIN (owner · UI: `Admin`)**              | Full business ownership: everything STAFF does plus destructive catalogue management, payment confirmation, order cancellation, and user administration. | All STAFF capabilities + read-only self-profile + delete products/categories/franchises, confirm order payment and cancel orders with restock (`/admin/orders`), manage categories/franchises (`/admin/taxonomy`), and list/inspect users in read-only mode (`/admin/users`). | Operational account — does not hold a shopping cart, place orders, or access `/my-commissions` (backend `403`). In the demo sandbox, every ADMIN mutation is strictly isolated to the visitor's slot database (DB-only product delete, no external storage/email/real-user access).                                                                                                                |

## Product Principles

1. **The surface is evidence.** A careless interface contradicts the project's central claim, which is that its insides survive inspection. Design decisions are judged by whether they support or undermine that claim.
2. **Depth must be legible without reading code.** Whatever an evaluator cannot see, they cannot credit. Security, roles, and state handling should be visible through the interface behaving correctly under real conditions, not through claims about them.
3. **Honesty over decoration.** Never imply a transaction, a customer, or a capability that does not exist. An empty state told truthfully reads better to an evaluator than a fabricated one.
4. **Serve the shopper properly, judge by the evaluator.** Buyer-facing flows are designed as if money were at stake; when two options are otherwise equal, the one that better demonstrates judgement wins.
5. **The catalogue and the roles are fixed points.** Franchise collectibles and the ADMIN/STAFF/USER separation are product truth. Design adapts to them, not the reverse.

## Accessibility & Inclusion

No product-specific standard has been established. The existing project treats responsive behaviour and accessibility as verification criteria in its own testing strategy, so future work should not regress them; a required conformance level remains undecided.
