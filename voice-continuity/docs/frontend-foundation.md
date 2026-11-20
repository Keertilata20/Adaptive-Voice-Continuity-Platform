# AVCP Integrated Frontend Architecture

**Status:** Product integration in progress. React is the primary application; the existing communication runtime remains the service engine inside a persistent same-origin frame.\
**Baseline:** The pre-integration suite passed 42/42 tests (19 November 2026). Current integration suite: 45/45 tests passed (20 November 2026).\
**Scope:** React product routes are connected to existing identity, pairing, calls, voice delivery, audio settings and Research services. Physical-device verification remains separate and outstanding for this integrated UI.

## Run the integrated application

From `voice-continuity/`:

1. `npm install` installs the existing server and React frontend dependencies.
2. `npm run build:foundation` type-checks TypeScript and creates the production assets under `client/dist/`.
3. `npm start` serves the integrated application at `http://localhost:3000/`. The old communication runtime is served to the app internally from `/__avcp_legacy/`.
4. For desktop iteration, run `npm run dev:foundation` and open `http://127.0.0.1:5173/`; keep `npm start` running on port 3000 for API and signaling requests.
5. For Android testing, build first, run `npm start`, and point the existing HTTPS tunnel at Node port 3000. Open the tunnel root URL. Do not tunnel the Vite development server for physical-device acceptance.

`npm test` builds/type-checks the integrated React app and then runs the complete Node test suite. The product integration test checks the primary app route, legacy-runtime asset route, API and WebSocket behavior. `/foundation/` remains as a compatibility URL from the earlier foundation milestone.

Automated tests validate service and server contracts. They do not prove two-device media quality, microphone permissions, Android routing, or continuity under real network impairment.

## Current architecture inventory

### Entry points and scripts

- `client/foundation/index.html` is the production React entry document, built into `client/dist/foundation/index.html` and served at `/` by Node. `client/src/main.tsx` mounts the five React destinations.
- `client/index.html` remains the communication-runtime document loaded by React's hidden, persistent `/__avcp_legacy/` iframe. It contains the existing product/research DOM; scripts load in dependency order and are not recreated when React routes change.
- `client/legacy-runtime-bridge.js` implements a same-origin, allowlisted `postMessage` boundary. It forwards serializable snapshots and user commands; media tracks, peer connections and signaling objects remain inside the frame.
- `client/src/services/avcp-bridge/contracts.ts` defines the typed UI boundary. `legacy-product-adapter.ts` validates frame source/origin, correlates commands and exposes snapshots to React.
- `client/src/app/App.tsx` owns route composition and product views for Conversations, Contacts, Calls, Settings and Research. The app shell remains mounted during navigation, so route changes do not end calls.
- `client/app.js` owns much of the WebRTC and research UI wiring: peer connection, media, network monitor, policies, handoff, recording and manual diagnostic flows.
- `client/product-app.js` owns identity, pairing, presence, call lifecycle UI, recovery UI, server-backed recent-call presentation, voice message UI and audio settings.
- The Node server is `server/server.js`, started by `npm start`. It serves the production React bundle, API, WebSocket and internal legacy-runtime assets from one origin.
- Existing tests use Node's built-in test runner and include policy, continuity, audio device, refresh recovery, product and server integration tests.

### HTTP API routes

The server handles API routes before static-file serving. Authenticated routes use the existing guest-device bearer token unless listed as the profile bootstrap:

| Route | Purpose |
|---|---|
| `POST /api/profile` | Create/update guest device profile; token is provided in request body. |
| `GET /api/me` | Current user and paired contacts. |
| `GET /api/calls/active` | Recoverable call lookup for the authenticated user. |
| `POST /api/invitations`, `DELETE /api/invitations/:code` | Create/revoke pairing invitation. |
| `POST /api/pair` | Pair using an invitation code. |
| `POST /api/calls` | Create a call invitation for a paired, online contact. |
| `GET /api/voice/inbox`, `GET /api/voice/outbox` | Read the authenticated device's voice inbox/outbox. |
| `POST /api/conversations/:conversationId/voice` | Idempotent authenticated voice upload to a paired conversation. |
| `GET /api/voice/messages/:id/audio`, `POST /api/voice/messages/:id/delivered`, `DELETE /api/voice/messages/:id` | Authorized audio retrieval, recipient delivery acknowledgement and message removal. |

Recent call history remains local to each device. Voice messages are retained by the server for up to seven days, and authenticated inbox/outbox sync can restore local audio history after browser storage is cleared while the server record remains. This is not a permanent or general-purpose synchronized conversation archive; browser storage eviction and server retention/deletion still apply. Product call sessions remain in memory on the server and recover only within their configured grace period.

### WebSocket protocol

The existing client connects to the server's WebSocket endpoint at the site root. The server accepts upgrades on the shared HTTP listener without a path-specific router.

