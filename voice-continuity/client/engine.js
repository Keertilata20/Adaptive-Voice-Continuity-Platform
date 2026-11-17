// Phase 2a step 2: policy selection, shared history, and decision validation.
// The engine proposes a send mode; it does not touch the WebRTC media path.
(function () {
  'use strict';

  var AVC = (window.AVC = window.AVC || {});
  var HISTORY_LIMIT = 60;
  var current = null;
  var history = [];
  var currentMode = 'LIVE';
  var onEvent = null;

  function emit(message) {
    if (onEvent) onEvent(message);
  }

  function start(options) {
    options = options || {};
    onEvent = options.onEvent || null;
    var policies = AVC.policies || {};
    var requested = options.policyId || 'p1-naive';
    var policy = policies[requested];

    if (!policy) {
      emit('Unknown policy "' + requested + '"; using p1-naive');
      requested = 'p1-naive';
      policy = policies[requested];
    }
    if (!policy || typeof policy.getMode !== 'function') {
      current = null;
      emit('No valid policy module loaded');
      return false;
    }

    current = policy;
    history = [];
    currentMode = 'LIVE';
    if (typeof current.reset === 'function') current.reset(currentMode);

    emit('Policy active: ' + current.name + ' ' + JSON.stringify(current.params || {}));
    emit('Policy decisions propose a send mode; the app applies real-source proposals');
    return true;
  }

  function evaluate(networkStats) {
    if (!current || !networkStats || networkStats.v !== 1) return null;

    var readOnlyHistory = Object.freeze(history.slice());
    var proposed;
    var diagnostics = null;
    try {
      proposed = current.getMode(networkStats, readOnlyHistory);
      if (typeof current.getDiagnostics === 'function') diagnostics = current.getDiagnostics();
    } catch (err) {
      emit('Policy error: ' + err.message + '; keeping ' + currentMode);
      proposed = currentMode;
    }

    if (proposed !== 'LIVE' && proposed !== 'ASYNC') {
      emit('Policy returned invalid mode ' + String(proposed) + '; keeping ' + currentMode);
      proposed = currentMode;
    }

    var from = currentMode;
    currentMode = proposed;
    if (history.length === HISTORY_LIMIT) history.shift();
    history.push(networkStats);

    return {
      policy: current.name,
      params: current.params || {},
      mode: currentMode,
      from: from,
      changed: from !== currentMode,
      historyLength: readOnlyHistory.length,
      reason: diagnostics && diagnostics.reason ? diagnostics.reason :
        (from !== currentMode ? 'policy-transition' : 'policy-mode-unchanged'),
      diagnostics: diagnostics
    };
  }

  function reset(initialMode) {
    if (!current) return false;
    currentMode = initialMode === 'ASYNC' ? 'ASYNC' : 'LIVE';
    history = [];
    if (typeof current.reset === 'function') current.reset(currentMode);
    emit('Policy state reset to ' + currentMode);
    return true;
  }

  function stop() {
    if (current && typeof current.reset === 'function') current.reset('LIVE');
    current = null;
    history = [];
    currentMode = 'LIVE';
    onEvent = null;
  }

  function describe() {
    if (!current) return null;
    return { policy: current.name, params: current.params || {} };
  }

  AVC.engine = {
    start: start,
    evaluate: evaluate,
    reset: reset,
    stop: stop,
    describe: describe,
    historyLimit: HISTORY_LIMIT
  };
})();
