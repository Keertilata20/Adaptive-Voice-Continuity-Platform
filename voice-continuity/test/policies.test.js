'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const clientDir = path.join(__dirname, '..', 'client');

function loadPolicies(includeEngine) {
  const context = { window: {}, Promise };
  context.window = context;
  context.AVC = {};
  ['policies/p1-naive.js', 'policies/p2-dam.js'].forEach(function (file) {
    vm.runInNewContext(fs.readFileSync(path.join(clientDir, file), 'utf8'), context, { filename: file });
  });
  if (includeEngine) {
    vm.runInNewContext(fs.readFileSync(path.join(clientDir, 'engine.js'), 'utf8'), context,
      { filename: 'engine.js' });
  }
  vm.runInNewContext(fs.readFileSync(path.join(clientDir, 'handoff.js'), 'utf8'), context,
    { filename: 'handoff.js' });
  return context.AVC;
}

function sample(options) {
  options = options || {};
  return {
    v: 1,
    t: Date.now(),
    tick: options.tick || 1,
    sendMode: options.sendMode || 'LIVE',
    probe: {
      open: options.open !== false,
      rttMs: options.rttMs === undefined ? 50 : options.rttMs,
      rttMedianMs: options.rttMs === undefined ? 50 : options.rttMs,
      lossFwd: options.loss === undefined ? 0 : options.loss,
      lossFwdShort: options.loss === undefined ? 0 : options.loss,
      lossRoundTrip: options.timeoutLoss === undefined ? 0 : options.timeoutLoss,
      jitterMs: options.jitterMs === undefined ? 5 : options.jitterMs,
      sinceEchoMs: options.sinceEchoMs === undefined ? 0 : options.sinceEchoMs
    },
    rtcp: {
      available: options.rtcpFresh === true,
      fresh: options.rtcpFresh === true,
      ageMs: options.rtcpFresh === true ? 10 : null,
      fractionLost: options.rtcpLoss === undefined ? null : options.rtcpLoss,
      rttMs: options.rtcpRttMs === undefined ? null : options.rtcpRttMs,
      jitterMs: options.rtcpJitterMs === undefined ? null : options.rtcpJitterMs
    }
  };
}

function evaluate(policy, count, options) {
  let mode;
  for (let tick = 0; tick < count; tick += 1) {
    const current = sample(Object.assign({}, options, { tick: tick + 1 }));
    mode = policy.getMode(current, []);
  }
  return mode;
}

test('P1 keeps its three-bad / five-good persistence behavior', () => {
  const p1 = loadPolicies().policies['p1-naive'];
  p1.reset('LIVE');
  assert.equal(evaluate(p1, 2, { rttMs: 400 }), 'LIVE');
  assert.equal(p1.getMode(sample({ rttMs: 400 }), []), 'ASYNC');
  p1.reset('ASYNC');
  assert.equal(evaluate(p1, 4, { rttMs: 50, loss: 0 }), 'ASYNC');
  assert.equal(p1.getMode(sample({ rttMs: 50, loss: 0 }), []), 'LIVE');
});

test('P1 configuration remains unchanged', () => {
  const p1 = loadPolicies().policies['p1-naive'];
  assert.deepEqual(JSON.parse(JSON.stringify(p1.params)), {
    lossThreshold: 0.05,
    rttThresholdMs: 300,
    probeStaleMs: 1500,
    recoveryLossThreshold: 0.02,
    recoveryRttThresholdMs: 200,
    degradeSamples: 3,
    recoverSamples: 5
  });
});

test('P1 uses fresh forward loss and requires three consecutive degraded samples', () => {
  const p1 = loadPolicies().policies['p1-naive'];
  p1.reset('LIVE');
  assert.equal(evaluate(p1, 3, { loss: 0, rttMs: 50 }), 'LIVE');
  p1.reset('LIVE');
  assert.equal(evaluate(p1, 2, { loss: 0.06, rttMs: 50 }), 'LIVE');
  assert.equal(p1.getMode(sample({ loss: 0.06, rttMs: 50 }), []), 'ASYNC');
});

