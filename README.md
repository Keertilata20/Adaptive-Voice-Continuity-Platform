# Adaptive Voice Continuity Platform

A browser-to-phone voice communication prototype for weak, unstable, and intermittent networks. The goal is to keep one conversation usable by moving between live WebRTC audio and asynchronous voice messages when the live media path degrades, then returning to live audio when it recovers.

The project began with a real connectivity failure: after losing access to a phone, the low-bandwidth ways of reaching someone did not work reliably. This project explores whether a voice conversation can continue when a real-time call becomes unreliable but small data transfers still get through.

## Project goal

Build and demonstrate a working end-to-end system this semester, then evaluate how alternative transition policies behave under repeatable network conditions.

The central research contribution is the implementation and comparison of pluggable transition policies in a working modern platform. The project does not claim to have invented switching between live and asynchronous voice; related ideas and prior work are discussed in the project synopsis.

## Current status

| Area | Status |
| --- | --- |
| Two-party WebRTC audio call | Implemented; tested between two browser windows and between a laptop and Android phone over a secure tunnel on the same Wi-Fi |
| WebRTC network monitor | Implemented; samples `getStats()` once per second and emits `networkStats v1` |
| Monitor verification tools | Implemented; shows raw RTCP measurements, freshness/cadence information, and a downloadable/copyable verification report |
| Manual send-track check | Implemented as a development control using `replaceTrack(null)` and restoring the microphone track |
| Decision engine and decision log | Implemented; selects a policy, keeps up to 60 prior samples, validates proposals, and records per-sample inputs, decisions, reasons, and policy parameters |
| P1 threshold policy | Complete; threshold decisions use 3 consecutive degraded samples for ASYNC and 5 recovered samples for LIVE, with separate recovery thresholds |
| P1 automatic live/async handoff | Complete; the real-measurement LIVE → ASYNC → LIVE media handoff was demonstrated under controlled WebRTC impairment on 2026-11-17 |
| Mode controller and peer announcements | Implemented; applied mode is announced after successful local media-track changes; simulated policy proposals remain dry-run |
| Manual async voice recording and transfer | User passed desktop–desktop and bidirectional desktop–Android scenarios, stable IDs/deduplication, delayed ACK/retries, and receiver disconnection. A 2026-11-16 run with DevTools loss/latency profiles delivered successfully, but whether those profiles impaired the WebSocket transfer path is unverified. |
| Policy input simulator and decision log | Implemented and sequence-verified; replayable degrade/recover sequence produced the expected log-only transitions; downloadable JSON is tagged with real/simulated input source |
| Probe data channel for recovery measurements | Implemented as a 5 Hz unordered, zero-retransmit WebRTC channel; passed desktop–desktop and desktop–Android pause/resume checks on the same Wi-Fi; P1 uses it while open |
| P2 DAM-style adaptive policy | Implemented as a separate module; automated tests pass; its three paired real-measurement runs are included in the comparative report; adaptive-boundary and persistence stability still need broader evaluation |
| P3 trend-based adaptive policy | Implemented and automated-tested; its three paired real-measurement runs are included in the comparative report; broader evaluation remains |
| Automatic network-aware voice continuity | Implemented in the product call path behind per-call consent from both participants; real WebRTC measurements drive P1/P2/P3 and applied send mode is tracked separately |
| Persistent voice queue and delivery status | IndexedDB sender/receiver queue, authenticated idempotent server acceptance, reconnect retry, and recipient-device delivery acknowledgement are implemented |
| Unified conversation thread | Product interface shows voice notes and queued, sending, accepted, delivered, failed, and expired states alongside playback and retry/delete actions |
| Controlled network degradation testing | WebRTC shaped observations exist; manual transfer under DevTools 10% loss and 200 ms profiles succeeded, but profile effect on the WebSocket transfer path is unverified; controlled transfer impairment testing remains pending |
| Comparative policy evaluation | Nine paired P1/P2/P3 browser-run exports are documented with per-export timings; descriptive evidence only, with no statistical superiority claim |
| Foreground product experience | Product home, persistent guest profile, expiring/revocable pairing codes, contacts/presence, call history, incoming/outgoing call flow, active-call mute and microphone selection are implemented around the existing WebRTC client; foreground one-to-one calls were verified on a laptop and Android phone on 2026-11-18 |
| Product call coordination | Authenticated WebSocket presence and server-coordinated ringing/accept/reject/busy/cancel/missed/end lifecycle are implemented and verified on two physical devices; calls require both apps open |
| Product service persistence | Guest identities, pair relationships, and invitations persist in a local JSON store; call state and presence remain in memory |
| Registered account foundation | Email/password registration, email verification, reset, revocable HttpOnly sessions, and versioned PostgreSQL account schema are implemented; registered account identities are stable across devices on the same server. Pairing, call-history and voice metadata still use their legacy file stores. |
| PWA shell | Install manifest, app icon, and cached foreground shell are added; offline calling is not supported |

