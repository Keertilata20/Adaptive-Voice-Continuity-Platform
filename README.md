# Adaptive Voice Continuity Platform for Degraded and Intermittent Networks

> *A Pluggable Transition-Policy Architecture and Comparative Evaluation of Network-Aware Live/Asynchronous Voice Switching*

A continuity layer over a conventional WebRTC voice system that monitors real-time connection statistics, detects sustained network degradation using a hysteresis-based decision policy, switches communication to a chunked store-and-forward voice path, and returns to live communication when connectivity recovers.

## Objectives

-	To design and implement a complete, working voice-continuity platform, spanning a browser client and a mobile web client, that automatically transitions between live WebRTC voice and asynchronous, retried, store-and-forward voice messaging while preserving a single conversation thread.
-	To implement the mode-switching logic as a pluggable decision-engine interface (getMode(networkStats) → LIVE | ASYNC), so that alternative transition policies can be substituted without modifying the rest of the platform.
-	To implement at least three transition-policy variants behind this interface — a naive instantaneous threshold, a DAM-style hysteresis policy, and a trend-based policy — with a fourth variant (thresholds retuned on self-collected real network traces) attempted only if the schedule allows.
-	To build a reproducible, scriptable network-degradation test harness, freeze the completed platform as an experimental instrument, and use it to compare the implemented policy variants on unnecessary switching, transition latency, delivery delay, and stability, under identical conditions.
-	To collect an informal, time-boxed, secondary indication of perceived conversational continuity from a small pilot group, explicitly treated as indicative bonus evidence rather than a statistically powered study.
