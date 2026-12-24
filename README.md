# Delegated Purchase Desk: Auth0 + Stripe

**An AI agent can prepare a purchase without inheriting the buyer's unrestricted purchasing authority.** This reference application separates an API access token, explicit approval of one immutable quote, and a one-time server-side grant for creating Stripe Checkout.

[Try the free interactive browser lab](https://ms1ny-hue.github.io/auth0-stripe-delegated-purchase/) · [Agentic Finance HQ](https://agenticfinancehq.com/)

![Architecture](docs/architecture.svg)

## What you can run with no accounts

Requirements: Node 22.13+ (built-in SQLite) and npm. The local fixture generates an ephemeral RSA signing key, signs synthetic buyer and agent JWTs, opens an actual HTTP server and SQLite store, and substitutes a synthetic Checkout provider. No real identity account, Auth0 tenant, payment card, Stripe credentials, cloud compute or external service is contacted. Installing dependencies requires registry access.

```sh
npm ci --ignore-scripts
npm run demo
npm test
```

Expected substantive results:

```
Server quote: Workshop seat 2800 cents proposed
Checkout before approval: approval_required
Agent attempting buyer approval: insufficient_grant
Independent buyer approval: approved
Changed quote rejected: quote_changed
Checkout created: cs_test_fixture_only
Repeated redemption reuses session: true
Checkout adapter effects: 1
```

Open `demo/index.html` directly for a no-credentials browser exercise. The hosted GitHub Pages copy in `docs/index.html` must remain identical. The UI simulates identity and database decisions; it does not perform actual cryptographic verification. The local backend tests do.

![Browser simulation showing a redeemed grant and one Checkout session](docs/demo-desktop.png)

## Concrete uses across industries

| Scenario | What the agent may do | What the buyer explicitly approves |
|---|---|---|
| Retail replenishment | Find a known consumable or home item and propose a fixed cart. | Exact item, quantity, store, price and currency. |
| Travel planning | Propose a museum or attraction pass from a curated catalog. | Exact pass and amount. Actual booking, terms and availability need separate checks. |
| Professional education | Suggest a workshop seat within an employer's delegated spending cap. | Exact course and quantity; later enrollment requires verified payment and entitlement. |
| Equipment rental | Draft a purchase request for a known equipment reservation product. | Fixed product and price; no claim that inventory or physical reservation has occurred. |

The sandbox catalog has four fictional products, a fixed merchant and a maximum of $60 per proposal. It is not a persistent spending mandate or a cumulative daily-budget enforcement service. A real operating policy requires cumulative spend controls and inventory or booking reconciliation.

## Three separate checks

1. **OAuth access token:** the backend uses `jose` to verify RS256 signatures, issuer, audience, expiry, issued-at/max age and required claims; then separately checks `azp` (authorized OAuth application), subject and role-specific scope. Only a configured synthetic buyer is authorized in this test reference. Signature or token validation failure returns 401; valid token without required authority returns 403.
2. **Transaction approval:** the server constructs a quote from its own catalog. Quantity, delegated maximum, merchant, item, unit price, total, currency and unique order ID are frozen in SQLite. A SHA-256 digest identifies that exact quote. An independent buyer identity approves or denies it. In Auth0 integration mode, a server-held CIBA authorization request is created against the verified buyer subject, and the returned access token is validated from Auth0's poll response. Neither the model nor the client can supply a different buyer ID or another CIBA request ID.
3. **Single-use checkout grant:** approval is tied to the proposal, buyer subject, authorized application and exact digest. The grant expires within two minutes and cannot create another order. A SQLite `BEGIN IMMEDIATE` transaction reserves redemption with a short claim lease, stores one persistent idempotency key based on the order UUID, and persists the resulting Checkout Session. Concurrent requests return the existing session or an in-flight conflict. If the external result is uncertain, retry uses the same key and immutable quote while the grant remains valid. No retry occurs after grant expiry: an unresolved order needs manual reconciliation.

The grant allows creating **one hosted Checkout Session**. Checkout Session creation is not payment authorization or capture, and a hosted Checkout Session can remain open after the short grant has expired. The user still enters or chooses a payment method in Stripe. A complete commerce implementation must handle Session expiry, inventory, Stripe's signed paid-state webhook, refunds, disputes, and fulfillment as separate state transitions. This project does not fulfill orders or charge a saved payment method.

## API map

All modifying endpoints require a verified access token and reject unknown request fields. All data is kept in the backend. Only the ephemeral loopback fixture exposes the independent buyer decision endpoint; real CIBA mode disables it.

| Method and path | Required app/scope | Request body |
|---|---|---|
| GET /catalog | Public fixed catalog | — |
| POST /proposals | Agent / purchase:propose | `{"sku":"workshop-seat","quantity":1,"maxCents":3000}` |
| GET /proposals/:id | Owning agent; fixture buyer may view their own quote | — |
| POST /proposals/:id/decision | Fixture buyer app / purchase:approve | `{"digest":"exact digest","decision":"approve"}` |
| POST /proposals/:id/ciba-start | Owning agent / purchase:propose, real CIBA mode | `{"digest":"exact digest"}` |
| POST /proposals/:id/ciba-poll | Owning agent / purchase:propose, real CIBA mode | `{"digest":"exact digest"}` |
| POST /proposals/:id/checkout | Owning agent / purchase:redeem | `{"digest":"exact digest"}` |

The CIBA flow holds the provider request identifier on the server, obeys polling intervals, validates the access token received from the token endpoint and checks the returned subject and client. Its display message includes the product, quantity, exact USD total, merchant and a short quote reference. That short reference is solely for readability; the backend compares the complete digest. A generic approval-scope token submitted by the agent can never complete a CIBA request. An ambiguous start stays blocked rather than generating repeated push notifications.

## Run against a separately authorized development tenant

The real provider adapters are implemented in `src/providers.mjs`. They have **not** been executed against an Auth0 tenant or Stripe cloud account in this project. Use an isolated development environment and synthetic user only; do not alter an existing production tenant or grant unrestricted access. Auth0 features may depend on tenant eligibility; check current plan and documentation before enabling CIBA or Poppy beta. This project does not request beta access or create a tenant.

### Auth0 configuration

- Configure a custom API with a fixed audience and RS256. This sample expects the normal Auth0 JWT access-token profile with `azp` and `scope`, not an arbitrary token or an ID token. Set a short access-token lifetime (15 minutes or less). Match the exact issuer domain used by your authorization server.
- Define `purchase:propose`, `purchase:redeem`, and `purchase:approve` permissions. Restrict who may obtain them using per-application user-delegated access; if RBAC is enabled grant only the needed test-user permissions. Use an agent client authorized for propose/redeem only.
- Configure a **distinct** confidential web application for CIBA, with the CIBA grant type and client-secret-post authentication. Its user-delegated approval permission must not be granted through client credentials or ordinary login scopes. Follow [Auth0's CIBA setup walkthrough](https://auth0.com/blog/add-human-approval-ai-agents-ciba/) for an isolated synthetic test user enrolled for the supported approval channel (e.g. Guardian Push). Do not give the agent the web app's client secret or direct approval scope.
- Set the issuer, audience, authorized agent app ID, separate CIBA app ID/secret and one authorized test buyer subject in the local `.env`. Auth0-issued agent access tokens should come from an authorized user-delegated flow. Verify the exact access-token profile and actual actor identity claims for your implementation.

Poppy is an emerging personal-agent identity protocol. Auth0's described beta supports discovery, agent registration and agent identity/consent. This reference uses standard Auth0-style access token validation and CIBA-shaped calls. It does not register Poppy clients or discovery endpoints, verify client metadata documents, interpret Poppy-specific agent identity claims, or show Poppy protocol conformance. `azp` identifies an authorized OAuth application, not an individual AI instantiation.

### Stripe sandbox configuration

Create/select four test-mode one-time USD Prices with the exact catalog unit amounts: desk lamp 3900 cents, museum pass 2400 cents, workshop seat 2800 cents, tool reservation 4500 cents. Configure the IDs in `.env`. The sample uses fixed prices, no discounts, no tax or shipping collection and adaptive pricing disabled for a narrowly scoped synthetic checkout; it is not guidance about actual merchant tax obligations. Do not use real payment methods. The Stripe adapter rejects live secret keys, validates the retrieved sandbox Price, sends the stable idempotency key and accepts only a test Checkout Session URL on Stripe's Checkout origin.

```sh
cp .env.example .env
# Fill only credentials for an explicitly authorized test environment.
npm start
```

The server listens on loopback only. Supply an authorized agent access token to create a proposal and use its exact digest for `ciba-start`. The logged-in test buyer reviews the binding message in the supported approval channel. Poll using `ciba-poll` at the returned interval (the code rejects early polling with 429). On approval, call `checkout`, which creates a test Session and returns its URL. Do not paste bearer tokens or webhook/Stripe secrets into tools, logs, agents or chat. The provider access token is validated directly by the backend and not returned to the caller.

Run only local fixture code without configured accounts; no cloud operation is required for learning.

## Verification and limitations

Twelve real local automated tests exercise the HTTP API, RS256/JWKS verification, issuer/audience/expiry/scope/client/subject rejection, exact-price/budget rules, cross-role denial, quote-digest mismatch, 16 concurrent redemptions, expiration, denial, retry after uncertainty and SQLite restart durability. CIBA tests use injected synthetic provider responses and verify the actual form requests and JWT validation; Stripe adapter tests use an injected SDK-shaped stub, and fixture Checkout creates no payment. The interactive demo is separately browser-tested.

Before deploying to real users add authenticated user-to-agent delegation and revocation, unique agent instance identity or sender-constrained tokens where supported, per-user cumulative caps, rate limits, rapid revocation, CSRF protections for buyer UI, secure secret storage, encrypted storage for sensitive transient provider identifiers, production database hardening, background CIBA polling and outbox reconciliation. Never infer permission from a buyer's display name, model-produced ID or arbitrary URL. Do not treat local tests as a security audit, regulatory compliance, or production readiness certification.

## Primary sources

- [Auth0: How personal agents sign in with Poppy](https://auth0.com/blog/how-personal-agents-sign-in-with-poppy/)
- [Auth0: Add human approval to AI agents with CIBA](https://auth0.com/blog/add-human-approval-ai-agents-ciba/)
- [Auth0: Validate access tokens](https://auth0.com/docs/secure/tokens/access-tokens/validate-access-tokens)
- [Stripe: Checkout Session creation](https://docs.stripe.com/api/checkout/sessions/create)
- [Stripe: Idempotent requests](https://docs.stripe.com/api/idempotent_requests)
- [Stripe: Fulfill orders](https://docs.stripe.com/checkout/fulfillment)

Independent educational reference, no official Auth0, Poppy or Stripe affiliation. No paid service, live payment, Auth0 account creation, or production deployment is needed to run local tests.

## Related implementation guides

- [Spending policies and human approval](https://agenticfinancehq.com/resources/build-notes#agent-guardrails-human-approval-rules-stripe)
- [Browser-agent checkout tool discovery](https://agenticfinancehq.com/resources/build-notes#webmcp-storefront-and-stripe-checkout-browser-agents)
