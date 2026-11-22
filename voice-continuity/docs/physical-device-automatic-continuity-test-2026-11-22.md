# AVCP Physical-Device Automatic Continuity Test

**Test date:** 22 November 2026  
**Devices:** Windows laptop and Android phone  
**Result:** User-reported successful automatic voice continuity from Android to desktop during a call.

## Observed result

The laptop and Android phone were paired and in a live call. During the call, network degradation on the Android side triggered automatic LIVE-to-ASYNC handoffs. AVCP recorded voice from the call on the phone, divided it into voice chunks, sent the chunks automatically, and the desktop received them during the call. The desktop user confirmed that the received audio contained the phone participant's voice from the call itself.

The desktop conversation view subsequently showed three received voice notes from the phone contact, with displayed durations of approximately 2, 3 and 3 seconds and the status **Saved on this device**. This is consistent with chunked automatic voice continuity. The desktop display indicates that those items were saved on the recipient device; the sender's exports alone do not establish that result.

## Decision-log evidence

The Android export, `avc-switches-2026-11-22T14-50-50-910Z.json`, contains nine successful runtime handoffs: five to ASYNC and four back to LIVE. Each applied transition includes the handoff-pending, `replaceTrack` start/completion, handoff-applied and transition-applied events.

The laptop export, `avc-switches-2026-11-22T14-51-41-974Z.json`, contains no policy switch. It records a maximum probe `lossRoundTrip` of 0.20, while `lossFwd` remains zero. The selected P1 policy uses `lossFwd` while the probe is healthy and uses median RTT where available. The logged policy measurements therefore did not reach P1's configured degradation threshold on the laptop. This explains why the desktop did not independently transition in that session.

The exports do not contain recorder-start, chunk-persistence or delivery events. Those omissions mean the exports alone cannot prove the recording/delivery path. The reported physical observation and the recipient conversation view establish that voice chunks were sent and received in this test; the logs corroborate the Android mode handoffs only. This report records a single device-pair test and does not establish gapless audio, universal Android behavior, or production reliability.

## Mute behavior correction

The call runtime previously applied a mute request only to microphone tracks that already existed. A request made while the browser was still acquiring microphone permission could update the UI state while leaving the subsequently created track enabled. The product and legacy call controls also maintained separate button state.

The call runtime now applies the current mute state to every microphone track immediately after acquisition, before it is attached to the WebRTC sender. The React and legacy call buttons now update the same product mute state and keep their labels synchronized. Microphone track replacement already applies the current mute state through the audio-device controller.

## Follow-up physical test

1. Start a call and press Mute while the browser is still requesting microphone access. Confirm the UI says Unmute and the acquired track reports `enabled: false` in Research diagnostics.
2. Unmute and confirm the track reports `enabled: true` and the other participant hears audio.
3. Repeat after refreshing/rejoining a call and after switching the microphone.
4. During a call, trigger Android degradation and recovery. Confirm automatic notes are saved on the desktop and compare this with a fresh export containing handoff, recorder, chunk-queue and delivery events.

The mute correction has not yet been physically verified. Automated test results are not included in this report.
