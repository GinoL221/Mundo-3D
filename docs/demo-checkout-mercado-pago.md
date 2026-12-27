# Demo checkout: optional Mercado Pago test mode

The demo checkout uses its built-in simulator by default. Mercado Pago Checkout Pro
is an extra, test-only method inside the isolated demo sandbox. Registered accounts
are not affected.

## Before enabling

Do this once per application. Until it passes, the method stays off.

1. In the Mercado Pago developer panel, open the application's **test accounts** and
   use the Argentine (MLA) **seller** account.
2. Note that seller's numeric User ID as shown in the panel. Do not copy it from the
   token or from an API response: it is the independent value the token is checked against.
3. Get that test seller's access token. Test accounts can issue `APP_USR-` tokens.
4. **Verify externally:** call `GET https://api.mercadolibre.com/users/me` with that
   token from a trusted shell. Confirm that `id` is the panel's User ID, `site_id` is
   `MLA` and `tags` contains `test_user`. Do not share or commit the output.

If `test_user` is missing, this integration cannot use that account. Do not
work around it: it is the only positive proof that the account is not a real one.

## Configuration (backend only)

All six variables are required. If any is missing or invalid, the method stays off,
the webhook route does not exist and Mercado Pago is never called.

| Variable                            | Value                                                              |
| ----------------------------------- | ------------------------------------------------------------------ |
| `DEMO_MERCADOPAGO_MODE`             | `test`                                                             |
| `DEMO_MERCADOPAGO_ACCESS_TOKEN`     | The test seller's token (`APP_USR-` or `TEST-`)                    |
| `DEMO_MERCADOPAGO_TEST_SELLER_ID`   | The test seller's numeric User ID from the panel                   |
| `DEMO_MERCADOPAGO_WEBHOOK_SECRET`   | Webhook signing secret of the same application (32+ characters)    |
| `DEMO_MERCADOPAGO_NOTIFICATION_URL` | `https://<public host>/api/demo/webhooks/mercadopago`              |
| `DEMO_MERCADOPAGO_RETURN_ORIGIN`    | Storefront origin, `https://<host>` with no path or trailing slash |

These are private server values: never use a `PUBLIC_` prefix or commit them.

## Seller verification

Neither the token prefix nor `DEMO_MERCADOPAGO_MODE` enables anything on its own. The
backend reads the token's identity and requires the configured id, `MLA` and `test_user`.

| Situation            | Result                                                              |
| -------------------- | ------------------------------------------------------------------- |
| At startup           | One check starts in the background; the method is off until it ends |
| Verified             | Trusted for 60 minutes, re-checked in use after 30                  |
| Mismatch or failure  | Off; retried on demand after 60 seconds                             |
| Idle past 60 minutes | The next options request reports it off while it is checked again   |

A failure logs `demo_mercadopago_seller_unverified` with `identity_mismatch` or
`request_failed`, without the token, the id or the response.

## Behaviour

- The preference is in ARS. It redirects only to `https://www.mercadopago.com.ar`, or
  to `https://www.mercadopago.com` under `/mla/checkout/`. The buyer returns to `/order?id=<order>`; the return itself changes nothing.
- `external_reference` is opaque and authenticated. It identifies the lease, order
  and attempt.
- The webhook checks `x-signature`, then reads the payment from Mercado Pago. It only
  applies test payments (`live_mode: false`) collected by the verified seller
  (`collector_id`), in ARS, for the exact order total.
- Notifications for an expired lease, a reset slot or a superseded attempt are ignored.
- Refunds and chargebacks are ignored.
- Responses: `401` bad or stale signature (15 minute window), `502` payment lookup
  failed, `500` settlement failed, `503` seller not verified, `200` otherwise.

Changing the webhook secret also invalidates the references of open payments.

## Payment window and recovery

| Topic                                 | Behaviour                                                                                                                             |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Extension                             | One per demo session: idle time held up to 10 minutes from the first preference, never past the 45 minute lifetime.                   |
| Preference validity                   | From issue until the idle deadline at that moment (`expires`, `expiration_date_from/to`). Later attempts get only the remaining time. |
| Expiry                                | The stored URL stops being returned. The attempt stays pending; no new preference is issued.                                          |
| Concurrent requests                   | One claims the attempt for 30 seconds. The others answer `pending` without a URL.                                                     |
| Retry key reused with another outcome | `409 IDEMPOTENCY_KEY_CONFLICT`.                                                                                                       |

What happens when issuing fails:

| Failure                                                                                       | Result                                              |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Provider refused (HTTP 4xx except 408, 409, 425, 429) or seller not verified                  | `rejected`; the buyer can retry.                    |
| Timeout, network, 5xx, 408/409/425/429, unusable response, or process stopped during the call | `pending`; never submitted again.                   |
| Stopped before the call                                                                       | A later replay takes over once the 30 seconds pass. |

**Known limit:** nothing resolves an ambiguous `pending` attempt yet. It lasts until a
webhook arrives or the sandbox resets; provider lookup is pending work.

## Not yet verified

Automated tests mock every provider call. Nothing here has run against Mercado Pago.

- That `/users/me` returns the `test_user` tag for panel test sellers is **unconfirmed**.
  Step 4 above settles it.
- That Mercado Pago accepts the expiration dates as sent (`+00:00` offset) and enforces them.
- With one test purchase, confirm that the preference is accepted, `init_point` uses an
  allowed URL, the signed notification arrives, and the payment reports
  `live_mode: false` with the seller's `collector_id`.
