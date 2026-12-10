# Stripe restricted key — test-mode dry run

Run this **before** a live restricted key goes anywhere near the server.

A restricted key is a list of permissions, and a missing one does not announce
itself. It arrives as a Stripe 403, and three places in our code turn a 403
into something that reads like a different problem entirely (§5). On live that
means a studio who cannot take payments and an operator chasing the wrong fix.
In test mode the same gap costs ten minutes.

Promised to the client on 2026-12-03: "Before the live key goes in, we will
create a test-mode restricted key with exactly these permissions and run
onboarding, a booking, a refund and a plan change."

- **Who can run it:** anyone with test-mode access to the platform's Stripe
  account. No live credentials, no client involvement.
- **Where:** staging (`artweel.fillforge.cloud`). Not the live box — it runs
  test keys today, but it is where real studios sign in.
- **Time:** about 30 minutes, most of it Stripe's onboarding form.

---

## 1. Make the key

Stripe dashboard, **Test mode** on → **Developers → API keys → Create
restricted key**. Set exactly these, and nothing else:

### On the platform account

| Resource | Access | Backs |
|---|---|---|
| Customers | Write | `customers.create`, `customers.retrieve` |
| Products | Write | `products.retrieve`, `products.create` (one per plan) |
| Checkout Sessions | Write | the subscription checkout for our own plans |
| Subscriptions | Write | `subscriptions.list`, `.retrieve`, `.update` on a plan change |
| Customer portal | Write | `billingPortal.sessions.create` |
| Connect: Accounts | Write | `accounts.retrieve`, `accounts.del` |
| **Core: Accounts (v2)** | **Write** | `POST /v2/core/accounts` — **see the note below** |
| Connect: Account Links | Write | `accountLinks.create` |

Everything else stays **None**, including Prices (plan prices are sent inline
as `price_data`), Invoices (a plan change triggers Stripe's own proration
invoice), Events (webhooks are verified by signature) and Webhook Endpoints
(created by hand in the dashboard).

> **The v2 note.** Connect accounts are created through Accounts v2
> (`POST /v2/core/accounts` in `stripe.provider.ts`), because Stripe refuses v1
> creation for new platforms. Depending on how the dashboard presents it, that
> may be a permission row of its own, separate from the older Connect
> "Accounts". If both exist, grant both. **This is the gap most likely to pass
> a screenshot review and then fail the first studio who clicks Connect.**

### On connected accounts

| Resource | Access | Backs |
|---|---|---|
| Checkout Sessions | Write | the booking checkout, as a direct charge |
| Refunds | Write | refunding a booking, in full or in part |

PaymentIntents and Charges stay **None** — Checkout creates the PaymentIntent;
we never touch one directly.

## 2. Point the server at it

On staging, in the server's `.env`:

```
STRIPE_SECRET_KEY=rk_test_…            # the restricted key, not sk_test_
STRIPE_WEBHOOK_SECRET=whsec_…,whsec_…  # both test-mode destinations
```

Two test-mode destinations must exist, both at
`https://artweel.fillforge.cloud/webhooks/stripe`, one scoped to **Your
account** and one to **Connected accounts**, on the same `*.dahlia` version.
`DEPLOY.md` and A4 of `STRIPE-SETUP-GUIDE.md` have the event lists. Restart the
API; the provider reads the key once at construction.

Nothing in test mode moves real money. Card `4242 4242 4242 4242`, any future
expiry.

## 3. The four runs

Use a throwaway studio. Each run names the endpoint, so this works from the UI
or with `curl`.

### A. Connect onboarding

1. **Settings → Payment Settings → Connect Stripe** (or Integrations → the
   Payments card → **Connect Stripe**) —
   `POST /api/organizations/:orgId/payments/connect`.
   Exercises `POST /v2/core/accounts` then `accountLinks.create`.
   **Pass:** a redirect to Stripe's hosted onboarding.
2. Complete the form with Stripe's test values.
3. **Refresh status** (`POST …/payments/refresh`) — `accounts.retrieve`.
   **Pass:** "ready to take payments"; `charges_enabled` true in the dashboard.
4. **Pass:** an `account.updated` delivery at the connected-accounts
   destination, 200, and the studio's flags updated.

### B. A booking that pays

1. Book a paid class on the public page (`POST /public/:slug/...`).
   Exercises `checkout.sessions.create` **with the connected account header**.
   **Pass:** Stripe Checkout opens.
2. Pay with the test card.
   **Pass:** the booking exists, `checkout.session.completed` delivered 200,
   the payment row reads `SUCCEEDED`, and the charge sits on the *studio's*
   balance — not the platform's. That last point is what "direct charges" means
   and it is worth looking at.

### C. A refund

1. Cancel that booking as the studio
   (`POST …/payments/bookings/:bookingId/refund`), or refund part of it.
   Exercises `refunds.create` on the connected account.
   **Pass:** the refund appears on the studio's account and the payment row
   reads `REFUNDED` or `PARTIALLY_REFUNDED`.

### D. A plan change

1. **Billing → subscribe** on a studio with no subscription
   (`POST …/billing/subscribe`). Exercises `customers.create`,
   `products.retrieve`/`create`, `checkout.sessions.create`.
   **Pass:** Checkout opens; after paying, the plan shows and
   `customer.subscription.created` is delivered 200 at the **platform**
   destination.
