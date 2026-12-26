# Chivo web fonts

Self-hosted Chivo v21 WOFF2 assets used by the frontend. The official Google Fonts CSS (Chromium user agent) returned the same variable WOFF2 binary for weights 400, 500, 700, and 900. The local `@font-face` declarations therefore share that binary with a `400 900` weight range while retaining `font-display: swap` and the official Unicode subsets. Latin and Latin-ext are kept as separate subsets to cover Spanish text and symbols.

## Provenance

- Google Fonts CSS API: `https://fonts.googleapis.com/css2?family=Chivo:wght@400;500;700;900&display=swap`
- CSS user agent: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36`
- Upstream version: `v21` (Google Fonts CSS asset paths)
- Downloaded: 2026-12-25 (UTC)
- License source: `https://raw.githubusercontent.com/Omnibus-Type/Chivo/master/OFL.txt`
- License file: [`LICENSE.txt`](./LICENSE.txt), SIL Open Font License 1.1

| Local file | Exact source URL | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| `chivo-latin.woff2` | `https://fonts.gstatic.com/s/chivo/v21/va9I4kzIxd1KFrBoQeM.woff2` | 33220 | `499c79a165e69a65cd2e1823c1a1ae822d7d5a09d2b10b5a8b831fdb15f2ff45` |
| `chivo-latin-ext.woff2` | `https://fonts.gstatic.com/s/chivo/v21/va9I4kzIxd1KFrBmQeNHkQ.woff2` | 24768 | `737fd7c57fc4dd52cf5738f1c0a6726a54c5860dfbc0560bce72299b8dda32e5` |

Both assets are unmodified upstream WOFF2 (`wOF2` signature) variable font resources from the same official v21 CSS response.
