# Visual Design System — Mundo 3D ("Tienda de taller")

This document records the built visual design system for Mundo 3D across the shopping path (`Home`, `Catalogue`, `Product Detail`, `Cart`, and shared shell) and the reorganized commissions/informational surfaces (`/encargos`, `/ayuda`, `/proyecto`, `/legal`), aligned with [PRODUCT.md](PRODUCT.md) and `docs/diseno/manual-identidad.md` (v0.2). It records implementation status separately from target capabilities and translates brand authority without silently overwriting `docs/diseno/manual-identidad.md`.

## Quick path

1. Read [PRODUCT.md](PRODUCT.md) for audience, scope, roles, and demo acceptance criteria.
2. Read this file for the active workshop-store tokens, typography, shapes, material pictograms, and component rules.
3. Keep `docs/diseno/manual-identidad.md` as the authoritative logo source; do not reconstruct, recolor, crop, or separate the approved logo assets (five normative PNGs and three faithful web/favicon SVGs).
4. Verify implementation claims against the current source and check compatibility with the deployed production backend before merging frontend changes.

## Authority and status

| Area                                     | Source                                                                                                                                                | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Product scope, roles, and demo truth     | [PRODUCT.md](PRODUCT.md)                                                                                                                              | Authoritative                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Logo assets (5 PNG + 3 web/favicon SVGs) | `docs/diseno/manual-identidad.md` + `frontend/public/img/brand/`                                                                                      | Fixed identity (logo + `#2F6BFF` retained)                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Active storefront UI system              | This document + `frontend/src/styles/`                                                                                                                | Implemented across shell, Home (`/`), Catalogue (`/products`), Product Detail (`/product`), Cart (`/cart`), Commissions (`/encargos`), Shopper Help (`/ayuda`), Project Overview (`/proyecto`), and Legal (`/legal`)                                                                                                                                                                                                                                                      |
| Account                                  | `/login`, `/register`, `/confirm-email`, `/profile`, `/orders`, `/order`, `/my-commissions`                                                           | Account visually approved. Demo portraits distinguish buyer, staff and admin in the header and profile. On desktop the login pairs a full half-width workshop sketch with the form. The segmented blue globe is still printing; the background shows through its openings in both themes. Mobile prioritizes the form. Profile pairs identity and shortcuts, orders use a continuous history and a separate detail summary, and commission entries lead with the request. |
| Workshop                                 | `/admin/orders`, `/admin/products`, `/admin/products/create`, `/admin/products/edit`, `/admin/commission-requests`, `/admin/taxonomy`, `/admin/users` | Compact mist headings pair a title with the active role. Align dense rows on desktop and group each record on narrow screens. Separate product form sections with rules, not nested panels. Keep one creation action in the empty catalog.                                                                                                                                                                                                                                |
| Verification status                      | `odd/tasks/storefront-redesign.md`                                                                                                                    | All slices (T1–T9) visually approved; Chromium (124/124, baselines updated), Firefox (124/124), and Docker WebKit verified.                                                                                                                                                                                                                                                                                                                                               |

## Visual theme and atmosphere

Mundo 3D uses a **workshop-store** aesthetic (_Tienda de taller_, inspired by modern 3D-printing brands such as Bambu Lab and Prusa): a real e-commerce storefront at first glance, anchored by large product photography and visible technical fabrication specs (material, size, finish, production time).

- **Refusals (hard constraints):** never look childish/toy-shop, dark gamer/tech, generic store template, or let technical demo framing bury the storefront.
- **Section rhythm:** deliberate alternation across bright studio white (`#FFFFFF`), cool workshop mist (`#ECEFF4`), and dark graphite workshop bands (`#1B1A1D` Hero cover, `#22252B` Materials showcase), with cohesive dark-graphite theme tokens when dark mode is selected.
- **Footer:** contrasts with the end of the page: mist after white or graphite, white after mist (`home-footer.css`). Add a page that ends in mist to that rule.
- **Honesty over decoration:** demo disclosures stay clear and concise without fabricating customers, orders, quotes, shipping, or payment capture.

## Design tokens

Tokens live in `frontend/src/styles/tokens/` and are loaded by `frontend/src/layouts/Layout.astro` before base and component stylesheets.

### Colors (`frontend/src/styles/tokens/colors.css`)

