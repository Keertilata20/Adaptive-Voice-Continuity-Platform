// P1: persistence and hysteresis threshold policy. All thresholds live here.
(function () {
  'use strict';

  var AVC = (window.AVC = window.AVC || {});
  AVC.policies = AVC.policies || {};

  var PARAMS = Object.freeze({
    lossThreshold: 0.05,
    rttThresholdMs: 300,
    probeStaleMs: 1500,
    recoveryLossThreshold: 0.02,
    recoveryRttThresholdMs: 200,
    degradeSamples: 3,
    recoverSamples: 5
  });
  var mode = 'LIVE';
  var degradedStreak = 0;
  var recoveredStreak = 0;

  function reset(initialMode) {
    mode = initialMode === 'ASYNC' ? 'ASYNC' : 'LIVE';
    degradedStreak = 0;
    recoveredStreak = 0;
  }

  function getMode(networkStats, history) {
    // Probes keep measuring when audio stops. Before probes are open, use only
    // fresh RTCP; missing/stale measurements preserve the current proposal.
    var loss = null;
    var rtt = null;
    if (networkStats && networkStats.probe && networkStats.probe.open) {
      var probe = networkStats.probe;
      if (typeof probe.sinceEchoMs === 'number' && probe.sinceEchoMs > PARAMS.probeStaleMs) {
        // Echo silence is evidence only when the timeout window also records
        // missing round trips; this catches outages without using stale RTT.
        loss = probe.lossRoundTrip;
      } else {
        loss = probe.lossFwd;
        rtt = probe.rttMedianMs !== null ? probe.rttMedianMs : probe.rttMs;
      }
    } else {
      var rtcp = networkStats && networkStats.rtcp;
      if (!rtcp || !rtcp.fresh) {
        degradedStreak = 0;
        recoveredStreak = 0;
        return mode;
      }
      loss = rtcp.fractionLost;
      rtt = rtcp.rttMs;
    }

    var hasLoss = typeof loss === 'number' && isFinite(loss);
    var hasRtt = typeof rtt === 'number' && isFinite(rtt);
    if (!hasLoss && !hasRtt) {
      degradedStreak = 0;
      recoveredStreak = 0;
      return mode;
    }

    var degraded = (hasLoss && loss >= PARAMS.lossThreshold) ||
      (hasRtt && rtt >= PARAMS.rttThresholdMs);
    var recovered = (hasLoss || hasRtt) &&
      (!hasLoss || loss < PARAMS.recoveryLossThreshold) &&
      (!hasRtt || rtt < PARAMS.recoveryRttThresholdMs);

    if (mode === 'LIVE') {
      recoveredStreak = 0;
      degradedStreak = degraded ? degradedStreak + 1 : 0;
      if (degradedStreak >= PARAMS.degradeSamples) {
        mode = 'ASYNC';
        degradedStreak = 0;
      }
    } else {
      degradedStreak = 0;
      recoveredStreak = recovered ? recoveredStreak + 1 : 0;
      if (recoveredStreak >= PARAMS.recoverSamples) {
        mode = 'LIVE';
        recoveredStreak = 0;
      }
    }
    return mode;
  }

  AVC.policies['p1-naive'] = {
    name: 'P1 threshold with persistence and hysteresis',
    params: PARAMS,
    getMode: getMode,
    reset: reset
  };
})();
