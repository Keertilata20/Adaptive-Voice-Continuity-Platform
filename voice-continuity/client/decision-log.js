// Session metadata and downloadable policy-switch records.
(function () {
  'use strict';

  var AVC = (window.AVC = window.AVC || {});
  var session = null;
  var events = [];
  var sources = [];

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

  function start(info) {
    var t = now();
    session = {
      id: 'avc-' + t + '-' + Math.random().toString(36).slice(2, 8),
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
  }

  function recordTransition(decision, stats, source, metadata) {
    if (!session || !decision || !decision.changed) return;
    addSource(source);
    var t = now();
    var simulator = metadata || {};
    events.push({
      type: 'switch',
      t: t,
      iso: iso(t),
      tick: stats.tick,
      from: decision.from,
      to: decision.mode,
      policy: decision.policy,
      params: clone(decision.params || {}),
      statsSource: source,
      scriptId: simulator.scriptId || null,
      stats: clone(stats)
    });
  }

  function recordInputEvent(type, details) {
    if (!session) return;
    var t = now();
    if (details && details.statsSource) addSource(details.statsSource);
    events.push(Object.assign({ type: type, t: t, iso: iso(t) }, clone(details || {})));
  }

  function download() {
    if (!session) return false;
    var payload = { session: session, events: events };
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
    return session ? { session: session, eventCount: events.length } : null;
  }

  AVC.decisionLog = {
    start: start,
    recordTransition: recordTransition,
    recordInputEvent: recordInputEvent,
    download: download,
    getSummary: getSummary
  };
})();
