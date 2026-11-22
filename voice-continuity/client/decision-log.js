// Session metadata and downloadable policy-switch records.
(function () {
  'use strict';

  var AVC = (window.AVC = window.AVC || {});
  var EVENT_LIMIT = 3600;
  var session = null;
  var events = [];
  var sources = [];
  var eventsDropped = 0;
  var configuredRunId = '';

  function now() { return Date.now(); }
  function iso(t) { return new Date(t).toISOString(); }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function addSource(source) {
    if (sources.indexOf(source) === -1) sources.push(source);
    if (session) {
      session.statsSources = sources.slice();
      session.statsSource = sources.length > 1 ? 'mixed' : sources[0];
    }
  }

  function appendEvent(event) {
    if (session && session.runId) event.runId = session.runId;
    events.push(event);
    if (events.length > EVENT_LIMIT) {
      events.shift();
      eventsDropped += 1;
    }
  }

  function start(info) {
    var t = now();
    session = {
      id: 'avc-' + t + '-' + Math.random().toString(36).slice(2, 8),
      runId: configuredRunId || null,
      startedAt: t,
      userAgent: navigator.userAgent,
      policy: info.policy,
      params: clone(info.params || {}),
      statsSource: info.statsSource || 'real',
      statsSources: [info.statsSource || 'real'],
      simulator: clone(info.simulator || {})
    };
    events = [];
    sources = [info.statsSource || 'real'];
    eventsDropped = 0;
  }

  function recordTransition(decision, stats, source, metadata, runtime) {
    if (!session || !decision || !decision.changed) return;
    addSource(source);
    var t = now();
    var simulator = metadata || {};
    appendEvent({
      type: 'switch',
      t: t,
      iso: iso(t),
      tick: stats.tick,
      from: decision.from,
      to: decision.mode,
      reason: decision.reason || null,
      diagnostics: clone(decision.diagnostics || {}),
      policy: decision.policy,
      params: clone(decision.params || {}),
      statsSource: source,
      scriptId: simulator.scriptId || null,
      stats: clone(stats),
      runtime: clone(runtime || {})
    });
  }

  function recordDecision(decision, stats, source, metadata, runtime) {
    if (!session || !decision || !stats) return;
    addSource(source);
    var simulator = metadata || {};
    var t = now();
    appendEvent({
      type: 'decision',
      t: t,
      iso: iso(t),
      tick: stats.tick,
      from: decision.from,
      to: decision.mode,
      changed: !!decision.changed,
      reason: decision.reason || null,
      policy: decision.policy,
      params: clone(decision.params || {}),
      diagnostics: clone(decision.diagnostics || {}),
      statsSource: source,
      scriptId: simulator.scriptId || null,
      stats: clone(stats),
      runtime: clone(runtime || {})
    });
  }

  function recordInputEvent(type, details) {
    if (!session) return null;
    var t = now();
    if (details && details.statsSource) addSource(details.statsSource);
    var event = Object.assign({ type: type, t: t, iso: iso(t) }, clone(details || {}));
    appendEvent(event);
    return event;
  }

  function setRunId(runId) {
    var value = String(runId || '').trim();
    if (value && (value.length > 80 || !/^[A-Za-z0-9._-]+$/.test(value))) return false;
    configuredRunId = value;
    return true;
  }

  function download() {
    if (!session) return false;
    var payload = { session: session, events: events, eventsDropped: eventsDropped,
      eventWindowLimit: EVENT_LIMIT };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    var stamp = new Date().toISOString().replace(/[:.]/g, '-');
    a.href = url;
    a.download = 'avc-switches-' + stamp + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    return true;
  }

  function getSummary() {
    return session ? { session: session, eventCount: events.length, eventsDropped: eventsDropped,
      eventWindowLimit: EVENT_LIMIT } : null;
  }

  AVC.decisionLog = {
    start: start,
    recordTransition: recordTransition,
    recordDecision: recordDecision,
    recordInputEvent: recordInputEvent,
    setRunId: setRunId,
    download: download,
    getSummary: getSummary
  };
})();
