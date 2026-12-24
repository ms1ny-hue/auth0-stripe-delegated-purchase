---
name: delegated-purchase-guard
description: Build or review a bounded purchasing flow in which an authorized agent proposes a fixed quote, a buyer approves that exact transaction independently, and the server creates at most one sandbox Stripe Checkout Session.
---

# Build a transaction-specific purchasing grant

Use this skill for authorized sandbox development. Do not conduct actual purchases, accept terms, spend, create an external account, expand authentication permissions, or deploy unless separately approved for that action. Keep real keys and personal/payment records off the model.

1. Inspect the existing repository and determine its authoritative catalog, identity provider and authentication middleware. Identify the exact approved buyer, agent identity, merchant, item/quantity, currency, unit price, total and maximum. Reject unrecognized input fields. Compute prices from server-owned data, never from an agent-provided total.
2. Verify incoming access tokens using a maintained JWT library and the configured issuer, API audience and trusted JWKS. Enforce algorithms, exp/iat, required scope, authorized client and subject. Refuse opaque or ID tokens for this API. Distinguish app identity from individual agent identity. Never accept a buyer identifier proposed by the model.
3. Freeze a quote in server-side storage and compute a deterministic digest. Present the exact merchant, items, quantities, currency and total through an independently authenticated buyer channel. In an Auth0 CIBA implementation request approval for the verified buyer subject via the configured confidential client, persist the provider request ID server-side, respect polling intervals, validate returned tokens, and never infer approval from a generic token alone.
4. On approval create a limited, expiring grant bound to the quote, buyer and authorized agent. Reserve redemption atomically before calling a payment provider. Persist a stable idempotency key, return an existing Checkout Session for repeated redemption, and treat uncertain results as needing reconciliation rather than creating a different purchase.
5. Use only a Stripe test key and a fixed, verified sandbox Price. Disable unsupported price-changing features within this example's bounded amount. Open hosted Checkout rather than pretending a created Session is paid. Do not perform payment or fulfillment unless an authoritative signed paid-state event confirms it and the relevant user action has been authorized.
6. Test malformed, forged, wrong-issuer, wrong-audience, wrong-scope, expired and wrong-client tokens; missing or denied human approval; quote tampering; cross-buyer access; duplicate concurrent requests; storage restart; provider timeouts; and in-flight expiration. Prove one Checkout Session adapter effect per grant in the fixture. State precisely which checks are local, simulated or cloud-verified.

## Copy-ready implementation request

> In this repository, add a one-time delegated purchase proposal constrained by the authenticated buyer and authorized agent. Use the current catalog and integer amounts; freeze the exact quote and bind a digest to it. Require a separate buyer decision, not an agent scope, and enforce a short single-use server-side grant. Atomically reserve checkout creation; use a persistent Stripe idempotency key; return the same approved session on a replay. Implement a test-only provider adapter and a credential-free fixture. Exercise signed JWT rejection paths, tampering, denied and expired approvals, simultaneous redemption and uncertain outcomes. Report exact passing tests and untested provider paths; do not use any real credentials or deploy.

Original AFHQ skill. For examples: [public repository](https://github.com/ms1ny-hue/auth0-stripe-delegated-purchase). See the README for the Poppy and CIBA boundaries.