| Token                   | Light (`:root` / `[data-theme="light"]`) | Dark (`[data-theme="dark"]`) | Role                                                      |
| ----------------------- | ---------------------------------------- | ---------------------------- | --------------------------------------------------------- |
| `--bg`                  | `#ffffff`                                | `#14161b`                    | Default page canvas                                       |
| `--fg`                  | `#15171c`                                | `#f3f5f8`                    | Primary ink                                               |
| `--surface`             | `#ffffff`                                | `#1d2027`                    | Cards and elevated inputs                                 |
| `--surface-subtle`      | `#eceff4`                                | `#191c22`                    | Mist vitrine bands, filter bar, spec tables, cart summary |
| `--surface-elevated`    | `#ffffff`                                | `#242832`                    | Popovers, menus, dropdowns                                |
| `--border`              | `#d8dde6`                                | `#303542`                    | Hairline dividers and card edges                          |
| `--border-hover`        | `#b8c1d1`                                | `#464e61`                    | Interactive hover borders                                 |
| `--accent`              | `#2f6bff`                                | `#2f6bff`                    | Fixed brand blue, focus rings, caret, accents             |
| `--accent-strong`       | `#2a62ee`                                | `#2a62ee`                    | Accessible primary button fill & commission card ground   |
| `--accent-strong-hover` | `#1d52d9`                                | `#1d52d9`                    | Primary hover fill                                        |
| `--link-text`           | `#1d52d9`                                | `#9dbbff`                    | Accessible text links                                     |
| `--sys-text-muted`      | `#4c5464`                                | `#aeb6c6`                    | Secondary metadata and descriptions                       |
| `--workshop-cover`      | `#1b1a1d`                                | `#151418`                    | Dark hero showcase band                                   |
| `--workshop-graphite`   | `#22252b`                                | `#1d2027`                    | Dark materials showcase band                              |
| `--workshop-rail`       | `#e0702c`                                | `#e0702c`                    | Process timeline rail in _Cómo se hace cada pieza_        |

### Material pictograms (`frontend/src/components/StorefrontIcons.astro` + `frontend/src/domains/products/materials.ts`)

Four shared Lucide-style SVG `<symbol>` pictograms are rendered **1:1 inline beside the material name** (in _Elegí por material_, Home product cards, Catalogue cards, and Product Detail specs). They are **never wrapped in translucent color-tinted rounded boxes**.

| Material   | Symbol ID                    | Light token                | Dark-band token                 | Process label      |
| ---------- | ---------------------------- | -------------------------- | ------------------------------- | ------------------ |
| **PLA**    | `#i-mat-pla` (3D cube)       | `--mat-pla` (`#d1382e`)    | `--mat-pla-dark` (`#f05d53`)    | `Filamento FDM`    |
| **Resina** | `#i-mat-resina` (droplet)    | `--mat-resina` (`#b87b0e`) | `--mat-resina-dark` (`#e8b13f`) | `Fotopolímero SLA` |
| **PETG**   | `#i-mat-petg` (shield-check) | `--mat-petg` (`#c85a18`)   | `--mat-petg-dark` (`#f0833e`)   | `Filamento FDM`    |
| **Flex**   | `#i-mat-flex` (waves)        | `--mat-flex` (`#0d8a7a`)   | `--mat-flex-dark` (`#26c2ad`)   | `Filamento TPU`    |

### Typography (`frontend/src/styles/tokens/typography.css` + `frontend/src/styles/fonts.css`)

- `--font-heading` and `--font-body`: `'Chivo', system-ui, sans-serif`.
- Self-hosted variable WOFF2 binaries (`400 900`, Latin and Latin-ext) in `frontend/public/fonts/chivo/` with `font-display: swap` and SIL OFL 1.1 license/provenance recorded in `frontend/public/fonts/chivo/README.md`.
- Numeric data (prices, dimensions, counts, production days) uses `font-variant-numeric: tabular-nums`.
- Headings use `text-wrap: balance`, strong weight contrast (`900` display/section titles, `700` card titles/CTAs, `400–500` body copy), and tight negative tracking (`-0.02em` to `-0.035em`) on large display heads.

### Shape, spacing, and frame (`frontend/src/styles/tokens/semantic.css`, `spacing.css`)

- Global `border-radius: 0` has been removed from `frontend/src/styles/base/reset.css`.
- `--radius-control: 6px`, `--radius-plate: 8px`, `--radius-surface: 12px`.
- **Signature workshop buttons:** `--radius-btn: 6px 6px 18px 6px` (and compact `--radius-btn-sm: 6px 6px 14px 6px`), transitioning smoothly to `6px` on hover (`cubic-bezier(0.2, 0.8, 0.2, 1)`, disabled under `prefers-reduced-motion: reduce`).
- Frame container: `--sys-frame-max: 1312px` with fluid horizontal gutter `--sys-frame-gutter: clamp(16px, 4vw, 64px)` inside a `1440px` max canvas.
- Accepted breakpoints: mobile `< 640px`, tablet `640–1023px`, desktop `>= 1024px` (with wide desktop refinements at `>= 1200px` / `1240px`).