P1/P2/P3 apply real-source proposals to the local outgoing WebRTC audio track. In a consented product call, a successful ASYNC handoff starts microphone recording and durable chunking; a LIVE return waits for the current chunk to be stored locally before restoring the microphone. Simulated proposals remain dry-run, and manual research recording/transfer controls remain available. This is foreground prototype behavior and does not promise seamless audio.

## Planned system

1. Verify automatic continuity between physical devices under controlled real-network degradation and recovery for P1/P2/P3.
2. Improve TURN/ICE recovery and test on mobile data and varied networks.
3. Review the nine-run descriptive comparison, retain its evidence caveats, and conduct broader repeats before making comparative performance claims.
4. Move pairing, conversation, call-history and voice-message metadata to PostgreSQL and implement a peer-confirmed legacy guest-data claim flow before beta.

The P1 end-to-end handoff milestone is complete. Real-browser P2/P3 handoff runs and a nine-run paired P1/P2/P3 comparison are documented. The comparison is descriptive; broader independent trials and stronger control evidence are still needed before making comparative performance or superiority claims.

## Repository layout

```text
Adaptive-Voice-Continuity-Platform/
  README.md
  voice-continuity/
    client/
      index.html       Prototype UI and development verification controls
      app.js           WebRTC call, monitor, and log-only policy wiring
      monitor.js       Measurement-only network monitor; networkStats v1
      probe.js         Bidirectional low-rate data-channel measurements
      engine.js        Policy selection, history, and decision validation
      modes.js         Log-only mode state and peer announcements
      async-recorder.js Manual MediaRecorder chunking for local playback/download
      voice-store.js    IndexedDB persistence for automatic conversation voice
      voice-delivery.js Persistent, retrying authenticated voice-message delivery
      transfer-log.js  Metadata-only transfer diagnostics export and phase markers
      simulator.js     Real/simulated policy input and replayable profiles
      decision-log.js  Downloadable session and policy-transition JSON
      policies/
        p1-naive.js     Threshold policy with persistence and hysteresis
        p2-dam.js       DAM-style adaptive hysteresis policy
        p3-trend.js     Robust trend-based adaptive policy
    server/
      server.js        Static HTTP server, signaling relay, and transient voice-chunk relay
      product.js       Guest identity, pairing, and invitation persistence
      voice-store.js   Idempotent file-backed voice-message store
    docs/
      phase1-handoff.txt
      phase2a-design.txt
      phase2a-addendum.txt
      foreground-calling-milestone-2026-11-18.md
```

`phase1-handoff.txt` records the original baseline and device test notes. The Phase 2 design notes describe decisions and planned work; where the addendum differs from the design note, the addendum takes precedence. This README summarizes the current code state and is intended to be kept current as implementation progresses.

## Run the current prototype

From the `voice-continuity` directory:

```powershell
npm install
npm start
```

Registered accounts require PostgreSQL and SMTP configuration. See [`voice-continuity/docs/account-auth-postgres.md`](voice-continuity/docs/account-auth-postgres.md) for local PostgreSQL/Mailpit setup, migration commands, and security boundaries. Local guest mode remains available; production disables guest identities by default.

Open `http://localhost:3000` in two browsers. Create a display name on each device, create an invitation on one, and enter its code on the other. Select the paired person and call; the recipient must have AVCP open to receive the incoming call. Use headphones to reduce feedback. The monitor starts after the WebRTC connection reaches `connected`.

The product interface is foreground-only. The research and verification controls remain in the page's “Research and diagnostics” section. To run the legacy room-based research path, open that section and use its room controls. Product pairing data is stored in `voice-continuity/server/data.json` and is excluded from git.

To test from a phone, serve the page over HTTPS. One documented option is a Cloudflare quick tunnel:

```powershell
cloudflared tunnel --url http://localhost:3000
```

Open the printed HTTPS URL on the phone and join the same room. The tunnel carries the web page and signaling; WebRTC audio travels directly between peers. The current setup has STUN but no TURN relay, so some NATs or networks may prevent the live media path from connecting.

For product continuity, both participants must check **Enable automatic voice continuity for this call** before the call is established. The call uses the selected policy (`?policy=p1-naive`, `?policy=p2-dam`, or `?policy=p3-trend`). Induce real network impairment on one device and watch the call’s per-direction mode and recording indicator. When the receiver comes back online, queued messages transfer in the foreground. Do not use the simulator as evidence of actual network-driven continuity.

Run automated checks from `voice-continuity` with `npm test` (31 tests). The HTTP/WebSocket integration test needs loopback access. These tests do not verify browser microphone permission, physical-device WebRTC behavior, or a real two-device continuity transition.

