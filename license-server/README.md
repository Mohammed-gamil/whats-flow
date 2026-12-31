# Self-Hosted License Server (Whats-Flow)

Standalone, zero-dependency Node.js license server with Ed25519 cryptographic lease signing, HWID machine binding, monthly expiration enforcement, and a built-in Admin Dashboard (`/admin`).

## 1. Generate Your Ed25519 Keypair (Once Before Shipping)

From the root repo directory:

```bash
node scripts/generate-license-keypair.js
```

This creates:
- `license-server/.env.keys` (`LICENSE_PRIVATE_KEY_B64` + `ADMIN_API_SECRET`) — **keep private on your server!**
- `electron/license/public-key.js` & `src/lib/license/public-key.ts` — embedded inside the desktop `.exe`.

## 2. Run Locally or Deploy (VPS / Docker / Railway / Render / Fly.io)

### Local / Node.js
```bash
cd license-server
npm start
# Open http://localhost:4100/admin
```

### Docker
```bash
cd license-server
docker build -t wa-license-server .
docker run -d -p 4100:4100 \
  --env-file .env.keys \
  -v $(pwd)/data:/app/data \
  --name wa-license-server wa-license-server
```

## 3. Point the Desktop App to Your Production Server

Set `LICENSE_SERVER_URL=https://license.yourdomain.com` before running `npm run desktop:make:win` (or edit `DEFAULT_LICENSE_SERVER_URL` in `electron/license/public-key.js` and `src/lib/license/public-key.ts`).

## 4. Billing Loop (Egypt-First Manual EGP + Webhook-Ready)

- **Hosted Checkout Page:** `GET /checkout?plan=starter-monthly&licenseKey=...&hwid=...`
  - Reads `INSTAPAY_HANDLE`, `VFCASH_NUMBER`, `SUPPORT_WHATSAPP`, and optional `PRICE_EGP_*` overrides from env.
  - Submits pending orders to `POST /api/checkout/orders` and redirects to `GET /checkout/status?orderId=...`, which safely polls `GET /api/checkout/status?orderId=...`.
- **Self-Serve Free Trial:** `POST /api/license/start-trial` enforces 1 PC = 1 trial using `trials.json` and existing trial license HWIDs (`TRIAL_DAYS`, default `3`). Issues restricted `trial-3d` entitlements (30 msgs/day, 10 number checks, duplicate check locked, 1 variation, 1 follow-up, AI auto-reply off, hot lead alerts off, lead radar teaser).
- **Admin Orders Tab:** Open `/admin` -> **Orders** to inspect pending orders, click **Approve** (idempotent), **Reject**, **Refund / Revoke**, copy keys, or open the pre-filled **Send on WhatsApp** link. If `RESEND_API_KEY` is configured, approval also emails the customer.
- **Payment Webhooks:** `POST /api/webhooks/payment/:provider` (`local_webhook` or `lemonsqueezy`).
  - Verifies HMAC-SHA256 over the **raw request body** using the `X-Signature` (or `X-Webhook-Signature`) header and `WEBHOOK_SECRET` (or `WEBHOOK_SECRET_<PROVIDER>`). Optional `sha256=` prefix is accepted.
  - Generic `local_webhook` JSON contract:
    ```json
    {
      "eventId": "evt_unique_123",
      "type": "order.paid",
      "orderId": "ORD-...",
      "providerOrderRef": "tx_456",
      "plan": "starter-monthly",
      "amountEgp": 475,
      "customer": { "name": "Ahmed", "phone": "01012345678", "email": "a@example.com" },
      "licenseKey": "WA-...",
      "hwid": "..."
    }
    ```
    Set `type` to `"order.refunded"` to revoke the linked license.
  - For **Lemon Squeezy**, configure `WEBHOOK_SECRET` (or `WEBHOOK_SECRET_LEMONSQUEEZY`) and **required** `LS_VARIANT_PLAN_MAP` (JSON `{ "<variant_id>": "<plan-slug>" }`). Unmapped variants, non-`paid` statuses, currency/amount mismatches, and pending-order plan mismatches are rejected with HTTP 400. By default, paid totals are validated against server-side EGP catalog pricing (`priceEgp * 100` in `EGP`); optionally set `LS_VARIANT_PRICE_MAP` (JSON `{ "<variant_id>": { "currency": "USD", "minAmount": 1000 } }`) for non-EGP currencies or discount floors. Events `order_created` and `subscription_payment_success` fulfill orders; `order_refunded` and `subscription_payment_refunded` revoke them.
