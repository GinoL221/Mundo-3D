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
- Notifications for an expired lease, a reset slot or an unjournaled attempt are ignored.
  A superseded attempt still counts: see [Reconciliation](#reconciliation).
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

The validity window is saved **before** the provider is called. That save, not the
call, is the boundary after which an attempt counts as submitted.

| Failure                                                                      | Result                                                        |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Provider refused (HTTP 4xx except 408, 409, 425, 429) or seller not verified | `rejected`; the buyer can retry.                              |
| Timeout, network, 5xx, 408/409/425/429, unusable response                    | `pending`; never submitted again. Reconciliation resolves it. |
| Process stopped after the window was saved, even if the call never left      | Same as above.                                                |
| Stopped before the window was saved                                          | A later replay takes over once the 30 seconds pass.           |

## Retry method

`POST /api/demo/orders/:id/payment/retry` accepts an optional `method`. Without it, the
retry repeats the current one. Mercado Pago orders can only retry with Mercado Pago, and
the other methods cannot switch to it: a hosted link may still charge after a rejection.
A method that does not fit the order returns `400 INVALID_CHECKOUT`; reusing a key with
another method returns `409 IDEMPOTENCY_KEY_CONFLICT`.

## Simulated card gateway

The checkout creates card orders with `outcome: "pending"` and opens `/demo-pay?id=<order>`.
That page pays them with `POST /api/demo/orders/:id/payment/card`:

```json
{ "card": { "id": "aurora-credit", "installments": 3 }, "outcome": "approved" }
```

`GET /api/demo/orders/checkout/options` lists the valid `cards` and `installmentPlans`.

- Debit cards accept only one installment. An unknown card, or a plan it does not accept,
  returns `400 INVALID_CHECKOUT`.
- Each attempt takes one decision. Sending the same card, plan and outcome again returns the
  current payment; anything else returns `409 PAYMENT_NOT_PAYABLE`, as do orders that are not
  pending card payments.
- To pay after a rejection, open a new attempt with the retry (`method: "card"`,
  `outcome: "pending"`) and pay that one.
- The payment returns the chosen `card` with `installments`, `installmentAmount` and
  `financedTotal`. Interest never changes `total`. A pending card payment without `card` has not
  been paid at the gateway yet.

The gateway needs a backend with this endpoint. Merging to `main` publishes the frontend, so
deploy the backend before merging. Otherwise card orders cannot be paid until it is deployed.

## Cancellation

Cancelling an order does not close its link at Mercado Pago. `POST /api/demo/orders/:id/cancel`
returns `409 PAYMENT_IN_PROGRESS`, for the buyer and for ADMIN, until every attempt is
`rejected` and its link expired at least 10 minutes ago, so a late result can arrive. An order missing part of its payment history stays
blocked until the slot is reset.

## Retry verification

`GET /api/demo/orders/:id/payment/retry-verification` checks the payment history
for the authenticated demo buyer who owns the payment. Send the same required
`Idempotency-Key` header as the retry and optionally `?outcome=approved|pending|rejected`.
Omit `outcome` only when it was omitted from the retry. Invalid or repeated outcomes
and invalid keys return `400`; a missing or foreign payment returns `404`.
Responses are `Cache-Control: no-store` and a successful response contains only
`{ "matched": boolean }`, never the key.

`true` requires the exact retry key and matching requested outcome in the payment's
actual journal for the current lease. An unknown key, different outcome, old lease,
or missing legacy journal gives `false`: this does not prove that no operation occurred.
The lookup neither locks nor modifies the order or payment. It does not retry, create a
preference or contact the provider. As with other authenticated demo requests, session
middleware can lock the control slot and update its heartbeat and idle expiry. The
lookup cannot recover operations outside the current lease or determine the provider's
payment status.
If verification cannot confirm a retry, inform the buyer and let them decide before
starting a new attempt.

## Reconciliation

`POST /api/demo/orders/:id/payment/reconcile` asks Mercado Pago about every submitted
attempt of the order and answers like `GET /api/demo/orders/:id/payment`. It never
creates a preference. No body or `Idempotency-Key` is needed.

| Requirement or limit | Value                                                               |
| -------------------- | ------------------------------------------------------------------- |
| Caller               | Demo buyer who owns the order, with the CSRF header                 |
| Rate limit           | 30 requests per 15 minutes per IP (`429`)                           |
| Time budget          | 10 seconds for all lookups, 4 at a time, outside database locks     |
| No lookup needed     | Simulator, paid, cancelled and never submitted payments             |
| `409`                | `PROVIDER_UNAVAILABLE`, or `SANDBOX_RESET` (reset or expired lease) |

How results are applied, to lookups and webhooks alike:

- **Approved beats pending beats rejected.** An approval is never downgraded.
- A late `pending` report of the payment already recorded as rejected is ignored.
  Another pending or approved payment still applies.
- A late approval of an older attempt pays the order once and hides every link.
  A cancelled order is never revived.
- A pending payment on an older attempt keeps the order `pending`, without a link or retry.
- A failed or timed out lookup changes nothing for that attempt; the response stays `200`.
- A current attempt with no payments becomes `rejected` (retryable) only after its
  window expired **and** every lookup succeeded. While the window is open it stays `pending`.

## Log codes

All are warnings. They carry order and attempt numbers, never provider messages or payloads.

| Code                            | Meaning                                                 | What to do                                                        |
| ------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------- |
| `PROVIDER_INITIATION_REJECTED`  | Nothing was created; the attempt is `rejected`.         | If it repeats, check the seller verification and configuration.   |
| `PROVIDER_INITIATION_AMBIGUOUS` | A preference may exist; the attempt stays `pending`.    | Reconcile the order. Do not submit the attempt again.             |
| `CHECKOUT_IDLE_UNAVAILABLE`     | No idle time left on the lease; the provider not asked. | Check whether the demo session expired or was released.           |
| `PROVIDER_LOOKUP_FAILED`        | One attempt could not be looked up.                     | Reconcile again; if it repeats, check provider status and seller. |
| `PROVIDER_LOOKUP_DEADLINE`      | The listed `attempts` had no result within 10 seconds.  | Reconcile again; if it repeats, check provider latency.           |

## Known limits

- **Multiple payments per attempt:** the journal keeps one payment id per attempt, the
  latest result applied. Other payments of the same preference are not listed, and a second
  approval is not recorded or refunded. Check the provider's records for duplicates.
- **Search index delay:** a recent payment may not appear in the provider search yet. After
  the window closes, an empty search can mark the attempt `rejected` and allow a retry.
  A later approval webhook still pays the order once, but only while the lease is active;
  if the buyer also pays the retry, both charges exist at the provider.
- **Results after a cancellation:** an approval reported more than 10 minutes after the link
  expired does not revive a cancelled order. Check the provider's records.

## Not yet verified

Automated tests mock every provider call. Nothing here has run against Mercado Pago.

- That `/users/me` returns the `test_user` tag for panel test sellers is **unconfirmed**.
  Step 4 above settles it.
- That Mercado Pago accepts the expiration dates as sent (`+00:00` offset) and enforces them.
- With one test purchase, confirm that the preference is accepted, `init_point` uses an
  allowed URL, the signed notification arrives, and the payment reports
  `live_mode: false` with the seller's `collector_id`.
