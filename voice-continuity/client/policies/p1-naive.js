// P1: immediate threshold baseline. All P1 thresholds live in this module.
(function () {
  'use strict';

  var AVC = (window.AVC = window.AVC || {});
  AVC.policies = AVC.policies || {};

  var PARAMS = Object.freeze({
    lossThreshold: 0.05,
    rttThresholdMs: 300
  });
  var mode = 'LIVE';

  function reset(initialMode) {
    mode = initialMode === 'ASYNC' ? 'ASYNC' : 'LIVE';
  }

  function getMode(networkStats, history) {
    // RTCP is only usable while fresh. Missing/stale measurements are not
    // evidence of a bad network; keep the current proposal until measured.
    var rtcp = networkStats && networkStats.rtcp;
    if (!rtcp || !rtcp.fresh) return mode;

    var hasLoss = typeof rtcp.fractionLost === 'number' && isFinite(rtcp.fractionLost);
    var hasRtt = typeof rtcp.rttMs === 'number' && isFinite(rtcp.rttMs);
    if (!hasLoss && !hasRtt) return mode;

    var degraded = (hasLoss && rtcp.fractionLost >= PARAMS.lossThreshold) ||
      (hasRtt && rtcp.rttMs >= PARAMS.rttThresholdMs);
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
