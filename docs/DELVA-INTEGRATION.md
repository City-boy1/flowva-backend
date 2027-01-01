# DELVA AI integration inside the FLOWVA ecosystem

This document records the ownership boundaries and the first secure connection between the three existing applications. It does not create a second identity, marketplace or payment system.

## The three applications

| Application | Repository | Owns |
|---|---|---|
| FlowvaMarket | `City-boy1/flowva-frontend` + `City-boy1/flowva-backend` | Accounts, login, roles, purchases, payments, creator payouts, platform credits and usage entitlement |
| FlowvaEditor / FlowvaCanvas | `City-boy1/flowva-editor` | Canvas, layers, timeline, editable projects, media placement, editing and export |
| DELVA AI | `City-boy1/Delva-AI` + `City-boy1/Delva-AI-Backend-` | Creative assistant, prompt composition, generation jobs and private Wan 2.2 / ComfyUI orchestration |

## Intended user journey

1. A visitor discovers DELVA from FlowvaMarket's homepage or Buyer/Creator dashboard, or opens it from FlowvaCanvas.
2. FlowvaMarket is the identity authority. A visitor who is not signed in must sign up or log in before using account-based DELVA features.
3. DELVA helps the user develop an idea or prompt, then offers Text-to-Video or Image-to-Video.
4. FlowvaMarket checks the user's entitlement/credits before authorising a paid generation. The browser never receives the private DELVA service token.
5. FlowvaMarket's backend calls the private DELVA backend. DELVA submits the configured workflow to ComfyUI/Wan 2.2 and returns a job reference.
6. The generated media is made available to the same authenticated user. FlowvaCanvas opens it as a media layer so the user can continue editing.
7. The user saves an editable Flowva project (including media/layer data and relevant DELVA prompt/settings metadata). When ready, the creator uses FlowvaMarket's existing listing/upload/moderation/publishing flow.

## Security boundary

- FlowvaMarket is the source of truth for user identity, role, purchase, credits and entitlement.
- DELVA backend is a private service. Its `DELVA_API_TOKEN` belongs only in server-side environment variables on FlowvaMarket and DELVA. Never put it in Vite variables, HTML, browser JavaScript, URLs or Git.
- FlowvaCanvas is a browser client. It must not call ComfyUI and must not call the private DELVA backend directly.
- FlowvaMarket's backend authenticates the Flowva access token before proxying a request to DELVA.
- DELVA job references are mapped to the Flowva user in Upstash Redis. Status and video retrieval must pass that ownership check.
- Generation is intentionally disabled by default. Do not set `DELVA_GENERATION_ENABLED=true` until Flowva's credits/usage debit, refund-on-failure and abuse limits are implemented and tested. This prevents the new proxy from becoming an unmetered paid-GPU endpoint.

## First backend proxy delivered

FlowvaMarket backend now mounts `/api/delva`. The authenticated Flowva frontend requests a 60-second single-use ticket at `POST /api/delva/session-ticket`, passed only in the URL fragment (not a query string); the DELVA frontend redeems it at `POST /api/delva/session-exchange` for a 10-minute token scoped to DELVA. The exchange ticket is consumed atomically in Upstash Redis. The scoped token cannot be used for unrelated Flowva routes.

The DELVA frontend now calls FlowvaMarket for assistant, engine status, generation submission, status polling and video retrieval. It no longer calls the private DELVA API directly.

The backend also exposes:

| Method | Route | Purpose |
|---|---|---|
| POST | `/api/delva/session-ticket` | Issue a one-time sign-in ticket to an already authenticated Flowva user |
| POST | `/api/delva/session-exchange` | Consume a ticket and issue a 10-minute DELVA-scoped session |
| GET | `/api/delva/engine/status` | Check the private engine through the Flowva backend |
| POST | `/api/delva/assistant/compose` | Compose a creative prompt through DELVA |
| POST | `/api/delva/text-to-video` | Authenticated text-to-video request |
| POST | `/api/delva/image-to-video` | Authenticated image-to-video request |
| GET | `/api/delva/:promptId` | Status for a job owned by the signed-in user |
| GET | `/api/delva/:promptId/video` | Stream a video for a job owned by the signed-in user |

The Flowva backend forwards generation, assistant and engine requests to DELVA using its server-side bearer token. The proxy has upload validation and Flowva's existing rate-limit middleware. It returns a safe error if DELVA is unavailable.

### Required server environment

On the Flowva backend deployment, configure:

- `DELVA_API_BASE_URL`: private or authenticated HTTPS URL of the DELVA backend.
- `DELVA_API_TOKEN`: exactly the same secret configured as `DELVA_API_TOKEN` on the DELVA backend.
- `DELVA_GENERATION_ENABLED=false`: leave disabled until credits enforcement is complete.
- `DELVA_MAX_UPLOAD_MB=15`: maximum uploaded image size.
- `EDITOR_URL`: add the deployed FlowvaEditor origin when it is known, so CORS can allow it.

Do not copy any secret into the Flowva frontend or FlowvaEditor public configuration.

## Remaining integration work

### 1. Identity hand-off to FlowvaCanvas
FlowvaMarket frontend currently keeps an access token in browser session state, while FlowvaEditor is a separate static application. Do not assume the editor can read FlowvaMarket's sessionStorage or HttpOnly cookies across origins. Implement a short-lived, single-use, server-issued editor hand-off ticket and exchange it for a narrowly scoped editor session. Never pass the user's long-lived access token in a URL.

### 2. Credit and generation accounting
Before enabling generation:
- reserve/debit the correct Flowva credits before submitting a paid GPU job;
- associate the generation with the authenticated Flowva user and the credit transaction;
- refund or release a reservation on confirmed submission/generation failure;
- enforce per-user concurrency, daily usage and maximum output settings;
- persist jobs beyond one backend process and keep status/video ownership checks durable.

The current DELVA Phase 1 backend has no production credit enforcement or durable Flowva user mapping. The new Flowva proxy is deliberately feature-flagged off until this is implemented.

### 3. Generated media hand-off
Use a short-lived, user-bound media access ticket or authenticated media endpoint. FlowvaCanvas should open the resulting media as a layer and retain the generation prompt/settings as editable project metadata. Do not put private permanent storage URLs in project JSON.

### 4. Editable project and marketplace publishing
FlowvaCanvas owns the editable project format and layer editing. FlowvaMarket owns product listing, source-file storage, pricing, checkout, buyer entitlements and creator moderation. A DELVA-generated video can be part of an editable Flowva project; marketplace publication must use FlowvaMarket's existing creator flow.

## Important current limitations

- The DELVA proxy code is committed, but deployment environment variables have not been configured.
- Generation remains disabled by default.
- Credits, refunds, durable generation records and editor session hand-off are not yet complete.
- The editor-to-market catalogue and secure purchased-template ticket integration remain separate work.
- No GPU is rented and no real Wan 2.2 generation has been run.