test('P1 stale probe round-trip loss cannot trigger forward-loss degradation', () => {
  const p1 = loadPolicies().policies['p1-naive'];
  p1.reset('LIVE');
  const stale = { sinceEchoMs: 5000, loss: 0, rttMs: 50, timeoutLoss: 0.16 };
  assert.equal(evaluate(p1, 3, stale), 'LIVE');
  const diagnostics = p1.getDiagnostics();
  assert.equal(diagnostics.reason, 'measurement-unavailable');
  assert.equal(diagnostics.measurementSource, 'stale-probe-unavailable');
  assert.equal(diagnostics.measurements.loss, null);
  assert.equal(diagnostics.measurements.rttMs, null);
});

test('P1 unavailable stale samples do not count toward degradation or recovery', () => {
  const p1 = loadPolicies().policies['p1-naive'];
  p1.reset('LIVE');
  assert.equal(evaluate(p1, 2, { loss: 0.06, rttMs: 50 }), 'LIVE');
  assert.equal(p1.getMode(sample({ loss: null, rttMs: null, sinceEchoMs: 5000,
    timeoutLoss: 0.16 }), []), 'LIVE');
  assert.equal(p1.getDiagnostics().reason, 'measurement-unavailable');
  assert.equal(evaluate(p1, 2, { loss: 0.06, rttMs: 50 }), 'LIVE');
  assert.equal(p1.getMode(sample({ loss: 0.06, rttMs: 50 }), []), 'ASYNC');

  p1.reset('ASYNC');
  assert.equal(evaluate(p1, 4, { loss: 0, rttMs: 50 }), 'ASYNC');
  assert.equal(p1.getMode(sample({ loss: null, rttMs: null, sinceEchoMs: 5000,
    timeoutLoss: 0.16 }), []), 'ASYNC');
  assert.equal(evaluate(p1, 4, { loss: 0, rttMs: 50 }), 'ASYNC');
  assert.equal(p1.getMode(sample({ loss: 0, rttMs: 50 }), []), 'LIVE');
});

test('P2 remains LIVE under normal measurements and adapts boundaries to a healthy baseline', () => {
  const p2 = loadPolicies().policies['p2-dam'];
  p2.reset('LIVE');
  const history = [];
  let result = 'LIVE';
  for (let i = 0; i < 8; i += 1) {
    const current = sample({ rttMs: 250, loss: 0.03, tick: i + 1 });
    result = p2.getMode(current, history);
    history.push(current);
  }
  const diag = p2.getDiagnostics();
  assert.equal(result, 'LIVE');
  assert.ok(diag.boundaries.degradeRttMs > p2.params.degradeRttMs);
  assert.ok(diag.boundaries.degradeLoss > p2.params.degradeLoss);
  assert.equal(diag.reason, 'below-degrade-boundary');
});

test('P2 requires consecutive deterioration and tolerates noisy measurements with longer persistence', () => {
  const p2 = loadPolicies().policies['p2-dam'];
  p2.reset('LIVE');
  assert.equal(evaluate(p2, 2, { rttMs: 450, loss: 0.08 }), 'LIVE');
  assert.equal(p2.getMode(sample({ rttMs: 450, loss: 0.08 }), []), 'ASYNC');

  p2.reset('LIVE');
  assert.equal(evaluate(p2, 4, { rttMs: 450, loss: 0.08, jitterMs: 60 }), 'LIVE');
  assert.equal(p2.getMode(sample({ rttMs: 450, loss: 0.08, jitterMs: 60 }), []), 'ASYNC');
  assert.equal(p2.getDiagnostics().reason, 'degradation-persistence-satisfied');
});

test('P2 uses a short but nonzero persistence for severe degradation', () => {
  const p2 = loadPolicies().policies['p2-dam'];
  p2.reset('LIVE');
  assert.equal(p2.getMode(sample({ rttMs: 700, loss: 0.2, jitterMs: 60 }), []), 'LIVE');
  assert.equal(p2.getMode(sample({ rttMs: 700, loss: 0.2, jitterMs: 60 }), []), 'ASYNC');
});