## Shopping-path surface architecture

- **Header (`HomeHeader.astro`):** sticky at the top on every viewport (the demo bar scrolls away; menus taller than the screen scroll inside themselves; `--sys-header-height` drives scroll padding and sticky summaries), official logo (light/inverse), primary navigation (`Catálogo`, `Encargos`, `Ayuda`, plus `Taller ▾` for `STAFF`/`ADMIN`), working catalog search form (`/products?search=...`) outside the catalogue (which uses its own filter search), guest `Ingresar` (`Registrarse` available on `/login` and mobile drawer) or authenticated account dropdown, signature blue cart button with live badge and `mini-cart` popover (`.buyer-only`), theme toggle (`system -> light -> dark`), and responsive mobile drawer (`homeMenu.ts`). Through 1023px, the drawer starts with the avatar and greeting (or guest sign-in and registration), followed by navigation and the theme control; the bar keeps the full wordmark, search outside the catalogue, role-appropriate cart and menu button.
- **Demo bar (`DemoSessionBar.astro`):** slim mist strip for active demo sessions (`Comprador | Taller | Admin` role switcher + exit + status notices).
- **Home (`/`):**
  1. Dark workshop hero (`.home-cover`) with featured piece backdrop, white technical spec plate (price, material, size, finish, production time), primary CTA, live catalog count CTA, and discreet `data-demo-entry` button.
  2. _Explorar por categoría_ (live category photo/quad cards linking to `/products?idCategory=X`).
  3. _Últimas incorporaciones_ on cool mist: 2 wide featured cards (full specs + inline material icon + `Agregar al carrito`) + 4 compact square cards (inline material icon + size + price + quick cart-icon add-to-cart, hidden for operational roles).
  4. _Elegí por material_ on dark graphite (`#materiales`): featured PLA column + stacked Resina, PETG, Flex rows with unobstructed product photos and inline Lucide material pictograms.
  5. _Por franquicia_ (`#franquicias`): 2-column × 4-row editorial index with 3-column rows (rounded thumbs, name + count, arrow) linking to `/products?idFranchise=X`.
  6. _Por menos de $ 20.000_ on cool mist: one row of up to 4 pieces from 1200px, up to 6 on smaller screens, linking to `/products?maxPrice=20000`.
  7. _Cómo se hace cada pieza_: 3-step workshop sequence with architectural SVGs and terracotta progress rail.
  8. _Contanos tu idea_ on cool mist: signature rounded blue commission card (`16px 16px 56px 16px`) linking to `/encargos`.
- **Catalogue (`/products`):** dark workshop hero header with live count pill and 1-click inline Lucide material filter strip (`Todos · PLA · Resina · PETG · Flex`), clean semantic `<search>` toolbar (`search`, `idCategory`, `idFranchise`, `maxPrice`), active-filter chips, cool-mist vitrine catalog band with crisp white 4-column desktop / 2-column mobile cards (inline material icon, dimensions, tabular price, finish/production cue, and quick-add cart-icon button hidden for operational roles), filter-preserving pagination, and closing commission nudge to `/encargos`.
- **Product Detail (`/product`):** cool-mist top bar (`Volver al catálogo` + Share popover), 2-column studio showcase with 1:1 photo + material/process caption bar, category kicker, bold Chivo 900 title, tabular price + production-time chip, 2×2 workshop technical datasheet plate (Material with inline pictogram, Dimensiones, Acabado, Tiempo de producción), side-by-side signature purchase buttons (or workshop stock/edit panel for `STAFF`/`ADMIN`), and dark graphite 3-fact reassurance band below.
- **Quick-add notice (Home and Catalogue):** one solid card with photo, `Agregaste <name>`, `Ver carrito` and a close button; centered below the sticky header on phones and aligned under the header cart button from 640px; quick-add buttons retain the cart icon and briefly turn green after a local add, with repeated adds restarting the feedback; hides after about 6 seconds (paused on hover or focus). A failed sync immediately clears active quick-add feedback and replaces the notice with the error, which stays until closed.
- **Cart (`/cart`):** cool-mist workshop header (`ws-page-head`) with `Seguir explorando` link, mist cart band hosting crisp white item cards with cover thumbnails and tabular subtotals, a separate `No disponibles` group below it for lines that cannot be bought (grayscale photo, muted text at readable contrast, `Sin stock` or `Ya no está disponible` instead of the price, no stepper or subtotal, still removable), and a sticky white summary card with blue top accent rule and signature checkout CTA (or operational-role notice for `STAFF`/`ADMIN`).
- **Commissions & Informational surfaces (`about.css`, Astro redirects):**
  - **`/encargos`** (redirected from `/help`): dedicated workshop commission page (no legacy sidebar) with dark workshop header, 3-fact spec strip, fail-closed intake form (`:user-invalid` + ARIA sync, hints above inputs, signature workshop submit button), and practical material/checklist support cards.
  - **`/ayuda`** (redirected from `/faq`): shopper-focused help with 4-card inline Lucide material guide and native `<details>` accordions (`::details-content` smooth animation, chevron before label, non-exclusive).
  - **`/proyecto`** (redirected from `/step-by-step` and `/aboutUs`): dedicated technical/evaluator overview (3-step walkthrough, `USER`/`STAFF`/`ADMIN` server role cards, hexagonal architecture & security specs, GitHub/README/`odd/tasks`/`PRODUCT.md` links) cleanly separated from shopper pages.
  - **`/legal`** (`#terminos` redirected from `/terms`, `#privacidad` redirected from `/privacy`): unified terms and privacy disclosures with jump anchors.

