'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const clientDir = path.join(__dirname, '..', 'client');

function load(includeEngine) {
  const context = { window: {}, Date, Math, Promise };
  context.window = context;
  context.AVC = {};
  ['policies/p1-naive.js', 'policies/p2-dam.js', 'policies/p3-trend.js'].forEach(file => {
    vm.runInNewContext(fs.readFileSync(path.join(clientDir, file), 'utf8'), context,
      { filename: file });
  });
  if (includeEngine) {
    vm.runInNewContext(fs.readFileSync(path.join(clientDir, 'engine.js'), 'utf8'), context,
      { filename: 'engine.js' });
  }
  return context.AVC;
}

function makeSample(t, values) {
  values = values || {};
  const rtt = values.rtt === undefined ? 50 : values.rtt;
  const loss = values.loss === undefined ? 0 : values.loss;
  const jitter = values.jitter === undefined ? 5 : values.jitter;
  return {
    v: 1, t, tick: values.tick || 1, sendMode: values.sendMode || 'LIVE',
    probe: { open: values.open !== false, rttMs: rtt, rttMedianMs: rtt,
      lossFwd: loss, lossFwdShort: loss,
      lossRoundTrip: values.timeoutLoss === undefined ? 0 : values.timeoutLoss,
      jitterMs: jitter, sinceEchoMs: values.sinceEchoMs || 0 },
    rtcp: { available: false, fresh: false, ageMs: null,
      fractionLost: null, rttMs: null, jitterMs: null }
  };
}

function feed(policy, history, index, values) {
  const current = makeSample(history.length ? history[history.length - 1].t + 1000 : Date.now(),
    Object.assign({ tick: index + 1 }, values));
  const mode = policy.getMode(current, history);
  history.push(current);
  return mode;
}

function feedTrend(policy, history, count, fn) {
  let mode = 'LIVE';
  for (let i = 0; i < count; i += 1) mode = feed(policy, history, i, fn(i));
  return mode;
}

test('P3 switches on sustained worsening RTT, loss, and jitter trends', () => {
  const p3 = load().policies['p3-trend'];
  p3.reset('LIVE');
  const history = [];
  const mode = feedTrend(p3, history, 12, i => ({
    rtt: 40 + 35 * i, loss: Math.min(0.08, 0.002 * i), jitter: 5 + 8 * i
  }));
  assert.equal(mode, 'ASYNC');
  const diag = p3.getDiagnostics();
  assert.equal(diag.mode, 'ASYNC');
  assert.ok(diag.trends.rttMs.slopePerSec >= 20);
  assert.ok(diag.trends.loss.slopePerSec > 0);
  assert.ok(diag.trends.jitterMs.slopePerSec >= 5);
  assert.equal(diag.window.samples, 9);
});

test('P3 returns to LIVE on sustained recovery trends', () => {
  const p3 = load().policies['p3-trend'];
  p3.reset('ASYNC');
  const history = [];
  const mode = feedTrend(p3, history, 13, i => ({
    rtt: 450 - 35 * i, loss: Math.max(0, 0.1 - 0.008 * i), jitter: Math.max(5, 100 - 8 * i)
  }));
  assert.equal(mode, 'LIVE');
  assert.equal(p3.getDiagnostics().mode, 'LIVE');
});

test('P3 holds LIVE for flat healthy measurements', () => {
  const p3 = load().policies['p3-trend'];
  p3.reset('LIVE');
  const history = [];
  assert.equal(feedTrend(p3, history, 14, () => ({ rtt: 45, loss: 0, jitter: 4 })), 'LIVE');
  assert.equal(p3.getDiagnostics().reason, 'trend-flat-or-healthy');
  assert.equal(p3.getDiagnostics().scores.deterioration, 0);
});

test('P3 median smoothing and robust slope ignore a single RTT spike', () => {
  const p3 = load().policies['p3-trend'];
  p3.reset('LIVE');
  const history = [];
  const mode = feedTrend(p3, history, 12, i => ({ rtt: i === 5 ? 900 : 50, loss: 0, jitter: 4 }));
  assert.equal(mode, 'LIVE');
  assert.ok(Math.abs(p3.getDiagnostics().trends.rttMs.slopePerSec) < 1);
});

test('P3 ignores oscillating noise and raises its score requirement', () => {
  const p3 = load().policies['p3-trend'];
  p3.reset('LIVE');
  const history = [];
  const mode = feedTrend(p3, history, 16, i => ({
    rtt: i % 2 ? 320 : 50, loss: i % 2 ? 0.12 : 0, jitter: i % 2 ? 90 : 5
  }));
  assert.equal(mode, 'LIVE');
  assert.equal(p3.getDiagnostics().scores.noisy, true);
  assert.ok(p3.getDiagnostics().scores.deteriorationLimit > p3.params.deteriorationScoreThreshold);
});

test('P3 preserves mode when history is insufficient', () => {
  const p3 = load().policies['p3-trend'];
  p3.reset('LIVE');
  const history = [];
  assert.equal(feedTrend(p3, history, 5, i => ({ rtt: 500 + i * 50 })), 'LIVE');
  assert.equal(p3.getDiagnostics().reason, 'trend-insufficient-history');
});

