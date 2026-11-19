# AVCP Frontend Foundation and Migration Preparation

**Status:** Phase 1 foundation; the legacy product remains the default app.\
**Baseline:** 42 existing tests passed before changes (19 November 2026).\
**Scope:** A separate React preview/build path, typed engine boundary contract, design tokens and migration documentation. No legacy screen or communication service was migrated.

## Run the two frontends

From `voice-continuity/`:

1. `npm install` installs the locked frontend and existing server dependencies.
2. `npm run dev:foundation` opens the isolated UI preview at `http://127.0.0.1:5173/foundation/conversations`. The existing Node server should also be running on port 3000 when a future screen needs API or signaling proxy access.
3. `npm run build:foundation` type-checks the new TypeScript files and builds the preview into the ignored `client/dist/` directory.
4. `npm start` runs the existing Node server at port 3000. The legacy app remains at `/`; the preview is at `/foundation/`.
5. For Android testing, build first and point the existing HTTPS tunnel at the Node server on port 3000. Open the secure tunnel URL with `/foundation/` appended. The legacy app continues to use the same tunnel URL without that path. Do not tunnel the Vite dev server for the device acceptance test.

`npm test` builds/type-checks the foundation and then runs the Node test suite. This lets the existing server integration test verify that Node serves the built page and browser bundle, while its existing API and WebSocket checks continue to run.

The `/foundation/` page is deliberately a visual and routing preview. It does not claim to load contacts, place calls, record voice, or connect to the communication engine. Use `/` for the existing product until those interactions are migrated and verified.

## Current architecture inventory

### Entry points and scripts

- `client/index.html` is the current production entry point. It contains inline CSS and the product/research DOM. Script tags load global modules in dependency order; `product-app.js` and `app.js` bind to that DOM.
- `client/app.js` owns much of the WebRTC and research UI wiring: peer connection, media, network monitor, policies, handoff, recording and manual diagnostic flows.
- `client/product-app.js` owns identity, pairing, presence, call lifecycle UI, recovery UI, local recent calls, voice message UI and audio settings.
- The Node server is `server/server.js`, started by `npm start`. The only pre-foundation production dependency was `ws`; package scripts were `start` and `test` (`node --test`).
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

Recent call history remains local to the device. Voice storage is not cross-device synchronized conversation history beyond the server's existing message inbox/outbox behavior. The product server's call state remains in memory.

### WebSocket protocol

The existing client connects to the server's WebSocket endpoint at the site root. The server accepts upgrades on the shared HTTP listener without a path-specific router.

- **Authentication and lobby:** `product-auth` → `product-ready`; then `presence` and `contact-added` notifications.
- **Product call lifecycle:** server sends `call-incoming`, `call-accepted`, `call-accepted-local`, `call-live-state`, `call-reconnecting`, `call-session`, and `call-ended`. Client commands include `call-accept`, `call-reject`, `call-end`; `call-live` reports local media readiness.
- **Signaling and research room:** client messages include `join`, `offer`, `answer`, `candidate`, and `mode`; responses include `joined`, `peer-joined`, `peer-left`, and `room-full`.
- **Manual transient voice relay:** `voice-chunk` and `voice-ack`, with `voice-forwarded` and `voice-error` responses. Product queued delivery also uses the HTTP routes above and its `voice-available` / `voice-status` events.

The new dev server proxies `/api/*` to Node and `/__avcp_ws` as a WebSocket to Node. That alias uses the server's existing upgrade listener; the legacy app's root WebSocket path is unchanged. Production does not need a proxy: the React page and API share the Node origin.

### DOM, globals and custom events

- Both legacy scripts use an ID lookup helper and bind handlers directly to required elements in `client/index.html`. Product bindings cover identity, contacts, invitations, pair form, recent history, call controls, incoming dialog, voice timeline, audio settings and microphone tests. Research bindings include `room`, `joinBtn`, `hangupBtn`, `statsView`, `policyView`, mode status, manual chunk recording/receive controls, simulator inputs, run markers, verification controls, reports and logs.
- Modules communicate through the global `window.AVC` namespace. It contains policy modules, monitor/probe/engine/modes, handoff, recorder, IndexedDB voice store, delivery service, simulator and log helpers. `AVC.productCall`, current continuity state and audio-device functions are also used by product integration.
- Product and Research share the same peer connection, microphone stream, audio sender and handoff/recording services. React must not construct or clean up those resources on route changes.
- Existing custom events include `avc:status`, `avc:media-ready`, `avc:mode-state`, `avc:applied-mode`, `avc:recording-state`, `avc:policy-proposal`, `avc:continuity-error`, `avc:hangup`, `avc:mute-request`, and audio-settings/device events. The new compatibility bridge translates selected legacy events into a typed event union. It intentionally does not infer a complete call snapshot from transient events.
- Call commands such as starting/accepting/ending a product call are private closures in `product-app.js`. The new typed command interface documents the target boundary; a real implementation must extract or expose those operations through a call service in a later migration step. The foundation does not dispatch fake call commands.