## Role-based interface architecture

Visual hiding always complements backend authorization (`403` enforcement).

| Surface                                   | Visitor                                     | `USER` (`Comprador`)                                   | `STAFF` (`Taller`)                                 | `ADMIN` (`Admin`)                          |
| ----------------------------------------- | ------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------- | ------------------------------------------ |
| **Primary nav**                           | Catálogo · Encargos · Ayuda                 | Same                                                   | Same + **Taller ▾**                                | Same + **Taller ▾**                        |
| **Header cart & Home quick-add**          | Visible (local cart)                        | Visible (synced cart)                                  | Hidden                                             | Hidden                                     |
| **Account menu**                          | Ingresar · Registrarse                      | Mi perfil · Mis pedidos · Mis encargos · Cerrar sesión | Mi perfil · Cerrar sesión                          | Mi perfil · Cerrar sesión                  |
| **`Taller ▾` menu**                       | —                                           | —                                                      | Pedidos · Catálogo y stock · Solicitudes recibidas | Same + Categorías y franquicias · Usuarios |
| **Product detail (`/product`)**           | `Agregar al carrito` · `Ir al carrito`      | Same                                                   | Stock badge + `Editar pieza en el taller`          | Same                                       |
| **`/cart`, `/orders`, `/my-commissions`** | Local cart; login CTA on orders/commissions | Full simulated checkout & personal histories           | Operational-account notice with links to Taller    | Same                                       |

## Logo assets

Use the supplied files unchanged; never reconstruct, recolor, filter, stretch, or separate their parts.

| Variant                   | Documentation asset                                             | Frontend asset                                                                 |
| ------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Isologotype (vector)      | `docs/diseno/imagenes/Mundo3D_Isologotipo.png` (source)         | `frontend/public/img/brand/Mundo3D_Isologotipo.svg` (`viewBox="0 0 1550 357"`) |
| Isologotype (dark vector) | `docs/diseno/imagenes/Mundo3D_Isologotipo_Inverso.png` (source) | `frontend/public/img/brand/Mundo3D_Isologotipo_Inverso.svg`                    |
| Isotype (vector favicon)  | `docs/diseno/imagenes/Mundo3D_Isotipo.png` (source)             | `frontend/public/img/brand/Mundo3D_Isotipo.svg` (+ PNG fallback)               |
| Legacy PNG variants       | `docs/diseno/imagenes/Mundo3D_*.png`                            | Kept in `frontend/public/img/brand/` as archival fallback                      |

## Accessibility & craft conventions

- Interactive controls maintain at least `44 × 44px` touch targets and visible `3px` focus rings (`#2F6BFF` on light, `#FFFFFF` on dark/blue surfaces).
- Browser surfaces (`::selection`, `caret-color`, `accent-color`, `scrollbar-color`, `text-underline-offset`) are themed from the palette.
- Every motion/radius/hover transition respects `prefers-reduced-motion: reduce`.
- Async loading, empty, error, and sleeping-backend states are distinct and actionable; API failures never masquerade as empty catalogues.
- No inline scripts outside Astro's pre-render theme initializer; no `console.log` in production paths.