- **Authentication and lobby:** `product-auth` → `product-ready`; then `presence` and `contact-added` notifications.
- **Product call lifecycle:** server sends `call-incoming`, `call-accepted`, `call-accepted-local`, `call-live-state`, `call-reconnecting`, `call-session`, and `call-ended`. Client commands include `call-accept`, `call-reject`, `call-end`; `call-live` reports local media readiness.
- **Signaling and research room:** client messages include `join`, `offer`, `answer`, `candidate`, and `mode`; responses include `joined`, `peer-joined`, `peer-left`, and `room-full`.
- **Manual transient voice relay:** `voice-chunk` and `voice-ack`, with `voice-forwarded` and `voice-error` responses. Product queued delivery also uses the HTTP routes above and its `voice-available` / `voice-status` events.

The new dev server proxies `/api/*` to Node and `/__avcp_ws` as a WebSocket to Node. That alias uses the server's existing upgrade listener. The runtime iframe uses `/__avcp_legacy/` for its assets and `/__avcp_ws` for signaling. Production serves the React page, API, WebSocket and iframe from the same Node origin.

### DOM, globals and custom events

- Legacy scripts continue to use an ID lookup helper and bind handlers to `client/index.html`. Product bindings cover identity, contacts, invitations, pair form, server-backed recent history, call controls, incoming dialog, voice timeline, audio settings and microphone tests. Research bindings include policy, simulator, run markers, verification, manual chunk recording/transfer, diagnostics and evidence exports. React does not query or mutate those DOM elements directly.
- Modules communicate through the global `window.AVC` namespace. It contains policy modules, monitor/probe/engine/modes, handoff, recorder, IndexedDB voice store, delivery service, simulator and log helpers. `AVC.productCall`, current continuity state and audio-device functions are also used by product integration.
- Product and Research share the same peer connection, microphone stream, audio sender and handoff/recording services inside the persistent iframe. React must not construct or clean up those resources on route changes.
- Existing custom events include `avc:status`, `avc:media-ready`, `avc:mode-state`, `avc:applied-mode`, `avc:recording-state`, `avc:policy-proposal`, `avc:continuity-error`, `avc:hangup`, `avc:mute-request`, and audio-settings/device events. The product runtime publishes a serializable snapshot to the bridge after relevant lifecycle updates; transient engine events stay within the runtime.
- Product commands remain implemented by closures in `product-app.js`; the typed adapter exposes only the allowlisted commands used by the React screens. This is a migration boundary around the existing engine, not a second signaling or media service.

### Service worker and HTTPS workflow

`client/service-worker.js` still contains the legacy shell's network-first caching behavior and origin-wide scope. The integrated React shell does not register it, and the runtime frame also suppresses registration. This avoids serving the old app as a fallback for React routes. Offline shell support for the new app has not been implemented.

The production phone workflow is HTTPS tunnel → Node port 3000 → integrated React shell, API, runtime iframe and WebSocket. `getUserMedia` and device APIs require a secure context on Android. The dev proxy is intended for desktop iteration, not physical-device acceptance.

## React and adapter boundary

`client/src/services/avcp-bridge/contracts.ts` is the frontend contract:

- `getSnapshot()` gives the UI a serializable current view. The snapshot separates server call session, media health, applied mode, recording state, call ID, conversation ID and server start time.
- `subscribe(listener)` delivers typed events and the latest snapshot. The app shell subscribes once and passes the snapshot to routes.
- `commands` gives components intent-oriented operations such as `startCall`, `acceptCall`, `endCall`, `setMuted` and `retryVoice`. Results explicitly distinguish accepted, unsupported and invalid-state requests.
- `legacy-product-adapter.ts` implements the React-facing service boundary using a strict, same-origin message channel to `legacy-runtime-bridge.js`.

The existing runtime frame acts as the singleton call-service owner during this migration. It owns `RTCPeerConnection`, local and remote `MediaStream`s, microphone tracks, WebSocket signaling, recorder and handoff instances, and access to the persistent voice queue/delivery services. React issues commands and renders snapshots. The frame is mounted above the route outlet and survives navigation.

Do not put streams, peer connections, tracks, recorders, Blob payloads or service instances in React state/Zustand. Keep UI state serializable. Render `LIVE` only when the service reports healthy media, and distinguish policy proposal from applied mode. Voice UI must distinguish queued, sending, accepted by server, delivered to recipient and failed.

## Initial visual and component conventions

The integrated UI imports the approved `client/design-exploration-02/unbound.css` direction and product-specific layout rules from `client/src/styles/product.css`:

