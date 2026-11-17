// P2: DAM-style adaptive thresholds and consecutive-reading hysteresis.
(function () {
  'use strict';

  var AVC = (window.AVC = window.AVC || {});
  AVC.policies = AVC.policies || {};

  var DEFAULTS = Object.freeze({
    degradeLoss: 0.05,
    degradeRttMs: 300,
    recoverLoss: 0.02,
    recoverRttMs: 200,
    baselineMaxLoss: 0.03,
    baselineMaxRttMs: 350,
    baselineWindowSamples: 12,
    minBaselineSamples: 4,
    degradeLossMargin: 0.03,
    degradeRttMarginMs: 100,
    degradeMadMultiplier: 3,
    recoverLossMargin: 0.01,
    recoverRttMarginMs: 30,
    recoverMadMultiplier: 2,
    maxDegradeLoss: 0.2,
    maxDegradeRttMs: 800,
    maxRecoverLoss: 0.08,
    maxRecoverRttMs: 300,
    minLossHysteresisGap: 0.02,
    minRttHysteresisGapMs: 50,
    volatilityWindowSamples: 9,
    noisyJitterMs: 40,
    noisyRttMadMs: 30,
    degradeSamples: 3,
    noisyDegradeSamples: 5,
    severeDegradeSamples: 2,
    severeLoss: 0.15,
    severeRttMs: 600,
    recoverSamples: 5,
    noisyRecoverSamples: 8,
    probeStaleMs: 1500
  });

  var params = copy(DEFAULTS);
  var mode = 'LIVE';
  var degradedStreak = 0;
  var recoveredStreak = 0;
  var diagnostics = { reason: 'not-evaluated' };

  function copy(value) { return JSON.parse(JSON.stringify(value)); }

  function configure(overrides) {
    var next = copy(params);
    Object.keys(overrides || {}).forEach(function (key) {
      if (!Object.prototype.hasOwnProperty.call(DEFAULTS, key)) {
        throw new Error('Unknown P2 parameter: ' + key);
      }
      var value = overrides[key];
      if (typeof value !== 'number' || !isFinite(value)) {
        throw new Error('P2 parameter must be a finite number: ' + key);
      }
      next[key] = value;
    });
    var fractions = ['degradeLoss', 'recoverLoss', 'baselineMaxLoss', 'degradeLossMargin',
      'recoverLossMargin', 'maxDegradeLoss', 'maxRecoverLoss', 'minLossHysteresisGap', 'severeLoss'];
    fractions.forEach(function (key) {
      if (next[key] < 0 || next[key] > 1) throw new Error('P2 fraction out of range: ' + key);
    });
    Object.keys(next).forEach(function (key) {
      if (key.indexOf('Ms') !== -1 && next[key] < 0) throw new Error('P2 duration cannot be negative: ' + key);
      if (key.indexOf('Multiplier') !== -1 && next[key] < 0) throw new Error('P2 multiplier cannot be negative: ' + key);
    });
    ['baselineWindowSamples', 'minBaselineSamples', 'volatilityWindowSamples', 'degradeSamples',
      'noisyDegradeSamples', 'severeDegradeSamples', 'recoverSamples', 'noisyRecoverSamples']
      .forEach(function (key) {
        if (Math.floor(next[key]) !== next[key] || next[key] < 1) {
          throw new Error('P2 sample count must be a positive integer: ' + key);
        }
      });
    if (next.degradeSamples < 1 || next.noisyDegradeSamples < 1 ||
        next.severeDegradeSamples < 1 || next.recoverSamples < 1 ||
        next.noisyRecoverSamples < 1 || next.baselineWindowSamples < 1 ||
        next.minBaselineSamples < 1 || next.volatilityWindowSamples < 2 ||
        next.degradeLoss <= next.recoverLoss || next.degradeRttMs <= next.recoverRttMs ||
        next.maxDegradeLoss <= next.recoverLoss || next.maxDegradeRttMs <= next.recoverRttMs ||
        next.maxRecoverLoss < next.recoverLoss || next.maxRecoverRttMs < next.recoverRttMs ||
        next.maxDegradeLoss < next.degradeLoss || next.maxDegradeRttMs < next.degradeRttMs ||
        next.maxRecoverLoss >= next.maxDegradeLoss || next.maxRecoverRttMs >= next.maxDegradeRttMs ||
        next.minBaselineSamples > next.baselineWindowSamples || next.baselineWindowSamples > 60 ||
        next.volatilityWindowSamples > 60 || next.degradeLossMargin < 0 || next.recoverLossMargin < 0 ||
        next.degradeRttMarginMs < 0 || next.recoverRttMarginMs < 0 ||
        next.noisyDegradeSamples < next.degradeSamples || next.noisyRecoverSamples < next.recoverSamples ||
        next.severeDegradeSamples > next.degradeSamples || next.severeLoss < next.degradeLoss ||
        next.severeRttMs < next.degradeRttMs ||
        next.maxDegradeLoss < next.recoverLoss + next.minLossHysteresisGap ||
        next.maxDegradeRttMs < next.recoverRttMs + next.minRttHysteresisGapMs) {
      throw new Error('P2 parameters violate persistence or hysteresis bounds');
    }
    params = next;
    reset(mode);
    policy.params = Object.freeze(copy(params));
    return copy(params);
  }

  function validFraction(value) {
    return typeof value === 'number' && isFinite(value) && value >= 0 && value <= 1 ? value : null;
  }

  function validMs(value) {
    return typeof value === 'number' && isFinite(value) && value >= 0 ? value : null;
  }

  function readMeasurements(stats) {
    var loss = null;
    var rttMs = null;
    var jitterMs = null;
    var source = 'unavailable';
    if (stats && stats.probe && stats.probe.open) {
      var probe = stats.probe;
      if (typeof probe.sinceEchoMs === 'number' && probe.sinceEchoMs > params.probeStaleMs) {
        loss = validFraction(probe.lossRoundTrip);
        source = loss === null ? 'stale-probe-unavailable' : 'probe-timeout-loss';
      } else {
        loss = validFraction(probe.lossFwd);
        rttMs = validMs(probe.rttMedianMs !== null ? probe.rttMedianMs : probe.rttMs);
        jitterMs = validMs(probe.jitterMs);
        source = 'probe';
      }
    } else {
      var rtcp = stats && stats.rtcp;
      if (rtcp && rtcp.fresh) {
        loss = validFraction(rtcp.fractionLost);
        rttMs = validMs(rtcp.rttMs);
        jitterMs = validMs(rtcp.jitterMs);
        source = 'fresh-rtcp';
      }
    }
    return { loss: loss, rttMs: rttMs, jitterMs: jitterMs, source: source };
  }

  function median(values) {
    if (!values.length) return null;
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    var middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  function robustSummary(values) {
    var center = median(values);
    if (center === null) return { median: null, mad: null, count: 0 };
    var deviations = values.map(function (value) { return Math.abs(value - center); });
    return { median: center, mad: median(deviations), count: values.length };
  }

  function recentHistory(history, limit) {
    return (history || []).slice(-limit);
  }

  function adaptiveParameters(history) {
    var baseline = recentHistory(history, params.baselineWindowSamples).filter(function (sample) {
      if (!sample || (sample.sendMode && sample.sendMode !== 'LIVE')) return false;
      var measured = readMeasurements(sample);
      var healthyLoss = measured.loss === null || measured.loss <= params.baselineMaxLoss;
      var healthyRtt = measured.rttMs === null || measured.rttMs <= params.baselineMaxRttMs;
      return (measured.loss !== null || measured.rttMs !== null) && healthyLoss && healthyRtt;
    }).map(readMeasurements);

    var lossValues = baseline.map(function (sample) { return sample.loss; }).filter(function (v) { return v !== null; });
    var rttValues = baseline.map(function (sample) { return sample.rttMs; }).filter(function (v) { return v !== null; });
    var lossBase = lossValues.length >= params.minBaselineSamples ? robustSummary(lossValues) : null;
    var rttBase = rttValues.length >= params.minBaselineSamples ? robustSummary(rttValues) : null;

    var recoverLoss = params.recoverLoss;
    if (lossBase) {
      recoverLoss = Math.min(params.maxRecoverLoss,
        Math.max(recoverLoss, lossBase.median + Math.max(params.recoverLossMargin,
          lossBase.mad * params.recoverMadMultiplier)));
    }
    var recoverRttMs = params.recoverRttMs;
    if (rttBase) {
      recoverRttMs = Math.min(params.maxRecoverRttMs,
        Math.max(recoverRttMs, rttBase.median + Math.max(params.recoverRttMarginMs,
          rttBase.mad * params.recoverMadMultiplier)));
    }

    var degradeLoss = params.degradeLoss;
    if (lossBase) {
      degradeLoss = Math.min(params.maxDegradeLoss,
        Math.max(degradeLoss, lossBase.median + Math.max(params.degradeLossMargin,
          lossBase.mad * params.degradeMadMultiplier)));
    }
    degradeLoss = Math.max(degradeLoss, recoverLoss + params.minLossHysteresisGap);

    var degradeRttMs = params.degradeRttMs;
    if (rttBase) {
      degradeRttMs = Math.min(params.maxDegradeRttMs,
        Math.max(degradeRttMs, rttBase.median + Math.max(params.degradeRttMarginMs,
          rttBase.mad * params.degradeMadMultiplier)));
    }
    degradeRttMs = Math.max(degradeRttMs, recoverRttMs + params.minRttHysteresisGapMs);

    var volatilitySamples = recentHistory(history, params.volatilityWindowSamples).map(readMeasurements);
    var recentRtt = volatilitySamples.map(function (sample) { return sample.rttMs; })
      .filter(function (v) { return v !== null; });
    var rttVolatility = robustSummary(recentRtt);
    return {
      degradeLoss: degradeLoss,
      degradeRttMs: degradeRttMs,
      recoverLoss: recoverLoss,
      recoverRttMs: recoverRttMs,
      lossBaseline: lossBase,
      rttBaseline: rttBase,
      rttVolatilityMadMs: rttVolatility.mad,
      baselineSamples: baseline.length
    };
  }

  function setDiagnostics(next) { diagnostics = next; }

  function reset(initialMode) {
    mode = initialMode === 'ASYNC' ? 'ASYNC' : 'LIVE';
    degradedStreak = 0;
    recoveredStreak = 0;
    diagnostics = { reason: 'reset', mode: mode };
  }

  function getMode(networkStats, history) {
    var measured = readMeasurements(networkStats);
    var adaptive = adaptiveParameters(history);
    var hasLoss = measured.loss !== null;
    var hasRtt = measured.rttMs !== null;
    var hasInput = hasLoss || hasRtt;
    var noisy = (measured.jitterMs !== null && measured.jitterMs >= params.noisyJitterMs) ||
      (adaptive.rttVolatilityMadMs !== null && adaptive.rttVolatilityMadMs >= params.noisyRttMadMs);
    var degradeRequired = noisy ? params.noisyDegradeSamples : params.degradeSamples;
    if ((hasLoss && measured.loss >= params.severeLoss) ||
        (hasRtt && measured.rttMs >= Math.max(params.severeRttMs, adaptive.degradeRttMs + 200))) {
      degradeRequired = Math.min(degradeRequired, params.severeDegradeSamples);
    }
    var recoverRequired = noisy ? params.noisyRecoverSamples : params.recoverSamples;
    var degraded = (hasLoss && measured.loss >= adaptive.degradeLoss) ||
      (hasRtt && measured.rttMs >= adaptive.degradeRttMs);
    var recovered = hasInput &&
      (!hasLoss || measured.loss < adaptive.recoverLoss) &&
      (!hasRtt || measured.rttMs < adaptive.recoverRttMs);
    var reason;

    if (!hasInput) {
      degradedStreak = 0;
      recoveredStreak = 0;
      reason = 'measurement-unavailable';
    } else if (mode === 'LIVE') {
      recoveredStreak = 0;
      degradedStreak = degraded ? degradedStreak + 1 : 0;
      reason = degraded ? 'degradation-persistence' : 'below-degrade-boundary';
      if (degradedStreak >= degradeRequired) {
        mode = 'ASYNC';
        degradedStreak = 0;
        recoveredStreak = 0;
        reason = 'degradation-persistence-satisfied';
      }
    } else {
      degradedStreak = 0;
      recoveredStreak = recovered ? recoveredStreak + 1 : 0;
      reason = recovered ? 'recovery-persistence' : 'recovery-boundary-not-met';
      if (recoveredStreak >= recoverRequired) {
        mode = 'LIVE';
        recoveredStreak = 0;
        degradedStreak = 0;
        reason = 'recovery-persistence-satisfied';
      }
    }

    setDiagnostics({
      reason: reason,
      mode: mode,
      measurementSource: measured.source,
      measurements: { loss: measured.loss, rttMs: measured.rttMs, jitterMs: measured.jitterMs },
      boundaries: {
        degradeLoss: adaptive.degradeLoss,
        degradeRttMs: adaptive.degradeRttMs,
        recoverLoss: adaptive.recoverLoss,
        recoverRttMs: adaptive.recoverRttMs
      },
      baseline: {
        samples: adaptive.baselineSamples,
        loss: adaptive.lossBaseline,
        rttMs: adaptive.rttBaseline,
        rttVolatilityMadMs: adaptive.rttVolatilityMadMs
      },
      persistence: {
        degradedStreak: degradedStreak,
        degradedRequired: degradeRequired,
        recoveredStreak: recoveredStreak,
        recoveredRequired: recoverRequired,
        noisy: noisy
      }
    });
    return mode;
  }

  function getDiagnostics() { return copy(diagnostics); }

  var policy = {
    name: 'P2 DAM-style adaptive hysteresis',
    params: Object.freeze(copy(params)),
    configure: configure,
    getMode: getMode,
    getDiagnostics: getDiagnostics,
    reset: reset
  };
  AVC.policies['p2-dam'] = policy;
})();
