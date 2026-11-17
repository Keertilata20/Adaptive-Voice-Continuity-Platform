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
  var diagnostics = { reason: 'not-evaluated' };

  function describe(reason, source, loss, rtt) {
    diagnostics = {
      reason: reason,
      mode: mode,
      measurementSource: source,
      measurements: { loss: loss, rttMs: rtt },
      persistence: { degradedStreak: degradedStreak, degradedRequired: PARAMS.degradeSamples,
        recoveredStreak: recoveredStreak, recoveredRequired: PARAMS.recoverSamples }
    };
  }

  function reset(initialMode) {
    mode = initialMode === 'ASYNC' ? 'ASYNC' : 'LIVE';
    degradedStreak = 0;
    recoveredStreak = 0;
    diagnostics = { reason: 'reset', mode: mode };
  }

  function getMode(networkStats, history) {
    // Probes keep measuring when audio stops. Before probes are open, use only
    // fresh RTCP; missing/stale measurements preserve the current proposal.
    var loss = null;
    var rtt = null;
    var source = 'unavailable';
    if (networkStats && networkStats.probe && networkStats.probe.open) {
      var probe = networkStats.probe;
      if (typeof probe.sinceEchoMs === 'number' && probe.sinceEchoMs > PARAMS.probeStaleMs) {
        // Echo silence is evidence only when the timeout window also records
        // missing round trips; this catches outages without using stale RTT.
        loss = probe.lossRoundTrip;
        source = typeof loss === 'number' ? 'probe-timeout-loss' : 'stale-probe-unavailable';
      } else {
        loss = probe.lossFwd;
        rtt = probe.rttMedianMs !== null ? probe.rttMedianMs : probe.rttMs;
        source = 'probe';
      }
    } else {
      var rtcp = networkStats && networkStats.rtcp;
      if (!rtcp || !rtcp.fresh) {
        degradedStreak = 0;
        recoveredStreak = 0;
        describe('measurement-unavailable', 'stale-or-missing-rtcp', null, null);
        return mode;
      }
      loss = rtcp.fractionLost;
      rtt = rtcp.rttMs;
      source = 'fresh-rtcp';
    }

    var hasLoss = typeof loss === 'number' && isFinite(loss);
    var hasRtt = typeof rtt === 'number' && isFinite(rtt);
    if (!hasLoss && !hasRtt) {
      degradedStreak = 0;
      recoveredStreak = 0;
      describe('measurement-unavailable', source, loss, rtt);
      return mode;
    }

    var degraded = (hasLoss && loss >= PARAMS.lossThreshold) ||
      (hasRtt && rtt >= PARAMS.rttThresholdMs);
    var recovered = (hasLoss || hasRtt) &&
      (!hasLoss || loss < PARAMS.recoveryLossThreshold) &&
      (!hasRtt || rtt < PARAMS.recoveryRttThresholdMs);

    var reason;
    if (mode === 'LIVE') {
      recoveredStreak = 0;
      degradedStreak = degraded ? degradedStreak + 1 : 0;
      reason = degraded ? 'degradation-persistence' : 'below-degrade-boundary';
      if (degradedStreak >= PARAMS.degradeSamples) {
        mode = 'ASYNC';
        degradedStreak = 0;
        reason = 'degradation-persistence-satisfied';
      }
    } else {
      degradedStreak = 0;
      recoveredStreak = recovered ? recoveredStreak + 1 : 0;
      reason = recovered ? 'recovery-persistence' : 'recovery-boundary-not-met';
      if (recoveredStreak >= PARAMS.recoverSamples) {
        mode = 'LIVE';
        recoveredStreak = 0;
        reason = 'recovery-persistence-satisfied';
      }
    }
    describe(reason, source, loss, rtt);
    return mode;
  }

  function getDiagnostics() { return JSON.parse(JSON.stringify(diagnostics)); }

  AVC.policies['p1-naive'] = {
    name: 'P1 threshold with persistence and hysteresis',
    params: PARAMS,
    getMode: getMode,
    getDiagnostics: getDiagnostics,
    reset: reset
  };
})();