2. Change plan, both ways — Solo → Pro and back.
   Exercises `subscriptions.list`, `.retrieve`, `.update`.
   **Pass:** the existing subscription changes in place with **no** second
   checkout, Stripe raises its own proration invoice, and the studio never
   holds two live subscriptions.
3. **Manage billing** (`POST …/billing/portal`) — `billingPortal.sessions.create`.
   **Pass:** Stripe's portal opens. (A "No configuration provided" here is the
   portal not being saved in this mode, not a key problem — guide step A5.)

Also worth doing once, since it has never been tested anywhere: a first-time
subscription Checkout **from a trial**. It is open item 3 in `HANDOFF.md`.

## 4. Permission → symptom

What you see when one is missing. Check the API logs for the Stripe request id;
Stripe's own message names the permission.

Every missing permission now surfaces as **`STRIPE_KEY_FORBIDDEN` (502)**,
"Stripe refused the platform's own Stripe key for this request" — on the
platform side and the connected side alike. The API log carries Stripe's reason
and a link to the request in the dashboard, which names the permission. What
differs is which step dies:

| Missing | Breaks | Also note |
|---|---|---|
| Core: Accounts (v2) write | A1 | may instead be `STRIPE_CONNECT_REFUSED` (502) if Stripe words it as a refusal rather than a 403 |
| Account Links write | A1 | the same, on "Finish Stripe setup" |
| Connect: Accounts read | A3, B, C | — |
| Checkout Sessions write (connected) | B1 | checkout never opens |
| Refunds write | C | the refund fails, the booking stays cancelled, the money stays with the studio |
| Customers write | D1 | reaches the dashboard as a **500**, not the 502: billing does not route Stripe errors through `accountError` |
| Products write | D1 | 500, raised from `products.create` even when the real gap is Products *read* (§5) |
| Subscriptions write | D1, D2 | 500 on subscribe or on a plan change |
| Customer portal write | D3 | 500 from "Manage billing" |

## 5. Where an error still points at the wrong thing

Read these before deciding a run "passed with a warning".

1. **The 409 no longer hides a key problem, and that is new.**
   `accountError` in `stripe.provider.ts` used to map *any*
   `StripePermissionError` to `STRIPE_ACCOUNT_UNREACHABLE` (409) — "the studio
   needs to connect Stripe again" — so a restricted key missing a permission
   told the operator to rebuild a perfectly good account. It now splits the two
   403s on what Stripe names: `account_invalid`, or `resource_missing` on the
   `account` param, keeps the 409; anything else Stripe refuses becomes
   `STRIPE_KEY_FORBIDDEN` (502), which says the platform's key was refused and
   that reconnecting will not help. So in this run:
   - **`STRIPE_KEY_FORBIDDEN`** — a permission is missing. Read the API log for
     Stripe's reason and the dashboard request link.
   - **`STRIPE_ACCOUNT_UNREACHABLE`** — genuinely the account: wrong Stripe
     account, wrong mode, or access revoked. On an account made minutes ago in
     this same sandbox, suspect the key's *mode* rather than its permissions.
   Stripe documents no error code for a missing permission, so the split rests
   on the absence of an account code rather than on a positive match. If a run
   produces a 409 that the log shows was really a permission failure, that is a
   case the split missed — worth knowing before live.
2. **A missing Products *read* surfaces as a failed Products *write*.**
   `planProductId` in `billing.service.ts` wraps `products.retrieve` in a bare
   `catch` and falls through to `products.create`. With read missing and write
   granted it silently creates instead; with both missing, the error you see
   names `create`.
3. **A missing Subscriptions read is logged, not raised.**
   `findLiveSubscription` logs a failed `subscriptions.retrieve` and falls
   through to `subscriptions.list`. The log line is the only sign; the error
   you see comes from the list call.

`reachableCustomerId` is safe to rely on: it only clears a stored customer id
on `resource_missing` and rethrows anything else, so a permission error does
not wipe billing ids.

## 6. Sign-off

Copy into the mail to the client once every box is ticked:

- [ ] Test-mode restricted key created with exactly the §1 permissions
- [ ] Onboarding: account created (v2), link opened, `account.updated` 200,
      studio reads "ready to take payments"
- [ ] Booking: Checkout opened, paid, booking made, charge on the studio's balance
- [ ] Refund: issued on the studio's account, payment row updated
- [ ] Subscribe: Checkout, then plan changed both ways in place with no second
      subscription, proration invoice raised
- [ ] Manage billing: portal opens
- [ ] No `STRIPE_*` error in the API log for the whole run
- [ ] Any permission added beyond §1 to make it pass — **write it down**, the
      live key needs it too

## 7. What this does not prove

The dry run clears the **key**. It says nothing about:

- **Live-only Stripe settings**: account activation, public details, statement
  descriptor, branding, the Connect platform profile, and the customer portal,
  which saves separately per mode (guide steps A1, A2, A5, A9).
- **LR-02** — who pays Stripe's fees and covers negative balances. Fixed when
  each connected account is created, so it cannot be changed after the first
  live studio connects. Still unanswered by the client.
- **Live webhook secrets.** Different destinations, different signing secrets.
- **Studios reconnecting.** Test-mode accounts and subscriptions do not exist
  in live mode (guide step A9, item 4).