test('P2 requires sustained recovery and extends recovery persistence when noisy', () => {
  const p2 = loadPolicies().policies['p2-dam'];
  p2.reset('ASYNC');
  assert.equal(evaluate(p2, 4, { rttMs: 50, loss: 0 }), 'ASYNC');
  assert.equal(p2.getMode(sample({ rttMs: 50, loss: 0 }), []), 'LIVE');

  p2.reset('ASYNC');
  assert.equal(evaluate(p2, 7, { rttMs: 50, loss: 0, jitterMs: 60 }), 'ASYNC');
  assert.equal(p2.getMode(sample({ rttMs: 50, loss: 0, jitterMs: 60 }), []), 'LIVE');
});

test('P2 safely preserves mode and clears persistence for stale or unavailable measurements', () => {
  const p2 = loadPolicies().policies['p2-dam'];
  p2.reset('LIVE');
  p2.getMode(sample({ rttMs: 450, loss: 0.08 }), []);
  p2.getMode(sample({ open: false, rtcpFresh: false }), []);
  assert.equal(p2.getDiagnostics().reason, 'measurement-unavailable');
  assert.equal(p2.getMode(sample({ rttMs: 450, loss: 0.08 }), []), 'LIVE');
  assert.equal(p2.getMode(sample({ rttMs: null, loss: null, sinceEchoMs: 2000,
    timeoutLoss: null }), []), 'LIVE');

  p2.reset('ASYNC');
  assert.equal(p2.getMode(sample({ open: false, rtcpFresh: true,
    rtcpRttMs: 50, rtcpLoss: 0 }), []), 'ASYNC');
  assert.equal(p2.getDiagnostics().measurementSource, 'fresh-rtcp');
});

test('P2 handles repeated complete degradation and recovery cycles', () => {
  const p2 = loadPolicies().policies['p2-dam'];
  p2.reset('LIVE');
  for (let cycle = 0; cycle < 3; cycle += 1) {
    assert.equal(evaluate(p2, 3, { rttMs: 450, loss: 0.08 }), 'ASYNC');
    assert.equal(evaluate(p2, 5, { rttMs: 50, loss: 0 }), 'LIVE');
  }
});

test('P2 thresholds and persistence can be configured with validation', () => {
  const p2 = loadPolicies().policies['p2-dam'];
  p2.configure({ degradeSamples: 2, degradeRttMs: 350 });
  p2.reset('LIVE');
  assert.equal(evaluate(p2, 1, { rttMs: 500, loss: 0.1 }), 'LIVE');
  assert.equal(p2.getMode(sample({ rttMs: 500, loss: 0.1 }), []), 'ASYNC');
  assert.throws(() => p2.configure({ recoverRttMs: 400 }), /hysteresis bounds/);
});

test('switching between P1 and P2 resets private policy state and shared engine history', () => {
  const avc = loadPolicies(true);
  const engine = avc.engine;
  assert.equal(engine.start({ policyId: 'p1-naive' }), true);
  engine.evaluate(sample({ rttMs: 400 }));
  engine.evaluate(sample({ rttMs: 400 }));
  assert.equal(engine.start({ policyId: 'p2-dam' }), true);
  assert.equal(engine.evaluate(sample({ rttMs: 400, loss: 0.1 })).historyLength, 0);
  assert.equal(engine.evaluate(sample({ rttMs: 400, loss: 0.1 })).mode, 'LIVE');
  const p2Transition = engine.evaluate(sample({ rttMs: 400, loss: 0.1 }));
  assert.equal(p2Transition.mode, 'ASYNC');
  assert.equal(p2Transition.diagnostics.reason, 'degradation-persistence-satisfied');

  assert.equal(engine.start({ policyId: 'p1-naive' }), true);
  assert.equal(engine.evaluate(sample({ rttMs: 400 })).historyLength, 0);
  assert.equal(engine.evaluate(sample({ rttMs: 400 })).mode, 'LIVE');
  assert.equal(engine.evaluate(sample({ rttMs: 400 })).mode, 'ASYNC');
  assert.equal(engine.evaluate(sample({ open: false, rtcpFresh: false })).mode, 'ASYNC');
});

