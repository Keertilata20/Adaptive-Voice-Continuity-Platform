# Automatic Voice Continuity Milestone

**Date:** 18 November 2026
**Status:** Implemented with automated verification; new feature has not yet been verified on two physical devices.

## Product behavior

Automatic voice continuity is integrated into the foreground product call. Both participants must opt in for a call. Real WebRTC monitor measurements are evaluated by the selected P1, P2, or P3 policy. Simulated measurements remain dry-run. Policy proposals and successfully applied sender modes remain distinct.

After a real ASYNC proposal is accepted by the handoff controller and `RTCRtpSender.replaceTrack(null)` succeeds, the sender's microphone is recorded in short MediaRecorder chunks. When policy recovers to LIVE, AVCP stops the recorder, waits for the final chunk to be stored in the sender's IndexedDB outbox, and then restores the microphone track. A failed transition does not get reported as applied; the continuity safety path attempts to recover the LIVE track.

Each chunk is assigned a stable ID and persisted locally before upload. Authenticated HTTP uploads are scoped to the paired conversation, capped at 192 KiB, and idempotent by message ID and content digest. The server stores audio and metadata on disk. Senders retry transient errors with bounded exponential backoff and can retry failed messages manually. The recipient periodically downloads available messages, saves them locally, then acknowledges delivery. Server acceptance means stored by the server; delivered means saved on the recipient device and acknowledged. These states are shown separately in the product conversation.

The existing research interface, P1/P2/P3 modules, manual recorder, and manual transient transfer remain available.

## Run and exercise

From `voice-continuity`:

```powershell
npm install
npm start
```

Use `http://localhost:3000` for desktop browsers. For Android, expose the server with a secure HTTPS development tunnel, such as `cloudflared tunnel --url http://localhost:3000`, then open its URL on the phone. Pair the devices, keep both AVCP tabs foregrounded, select a policy using `?policy=p1-naive`, `?policy=p2-dam`, or `?policy=p3-trend`, and check automatic continuity consent on both sides of the call.

During a call, induce actual network impairment on one endpoint with a controlled network shaper. Observe the per-direction policy proposal, applied mode, and recording indicator. Restore network conditions and verify the LIVE transition, final chunk, and eventual delivery status. Do not use simulated measurements to claim a real network transition.

## Automated verification

Run `npm test` from `voice-continuity`. The suite currently passes 31 tests, including handoff ordering and failure behavior, final-chunk durability, bounded retry/accepted-vs-delivered queue behavior, persistent server storage, duplicate protection, receiver authorization, inbox retrieval while disconnected, and existing call signaling.

Automated tests do not establish physical-device microphone behavior or end-to-end network-driven continuity. The new automatic continuity path remains to be verified on two real devices.

## Limitations

- MediaRecorder is stopped and restarted at chunk boundaries and transitions. There can be gaps; AVCP does not promise seamless audio.
- Recording and receipt polling require the app to remain open in the foreground. Background calling and push notifications are not implemented.
- Browser support and recording permissions vary. Automatic continuity requires secure-context microphone support, MediaRecorder, and usable IndexedDB. A local storage preflight prevents opting into the feature when IndexedDB is unavailable.
- IndexedDB can be evicted by the browser/device. An unfinalized recorder buffer can be lost on abrupt process termination before the next chunk is finalized.
- Server voice data is stored as local files with seven-day retention and lazy expiry. This is prototype storage, not a production encrypted or replicated message service.
- There is no TURN service or ICE restart. A successful policy switch only pauses/restores the local sender track; it does not guarantee that voice chunks can reach the server or recipient.
- Foreground calling and continuity have not been newly tested across two physical devices for this milestone.
