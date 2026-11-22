# AVCP EXP-01: Controlled Directional Packet Loss

**Experiment date:** 22 November 2026  
**Call ID:** `23449d9dd182af3775ea98d9964fa514`  
**Result:** Successful single physical-device run, supported by two real-measurement exports and the operator's reported desktop playback.

## 1. Objective and research question

EXP-01 evaluated whether AVCP's corrected P1 policy and voice-continuity runtime responded to directional network degradation during a real call. The questions were whether P1 would use fresh forward-direction probe loss, wait for three qualifying samples before applying LIVE → ASYNC, deliver voice chunks to the other device, and wait for five qualifying healthy samples before applying ASYNC → LIVE.

Expected P1 behavior was:

1. Use fresh directional `lossFwd` and probe RTT measurements.
2. Propose ASYNC only after three consecutive degradation samples (loss at least 5% or RTT at least 300 ms).
3. Apply the handoff only after the runtime successfully replaces the WebRTC sender track, then start automatic recording when consent and storage are ready.
4. Return to LIVE only after five consecutive recovery samples (loss below 2% and RTT below 200 ms).

## 2. Devices, topology and setup

- **Windows:** laptop running AVCP in Brave (Chromium 158 user-agent in the export).
- **Android:** phone running AVCP in Chrome Mobile 156 user-agent, using the Cloudflare Tunnel origin.
- Both devices were on the same Android mobile hotspot and paired in a foreground WebRTC call.
- Call ID in both exports: `23449d9dd182af3775ea98d9964fa514`.
- Conversation ID in both exports: `70059e1340876882eb9b0c821b4fa160214ccb2ddf0bc258eb0fee8e6e53b1a8`.
- The two exports identify separate sessions but share the call ID and conversation ID. They contain 663 Android events and 497 Windows events; neither export reports dropped events.

The supplied experiment notes report that the selected ICE pair immediately before the experiment was:

| Endpoint | Host candidate | UDP port |
|---|---|---:|
| Android | `2409:40e4:123c:2c4f::52` | 35880 |
| Windows | `2409:40e4:123c:2c4f:91d4:a605:6f0c:5b8f` | 52719 |

The notes report UDP host candidates and a nominated, writable, successful pair. The decision-log exports do not contain candidate-pair fields, so these details are attributed to the supplied setup notes rather than independently verified from the JSON. The supplied baseline RTT was approximately 7 ms; Android's pre-trigger decision samples had a median probe RTT of 7.1 ms (range 6.1–20.7 ms over 250 samples).

### Intended impairment

The intended Clumsy setup was **10% packet drop, inbound enabled, outbound disabled**, targeting Android → Windows. No Clumsy configuration screenshot or equivalent configuration export was supplied. Therefore the active filter, percentage and checkbox state are **not independently verified**. The observed directional measurements are consistent with the intended setup, but do not prove its exact configuration.

## 3. P1 configuration and measurement meaning

Both JSON sessions identify P1, real statistics, no simulator script, and the same parameters:

| Parameter | Value |
|---|---:|
| Forward-loss degradation threshold | 5% |
| RTT degradation threshold | 300 ms |
| Degradation persistence | 3 samples |
| Recovery-loss threshold | 2% |
| Recovery-RTT threshold | 200 ms |
| Recovery persistence | 5 samples |
| Stale-probe threshold | 1,500 ms |

Every decision in both files reports `statsSource: real`; both sessions list only `real` in `statsSources`, and the per-decision `scriptId` is null. The session metadata also says `simulator.source: real`. The preset values alongside that metadata are not treated as measurements in this analysis.

`lossFwd` is the probe's estimate of packet loss in the probe's sending direction, based on the receiver's sequence receipts. `lossRoundTrip` counts probes that did not complete the echo round trip before timeout. It is not directional loss and is not interchangeable with `lossFwd` or RTCP packet loss. This distinction matters here: the policy transition used `measurementSource: probe` while the probe echo was fresh, so it did not use the stale-probe `lossRoundTrip` fallback that had been removed from P1.

## 4. Degradation and LIVE → ASYNC evidence

Android's decision samples immediately before the transition were:

