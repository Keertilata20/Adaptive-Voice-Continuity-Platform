// Developer-only source for deterministic networkStats v1 policy inputs.
// It never changes RTCPeerConnection or the live media path.
(function () {
  'use strict';

  var AVC = (window.AVC = window.AVC || {});
  var sourceEl = document.getElementById('statsSource');
  var lossEl = document.getElementById('simLoss');
  var rttEl = document.getElementById('simRtt');
  var jitterEl = document.getElementById('simJitter');
  var lossValueEl = document.getElementById('simLossValue');
  var rttValueEl = document.getElementById('simRttValue');
  var jitterValueEl = document.getElementById('simJitterValue');
  var scriptButton = document.getElementById('playScriptBtn');
  var stopButton = document.getElementById('stopScriptBtn');
  var stateEl = document.getElementById('simulatorState');

  var source = 'real';
  var values = { loss: 0, rttMs: 50, jitterMs: 5 };
  var sequence = null;
  var sequenceStep = 0;
  var sequenceTick = 0;
  var sequenceRunning = false;
  var sequenceId = null;
  var displayedStep = { name: 'baseline', tick: 0, ticks: 8 };
  var onEvent = null;

  var DEGRADE_RECOVER = {
    id: 'degrade-recover-v1',
    steps: [
      { name: 'baseline', ticks: 8, loss: 0, rttMs: 50, jitterMs: 5 },
      { name: 'degraded', ticks: 12, loss: 0.08, rttMs: 450, jitterMs: 50 },
      { name: 'recovered', ticks: 8, loss: 0, rttMs: 50, jitterMs: 5 }
    ]
  };

  function emit(type, details) {
    if (onEvent) onEvent({ type: type, details: details || {} });
  }

  function renderValues() {
    sourceEl.value = source;
    lossEl.value = String(Math.round(values.loss * 100));
    rttEl.value = String(values.rttMs);
    jitterEl.value = String(values.jitterMs);
    lossValueEl.textContent = Math.round(values.loss * 100) + '%';
    rttValueEl.textContent = values.rttMs + ' ms';
    jitterValueEl.textContent = values.jitterMs + ' ms';
    lossEl.disabled = source !== 'simulated' || sequenceRunning;
    rttEl.disabled = source !== 'simulated' || sequenceRunning;
    jitterEl.disabled = source !== 'simulated' || sequenceRunning;
    stopButton.disabled = !sequenceRunning;
    stateEl.textContent = sequenceRunning
      ? 'Simulated sequence ' + sequenceId + ': ' + displayedStep.name +
        ' (' + displayedStep.tick + '/' + displayedStep.ticks + ' ticks)'
      : (source === 'real' ? 'Policy input: live WebRTC measurements' :
        'Policy input: simulated values; live call is unaffected');
  }

  function setSource(next, fromScript) {
    if (next !== 'real' && next !== 'simulated') return;
    if (source === next) return;
    source = next;
    if (source === 'real' && sequenceRunning) stopSequence(true);
    renderValues();
    if (!fromScript) emit('source', { statsSource: source });
  }

  function stopSequence(emitEvent) {
    if (!sequenceRunning) return;
    sequenceRunning = false;
    var endedId = sequenceId;
    sequence = null;
    sequenceId = null;
    if (emitEvent !== false) emit('script-stop', { statsSource: source, scriptId: endedId });
    renderValues();
  }

  function playSequence() {
    if (sequenceRunning) stopSequence(true);
    sequence = DEGRADE_RECOVER;
    sequenceId = sequence.id;
    sequenceStep = 0;
    sequenceTick = 0;
    displayedStep = { name: 'baseline', tick: 0, ticks: 8 };
    sequenceRunning = true;
    setSource('simulated', true);
    renderValues();
    emit('script-start', { statsSource: 'simulated', scriptId: sequenceId, steps: sequence.steps });
  }

  function advanceSequence() {
    var step = sequence.steps[sequenceStep];
    values = { loss: step.loss, rttMs: step.rttMs, jitterMs: step.jitterMs };
    sequenceTick++;
    displayedStep = { name: step.name, tick: sequenceTick, ticks: step.ticks };
    if (sequenceTick >= step.ticks) {
      if (sequenceStep + 1 < sequence.steps.length) {
        sequenceStep++;
        sequenceTick = 0;
      } else {
        sequenceRunning = false;
        emit('script-complete', { statsSource: 'simulated', scriptId: sequenceId });
        sequence = null;
        sequenceId = null;
      }
    }
    renderValues();
  }

  function freezeDeep(value) {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
    Object.keys(value).forEach(function (key) { freezeDeep(value[key]); });
    return Object.freeze(value);
  }

  function apply(networkStats) {
    if (source !== 'simulated') return networkStats;
    if (sequenceRunning) advanceSequence();

    var simulated = JSON.parse(JSON.stringify(networkStats));
    simulated.rtcp = Object.assign({}, simulated.rtcp, {
      available: true,
      fresh: true,
      ageMs: 0,
      fractionLost: values.loss,
      rttMs: values.rttMs,
      jitterMs: values.jitterMs,
      packetsLost: null
    });
    simulated.probe = Object.assign({}, simulated.probe, {
      open: true,
      rttMs: values.rttMs,
      rttMedianMs: values.rttMs,
      lossFwd: values.loss,
      lossFwdShort: values.loss,
      lossRoundTrip: values.loss,
      jitterMs: values.jitterMs,
      sinceEchoMs: 0
    });
    return freezeDeep(simulated);
  }

  function start(callback) {
    onEvent = callback || null;
    sourceEl.value = source;
    sourceEl.addEventListener('change', function () { setSource(sourceEl.value, false); });
    lossEl.addEventListener('input', function () {
      values.loss = Number(lossEl.value) / 100;
      renderValues();
      emit('values', { statsSource: source, values: values });
    });
    rttEl.addEventListener('input', function () {
      values.rttMs = Number(rttEl.value);
      renderValues();
      emit('values', { statsSource: source, values: values });
    });
    jitterEl.addEventListener('input', function () {
      values.jitterMs = Number(jitterEl.value);
      renderValues();
      emit('values', { statsSource: source, values: values });
    });
    scriptButton.addEventListener('click', playSequence);
    stopButton.addEventListener('click', function () { stopSequence(true); });
    renderValues();
  }

  function getSource() { return source; }
  function getMetadata() {
    return {
      source: source,
      scriptId: sequenceId,
      values: { loss: values.loss, rttMs: values.rttMs, jitterMs: values.jitterMs }
    };
  }

  AVC.simulator = {
    start: start,
    apply: apply,
    getSource: getSource,
    getMetadata: getMetadata
  };
})();
