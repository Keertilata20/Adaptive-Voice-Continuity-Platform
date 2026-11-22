# Adaptive Voice Continuity Platform (AVCP)

![Node.js](https://img.shields.io/badge/Node.js-Backend-339933?logo=nodedotjs&logoColor=white)
![React](https://img.shields.io/badge/React-Product%20UI-61DAFB?logo=react&logoColor=20232A)
![TypeScript](https://img.shields.io/badge/TypeScript-Frontend%20contracts-3178C6?logo=typescript&logoColor=white)
![WebRTC](https://img.shields.io/badge/WebRTC-Live%20media-EA4335)
![Policies](https://img.shields.io/badge/Policies-P1%20%7C%20P2%20%7C%20P3-7C3AED)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Optional%20persistence-4169E1?logo=postgresql&logoColor=white)
![Project stage](https://img.shields.io/badge/Stage-Research%20prototype-F97316)

AVCP is a two-party browser calling prototype for conversations over weak, unstable, or intermittent networks. It explores a simple continuity strategy: when a live WebRTC audio direction degrades, record short voice chunks and deliver them asynchronously; when the path recovers, return that direction to live audio.

The project began with a practical connectivity problem: after losing access to a phone, the available low-bandwidth ways to reach someone were unreliable. The project asks whether a voice conversation can remain useful when real-time media fails but small data transfers still work.

> **Research position:** switching between live and asynchronous voice is not claimed as novel. AVCP's contribution is a working platform with interchangeable transition policies, observable handoffs, and a repeatable evaluation path. Comparative results are descriptive and do not establish that one policy is superior.

## Project evolution

| Stage | Outcome |
| --- | --- |
| Initial baseline | Two-party browser WebRTC call, Node HTTP/WebSocket signaling relay, STUN-based connectivity, and physical laptop/Android same-Wi-Fi calling. No network monitor or adaptation policy existed in this baseline. |
| Measurement and policy research | Added the versioned `networkStats v1` monitor, directional low-rate data-channel probes, decision engine, P1/P2/P3 modules, simulator, diagnostics, and exportable decision logs. |
| Asynchronous voice path | Added MediaRecorder chunking, durable browser queues, authenticated upload/retry, server persistence, recipient inbox polling, and explicit acceptance/delivery states. |
| Foreground product | Added guest/account identity, pairing, contacts, presence, coordinated call lifecycle, call history, conversation voice timeline, microphone controls, and a React/TypeScript interface integrated with the legacy communications runtime. |
| Account and data foundation | Added verified email/password accounts, revocable sessions, PostgreSQL migrations, PostgreSQL-backed product repositories when configured, and a legacy-data import path. |

## Current status (22 November 2026)

- **Foreground calling:** laptop-to-Android two-way calling and coordinated call lifecycle have been verified on physical devices. Calls require both apps open and connected.
- **Automatic voice continuity:** the controlled physical-device experiment EXP-01 on 22 November reports Android-side LIVE → ASYNC → LIVE handoffs, automatic voice chunks, and received notes on the desktop. Two exports corroborate P1 directional measurements, two applied handoffs on Android, recorder startup, 41 matching accepted/delivered chunks, and no switch on Windows. The operator reported playback, but there is no playback receipt. The detailed EXP-01 record is the evidence source for this run; an earlier same-date milestone note describes a separate session and has narrower exports. This remains a single controlled run, not a reliability or seamlessness claim.
- **Policies:** P1, P2, and P3 are implemented as independent modules and can be selected with a query parameter. P1 has documented real-measurement handoffs; P2/P3 have browser-run evaluation evidence. A nine-run paired comparison is documented as descriptive evidence only.
- **Storage:** PostgreSQL is optional. With `DATABASE_URL`, current product repositories store identities, pairings/invitations, completed call history, and voice metadata in PostgreSQL; voice bytes remain files. Without it, local JSON/file stores are used. Active calls and signaling presence are process-local in either configuration.
- **Automated verification:** a Node test suite covers account/auth, product persistence and import, policies, continuity handoffs, call recovery, and the legacy bridge. The suite does not establish browser/device behavior. Run `npm test` to execute it.

See the [physical-device continuity report](voice-continuity/docs/physical-device-automatic-continuity-test-2026-11-22.md) for the evidence boundaries and [project documents](#project-records) for milestones and experiment records.

## System architecture

```mermaid
flowchart LR
  subgraph A[Participant A · foreground browser]
    UIA[React / TypeScript product UI]
    BRIDGEA[Typed service adapter]
    RTA[Persistent legacy runtime]
    MONA[getStats monitor + probe]
    ENGA[Decision engine + P1 / P2 / P3]
    HANDA[Handoff controller]
    QUEUEA[MediaRecorder + IndexedDB outbox]
    UIA <--> BRIDGEA <--> RTA
    RTA --> MONA --> ENGA --> HANDA
    HANDA -->|LIVE: microphone track| WRTC[WebRTC peer connection]
    HANDA -->|ASYNC: stop sender, record chunks| QUEUEA
  end
  subgraph NET[Transport paths]
    SIG[HTTPS page + REST / WSS signaling]
    MEDIA[Direct ICE / WebRTC audio + probe data channel]
    REST[Authenticated HTTPS voice upload, inbox, receipt]
  end
  subgraph S[AVCP Node server]
    API[HTTP API + WebSocket signaling]
    CALLS[In-memory presence, rooms, active calls]
    PROD[Product/auth repositories]
    VOICE[Voice metadata + audio repository]
    PG[(Optional PostgreSQL)]
    FILES[(Local JSON / audio files)]
  end
  subgraph B[Participant B · foreground browser]
    QUEUEB[IndexedDB inbox + playback]
    WRTB[WebRTC peer connection]
    UIB[Conversation timeline + call UI]
  end
  RTA <-->|SDP, ICE, call controls| SIG
  WRTC <-->|RTP audio and low-rate probe| MEDIA
  QUEUEA -->|upload / retry| REST --> API
  API <--> CALLS
  API <--> PROD
  API <--> VOICE
  PROD -. configured .-> PG
  PROD -. local mode .-> FILES
  VOICE -. configured metadata .-> PG
  VOICE -. metadata/audio local mode .-> FILES
  REST -->|fetch + delivery receipt| QUEUEB
  WRTB <--> MEDIA
  QUEUEB --> UIB
  UIB <--> BRIDGEB[Typed service adapter]
  BRIDGEB <--> RTB[Persistent legacy runtime]
```

The HTTPS tunnel or web host carries the application, signaling, and voice-message REST traffic. Live WebRTC media and the probe data channel use ICE-selected peer connectivity and do not pass through the HTTP tunnel. There is currently no TURN relay. Consequently the web/API path can work while a direct live media path cannot, and successful mode changes do not guarantee successful message delivery.

### Call and continuity lifecycle

```mermaid
flowchart TD
  CALL[Authenticated call request] --> RING[Server coordinates ring and accept, reject, busy, or cancel]
  RING --> LIVE[WebRTC audio and 5 Hz probe channel in both directions]
  LIVE --> SAMPLE[Each browser samples networkStats v1 about once per second]
  SAMPLE --> POLICY[Local policy proposes LIVE or ASYNC]
  POLICY -->|No transition| LIVE
  POLICY -->|Apply ASYNC| PAUSE[replaceTrack null succeeds]
  PAUSE --> RECORD[Record microphone into short WebM/Opus chunks]
  RECORD --> QUEUE[Persist each stable-ID chunk in IndexedDB]
  QUEUE --> UPLOAD[Authenticated idempotent upload with retry]
  UPLOAD --> ACCEPTED[Server accepts and stores message]
  ACCEPTED --> INBOX[Peer polls inbox and fetches audio]
  INBOX --> SAVE[Peer saves locally, then acknowledges delivery]
  SAVE --> RECEIPT[Server records delivered receipt]
  POLICY -->|Apply LIVE return| FINAL[Stop recorder and persist final chunk]
  FINAL --> RESTORE[Restore microphone with replaceTrack]
  RESTORE --> LIVE
```

Each participant evaluates and applies a mode for **its own outgoing direction**. The two directions can therefore differ. A policy proposal and an applied mode are separate states: the UI/logs should treat a transition as applied only after the local media-track operation succeeds. Simulated samples are dry-run and do not change the real call.

## Technology stack

The stack combines a browser-native real-time media path with a small Node service for identity, coordination, and durable voice-message exchange.

![React](https://img.shields.io/badge/React-UI-61DAFB?logo=react&logoColor=20232A)
![TypeScript](https://img.shields.io/badge/TypeScript-Contracts-3178C6?logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-Frontend%20build-646CFF?logo=vite&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-HTTP%20and%20signaling-339933?logo=nodedotjs&logoColor=white)
![WebRTC](https://img.shields.io/badge/WebRTC-Media%20and%20probe-EA4335)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Optional%20data%20store-4169E1?logo=postgresql&logoColor=white)

| Layer | Technologies | How AVCP uses them |
| --- | --- | --- |
| Product interface | React, React Router, TypeScript, CSS custom properties | Renders the product screens and routes. Typed contracts and a service adapter connect the UI to the persistent communications runtime. |
| Frontend tooling | Vite | Development server, React integration, TypeScript build checks, and static production build. |
| Calling and signaling | Browser WebRTC APIs, `RTCPeerConnection`, ICE/STUN, WebSocket (`ws`) | WebRTC carries peer-to-peer audio and the low-rate probe channel. The Node service coordinates call state and relays SDP/ICE signaling. |
| Network adaptation | `RTCPeerConnection.getStats()`, data-channel probes, P1/P2/P3 JavaScript modules | Samples outbound path quality and applies a selected policy to the local send direction. |
| Voice continuity | `MediaRecorder`, IndexedDB, authenticated HTTP APIs | Records short chunks, saves them locally before upload, retries delivery, and stores recipient receipts. |
| Service and persistence | Node.js HTTP server, PostgreSQL (`pg`, optional), JSON/filesystem repositories | Serves the app and APIs. PostgreSQL stores account/product records when configured; audio bytes remain filesystem-backed. |
| Account email | Nodemailer and SMTP configuration | Sends account verification and password-reset messages when PostgreSQL-backed accounts are enabled. |
| Verification | Node.js built-in test runner | Exercises server, policy, continuity, persistence, and bridge behavior; it does not replace browser/device testing. |

The repository does not use a separate media server, frontend state framework, or production TURN service. WebRTC media is direct when ICE can establish a peer path; the Node service handles signaling and asynchronous message delivery.

## Measurement contract and policies

The monitor samples `RTCPeerConnection.getStats()` approximately once per second and emits `networkStats v1`. Units are milliseconds and loss fractions in `[0,1]`; unavailable values are `null`. The contract carries connection state, outbound RTCP feedback, inbound informational measurements, ICE candidate-pair measurements, current send mode, and probe measurements. RTCP freshness is based on counter advancement, not just a report timestamp. The probe channel sends small unordered, zero-retransmit messages every 200 ms (5 Hz), providing directional loss and RTT observations even while audio is paused.

| Policy | Method | Default behavior / evidence |
| --- | --- | --- |
| **P1 — threshold + persistence** (`p1-naive`) | Fixed degradation and recovery boundaries with separate persistence counts. Uses fresh RTCP before probe availability, then directional probe loss and RTT; stale probe echoes are unavailable. | Defaults: degrade at loss ≥ 5% or RTT ≥ 300 ms for 3 samples; recover below 2% loss and 200 ms RTT for 5 samples. This is the baseline policy, not an adaptive learner. |
| **P2 — DAM-style adaptive hysteresis** (`p2-dam`) | Estimates healthy baselines with median/MAD; adapts bounded loss/RTT boundaries; enforces a recovery-to-degradation gap; and lengthens persistence for noisy conditions while shortening it for severe degradation. Stale-probe fallback uses round-trip timeout loss. | Base boundaries are 5%/300 ms to degrade and 2%/200 ms to recover. Baseline window: 12 samples, minimum 4; degradation margins: 3 percentage points / 100 ms or 3× MAD; recovery margins: 1 point / 30 ms or 2× MAD. Caps: degrade 20%/800 ms, recovery 8%/300 ms. Persistence: 3 degrade, 5 recover; noisy 5/8; severe 2 at ≥15% loss or ≥600 ms RTT. Full validation constraints are in source and the Phase 2a addendum. |
| **P3 — robust trend-based** (`p3-trend`) | Smooths recent measurements, estimates time-aware RTT/loss/jitter slopes, combines deterioration/recovery evidence into scores, and confirms transitions over consecutive samples. Rejects stale samples and gaps; noisy trends require a higher score. | Defaults: 9-sample trend window, 6 minimum samples over at least 5 s, 3-sample smoothing, max 2.5 s sample age/gap; deterioration/recovery score threshold 1 with 2/3 confirmation samples; noisy multiplier 1.5. See source for slope/noise scales and validation constraints. Three paired real-measurement runs are documented; broader evaluation remains necessary. |

Policy selection: `?policy=p1-naive`, `?policy=p2-dam`, or `?policy=p3-trend` (P1 default). P2/P3 can also be configured from the developer console through their policy `configure(...)` APIs. Keep measurement definitions in the monitor and decision logic inside policy modules; do not infer usable live-audio bandwidth from the small probe packets.

## Product behavior and data flow

### Pairing, calls, and UI

- The foreground product provides guest identity compatibility, registered accounts, invitations/pairing, contacts and presence, one-to-one call coordination, call history, microphone selection/mute, and a unified voice-message timeline.
- Both participants must explicitly enable automatic continuity for a call before it is established. Both applications must stay open in the foreground for calling, recording, delivery polling, and recovery behavior.
- The React/TypeScript interface talks through a typed service adapter to a persistent legacy runtime frame. That runtime remains the owner of `RTCPeerConnection`, streams/tracks, WebSocket signaling, recorder, handoff and delivery services. UI state remains serializable; browser media/service objects stay outside React state.
- Registered account credentials/sessions are distinct from legacy guest identities. There is no automatic guest-to-account claim endpoint; a safe peer-confirmed migration is still needed.

### Voice message states and retention

1. Recorder chunks receive stable IDs and are written to the sender's IndexedDB outbox before upload.
2. Upload is authenticated and scoped to the paired conversation; the server enforces a 192 KiB maximum per chunk and idempotency by message ID/content digest.
3. **Accepted** means stored by the server. Transient failures retry with bounded backoff; the sender can retry manually.
4. The recipient retrieves messages, stores them locally, and acknowledges. **Delivered** means saved on the recipient device and acknowledged; it does not mean heard.
5. Server voice data expires after seven days. Expiration cleanup is lazy. Local browser data can be evicted, and an unfinalized recorder buffer can be lost if the process ends abruptly.

MediaRecorder is stopped/restarted around chunk boundaries and transitions. There may be gaps; AVCP does not claim seamless audio. Server acceptance, recipient delivery, and local playback are separate events.

### Persistence modes

| Data | With `DATABASE_URL` | Without `DATABASE_URL` |
| --- | --- | --- |
| Registered accounts, password hashes, verification/reset tokens, sessions | PostgreSQL | Account endpoints unavailable; PostgreSQL required |
| Product identities, pairings/invitations, completed call history | PostgreSQL repositories | Local JSON repository (`server/data.json`) |
| Voice message metadata | PostgreSQL repository | Local metadata index |
| Voice audio bytes | Files under `AVCP_VOICE_DIR` | Files under `server/voice-messages/` by default |
| Active calls, WebSocket presence, signaling rooms | In process memory | In process memory |
| Sender outbox / recipient cache | Browser IndexedDB | Browser IndexedDB |

The server is single-instance: active call state and sockets are not shared across processes. Do not switch from PostgreSQL back to stale JSON after PostgreSQL writes have begun. Follow the [product-data migration guide](voice-continuity/docs/product-data-postgres.md) for preflight, backup, import and cutover rules.

## Security and operational policies

- Account passwords are validated at 12–128 characters and hashed with Node `scrypt`. Random verification, reset, and session tokens are stored as SHA-256 hashes in PostgreSQL; verification/reset tokens expire, and sessions are revocable with a 30-day lifetime.
- Authenticated browser sessions use opaque `HttpOnly`, `SameSite=Strict` cookies; production cookies are `Secure`. The legacy call runtime does not receive account passwords or session tokens.
- Product REST routes and voice operations enforce authenticated identity and conversation/participant authorization. Voice upload size is capped at 192 KiB per chunk; stable message IDs and content digests prevent conflicting duplicate writes.
- Email verification and password reset require configured SMTP. Production should use HTTPS and validated PostgreSQL TLS. Guest identities default to disabled in production unless explicitly enabled.
- Optional `AVCP_ALLOW_LEGACY_RESEARCH_ROOMS=true` exposes unauthenticated legacy research rooms in production; leave unset unless that exception is intentionally required. Local research/guest behavior is configurable.
- Voice audio is stored as local files, not encrypted-at-rest or replicated by this prototype. Seven-day expiry is not a backup or retention guarantee. Secure and back up the host storage as sensitive data.
- A public development tunnel exposes the app origin. Use HTTPS, keep the tunnel URL private, use trusted devices, and stop the tunnel when finished. A changing Quick Tunnel hostname changes the browser origin and can make local guest credentials/IndexedDB unavailable under the new origin.
- The media topology is peer-to-peer when direct ICE connectivity succeeds. No TURN service, production deployment, multi-instance coordination, background calling, push notifications, or native mobile call integration is implemented.

## Repository map

```text
Adaptive-Voice-Continuity-Platform/
├── README.md
└── voice-continuity/
    ├── package.json                 Node scripts and dependencies
    ├── vite.config.mts               React/Vite foundation build and dev proxies
    ├── client/
    │   ├── src/                      React + TypeScript product UI and typed bridge
    │   ├── app.js                    Legacy WebRTC/research runtime entry
    │   ├── monitor.js                getStats sampling; networkStats v1
    │   ├── probe.js                  Low-rate directional WebRTC data-channel probes
    │   ├── engine.js                 Policy selection/history/decision validation
    │   ├── policies/                 P1, P2, P3 implementations
    │   ├── handoff.js                Applied LIVE/ASYNC media transitions
    │   ├── async-recorder.js         Recorder chunking
    │   ├── voice-store.js             IndexedDB outbox/inbox persistence
    │   ├── voice-delivery.js          Authenticated upload, retry, fetch, receipt
    │   ├── decision-log.js            Research decision export
    │   └── simulator.js               Replayable simulated policy inputs (dry-run)
    ├── server/
    │   ├── server.js                  HTTP/API + WebSocket signaling/call lifecycle
    │   ├── account-auth.js            Registration, verification, sessions, reset
    │   ├── product.js                 JSON product repository
    │   ├── postgres-product.js        PostgreSQL product repository
    │   ├── voice-store.js              File-backed voice metadata/audio repository
    │   ├── postgres-voice-store.js     PostgreSQL metadata + file audio repository
    │   └── migrations/                 Versioned account and product schemas
    ├── test/                           Node automated test suite
    └── docs/                            Milestones, architecture, policy and test records
```

## Run locally

Requirements: a current Node.js runtime, npm, and a modern browser with microphone access. From the application directory:

```powershell
cd voice-continuity
npm install
npm start
```

Open `http://localhost:3000` in two browsers, grant microphone permission, create or sign into profiles, pair the participants, and place a call. Use headphones to avoid feedback. The recipient must have AVCP open and connected to receive a call.

For Android/device testing, expose the local server over a secure HTTPS development tunnel, for example:

```powershell
cloudflared tunnel --url http://localhost:3000
```

Open the printed HTTPS origin on the device. The tunnel carries page/API/signaling traffic; WebRTC audio and probes attempt a direct ICE path. Without TURN, some networks/NATs will not connect. For continuity testing, keep both apps foregrounded, choose a policy, and enable continuity on both call screens. Use actual network impairment for network-driven evidence; the simulator only checks policy behavior.

### PostgreSQL and email (optional for account/product persistence)

The account endpoints require PostgreSQL and SMTP for verification/reset email. Set `DATABASE_URL`, `APP_BASE_URL`, SMTP settings, and any desired `AVCP_*` settings in the server environment, then run:

```powershell
npm run db:migrate
npm start
```

See [account and PostgreSQL setup](voice-continuity/docs/account-auth-postgres.md) for local PostgreSQL/Mailpit examples, environment variables, and security boundaries. To import legacy product JSON/files into PostgreSQL, use the guarded procedure in [product-data-postgres.md](voice-continuity/docs/product-data-postgres.md).

### Build and automated checks

```powershell
npm run build:foundation
npm test
```

The test command builds the React/TypeScript foundation before running Node tests. Automated tests do not verify microphone permissions, browser throttling, physical-device WebRTC, real network impairment, or end-to-end continuity on every device.

## Evaluation and evidence

- Preserve per-sample measurements, source (`real` or `simulated`), policy parameters, decision reasons, proposed modes, and applied handoff events in exports.
- Keep simulator/dry-run evidence separate from real network measurements.
- Apply impairment to the WebRTC path when evaluating media policy; browser HTTP throttling alone may not shape WebRTC UDP traffic. Confirm the impairment is visible in the recorded measurements.
- Compare policies with repeatable paired runs and report setup, browser/device/network, timings, anomalies, and failures. The current nine-run P1/P2/P3 comparison is descriptive; broader independent repeats and stronger control evidence are required before comparative claims.
- Probe packets are intentionally tiny. RTT/loss from the probe indicate path behavior, not available speech bandwidth or intelligibility.
- A successful `replaceTrack` handoff demonstrates a local media-track transition, not continuous conversation, recipient receipt, or production reliability.

## Known limitations and next work

- TURN, robust ICE restart, mobile-data coverage, browser/device breadth, and production deployment/operations remain future work.
- Foreground app presence is required. Background calling, push notifications, and native mobile call behavior are not implemented; mobile/browser throttling can distort monitoring and delay delivery.
- Chunk boundaries can introduce recording gaps; IndexedDB may be evicted, and abrupt termination may lose an unfinalized buffer.
- Audio bytes remain filesystem-backed even when PostgreSQL is enabled. The server is single-instance and not production-grade encrypted, replicated storage.
- Registered accounts are implemented, but account/pairing data migration and safe peer-confirmed legacy guest-data claim remain operational/product work. SMTP and production recovery paths need deployment testing.
- The 22 November EXP-01 is one physical-device run. Exports corroborate handoffs and 41 chunk delivery acknowledgements, but no playback receipt exists, impairment controls were not independently captured, and there is no repeatability evidence. Add playback/impairment telemetry and repeat across controlled networks and devices.
- Evaluate P2/P3 adaptive boundary and persistence stability more broadly before making performance or superiority claims.

## Project records

- [Physical-device automatic continuity test — 22 Nov 2026](voice-continuity/docs/physical-device-automatic-continuity-test-2026-11-22.md)
- [EXP-01 controlled directional packet-loss report — 22 Nov 2026](voice-continuity/docs/experiments/AVCP-EXP-01-controlled-directional-packet-loss.md) — detailed analysis of two exports from the controlled Android-to-Windows run; supersedes the earlier note's limited interpretation for that run.
- [Automatic voice continuity milestone — 18 Nov 2026](voice-continuity/docs/automatic-voice-continuity-milestone-2026-11-18.md)
- [Foreground calling milestone — 18 Nov 2026](voice-continuity/docs/foreground-calling-milestone-2026-11-18.md)
- [Controlled P1/P2/P3 comparison — 17–18 Nov 2026](voice-continuity/docs/phase2a-policy-comparison-2026-11-17.txt)
- [Account authentication and PostgreSQL foundation](voice-continuity/docs/account-auth-postgres.md)
- [Product data in PostgreSQL: import/cutover](voice-continuity/docs/product-data-postgres.md)
- [Frontend foundation and runtime boundary](voice-continuity/docs/frontend-foundation.md)
- [Phase 1 baseline handoff](voice-continuity/docs/phase1-handoff.txt)
- [Phase 2a architecture/design](voice-continuity/docs/phase2a-design.txt) and [addendum](voice-continuity/docs/phase2a-addendum.txt)
- [Phase 2a verification](voice-continuity/docs/phase2a-verification-2026-11-13.txt), [controlled degradation plan](voice-continuity/docs/phase2a-controlled-degradation-plan.txt), and [shaped-test record](voice-continuity/docs/phase2a-shaped-test-2026-11-14.txt)
- [Phase 2b recorder milestone](voice-continuity/docs/phase2b-local-recorder-2026-11-15.txt) and [transfer prototype/report](voice-continuity/docs/phase2b-transfer-2026-11-15.txt)

---