| Tick | UTC time | `lossFwd` | Median RTT | Degradation streak | Result |
|---:|---|---:|---:|---:|---|
| 251 | 17:49:02.213Z | 4% | 7.3 ms | 0 | Below 5% threshold |
| 252 | 17:49:03.212Z | 8% | 6.9 ms | 1 | Degradation persistence |
| 253 | 17:49:04.235Z | 12% | 6.9 ms | 2 | Degradation persistence |
| 254 | 17:49:05.216Z | 12% | 7.1 ms | satisfied | LIVE → ASYNC decision |

The switch record is timestamped **17:49:05.231Z** (22:19:05 IST), with decision ID **`policy-254-LIVE-ASYNC`** and reason `degradation-persistence-satisfied`. Its selected source was `probe`; `sinceEchoMs` was 158 ms. At that decision, `lossFwd` was 12%, `lossRoundTrip` was also 12%, and fresh RTCP reported `fractionLost` 11.328% (55 lost packets). P1's recorded decision input was the fresh probe measurement; the coincident round-trip value is not the basis for claiming forward loss.

The runtime sequence then records:

- 17:49:05.232Z — continuity outcome pending.
- 17:49:05.254Z — `handoff-applied`, ASYNC.
- 17:49:05.270Z — `automatic-recording-started`.
- 17:49:05.271Z — `automatic-recording-ready`.
- 17:49:05.272Z — `handoff-transition-applied`, ASYNC.

This is evidence of runtime handoff and recorder initialization, rather than a policy proposal alone.

Across the Android export, maximum probe values were 36% `lossFwd`, 60% `lossFwdShort`, and 32% `lossRoundTrip`. These are maxima over the export, not the values at the transition. The maximum forward loss is consistent with directional degradation; it should not be interpreted as the configured Clumsy drop rate.

## 5. Voice-message continuity

The Android export contains **41 unique locally queued chunks**, all associated with decision ID `policy-254-LIVE-ASYNC` and conversation ID `70059e1340876882eb9b0c821b4fa160214ccb2ddf0bc258eb0fee8e6e53b1a8`. IDs form a contiguous sequence from:

- First: `07a632fb-a814-4e68-819a-718126a86292-1` at 17:49:08.317Z.
- Last: `07a632fb-a814-4e68-819a-718126a86292-41` at 17:51:07.334Z.

For all 41 message IDs, the Android export records one each of `queued`, `sending`, `accepted` and `delivered`; it records no failed state. The Windows export contains the same 41 unique message IDs, with 41 acceptance and 41 delivery states. Thus the exports corroborate server acceptance and recipient delivery acknowledgements for the matching chunks.

The operator reports that the messages appeared on the Windows conversation and were successfully played. The supplied desktop screenshot shows voice-note cards marked **Saved on this device**; the Android screenshot shows the active call in voice-notes mode. These are physical observations/screenshots, not playback receipts. AVCP's exports and server acknowledgement do not record that a message was played, and this report does not claim a playback receipt.

## 6. ASYNC → LIVE recovery

Tick 371 at 17:51:02.383Z had 4% `lossFwd`, so it did not qualify for recovery. The next five samples all had 0% forward loss and RTT below 200 ms:

| Tick | UTC time | `lossFwd` | Median RTT | Recovery streak | Result |
|---:|---|---:|---:|---:|---|
| 372 | 17:51:03.729Z | 0% | 75.9 ms | 1 | Recovery persistence |
| 373 | 17:51:04.466Z | 0% | 75.9 ms | 2 | Recovery persistence |
| 374 | 17:51:05.213Z | 0% | 52.7 ms | 3 | Recovery persistence |
| 375 | 17:51:06.538Z | 0% | 48.0 ms | 4 | Recovery persistence |
| 376 | 17:51:07.253Z | 0% | 52.7 ms | 5 | ASYNC → LIVE decision |

The switch record is timestamped **17:51:07.260Z**, with decision ID **`policy-376-ASYNC-LIVE`** and reason `recovery-persistence-satisfied`. The runtime then records `handoff-applied` LIVE at 17:51:07.372Z and `handoff-transition-applied` LIVE at 17:51:07.380Z. Chunk 41 was queued at 17:51:07.334Z while the transition was finalizing, consistent with safe final-chunk handling at the recording boundary.

