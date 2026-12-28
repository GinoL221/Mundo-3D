# Demo checkout: optional Mercado Pago test mode

The demo checkout uses its built-in simulator by default. Mercado Pago Checkout Pro
is an extra, test-only method inside the isolated demo sandbox. Registered accounts
are not affected.

## Configuration (backend only)

All five variables are required. If any is missing or invalid, the method stays off
and the webhook route does not exist.

| Variable                            | Value                                                              |
| ----------------------------------- | ------------------------------------------------------------------ |
| `DEMO_MERCADOPAGO_MODE`             | `test`                                                             |
| `DEMO_MERCADOPAGO_ACCESS_TOKEN`     | Test access token starting with `TEST-`                            |
| `DEMO_MERCADOPAGO_WEBHOOK_SECRET`   | Webhook signing secret of the same application (32+ characters)    |
| `DEMO_MERCADOPAGO_NOTIFICATION_URL` | `https://<public host>/api/demo/webhooks/mercadopago`              |
| `DEMO_MERCADOPAGO_RETURN_ORIGIN`    | Storefront origin, `https://<host>` with no path or trailing slash |

These are private server values: never use a `PUBLIC_` prefix or commit them.
`APP_USR-` tokens are refused on purpose, including those of Mercado Pago test users.

## Behaviour

- The preference is in ARS and redirects only to `https://www.mercadopago.com.ar`.
  The buyer returns to `/order?id=<order>`; the return itself changes nothing.
- `external_reference` is opaque and authenticated. It identifies the lease, order
  and attempt.
- The webhook checks `x-signature`, then reads the payment from Mercado Pago. It only
  applies test payments (`live_mode: false`) in ARS for the exact order total.
- Notifications for an expired lease, a reset slot or a superseded attempt are ignored.
- Refunds and chargebacks are ignored.
- Responses: `401` bad or stale signature (15 minute window), `502` payment lookup
  failed, `500` settlement failed, `200` otherwise.

Changing the webhook secret also invalidates the references of open payments.

## Not yet verified

Automated tests mock every provider call. Before relying on this method, run one test
purchase with real test credentials and confirm that Mercado Pago accepts the token
format, returns a usable `init_point`, delivers a signed notification and reports
`live_mode: false`.