Select a policy with the `policy` query parameter, for example `?policy=p2-dam` or `?policy=p3-trend`; P1 remains the default. P2 and P3 parameters are configurable through `AVC.policies['p2-dam'].configure({...})` and `AVC.policies['p3-trend'].configure({...})` in the page's developer console. Simulated samples remain dry-run and are tagged as such in the downloadable decision log.

## Current limitations

- The live media path has been verified on the same Wi-Fi, not across mobile data or a broad range of networks.
- The automatic continuity feature has automated test coverage but has not yet been verified end to end on two physical devices. Chunking restarts MediaRecorder and creates recording boundaries/gaps; audio is not seamless.
- Recording and delivery require a foreground open app. Background calls, push notifications, TURN, ICE restart, and production deployment are not implemented. Browser background throttling and IndexedDB eviction can affect recovery and pending data.
- Voice message audio and metadata are stored in local server files for up to seven days (lazy retention cleanup); this prototype does not provide production-grade encryption-at-rest or multi-server durability.
- Registered accounts now have email verification and password reset, but email delivery and recovery operations still require production configuration and testing. Legacy guest identity remains in browser local storage and the server JSON file; clearing browser data loses that guest credential.
- Incoming calls require the recipient's app to be open and connected. Mobile background calling, push notifications, and native calling behavior are not implemented.
- Call history is local to the browser. Pairing and voice messages persist in local files; live call state and presence are in memory.
- Probe messages are intentionally small. They help detect delay, packet loss, and outages but do not prove that the path can carry usable live audio bandwidth.
- The server keeps rooms in memory and is intended for a two-peer prototype, not production use.
- Browser/device coverage is limited; the latest phone probe check used Chrome on Android. Keep both clients visible during monitor experiments because background tabs and phone screen locking can throttle activity.
- Simulated or injected degradation can help validate policy logic, but it is not evidence of performance under real network shaping. The evaluation method still needs to be verified and documented.

## Development notes

- App code is in `voice-continuity/`; start the server from that directory.
- The app uses plain browser scripts and Node.js with the `ws` WebSocket package; there is no bundler.
- `networkStats v1` is the current measurement contract. Any incompatible shape change should be versioned rather than silently changing existing fields.
- Keep measurement code separate from policy decisions so policies can be swapped without rewriting the calling or delivery paths.
- Keep simulated runs clearly identified and separate from real-network measurements.

## Project documents

- [Foreground calling milestone report — 2026-11-18](voice-continuity/docs/foreground-calling-milestone-2026-11-18.md) — laptop and Android real-device verification and remaining product work.
- [Automatic voice continuity milestone — 2026-11-18](voice-continuity/docs/automatic-voice-continuity-milestone-2026-11-18.md) — architecture, run and device-test procedure, automated verification, and current limitations.

- [Phase 1 handoff](voice-continuity/docs/phase1-handoff.txt) — baseline implementation, test record, run instructions, and known constraints.
- [Phase 2a design](voice-continuity/docs/phase2a-design.txt) — architecture and early design decisions.
- [Phase 2a addendum](voice-continuity/docs/phase2a-addendum.txt) — later decisions and corrections that take precedence where notes differ.
- [Controlled P1/P2/P3 comparison report — 17–18 November 2026](voice-continuity/docs/phase2a-policy-comparison-2026-11-17.txt) — nine paired runs, per-export decision and handoff timings, anomalies, method, and evidence limits.
- The Phase 2a addendum now documents P2's DAM-style adaptive hysteresis, its implementation parameters, automated test coverage, and real-browser validation procedure.
- [Phase 2a verification record — 2026-11-13](voice-continuity/docs/phase2a-verification-2026-11-13.txt) — desktop and phone probe pause/resume observations plus the replayable P1 simulator result.
- [Controlled degradation test plan](voice-continuity/docs/phase2a-controlled-degradation-plan.txt) — repeatable Chrome DevTools packet-loss and delay profiles for one shaped desktop peer.
- [Phase 2a shaped test and hysteresis record — 2026-11-14](voice-continuity/docs/phase2a-shaped-test-2026-11-14.txt) — phone–desktop impairment observations and revised P1 persistence/recovery policy.
- The Phase 2a shaped test record also documents the controlled P1 LIVE → ASYNC → LIVE experiment and the separate Room 1 manual VERIFY restoration.
- [Phase 2b local recorder milestone — 2026-11-15](voice-continuity/docs/phase2b-local-recorder-2026-11-15.txt) — local recording scope and cross-device / long-session verification results.
- [Phase 2b transfer prototype — 2026-11-15, reliability refinement and manual test report — 2026-11-16](voice-continuity/docs/phase2b-transfer-2026-11-15.txt) — stable chunk identity, deduplication, delivery status semantics, and user-reported verification outcomes.
- The 2026-11-15 simulator and mode-announcement observations are appended to the Phase 2a shaped test record.