## 7. Android and Windows comparison

| Evidence | Android | Windows |
|---|---:|---:|
| Decision samples | 440 | 413 |
| P1 mode transitions | 2 | 0 |
| Maximum `lossFwd` | 36% | 0% |
| Maximum `lossFwdShort` | 60% | 0% |
| Maximum `lossRoundTrip` | 32% | 24% |
| Unique message IDs observed | 41 | 41 |
| Delivery states observed | 41 queued, 41 sending, 41 accepted, 41 delivered | 41 accepted, 41 delivered |

The sender-direction asymmetry matches the experiment's intended Android → Windows impairment: Android's forward probe loss crossed the P1 threshold, while Windows' forward probe loss remained zero and Windows recorded no P1 switch. Windows' 24% maximum round-trip loss is not evidence of Windows forward loss and did not produce a policy transition.

## 8. Results summary

| Objective | Result | Evidence type |
|---|---|---|
| Detect directional degradation | Met: Android `lossFwd` exceeded 5%; Windows `lossFwd` stayed at 0% | JSON decision measurements |
| Wait for three degradation samples | Met: qualifying Android samples at ticks 252–254 | JSON persistence fields |
| Apply LIVE → ASYNC | Met: correlated handoff applied and transition-applied events | JSON runtime events |
| Start automatic recording | Met: recorder started and reported ready | Android JSON events |
| Deliver voice chunks | Met: 41 matching messages accepted and acknowledged delivered | Both JSON exports |
| Return after five healthy samples | Met: recovery streak 1–5 at ticks 372–376 | JSON decision measurements |
| Confirm actual playback | Operator reports successful playback; no playback receipt exists | Physical observation, not machine receipt |
| Verify exact Clumsy filter state | Not established | No configuration screenshot/export supplied |

## 9. Limitations and threats to validity

- This is one successful controlled physical run, not a repeatability study.
- Both devices used one mobile hotspot; this was not a different-ISP, geographically distributed or general internet-path experiment.
- The intended Clumsy setup is documented from the experiment brief, but its active filter and checkbox state were not independently verified.
- The exports have `runId: null` and no impairment-start/recovery markers. The metric and policy timeline is precise, but the exact moment the operator enabled or disabled Clumsy cannot be anchored to a marker in these exports.
- The selected ICE pair and baseline description are from supplied setup notes; the JSON exports contain no candidate-pair fields.
- `lossFwd` is a directional probe measurement. It is not itself an RTCP RTP-loss counter, though RTCP at the Android transition also reported packet loss.
- Delivery acknowledgement indicates that the recipient workflow completed its save-before-ack path. It is not a playback acknowledgement.
- The source exports were inspected in the test machine's Downloads directory and were not copied into the repository. Their SHA-256 values below identify the exact files used for this report.
- The screenshots were supplied with the experiment discussion and are not bundled with this Markdown report.

## 10. Conclusion

EXP-01 provides evidence that the corrected P1 implementation used fresh directional probe loss on Android, waited for the configured three qualifying samples, and applied LIVE → ASYNC. The Android runtime started automatic recording, and both device exports show matching acceptance and delivery acknowledgement for 41 chunks. Android returned to LIVE after five consecutive qualifying recovery samples. The Windows peer did not switch because its forward-loss measurement remained zero, despite a nonzero maximum round-trip loss.

The operator's physical observation supports that the received voice notes were playable. This remains a single-run result; exact Clumsy settings were not independently captured, and the logs contain no playback receipt.

## 11. Source evidence

Original files were supplied from the test machine's Downloads directory and were not modified:

| Device | Export | SHA-256 |
|---|---|---|
| Android | `avc-switches-2026-11-22T17-52-11-617Z.json` | `5297276e749a6eb21942ee711c5ae7876bbb7b120f0f1d6bbcff274bd82a20b7` |
| Windows | `avc-switches-2026-11-22T17-51-45-664Z.json` | `464e114b5b30739e08b9e85472c2d5d10cea45df18f0f105294566440b0470f7` |