test('decision exports retain per-sample inputs, parameters, reason, and simulated-source metadata', () => {
  let blobPayload = null;
  const fakeUrl = { createObjectURL: blob => { blobPayload = blob.parts[0]; return 'blob:test'; },
    revokeObjectURL: function () {} };
  const fakeDocument = {
    body: { appendChild: function () {} },
    createElement: function () { return { click: function () {}, remove: function () {} }; }
  };
  class FakeBlob { constructor(parts) { this.parts = parts; } }
  const context = { window: {}, navigator: { userAgent: 'policy-test' }, Blob: FakeBlob,
    URL: fakeUrl, document: fakeDocument, Date, Math };
  context.window = context;
  context.setTimeout = function () {};
  context.window.setTimeout = context.setTimeout;
  context.AVC = {};
  vm.runInNewContext(fs.readFileSync(path.join(clientDir, 'decision-log.js'), 'utf8'), context);
  const stats = sample({ rttMs: 500, loss: 0.1, tick: 7 });
  const decision = { policy: 'P2 DAM test', params: { degradeSamples: 3 }, from: 'LIVE',
    mode: 'ASYNC', changed: true, reason: 'degradation-persistence-satisfied',
    diagnostics: { boundaryMs: 350, streak: 0 } };
  context.AVC.decisionLog.start({ policy: decision.policy, params: decision.params, statsSource: 'simulated' });
  context.AVC.decisionLog.recordDecision(decision, stats, 'simulated', { scriptId: 'test-sequence' });
  context.AVC.decisionLog.recordTransition(decision, stats, 'simulated', { scriptId: 'test-sequence' });
  assert.equal(context.AVC.decisionLog.download(), true);
  const exported = JSON.parse(blobPayload);
  assert.equal(exported.events.length, 2);
  assert.equal(exported.events[0].type, 'decision');
  assert.equal(exported.events[0].reason, 'degradation-persistence-satisfied');
  assert.equal(exported.events[0].diagnostics.boundaryMs, 350);
  assert.equal(exported.events[0].stats.tick, 7);
  assert.equal(exported.events[0].statsSource, 'simulated');
  assert.equal(exported.events[0].scriptId, 'test-sequence');
  assert.equal(exported.events[1].type, 'switch');
  assert.equal(exported.events[1].reason, 'degradation-persistence-satisfied');
  for (let i = 0; i < 3600; i += 1) context.AVC.decisionLog.recordInputEvent('sample-marker', { i });
  assert.equal(context.AVC.decisionLog.download(), true);
  const bounded = JSON.parse(blobPayload);
  assert.equal(bounded.events.length, 3600);
  assert.equal(bounded.eventsDropped, 2);
});

test('simulated proposals stay out of the automatic handoff path', () => {
  const app = fs.readFileSync(path.join(clientDir, 'app.js'), 'utf8');
  const start = app.indexOf("if (statsSource === 'simulated') {");
  const end = app.indexOf('var handoffState = handoff.getState();', start);
  assert.ok(start >= 0 && end > start);
  const branch = app.slice(start, end);
  const simulatedBranch = branch.slice(0, branch.indexOf('} else {'));
  const realBranch = branch.slice(branch.indexOf('} else {'));
  assert.match(simulatedBranch, /simulatedProposal = decision\.mode/);
  assert.match(simulatedBranch, /outcome = 'dry-run'/);
  assert.doesNotMatch(simulatedBranch, /handoff\.setPolicyMode/);
  assert.match(realBranch, /handoff\.setPolicyMode\(decision\.mode, 'real', decisionId\)/);
});