test('P3 handles missing and invalid metrics without inventing values', () => {
  const p3 = load().policies['p3-trend'];
  p3.reset('LIVE');
  const history = [];
  feedTrend(p3, history, 9, () => ({ rtt: 50, loss: 0, jitter: 5 }));
  const current = makeSample(history[history.length - 1].t + 1000,
    { rtt: null, loss: null, jitter: null });
  current.probe.rttMs = NaN;
  current.probe.rttMedianMs = NaN;
  current.probe.lossFwd = 2;
  current.probe.jitterMs = -1;
  assert.equal(p3.getMode(current, history), 'LIVE');
  assert.equal(p3.getDiagnostics().reason, 'trend-insufficient-history');
  assert.equal(p3.getDiagnostics().trends.rttMs.slopePerSec, null);

  p3.reset('LIVE');
  const fallback = makeSample(Date.now(), { rtt: 88, loss: 0, jitter: 5 });
  fallback.probe.rttMedianMs = undefined;
  assert.equal(p3.getMode(fallback, []), 'LIVE');
  assert.equal(p3.getDiagnostics().measurementSource, 'probe');
});

test('P3 rejects stale current samples and stale probe inputs safely', () => {
  const p3 = load().policies['p3-trend'];
  p3.reset('LIVE');
  const history = [];
  feedTrend(p3, history, 9, () => ({ rtt: 50, loss: 0, jitter: 5 }));
  const stale = makeSample(Date.now() - 10000, { rtt: 700, loss: 0.3 });
  assert.equal(p3.getMode(stale, history), 'LIVE');
  assert.equal(p3.getDiagnostics().reason, 'stale-sample');

  const noFreshProbe = makeSample(Date.now(), { rtt: null, loss: null, jitter: null,
    sinceEchoMs: 5000, timeoutLoss: null });
  assert.equal(p3.getMode(noFreshProbe, []), 'LIVE');
  assert.equal(p3.getDiagnostics().reason, 'trend-insufficient-history');
  assert.equal(p3.getDiagnostics().measurementSource, 'stale-probe-unavailable');
});

test('P3 survives repeated LIVE/ASYNC cycles without retaining old trend windows', () => {
  const p3 = load().policies['p3-trend'];
  p3.reset('LIVE');
  const history = [];
  let index = 0;
  for (let cycle = 0; cycle < 3; cycle += 1) {
    for (let i = 0; i < 12; i += 1, index += 1) {
      feed(p3, history, index, { rtt: 40 + i * 35, loss: i * 0.004, jitter: 5 + i * 8 });
    }
    assert.equal(p3.getDiagnostics().mode, 'ASYNC');
    for (let i = 0; i < 14; i += 1, index += 1) {
      feed(p3, history, index, { rtt: 450 - i * 30, loss: Math.max(0, 0.08 - i * 0.006),
        jitter: Math.max(4, 100 - i * 7) });
    }
    assert.equal(p3.getDiagnostics().mode, 'LIVE');
  }
});

test('P3 validates configuration and keeps its state isolated from P1 and P2', () => {
  const avc = load(true);
  const p1 = avc.policies['p1-naive'];
  const p2 = avc.policies['p2-dam'];
  const p3 = avc.policies['p3-trend'];
  assert.throws(() => p3.configure({ trendWindowSamples: 61 }), /trend-window/);
  assert.throws(() => p3.configure({ deteriorationRttSlopeMsPerSec: 0 }), /positive/);
  assert.throws(() => p3.configure({ unknown: 1 }), /Unknown P3/);
  assert.throws(() => p3.configure({ minTrendElapsedMs: 10000 }), /trend-window/);
  p3.configure({ deteriorationConfirmSamples: 3 });
  p3.reset('LIVE');
  p3.getMode(makeSample(Date.now(), { rtt: 500 }), []);
  assert.equal(p3.getDiagnostics().mode, 'LIVE');

  avc.engine.start({ policyId: 'p1-naive' });
  assert.equal(avc.engine.evaluate(makeSample(Date.now(), { rtt: 500 })).mode, 'LIVE');
  avc.engine.start({ policyId: 'p3-trend' });
  assert.equal(avc.engine.evaluate(makeSample(Date.now(), { rtt: 500 })).historyLength, 0);
  assert.equal(avc.engine.evaluate(makeSample(Date.now(), { rtt: 500 })).mode, 'LIVE');
  avc.engine.start({ policyId: 'p2-dam' });
  assert.equal(avc.engine.evaluate(makeSample(Date.now(), { rtt: 500, loss: 0.1 })).mode, 'LIVE');
  assert.equal(p1.params.degradeSamples, 3);
  assert.equal(p2.params.degradeSamples, 3);
});

test('P3 is selectable through the shared engine and exposes trend evidence in decisions', () => {
  const avc = load(true);
  assert.equal(avc.engine.start({ policyId: 'p3-trend' }), true);
  let decision = null;
  let transitionDecision = null;
  const base = Date.now();
  for (let i = 0; i < 12; i += 1) {
    const current = makeSample(base + i * 1000,
      { rtt: 40 + i * 35, loss: i * 0.004, jitter: 5 + i * 8, tick: i + 1 });
    decision = avc.engine.evaluate(current);
    if (decision.changed) transitionDecision = decision;
  }
  assert.equal(decision.policy, 'P3 trend-based adaptive policy');
  assert.equal(decision.mode, 'ASYNC');
  assert.ok(transitionDecision);
  assert.equal(transitionDecision.reason, 'deterioration-trend-confirmed');
  assert.ok(transitionDecision.diagnostics.trends.rttMs.slopePerSec >= 20);
  assert.ok(transitionDecision.diagnostics.scores.deterioration >=
    transitionDecision.diagnostics.scores.deteriorationLimit);
});