- **Typography:** expressive humanist serif for selected headings, clean sans-serif for interface text, monospaced text reserved for technical Research data.
- **Spacing:** consistent compact rhythm with generous whitespace around primary content.
- **Palette:** deep forest green, warm cream/paper and terracotta with status communicated through text/icons as well as color.
- **Shape:** restrained borders and surfaces; avoid stacking cards for every control.
- **Accessibility:** semantic navigation and headings, visible focus, reduced-motion support, 44px minimum interactive targets on touch surfaces, labeled icon controls, keyboard-operable dialogs and WCAG AA contrast review before product rollout.
- **Desktop shell:** clear primary rail, conversation list plus selected conversation, and a focused active-call destination.
- **Mobile shell:** labeled five-destination bottom navigation and purpose-built single-column screens with a dedicated active-call view.

The product pages are connected to existing services. The Settings microphone meter and optional sample run in the legacy audio service and do not hand a live stream to React. Their real-device behavior still requires physical regression testing after integration.

## Technology responsibilities and learning order

| Technology | Responsibility in AVCP | Suggested learning order |
|---|---|---|
| React | Compose screens from components and render changes from snapshots. | Components/props → state → effects → accessible composition. |
| TypeScript | Define the adapter, API and UI-state contracts; catch integration mismatches while building. | Primitive/object types → unions → interfaces → async results and narrowing. |
| Vite | Run the new frontend locally and produce static files for Node to serve. | Dev server → config/proxy → production build/base paths. |
| React Router | Map the five destinations to browser history without owning the call lifecycle. | Links → route layout → nested screens and navigation state. |
| CSS Modules/custom properties | Scope component styling and share design tokens. | Responsive CSS → tokens → component-specific styles and focus states. |
| Node test runner now; Vitest/Playwright later | Preserve current engine tests, then add component and browser journey coverage during UI migration. | Existing service tests → UI state/components → browser automation. |

Zustand remains deferred until real cross-route UI state demonstrates a need. Tailwind, a server-rendering framework, and a new state library are not prerequisites for this foundation.

## Integration progress and next stages

1. Baseline and typed engine boundary: complete. Original 42-test baseline was confirmed.
2. React shell served by Node at the application root: complete. The legacy engine remains available inside the persistent frame.
3. Core identity, invitations, pairing, presence, call lifecycle/recovery, voice timeline, audio settings and Research have been connected through the adapter: implemented; browser/device acceptance is still needed.
4. Service-boundary tests and Node serving tests: in place. Expand UI-state and accessible keyboard coverage without adding a second communication engine.
5. Server-backed call history is now keyed idempotently by server call ID and visible to both paired participants. Voice messages remain server-backed with seven-day retention and local IndexedDB queue/cache behavior; this is not a permanent or complete synchronized conversation archive.
6. Conduct a physical desktop + Android regression for pairing, calls, refresh recovery, mic controls, LIVE/ASYNC handoffs and voice delivery before considering this migration complete.
7. Retire legacy product markup only after the new flows pass that regression and all Research controls are accounted for. Keep the communication services until a deliberate later extraction.

Do not represent local recent-call history or local voice storage as synchronized cross-device history. Report automated test results separately from physical-device results. Keep the audio echo issue and Android audio-routing behavior as open physical-device verification items.

## Identity and history persistence limits

- The guest device credential and display-name preference are stored in `localStorage`; the voice outbox/inbox use browser IndexedDB. Both stores are scoped to the browser origin (scheme, hostname and port). A Cloudflare Quick Tunnel URL that changes hostname is a new origin, so the new tab cannot read the old token or IndexedDB records and may create a new guest identity.
- The server associates call history and paired identities with that guest credential and persists them in `server/data.json` by default. Voice audio and its index are persisted under `server/voice-messages/` and expire after seven days. Keep the same Node data and voice directories when moving to a stable hostname; changing only the public hostname does not move server files.
- A stable custom hostname routed to a persistent Cloudflare Tunnel (with a valid HTTPS certificate) keeps the browser origin stable. A fixed Quick Tunnel address is not a stable identity strategy. Production would need managed accounts/device recovery before users can safely recover identity across browser storage loss.
- The prior local-only call-history entries had no stable call ID or trustworthy start/end timestamps. They are left untouched in any old browser origin and are not imported into server history, because safely identifying duplicates or calculating durations is impossible. Old-origin local credentials and queued audio cannot be recovered by opening a new tunnel URL unless the old browser origin is reachable and the user deliberately migrates them; no migration tool currently exists.
- Call history contains ended calls and is deduplicated by the server-generated call ID. The timer starts when both participants report media ready and the server changes the call to active; stored duration is server `endedAt - startedAt` and is absent for calls that never became active. Reconnection keeps the original start time.
- Voice-message retention is seven days on the server. Local IndexedDB queue data supports retries/offline continuity but does not turn the server history into permanent storage. Delivery states remain distinct: queued locally, sending, accepted by server, delivered to recipient device, failed, or expired.