test('real P2 proposals reach handoff, which reports applied state only after replaceTrack succeeds', async () => {
  const avc = loadPolicies(true);
  const engine = avc.engine;
  engine.start({ policyId: 'p2-dam' });
  const micTrack = { readyState: 'live' };
  let outgoingTrack = micTrack;
  let releaseReplace;
  let replaceCount = 0;
  const sender = { replaceTrack: function (next) {
    replaceCount += 1;
    if (next === null) return new Promise(function (resolve) {
      releaseReplace = function () { outgoingTrack = null; resolve(); };
    });
    outgoingTrack = next;
    return Promise.resolve();
  } };
  const handoff = avc.handoff.create();
  handoff.attach({ sender, micTrack, isCurrent: function () { return true; } });

  let transition;
  for (let i = 0; i < 3; i += 1) {
    const decision = engine.evaluate(sample({ tick: i + 1, rttMs: 450, loss: 0.08 }));
    transition = handoff.setPolicyMode(decision.mode, 'real');
  }
  await Promise.resolve(); await Promise.resolve();
  assert.equal(replaceCount, 1);
  assert.equal(handoff.getState().desiredMode, 'ASYNC');
  assert.equal(handoff.getState().appliedMode, 'LIVE');
  assert.equal(outgoingTrack, micTrack);
  releaseReplace();
  assert.equal(await transition, true);
  assert.equal(handoff.getState().appliedMode, 'ASYNC');
  assert.equal(outgoingTrack, null);
  assert.equal(micTrack.readyState, 'live');

  for (let i = 0; i < 5; i += 1) {
    const decision = engine.evaluate(sample({ tick: i + 4, rttMs: 50, loss: 0 }));
    transition = handoff.setPolicyMode(decision.mode, 'real');
  }
  assert.equal(await transition, true);
  assert.equal(handoff.getState().appliedMode, 'LIVE');
  assert.equal(outgoingTrack, micTrack);

  const failed = avc.handoff.create();
  failed.attach({ sender: { replaceTrack: function () { return Promise.reject(new Error('replace failed')); } },
    micTrack, isCurrent: function () { return true; } });
  assert.equal(await failed.setPolicyMode('ASYNC', 'real'), false);
  assert.equal(failed.getState().desiredMode, 'ASYNC');
  assert.equal(failed.getState().appliedMode, 'LIVE');
  assert.equal(failed.getState().error, 'replace failed');
});

test('decision-log exports preserve a shared run ID and timestamped manual markers', () => {
  let capturedBlob;
  const context = {
    AVC: {},
    navigator: { userAgent: 'test-browser' },
    Blob: class BlobMock { constructor(parts) { this.parts = parts; } },
    URL: { createObjectURL: function (blob) { capturedBlob = blob; return 'blob:test'; },
      revokeObjectURL: function () {} },
    document: {
      body: { appendChild: function () {} },
      createElement: function () { return { click: function () {}, remove: function () {} }; }
    },
    setTimeout: function () {}
  };
  context.window = context;
  vm.runInNewContext(fs.readFileSync(path.join(clientDir, 'decision-log.js'), 'utf8'), context,
    { filename: 'decision-log.js' });

  const log = context.AVC.decisionLog;
  assert.equal(log.setRunId('p3-run-01'), true);
  assert.equal(log.setRunId('invalid run id'), false);
  log.start({ policy: 'P3', statsSource: 'real' });
  const marker = log.recordInputEvent('experiment-marker', {
    phase: 'impairment-start', runId: 'wrong-id', statsSource: 'real'
  });
  assert.equal(marker.runId, 'p3-run-01');
  assert.equal(marker.t > 0, true);
  assert.equal(marker.iso, new Date(marker.t).toISOString());
  assert.equal(log.download(), true);

  const exported = JSON.parse(capturedBlob.parts[0]);
  assert.equal(exported.session.runId, 'p3-run-01');
  assert.equal(exported.events.length, 1);
  assert.deepEqual(exported.events[0], {
    type: 'experiment-marker',
    t: marker.t,
    iso: marker.iso,
    phase: 'impairment-start',
    runId: 'p3-run-01',
    statsSource: 'real'
  });
});
