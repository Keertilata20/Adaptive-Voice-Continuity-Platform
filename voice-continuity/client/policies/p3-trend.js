// P3: robust, time-aware network-quality trend policy.
(function () {
  'use strict';

  var AVC = (window.AVC = window.AVC || {});
  AVC.policies = AVC.policies || {};

  var DEFAULTS = Object.freeze({
    trendWindowSamples: 9,
    minTrendSamples: 6,
    smoothingWindowSamples: 3,
    minTrendElapsedMs: 5000,
    maxSampleGapMs: 2500,
    maxSampleAgeMs: 2500,
    probeStaleMs: 1500,
    deteriorationRttSlopeMsPerSec: 20,
    deteriorationLossSlopePerSec: 0.01,
    deteriorationJitterSlopeMsPerSec: 5,
    recoveryRttSlopeMsPerSec: 20,
    recoveryLossSlopePerSec: 0.01,
    recoveryJitterSlopeMsPerSec: 5,
    deteriorationScoreThreshold: 1,
    recoveryScoreThreshold: 1,
    deteriorationConfirmSamples: 2,
    recoveryConfirmSamples: 3,
    noiseRttChangeMadMs: 80,
    noiseLossChangeMadPerSec: 0.08,
    noiseJitterChangeMadMs: 40,
    noisyScoreMultiplier: 1.5
  });

  function copy(value) { return JSON.parse(JSON.stringify(value)); }

  var params = copy(DEFAULTS);
  var mode = 'LIVE';
  var deteriorationStreak = 0;
  var recoveryStreak = 0;
  var diagnostics = { reason: 'not-evaluated' };

  function configure(overrides) {
    var next = copy(params);
    Object.keys(overrides || {}).forEach(function (key) {
      if (!Object.prototype.hasOwnProperty.call(DEFAULTS, key)) {
        throw new Error('Unknown P3 parameter: ' + key);
      }
      var value = overrides[key];
      if (typeof value !== 'number' || !isFinite(value)) {
        throw new Error('P3 parameter must be a finite number: ' + key);
      }
      next[key] = value;
    });

    ['trendWindowSamples', 'minTrendSamples', 'smoothingWindowSamples',
      'deteriorationConfirmSamples', 'recoveryConfirmSamples'].forEach(function (key) {
      if (Math.floor(next[key]) !== next[key] || next[key] < 1) {
        throw new Error('P3 sample count must be a positive integer: ' + key);
      }
    });
    Object.keys(next).forEach(function (key) {
      if (key.indexOf('Ms') !== -1 && next[key] < 0) {
        throw new Error('P3 duration or slope cannot be negative: ' + key);
      }
      if (key.indexOf('Slope') !== -1 && next[key] <= 0) {
        throw new Error('P3 slope scale must be positive: ' + key);
      }
    });
    if (next.trendWindowSamples > 60 || next.minTrendSamples > next.trendWindowSamples ||
        next.smoothingWindowSamples < 1 || next.smoothingWindowSamples % 2 !== 1 ||
        next.smoothingWindowSamples > next.minTrendSamples ||
        next.minTrendSamples < next.smoothingWindowSamples + 2 ||
        next.minTrendElapsedMs <= 0 || next.maxSampleGapMs <= 0 || next.maxSampleAgeMs <= 0 ||
        next.minTrendElapsedMs > (next.trendWindowSamples - 1) * 1000 ||
        next.probeStaleMs <= 0 || next.deteriorationScoreThreshold <= 0 ||
        next.recoveryScoreThreshold <= 0 || next.noisyScoreMultiplier < 1 ||
        next.noiseRttChangeMadMs < 0 || next.noiseLossChangeMadPerSec < 0 ||
        next.noiseJitterChangeMadMs < 0 || next.noiseLossChangeMadPerSec > 1 ||
        next.deteriorationLossSlopePerSec > 1 || next.recoveryLossSlopePerSec > 1) {
      throw new Error('P3 parameters violate trend-window or decision bounds');
    }

    params = next;
    reset(mode);
    policy.params = Object.freeze(copy(params));
    return copy(params);
  }

  function validMs(value) {
    return typeof value === 'number' && isFinite(value) && value >= 0 ? value : null;
  }

  function validFraction(value) {
    return typeof value === 'number' && isFinite(value) && value >= 0 && value <= 1 ? value : null;
  }

  function readMeasurements(stats, currentSample) {
    var result = { rttMs: null, loss: null, jitterMs: null, source: 'unavailable' };
    if (!stats || typeof stats.t !== 'number' || !isFinite(stats.t)) {
      result.source = 'invalid-timestamp';
      return result;
    }
    if (currentSample && Date.now() - stats.t > params.maxSampleAgeMs) {
      result.source = 'stale-sample';
      return result;
    }

    if (stats.probe && stats.probe.open) {
      var probe = stats.probe;
      if (typeof probe.sinceEchoMs === 'number' && probe.sinceEchoMs > params.probeStaleMs) {
        result.loss = validFraction(probe.lossRoundTrip);
        result.source = result.loss === null ? 'stale-probe-unavailable' : 'probe-timeout-loss';
        return result;
      }
      result.rttMs = validMs(probe.rttMedianMs);
      if (result.rttMs === null) result.rttMs = validMs(probe.rttMs);
      result.loss = validFraction(probe.lossFwd);
      result.jitterMs = validMs(probe.jitterMs);
      result.source = 'probe';
    } else if (stats.rtcp && stats.rtcp.fresh) {
      result.rttMs = validMs(stats.rtcp.rttMs);
      result.loss = validFraction(stats.rtcp.fractionLost);
      result.jitterMs = validMs(stats.rtcp.jitterMs);
      result.source = 'fresh-rtcp';
    }
    return result;
  }

  function median(values) {
    if (!values.length) return null;
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    var mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  function robustSummary(values) {
    var center = median(values);
    if (center === null) return { median: null, mad: null };
    return { median: center, mad: median(values.map(function (value) { return Math.abs(value - center); })) };
  }

  function buildPoints(samples, metric, currentTime) {
    var points = [];
    samples.forEach(function (sample, index) {
      var measured = readMeasurements(sample, index === samples.length - 1);
      var value = measured[metric];
      if (typeof value !== 'number' || !isFinite(value) || sample.t > currentTime ||
          currentTime - sample.t > (params.trendWindowSamples - 1) * 1000 + params.maxSampleGapMs) {
        points.push(null);
      } else {
        points.push({ t: sample.t, value: value });
      }
    });

    // A missing point or large interval breaks continuity; do not interpolate through it.
    var segment = [];
    points.forEach(function (point) {
      if (!point || (segment.length && point.t - segment[segment.length - 1].t > params.maxSampleGapMs) ||
          (segment.length && point.t <= segment[segment.length - 1].t)) {
        segment = point ? [point] : [];
      } else {
        segment.push(point);
      }
    });
    return segment.slice(-params.trendWindowSamples);
  }

  function smooth(points) {
    var half = Math.floor(params.smoothingWindowSamples / 2);
    var smoothed = [];
    for (var i = half; i < points.length - half; i += 1) {
      var values = [];
      var times = [];
      for (var j = i - half; j <= i + half; j += 1) {
        values.push(points[j].value);
        times.push(points[j].t);
      }
      smoothed.push({ t: median(times), value: median(values) });
    }
    return smoothed;
  }

  function estimateTrend(points) {
    var smoothed = smooth(points);
    if (points.length < params.minTrendSamples || smoothed.length < 3 ||
        smoothed[smoothed.length - 1].t - smoothed[0].t < params.minTrendElapsedMs) {
      return { slopePerSec: null, residualMad: null, sampleCount: points.length,
        smoothedCount: smoothed.length, elapsedMs: smoothed.length > 1 ?
          smoothed[smoothed.length - 1].t - smoothed[0].t : 0 };
    }

    var slopes = [];
    for (var i = 0; i < smoothed.length; i += 1) {
      for (var j = i + 1; j < smoothed.length; j += 1) {
        var seconds = (smoothed[j].t - smoothed[i].t) / 1000;
        if (seconds > 0) slopes.push((smoothed[j].value - smoothed[i].value) / seconds);
      }
    }
    var slope = median(slopes);
    var interceptValues = smoothed.map(function (point) {
      return point.value - slope * (point.t / 1000);
    });
    var intercept = median(interceptValues);
    // Keep fit residuals and raw per-second changes as diagnostics. The
    // latter also detects repeated reversals that median smoothing can hide.
    var residuals = points.map(function (point) {
      return point.value - (intercept + slope * (point.t / 1000));
    });
    var changes = [];
    for (var k = 1; k < points.length; k += 1) {
      var intervalSeconds = (points[k].t - points[k - 1].t) / 1000;
      if (intervalSeconds > 0) {
        changes.push(Math.abs(points[k].value - points[k - 1].value) / intervalSeconds);
      }
    }
    return { slopePerSec: slope, residualMad: robustSummary(residuals).mad,
      changeMad: median(changes),
      sampleCount: points.length, smoothedCount: smoothed.length,
      elapsedMs: smoothed[smoothed.length - 1].t - smoothed[0].t };
  }

  function reset(initialMode) {
    mode = initialMode === 'ASYNC' ? 'ASYNC' : 'LIVE';
    deteriorationStreak = 0;
    recoveryStreak = 0;
    diagnostics = { reason: 'reset', mode: mode };
  }

  function getMode(networkStats, history) {
    var currentTime = networkStats && networkStats.t;
    var source = readMeasurements(networkStats, true).source;
    if (source === 'stale-sample' || source === 'invalid-timestamp') {
      deteriorationStreak = 0;
      recoveryStreak = 0;
      diagnostics = { reason: source, mode: mode, measurementSource: source,
        window: { samples: params.trendWindowSamples, minSamples: params.minTrendSamples,
          smoothingSamples: params.smoothingWindowSamples, minElapsedMs: params.minTrendElapsedMs },
        trends: { rttMs: null, loss: null, jitterMs: null },
        scores: { deterioration: null, recovery: null, availableMetrics: 0, noisy: false },
        confirmation: { deteriorationStreak: 0,
          deteriorationRequired: params.deteriorationConfirmSamples,
          recoveryStreak: 0, recoveryRequired: params.recoveryConfirmSamples } };
      return mode;
    }
    var prior = (history || []).slice(-(params.trendWindowSamples - 1));
    var samples = prior.concat([networkStats]);
    var metrics = {
      rttMs: estimateTrend(buildPoints(samples, 'rttMs', currentTime)),
      loss: estimateTrend(buildPoints(samples, 'loss', currentTime)),
      jitterMs: estimateTrend(buildPoints(samples, 'jitterMs', currentTime))
    };
    var scales = {
      rttMs: params.deteriorationRttSlopeMsPerSec,
      loss: params.deteriorationLossSlopePerSec,
      jitterMs: params.deteriorationJitterSlopeMsPerSec
    };
    var recoverScales = {
      rttMs: params.recoveryRttSlopeMsPerSec,
      loss: params.recoveryLossSlopePerSec,
      jitterMs: params.recoveryJitterSlopeMsPerSec
    };
    var deteriorationScore = 0;
    var recoveryScore = 0;
    var availableTrends = 0;
    Object.keys(metrics).forEach(function (key) {
      var slope = metrics[key].slopePerSec;
      if (slope === null) return;
      availableTrends += 1;
      deteriorationScore += Math.max(0, slope) / scales[key];
      recoveryScore += Math.max(0, -slope) / recoverScales[key];
    });

    var noisy = (metrics.rttMs.changeMad !== null &&
        metrics.rttMs.changeMad >= params.noiseRttChangeMadMs) ||
      (metrics.loss.changeMad !== null && metrics.loss.changeMad >= params.noiseLossChangeMadPerSec) ||
      (metrics.jitterMs.changeMad !== null &&
        metrics.jitterMs.changeMad >= params.noiseJitterChangeMadMs);
    var multiplier = noisy ? params.noisyScoreMultiplier : 1;
    var deteriorationLimit = params.deteriorationScoreThreshold * multiplier;
    var recoveryLimit = params.recoveryScoreThreshold * multiplier;
    var reason;

    if (!availableTrends) {
      deteriorationStreak = 0;
      recoveryStreak = 0;
      reason = source === 'stale-sample' || source === 'invalid-timestamp' ?
        source : 'trend-insufficient-history';
    } else if (mode === 'LIVE') {
      recoveryStreak = 0;
      deteriorationStreak = deteriorationScore >= deteriorationLimit ? deteriorationStreak + 1 : 0;
      reason = deteriorationScore >= deteriorationLimit ? 'deterioration-trend-confirming' :
        (noisy ? 'noisy-trend-below-adjusted-score' : 'trend-flat-or-healthy');
      if (deteriorationStreak >= params.deteriorationConfirmSamples) {
        mode = 'ASYNC';
        deteriorationStreak = 0;
        reason = 'deterioration-trend-confirmed';
      }
    } else {
      deteriorationStreak = 0;
      recoveryStreak = recoveryScore >= recoveryLimit ? recoveryStreak + 1 : 0;
      reason = recoveryScore >= recoveryLimit ? 'recovery-trend-confirming' :
        (noisy ? 'noisy-trend-below-adjusted-score' : 'recovery-trend-not-established');
      if (recoveryStreak >= params.recoveryConfirmSamples) {
        mode = 'LIVE';
        recoveryStreak = 0;
        reason = 'recovery-trend-confirmed';
      }
    }

    diagnostics = {
      reason: reason,
      mode: mode,
      measurementSource: source,
      window: { samples: params.trendWindowSamples, minSamples: params.minTrendSamples,
        smoothingSamples: params.smoothingWindowSamples, minElapsedMs: params.minTrendElapsedMs },
      trends: metrics,
      scores: { deterioration: deteriorationScore, recovery: recoveryScore,
        deteriorationLimit: deteriorationLimit, recoveryLimit: recoveryLimit,
        availableMetrics: availableTrends, noisy: noisy },
      confirmation: { deteriorationStreak: deteriorationStreak,
        deteriorationRequired: params.deteriorationConfirmSamples,
        recoveryStreak: recoveryStreak, recoveryRequired: params.recoveryConfirmSamples }
    };
    return mode;
  }

  function getDiagnostics() { return copy(diagnostics); }

  var policy = {
    name: 'P3 trend-based adaptive policy',
    params: Object.freeze(copy(params)),
    configure: configure,
    getMode: getMode,
    getDiagnostics: getDiagnostics,
    reset: reset
  };
  AVC.policies['p3-trend'] = policy;
})();