### Service worker and HTTPS workflow

`client/service-worker.js` currently registers at `/service-worker.js`, so its scope is the origin. It pre-caches the legacy shell as `avcp-shell-v3`, caches successful same-origin GET responses, bypasses `/api/*`, and falls back to the cached `/` response when offline. The new foundation page is cacheable after a successful visit, but the current offline fallback for an uncached nested foundation route is the legacy `/` page. This phase leaves the service worker untouched; offline routing for the new app needs its own explicit acceptance work before migration.

The production phone workflow should remain HTTPS tunnel → Node port 3000 → built assets, API and WebSocket. `getUserMedia` and device APIs require a secure context on Android. The dev proxy is intended for desktop iteration, not the physical-device milestone.

## React and adapter boundary

`client/src/services/avcp-bridge/contracts.ts` is the proposed frontend contract:

- `getSnapshot()` gives the UI a serializable current view. The snapshot separates server call session, media health, applied mode, recording state, call ID, conversation ID and server start time.
- `subscribe(listener)` delivers typed events and the latest snapshot. A React hook can subscribe once at the application shell and pass snapshots to routes.
- `commands` gives components intent-oriented operations such as `startCall`, `acceptCall`, `endCall`, `setMuted` and `retryVoice`. Results explicitly distinguish accepted, unsupported and invalid-state requests.
- `legacy-event-bridge.ts` provides unsubscribe-safe translation for existing custom events while legacy code remains. It is an event compatibility seam, not yet the complete call service implementation.

The future `CallService` is a singleton outside React. It owns `RTCPeerConnection`, local and remote `MediaStream`s, microphone tracks, WebSocket signaling, recorder and handoff instances, and access to the persistent voice queue/delivery services. Components issue commands and render snapshots. A call overlay/provider remains above the route outlet; changing a URL only changes presentation and cannot stop the service.

Do not put streams, peer connections, tracks, recorders, Blob payloads or service instances in React state/Zustand. Keep UI state serializable. Render `LIVE` only when the service reports healthy media, and distinguish policy proposal from applied mode. Voice UI must distinguish queued, sending, accepted by server, delivered to recipient and failed.

## Initial visual and component conventions

Initial tokens live in `client/src/styles/tokens.css`; component/layout rules live in `app.css`:

- **Typography:** system sans stack; 12–13px support text, 14–16px body/navigation, 17px lead text, responsive 32–46px page heading.
- **Spacing:** 4px base scale (4/8/12/16/20/24/32/40px). Use consistent rhythm rather than one-off margins.
- **Palette:** ink/navy `#17243a`, muted slate, canvas `#f4f6fa`, white surfaces, AVCP blue `#3568dd`, and dedicated success/warning/danger colors. Status also gets text/icons; color alone never carries meaning.
- **Shape:** 8/12/18px radii, light panel shadow, restrained borders. Avoid stacking cards for every control.
- **Accessibility:** semantic navigation and headings, visible focus, reduced-motion support, 44px minimum interactive targets on touch surfaces, labeled icon controls, keyboard-operable dialogs and WCAG AA contrast review before product rollout.
- **Desktop shell:** fixed primary rail, route content and (in the eventual product) a conversation list plus selected conversation. Keep the call owner above routes.
- **Mobile shell:** screen-based content with a labeled five-destination foundation navigation at this stage. In the final everyday product, use Conversations, Contacts, Calls and Settings in the bottom bar and make Research reachable as an advanced workspace. A conversation and active call become dedicated full-screen views.

The current preview intentionally shows a visible notice that product actions are not wired. It validates layout and route navigation only.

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

## Migration sequence and protected decisions

1. Baseline and contract inventory (this milestone).
2. Build and serve the isolated shell through Node (this milestone).
3. Complete a usable adapter backed by the existing call/product services; add adapter unit tests before product-screen migration.
4. Build the final shell and tokens, then migrate Contacts and Conversations while preserving the legacy page as fallback.
5. Migrate active call and refresh recovery without moving media ownership into components.
6. Migrate voice timeline and delivery states with queue/retry/ack semantics intact.
7. Migrate Settings/audio controls and separately verify device-specific browser capabilities.
8. Move Research into its route only after every P1/P2/P3 experiment, manual recorder, simulator, marker and export is accounted for.
9. Add React component and Playwright regression coverage; conduct a two-device physical regression before retiring legacy markup.

Do not represent local recent-call history or local voice storage as synchronized cross-device history. Report automated test results separately from physical-device results. Keep the audio echo issue and Android audio-routing behavior as open physical-device verification items.
