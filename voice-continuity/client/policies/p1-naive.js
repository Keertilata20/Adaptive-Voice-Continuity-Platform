// P1: immediate threshold baseline. All P1 thresholds live in this module.
(function () {
  'use strict';

  var AVC = (window.AVC = window.AVC || {});
  AVC.policies = AVC.policies || {};

  var PARAMS = Object.freeze({
    lossThreshold: 0.05,
    rttThresholdMs: 300,
    probeStaleMs: 1500
  });
  var mode = 'LIVE';

  function reset(initialMode) {
    mode = initialMode === 'ASYNC' ? 'ASYNC' : 'LIVE';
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
      if (!rtcp || !rtcp.fresh) return mode;
      loss = rtcp.fractionLost;
      rtt = rtcp.rttMs;
    }

    var hasLoss = typeof loss === 'number' && isFinite(loss);
    var hasRtt = typeof rtt === 'number' && isFinite(rtt);
    if (!hasLoss && !hasRtt) return mode;

    var degraded = (hasLoss && loss >= PARAMS.lossThreshold) ||
      (hasRtt && rtt >= PARAMS.rttThresholdMs);
    mode = degraded ? 'ASYNC' : 'LIVE';
    return mode;
  }

  AVC.policies['p1-naive'] = {
    name: 'P1 naive threshold',
    params: PARAMS,
    getMode: getMode,
    reset: reset
  };
})();
