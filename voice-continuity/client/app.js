(function () {
  'use strict';

  // Adaptive Voice Continuity: monitor, policy decisions, and per-direction handoff.

  var ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];
  var ICE_STALL_WARN_MS = 15000;
  var AUDIO_CHECK_MS = 4000;

  var AVC = window.AVC || {};

  var roomInput = document.getElementById('room');
  var joinBtn = document.getElementById('joinBtn');
  var hangupBtn = document.getElementById('hangupBtn');
  var statusEl = document.getElementById('status');
  var logEl = document.getElementById('log');
  var remoteAudio = document.getElementById('remoteAudio');
  var statsView = document.getElementById('statsView');
  var policyView = document.getElementById('policyView');
  var localModeStatus = document.getElementById('localModeStatus');
  var peerModeStatus = document.getElementById('peerModeStatus');
  var modeMismatch = document.getElementById('modeMismatch');
  var downloadLogBtn = document.getElementById('downloadLogBtn');
  var debugView = document.getElementById('debugView');
  var verifyBtn = document.getElementById('verifyBtn');
  var reportBtn = document.getElementById('reportBtn');
  var reportOut = document.getElementById('reportOut');
  var recordChunksBtn = document.getElementById('recordChunksBtn');
  var stopChunksBtn = document.getElementById('stopChunksBtn');
  var recordingStatus = document.getElementById('recordingStatus');
  var recordingMetrics = document.getElementById('recordingMetrics');
  var recordedChunks = document.getElementById('recordedChunks');
  var receivedChunks = document.getElementById('receivedChunks');
  var downloadTransferLogBtn = document.getElementById('downloadTransferLogBtn');
  var transferPhase = document.getElementById('transferPhase');
  var markTransferPhaseBtn = document.getElementById('markTransferPhaseBtn');
  var experimentRunIdInput = document.getElementById('experimentRunId');
  var generateRunIdBtn = document.getElementById('generateRunIdBtn');
  var applyRunIdBtn = document.getElementById('applyRunIdBtn');
  var experimentRunStatus = document.getElementById('experimentRunStatus');
  var markImpairmentStartBtn = document.getElementById('markImpairmentStartBtn');
  var markRecoveryStartBtn = document.getElementById('markRecoveryStartBtn');
  var experimentMarkerStatus = document.getElementById('experimentMarkerStatus');

  var VERIFY_BTN_STOP = 'VERIFY: stop sending (replaceTrack(null))';
  var VERIFY_BTN_RESUME = 'VERIFY: return to policy control';

  var ws = null;
  var pc = null;
  var localStream = null;
  var remoteDescSet = false;
  var pendingCandidates = [];
  var iceStallTimer = null;
  var audioCheckTimer = null;
  var candCount = { local: {}, remote: {} };
  var audioSender = null;
  var manualRecorder = null, manualRecorderStream = null, manualRecorderTimer = null;
  var manualRecorderContext = null, manualRecorderStartedAt = 0, manualRecorderParts = [],
    manualRecorderError = null, manualFailedChunk = null, manualStopWaiters = [];
  var probeSession = null;
  var chunkUrls = [];
  var recorderMetrics = null;
  var recorderStopping = false;
  var asyncRecorder = null;
  var microphoneMuted = false;
  var automaticRecording = false;
  var activePolicyDecisionId = null;
  var recordingDecisionId = null;
  var continuityCircuitOpen = false;
  var continuityContext = null;
  var safetyRetryTimer = null;
  var safetyRetryAttempts = 0;
  var voiceTransfersByChunkId = Object.create(null);
  var receivedVoiceTransfers = Object.create(null);
  var observedAudioTracks = new WeakSet();
  var lastPeerMode = null;
  var simulatedProposal = null;
  var handoff = AVC.handoff.create({
    onState: renderHandoffState,
    onApplied: handleHandoffApplied,
    onEvent: handleHandoffEvent,
    beforeApply: beforeHandoffApply,
    onFailure: handleHandoffFailure
  });
  var audioDeviceController = AVC.audioDeviceController ? AVC.audioDeviceController.create({
    mediaDevices: navigator.mediaDevices,
    storage: window.localStorage,
    outputElement: remoteAudio,
    getState: function () {
      var state = handoff.getState();
      return { stream: localStream, muted: microphoneMuted, hasCall: !!pc,
        mediaConnected: !!(pc && pc.connectionState === 'connected'),
        appliedMode: state.appliedMode, transitionPending: state.pending,
        recorderStopping: recorderStopping, recording: !!(asyncRecorder && asyncRecorder.isRecording()) || !!manualRecorder };
    },
    replaceInput: function (nextStream, nextTrack) {
      var oldStream = localStream, oldTrack = oldStream && oldStream.getAudioTracks()[0];
      observeAudioTrack(nextTrack, 'microphone-settings-replacement');
      log('Microphone replacement starting: ' + JSON.stringify({ at: Date.now(), oldTrack: audioTrackInfo(oldTrack), newTrack: audioTrackInfo(nextTrack), mode: handoff.getState().appliedMode }));
      var replacement = pc && audioSender ? Promise.resolve(audioSender.replaceTrack(nextTrack)) : Promise.resolve();
      return replacement.then(function () {
        localStream = nextStream;
        if (handoff && typeof handoff.updateMicTrack === 'function') handoff.updateMicTrack(nextTrack);
        if (oldStream && oldStream !== nextStream) oldStream.getTracks().forEach(function (track) { stopMediaTrack(track, 'microphone-settings-replaced'); });
        log('Microphone replacement completed: ' + JSON.stringify({ at: Date.now(), track: audioTrackInfo(nextTrack) }));
        dumpAudioGraph('audio-settings-track-replaced');
        window.dispatchEvent(new CustomEvent('avc:audio-settings-applied', { detail: { trackId: nextTrack.id } }));
      });
    },
    log: function (message) { log(message); }
  }) : null;
  AVC.audioDeviceControllerInstance = audioDeviceController;
  AVC.getAudioPreference = function () { return audioDeviceController ? audioDeviceController.read() : {}; };
  AVC.startMicrophoneTest = function () {
    if (localStream) return Promise.resolve({ stream: localStream, temporary: false });
    if (!audioDeviceController || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return Promise.reject(new Error('Microphone access is unavailable.'));
    return navigator.mediaDevices.getUserMedia(audioDeviceController.constraintsFor(audioDeviceController.read()))
      .then(function (stream) { stream.getAudioTracks().forEach(function (track) { observeAudioTrack(track, 'microphone-test'); }); return { stream: stream, temporary: true }; });
  };
  AVC.stopMicrophoneTest = function (handle) {
    if (handle && handle.temporary && handle.stream) handle.stream.getTracks().forEach(function (track) { stopMediaTrack(track, 'microphone-test-finished'); });
  };
  AVC.audioDiagnostics = function (reason) {
    var track = localStream && localStream.getAudioTracks()[0];
    log('Audio settings diagnostics (' + reason + '): ' + JSON.stringify({ at: Date.now(), supported: audioDeviceController && audioDeviceController.supported(),
      preferences: audioDeviceController && audioDeviceController.read(), effectiveSettings: audioDeviceController && audioDeviceController.effectiveSettings(track),
      track: audioTrackInfo(track), outputSelectionSupported: typeof remoteAudio.setSinkId === 'function' }));
    logAudioDevices(reason);
    dumpAudioGraph(reason);
  };
  AVC.audioSettingsState = function () {
    var state = handoff.getState(), track = localStream && localStream.getAudioTracks()[0];
    return { preferences: audioDeviceController && audioDeviceController.read(), supported: audioDeviceController && audioDeviceController.supported(),
      effective: audioDeviceController && audioDeviceController.effectiveSettings(track), track: track,
      recording: !!(asyncRecorder && asyncRecorder.isRecording()), recorderStopping: recorderStopping,
      appliedMode: state.appliedMode, transitionPending: state.pending, hasCall: !!pc,
      mediaConnected: !!(pc && pc.connectionState === 'connected') };
  };
  AVC.canRecordMicrophoneTest = function () {
    var current = AVC.audioSettingsState();
    return !current.recording && !current.recorderStopping && (!current.hasCall ||
      (current.appliedMode === 'LIVE' && !current.transitionPending));
  };
  AVC.startManualVoiceNote = function (conversation) {
    if (!conversation || typeof conversation.conversationId !== 'string' || !/^[a-f0-9]{64}$/.test(conversation.conversationId)) return Promise.reject(new Error('Choose a paired conversation before recording a voice note.'));
    if (AVC.productCall || pc) return Promise.reject(new Error('Finish the call before recording a separate voice note.'));
    if (manualRecorder) return Promise.reject(new Error('A voice note is already recording.'));
    if (!AVC.productVoiceDelivery || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) return Promise.reject(new Error('Voice note recording is unavailable in this browser.'));
    var constraints = audioDeviceController ? audioDeviceController.constraintsFor(audioDeviceController.read()) : { audio: true, video: false };
    return navigator.mediaDevices.getUserMedia(constraints).then(function (stream) {
      var supportedType = '';
      ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].some(function (type) {
        if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(type)) { supportedType = type; return true; }
        return false;
      });
      try { manualRecorder = new MediaRecorder(stream, supportedType ? { mimeType: supportedType } : undefined); }
      catch (error) { stream.getTracks().forEach(function (track) { track.stop(); }); throw error; }
      manualRecorderStream = stream; manualRecorderContext = conversation; manualRecorderStartedAt = Date.now();
      manualRecorderParts = []; manualRecorderError = null; manualFailedChunk = null;
      var recorder = manualRecorder;
      recorder.ondataavailable = function (event) { if (event.data && event.data.size) manualRecorderParts.push(event.data); };
      recorder.onerror = function (event) { manualRecorderError = event.error || new Error('Voice note recording failed.'); };
      recorder.onstop = function () {
        clearTimeout(manualRecorderTimer); manualRecorderTimer = null;
        var durationMs = Math.min(10000, Math.max(0, Date.now() - manualRecorderStartedAt));
        var blob = new Blob(manualRecorderParts, { type: recorder.mimeType || supportedType || 'audio/webm' });
        var context = manualRecorderContext, waiters = manualStopWaiters; manualStopWaiters = [];
        manualRecorder = null; manualRecorderContext = null; manualRecorderParts = [];
        if (manualRecorderStream) { manualRecorderStream.getTracks().forEach(function (track) { track.stop(); }); manualRecorderStream = null; }
        if (manualRecorderError) { var recorderMessage = manualRecorderError.message || 'Voice note recording failed.'; window.dispatchEvent(new CustomEvent('avc:manual-recording-state', { detail: { recording: false, error: recorderMessage, retryAvailable: false, conversationId: context && context.conversationId } })); waiters.forEach(function (waiter) { waiter.reject(new Error(recorderMessage)); }); return; }
        if (!blob.size || durationMs < 350 || durationMs > 10000) { var emptyMessage = 'The voice note was too short or empty; nothing was sent.'; window.dispatchEvent(new CustomEvent('avc:manual-recording-state', { detail: { recording: false, error: emptyMessage, retryAvailable: false, conversationId: context && context.conversationId } })); waiters.forEach(function (waiter) { waiter.reject(new Error(emptyMessage)); }); return; }
        var chunk = { chunkId: 'voice-note-' + (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)),
          seq: 1, blob: blob, mimeType: blob.type, size: blob.size, durationMs: durationMs, tStart: manualRecorderStartedAt };
        manualFailedChunk = { chunk: chunk, context: context };
        AVC.productVoiceDelivery.enqueue(chunk, context).then(function (message) {
          manualFailedChunk = null; window.dispatchEvent(new CustomEvent('avc:manual-recording-state', { detail: { recording: false, saved: true, retryAvailable: false, conversationId: context && context.conversationId } })); waiters.forEach(function (waiter) { waiter.resolve(message); });
        }).catch(function (error) { var errorMessage = error.message || String(error); window.dispatchEvent(new CustomEvent('avc:manual-recording-state', { detail: { recording: false, error: errorMessage, retryAvailable: !!manualFailedChunk, conversationId: context && context.conversationId } })); waiters.forEach(function (waiter) { waiter.reject(error); }); });
      };
      try {
        recorder.start();
        manualRecorderTimer = setTimeout(function () { if (recorder.state === 'recording') recorder.stop(); }, 10000);
        window.dispatchEvent(new CustomEvent('avc:manual-recording-state', { detail: { recording: true, error: null, retryAvailable: false } }));
        return true;
      } catch (error) {
        manualRecorder = null; stream.getTracks().forEach(function (track) { track.stop(); }); manualRecorderStream = null; throw error;
      }
    });
  };
  AVC.stopManualVoiceNote = function () {
    if (!manualRecorder) return Promise.reject(new Error('No voice note is recording.'));
    return new Promise(function (resolve, reject) {
      manualStopWaiters.push({ resolve: resolve, reject: reject });
      if (manualRecorder.state === 'recording') manualRecorder.stop();
    });
  };
  AVC.retryFailedManualVoiceNote = function () {
    if (!manualFailedChunk || !AVC.productVoiceDelivery) return Promise.reject(new Error('There is no unsaved voice note to retry.'));
    var failed = manualFailedChunk;
    return AVC.productVoiceDelivery.enqueue(failed.chunk, failed.context).then(function (message) { if (manualFailedChunk === failed) manualFailedChunk = null; return message; });
  };
  AVC.isManualVoiceRecording = function () { return !!manualRecorder; };

  function beforeHandoffApply(targetMode, appliedMode) {
    if (targetMode !== 'LIVE' || appliedMode !== 'ASYNC' || !automaticRecording ||
        !asyncRecorder || !asyncRecorder.isRecording()) return Promise.resolve();
    recorderStopping = true;
    updateRecordingControls();
    recordingStatus.textContent = 'Network recovered. Saving the final voice chunk before returning to LIVE…';
    return new Promise(function (resolve, reject) {
      asyncRecorder.stop(function (error) {
        recorderStopping = false;
        updateRecordingControls();
        if (error) reject(error);
        else resolve();
      });
    });
  }

  function handleHandoffFailure(targetMode, appliedMode) {
    if (targetMode === 'LIVE' && appliedMode === 'ASYNC' && automaticRecording &&
        !continuityCircuitOpen && continuityContext && asyncRecorder && !asyncRecorder.isRecording()) {
      if (!asyncRecorder.start(localStream)) continuityFailure('Recording could not resume after a failed LIVE handoff.');
    }
  }

  function continuityFailure(message) {
    continuityCircuitOpen = true;
    window.dispatchEvent(new CustomEvent('avc:recording-state', { detail: false }));
    window.dispatchEvent(new CustomEvent('avc:continuity-error', { detail: message }));
    if (AVC.decisionLog) AVC.decisionLog.recordInputEvent('continuity-failure', {
      message: message, decisionId: recordingDecisionId || activePolicyDecisionId || null,
      callId: AVC.productCall && (AVC.productCall.id || AVC.productCall.callId) || null,
      conversationId: AVC.productCall && AVC.productCall.conversationId || null
    });
    if (handoff.getState().appliedMode === 'ASYNC') {
      handoff.setPolicyMode('LIVE', 'continuity-safety', recordingDecisionId || activePolicyDecisionId || null);
    }
  }

  function scheduleSafetyRetry() {
    if (safetyRetryTimer || handoff.getState().appliedMode !== 'ASYNC' || handoff.getState().desiredMode !== 'LIVE') return;
    var delay = Math.min(15000, 1000 * Math.pow(2, safetyRetryAttempts));
    safetyRetryAttempts += 1;
    safetyRetryTimer = setTimeout(function () {
      safetyRetryTimer = null;
      if (handoff.getState().appliedMode === 'ASYNC' && handoff.getState().desiredMode === 'LIVE') handoff.retry();
    }, delay);
  }

  function startAutomaticRecording(decisionId) {
    if (!AVC.productCall || AVC.productCall.continuityEnabled !== true || !localStream || !asyncRecorder) return false;
    if (automaticRecording && asyncRecorder.isRecording()) return true;
    try {
      continuityContext = AVC.continuityContext.fromProductCall(AVC.productCall, {
        senderName: AVC.productUserName || '', recipientName: AVC.productPeerName || ''
      });
    } catch (error) {
      continuityContext = null;
      continuityFailure('Automatic recording has no authorized paired conversation context: ' + error.message + '. AVCP is returning to LIVE.');
      return false;
    }
    automaticRecording = true;
    recordingDecisionId = decisionId || activePolicyDecisionId;
    var recordingTrack = localStream.getAudioTracks()[0];
    log('Automatic MediaRecorder starts from the microphone track also used by the WebRTC sender: ' +
      audioTrackInfo(recordingTrack) + ' at ' + Date.now());
    if (!asyncRecorder.start(localStream)) {
      automaticRecording = false;
      recordingDecisionId = null;
      continuityFailure('Automatic recording is unavailable in this browser. AVCP is returning the call to LIVE.');
      return false;
    }
    if (AVC.decisionLog) AVC.decisionLog.recordInputEvent('automatic-recording-started', {
      decisionId: recordingDecisionId, callId: AVC.productCall.id || AVC.productCall.callId || null,
      conversationId: AVC.productCall.conversationId || null
    });
    window.dispatchEvent(new CustomEvent('avc:recording-state', { detail: true }));
    return true;
  }

  function recordTransferEvent(type, details) {
    if (AVC.transferLog) AVC.transferLog.record(type, details);
  }

  function canRecordChunks() {
    if (!asyncRecorder || !localStream || recorderStopping || asyncRecorder.isRecording()) return false;
    var tracks = localStream.getAudioTracks();
    if (!tracks.length || tracks[0].readyState !== 'live') return false;
    var mode = handoff.getState();
    if (mode.pending) return false;
    if (mode.appliedMode === 'ASYNC') return true;
    return mode.appliedMode === 'LIVE' && !!pc && pc.connectionState === 'connected';
  }

  function updateRecordingControls() {
    recordChunksBtn.disabled = !canRecordChunks();
    stopChunksBtn.disabled = !asyncRecorder || !asyncRecorder.isRecording();
  }

  function renderHandoffState(state) {
    if (localModeStatus) {
      var text = 'You -> peer: policy ' + state.policyMode + '; desired ' + state.desiredMode +
        '; applied ' + state.appliedMode;
      if (state.overrideMode) text += ' (VERIFY override)';
      if (state.pending) text += ' (transition pending)';
      if (state.error) text += ' (failed: ' + state.error + ')';
      localModeStatus.textContent = text;
    }
    if (modeMismatch) {
      modeMismatch.hidden = !lastPeerMode ||
        (state.appliedMode !== 'LIVE' && state.appliedMode !== 'ASYNC') ||
        lastPeerMode === state.appliedMode;
    }
    updateRecordingControls();
    updateExperimentControls(state);
    if (verifyBtn) {
      verifyBtn.textContent = state.overrideMode ? VERIFY_BTN_RESUME : VERIFY_BTN_STOP;
      verifyBtn.disabled = !state.connected || !pc || pc.connectionState !== 'connected' || state.pending;
    }
  }

  function updateExperimentControls(state) {
    var summary = AVC.decisionLog && AVC.decisionLog.getSummary();
    var activeRunId = summary && summary.session && summary.session.runId;
    var runLocked = !!(localStream || ws || pc);
    var connected = state ? state.connected : !!(pc && pc.connectionState === 'connected');
    generateRunIdBtn.disabled = runLocked;
    applyRunIdBtn.disabled = runLocked;
    experimentRunIdInput.disabled = runLocked;
    markImpairmentStartBtn.disabled = !connected || !activeRunId;
    markRecoveryStartBtn.disabled = !connected || !activeRunId;
    if (runLocked && activeRunId) {
      experimentRunStatus.textContent = 'Active decision-log run ID: ' + activeRunId +
        '. Export both peers before starting another decision-log session.';
    } else if (experimentRunIdInput.value.trim()) {
      experimentRunStatus.textContent = 'Run ID for next call: ' + experimentRunIdInput.value.trim() +
        '. Set the same value on the other peer before joining.';
    } else {
      experimentRunStatus.textContent = 'Set the same run ID on both peers before joining.';
    }
    if (!activeRunId) {
      experimentMarkerStatus.textContent = 'Markers require an active decision-log session with a run ID.';
    } else if (!connected) {
      experimentMarkerStatus.textContent = 'Active run ' + activeRunId +
        '. Join the peer before recording impairment or recovery markers.';
    }
  }

  function generateExperimentRunId() {
    var randomId = window.crypto && typeof window.crypto.randomUUID === 'function' ?
      window.crypto.randomUUID() : Date.now().toString(36) + '-' +
        Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    var runId = 'avc-run-' + randomId;
    experimentRunIdInput.value = runId;
    applyExperimentRunId();
  }

  function applyExperimentRunId() {
    var runId = experimentRunIdInput.value.trim();
    if (!runId || !AVC.decisionLog || !AVC.decisionLog.setRunId(runId)) {
      experimentRunStatus.textContent = 'Run ID must be 1–80 characters using letters, numbers, dot, underscore, or hyphen.';
      return;
    }
    updateExperimentControls();
  }

  function recordExperimentMarker(phase) {
    var summary = AVC.decisionLog && AVC.decisionLog.getSummary();
    var activeRunId = summary && summary.session && summary.session.runId;
    if (!activeRunId || !pc || pc.connectionState !== 'connected') return;
    var statsSource = AVC.simulator ? AVC.simulator.getSource() : 'real';
    var event = AVC.decisionLog.recordInputEvent('experiment-marker', {
      phase: phase,
      runId: activeRunId,
      statsSource: statsSource
    });
    if (event) {
      experimentMarkerStatus.textContent = 'Recorded ' + phase + ' for run ' + activeRunId +
        ' at ' + event.iso + ' (input source: ' + statsSource + '). Record the same marker manually on the other peer.';
      log('Experiment marker recorded: ' + phase + ' (' + activeRunId + ', ' + event.iso + ')');
    }
  }

  function handleHandoffEvent(type, details) {
    if (AVC.decisionLog) AVC.decisionLog.recordInputEvent('handoff-' + type, details);
    if (type === 'replaceTrack-start' || type === 'replaceTrack-complete') {
      log('Audio ' + type + ': ' + JSON.stringify(details));
      if (type === 'replaceTrack-complete') dumpAudioGraph('handoff-' + details.mode);
    }
    if (type === 'replaceTrack-start' || type === 'replaceTrack-complete') {
      log('Audio ' + type + ': ' + JSON.stringify(details));
      if (type === 'replaceTrack-complete') dumpAudioGraph('handoff-' + details.mode);
    }
    if (type === 'transition-failed') {
      log('Adaptive handoff failed (' + details.mode + '): ' + details.message);
      dumpAudioGraph('handoff-failed-' + details.mode);
      window.dispatchEvent(new CustomEvent('avc:continuity-error', { detail: 'Could not apply ' + details.mode + ' mode. ' + details.message }));
      if (details.mode === 'LIVE') scheduleSafetyRetry();
    }
  }

  function handleHandoffApplied(mode, details) {
    if (AVC.monitor && AVC.monitor.isRunning()) AVC.monitor.setSendMode(mode);
    if (AVC.modes) AVC.modes.setLocalMode(mode, details.source);
    if (AVC.decisionLog) AVC.decisionLog.recordInputEvent('handoff-applied', {
      mode: mode, source: details.source, decisionId: details.decisionId || null,
      callId: AVC.productCall && (AVC.productCall.id || AVC.productCall.callId) || null,
      conversationId: AVC.productCall && AVC.productCall.conversationId || null
    });
    log('Applied send mode: ' + mode + ' (' + details.source + ')');
    dumpAudioGraph('applied-' + mode);
    if (mode === 'ASYNC') {
      if (details.source === 'real' && AVC.productCall && AVC.productCall.continuityEnabled === true) {
        var recordingStarted = startAutomaticRecording(details.decisionId);
        if (AVC.decisionLog) AVC.decisionLog.recordInputEvent(recordingStarted ? 'automatic-recording-ready' : 'automatic-recording-failed', {
          decisionId: details.decisionId || null, mode: mode,
          callId: AVC.productCall.id || AVC.productCall.callId || null,
          reason: recordingStarted ? null : 'Recorder, microphone, consent, or paired conversation context was unavailable.'
        });
      } else if (!asyncRecorder || !asyncRecorder.isRecording()) {
        recordingStatus.textContent = 'ASYNC mode active. Start chunk recording when ready.';
      }
    } else if (mode === 'LIVE') {
      clearTimeout(safetyRetryTimer); safetyRetryTimer = null; safetyRetryAttempts = 0;
      automaticRecording = false;
      continuityContext = null;
      recordingDecisionId = null;
      window.dispatchEvent(new CustomEvent('avc:recording-state', { detail: false }));
      if (asyncRecorder && asyncRecorder.isRecording()) {
        recorderStopping = true;
        recordingStatus.textContent = 'LIVE mode active. Finalizing the current async chunk…';
        asyncRecorder.stop();
      }
    }
    window.dispatchEvent(new CustomEvent('avc:applied-mode', { detail: {
      mode: mode, source: details.source, decisionId: details.decisionId || null
    } }));
    renderHandoffState(handoff.getState());
  }

  function renderRecordingMetrics() {
    if (!recorderMetrics) {
      recordingMetrics.textContent = 'No recording metrics yet.';
      return;
    }
    var elapsedMs = Date.now() - recorderMetrics.startedAt;
    var avgRestartMs = recorderMetrics.restartCount ?
      (recorderMetrics.restartTotalMs / recorderMetrics.restartCount).toFixed(1) : 'n/a';
    recordingMetrics.textContent = 'Elapsed: ' + (elapsedMs / 1000).toFixed(1) + ' s' +
      ' | chunks: ' + recorderMetrics.chunks +
      ' | captured: ' + (recorderMetrics.audioMs / 1000).toFixed(1) + ' s' +
      ' | data: ' + recorderMetrics.bytes + ' bytes' +
      ' | recorder restart overhead avg/max: ' + avgRestartMs + '/' +
        (recorderMetrics.restartCount ? recorderMetrics.maxRestartMs.toFixed(1) : 'n/a') + ' ms' +
      ' | recorder errors: ' + recorderMetrics.errors;
  }

  function handleRecordedChunk(chunk) {
    if (!chunk || !chunk.blob || !chunk.size || chunk.size !== chunk.blob.size ||
        !Number.isFinite(chunk.durationMs) || chunk.durationMs <= 0) {
      log('Ignored an empty or zero-duration recorder chunk.');
      return Promise.resolve();
    }
    var durableSave = Promise.resolve();
    if (automaticRecording) {
      if (!continuityContext || !AVC.productVoiceDelivery) {
        durableSave = Promise.reject(new Error('The persistent voice queue or paired conversation context is unavailable.'));
      } else {
        var queueContext = Object.assign({}, continuityContext, { continuityDecisionId: recordingDecisionId });
        durableSave = AVC.productVoiceDelivery.enqueue(chunk, queueContext).then(function (message) {
          if (AVC.decisionLog) AVC.decisionLog.recordInputEvent('voice-chunk-queued-locally', {
            decisionId: recordingDecisionId, chunkId: chunk.chunkId,
            conversationId: continuityContext.conversationId, state: message && message.state || 'queued'
          });
          return message;
        }).catch(function (error) {
          if (AVC.decisionLog) AVC.decisionLog.recordInputEvent('voice-chunk-queue-failed', {
            decisionId: recordingDecisionId, chunkId: chunk.chunkId,
            conversationId: continuityContext && continuityContext.conversationId || null,
            message: error && error.message || String(error)
          });
          throw error;
        });
      }
    }
    recordTransferEvent('chunk-created', {
      chunkId: chunk.chunkId,
      seq: chunk.seq,
      size: chunk.size,
      durationMs: chunk.durationMs,
      mimeType: chunk.mimeType
    });
    if (recorderMetrics) {
      recorderMetrics.chunks += 1;
      recorderMetrics.audioMs += chunk.durationMs;
      recorderMetrics.bytes += chunk.size;
      renderRecordingMetrics();
    }
    var url = URL.createObjectURL(chunk.blob);
    chunkUrls.push(url);
    var item = document.createElement('section');
    var title = document.createElement('p');
    var audio = document.createElement('audio');
    var download = document.createElement('a');
    var ext = /ogg/i.test(chunk.mimeType) ? 'ogg' : (/mp4/i.test(chunk.mimeType) ? 'm4a' : 'webm');
    title.textContent = 'Chunk ' + chunk.seq + ' — ' + (chunk.durationMs / 1000).toFixed(1) +
      ' s, ' + chunk.size + ' bytes — ID ' + chunk.chunkId;
    audio.controls = true;
    audio.preload = 'metadata';
    audio.src = url;
    download.href = url;
    download.download = 'avc-voice-chunk-' + String(chunk.seq).padStart(3, '0') + '.' + ext;
    download.textContent = 'Download chunk ' + chunk.seq;
    var transferStatus = document.createElement('span');
    var sendChunkBtn = document.createElement('button');
    var transfer = {
      chunkId: chunk.chunkId,
      chunk: chunk,
      status: transferStatus,
      button: sendChunkBtn,
      state: 'idle',
      attemptsThisCycle: 0,
      totalAttempts: 0,
      attemptStates: Object.create(null),
      timer: null,
      operation: 0,
      payload: null,
      everForwarded: false,
      everAcknowledged: false
    };
    voiceTransfersByChunkId[chunk.chunkId] = transfer;
    sendChunkBtn.type = 'button';
    sendChunkBtn.textContent = 'Send to peer';
    transferStatus.textContent = ' Not sent';
    if (automaticRecording) {
      transferStatus.textContent = ' Saving to the persistent voice queue…';
      durableSave.then(function () {
        transferStatus.textContent = ' Saved on this device; delivery will retry until accepted.';
      }, function (error) {
        transferStatus.textContent = ' Queue save failed. Download this recovery copy now: ' + (error.message || String(error));
        recordingStatus.textContent = 'Voice queue save failed. The captured audio remains available in Research and diagnostics; download the recovery chunk.';
      });
    }
    sendChunkBtn.addEventListener('click', function () {
      sendVoiceChunk(transfer);
    });
    item.appendChild(title);
    item.appendChild(audio);
    item.appendChild(document.createElement('br'));
    item.appendChild(download);
    item.appendChild(sendChunkBtn);
    item.appendChild(transferStatus);
    recordedChunks.appendChild(item);
    recordingStatus.textContent = 'Recorded ' + chunk.seq + ' chunk(s). Download them to keep a copy.';
    return durableSave;
  }

  function handleRecordingEvent(event) {
    if (event.type === 'started') {
      recorderMetrics = { startedAt: Date.now(), chunks: 0, audioMs: 0, bytes: 0,
        restartCount: 0, restartTotalMs: 0, maxRestartMs: 0, errors: 0 };
      renderRecordingMetrics();
      recordingStatus.textContent = 'Recording microphone into separate chunks (' +
        (event.details.chunkMs / 1000) + ' s each).';
      updateRecordingControls();
      log('Async chunk recording started (' + event.details.mimeType + ')');
      if (automaticRecording) window.dispatchEvent(new CustomEvent('avc:recording-state', { detail: true }));
    } else if (event.type === 'chunk-start' && event.details.restartOverheadMs !== null) {
      var gap = event.details.restartOverheadMs;
      if (recorderMetrics) {
        recorderMetrics.restartCount += 1;
        recorderMetrics.restartTotalMs += gap;
        recorderMetrics.maxRestartMs = Math.max(recorderMetrics.maxRestartMs, gap);
        renderRecordingMetrics();
      }
      log('Recorder boundary ' + (event.details.seq - 1) + ' -> ' + event.details.seq +
        ': stop-request-to-next-start ' + gap + ' ms (estimate, not audio-gap measurement)');
    } else if (event.type === 'stopped') {
      recorderStopping = false;
      recordingStatus.textContent = 'Recording stopped. Download any chunks you want to keep.';
      updateRecordingControls();
      renderRecordingMetrics();
      log('Async chunk recording stopped (' + event.details.chunks + ' chunks total)');
      window.dispatchEvent(new CustomEvent('avc:recording-state', { detail: false }));
      if (!pc) { automaticRecording = false; continuityContext = null; }
    } else if (event.type === 'error') {
      recorderStopping = false;
      if (recorderMetrics) recorderMetrics.errors += 1;
      recordingStatus.textContent = 'Recording error: ' + event.details.message;
      updateRecordingControls();
      renderRecordingMetrics();
      log('Async chunk recorder error: ' + event.details.message);
      if (automaticRecording) continuityFailure('Voice recording or local queue failed: ' + event.details.message + '. AVCP is returning to LIVE.');
    }
  }

  function clearRecordedChunks() {
    chunkUrls.forEach(function (url) { URL.revokeObjectURL(url); });
    chunkUrls = [];
    recordedChunks.textContent = '';
  }

  function hasPossibleDelivery(transfer) {
    return Object.keys(transfer.attemptStates).some(function (attempt) {
      var state = transfer.attemptStates[attempt];
      return state !== 'not-forwarded' && state !== 'not-sent';
    });
  }

  function failVoiceTransfer(transfer, message) {
    clearTimeout(transfer.timer);
    transfer.timer = null;
    var attempts = Object.keys(transfer.attemptStates);
    var definitelyNotDelivered = attempts.length === 0 || !hasPossibleDelivery(transfer);
    if (transfer.everAcknowledged) {
      transfer.state = 'delivered';
      transfer.status.textContent = ' Previously delivered; this resend is unconfirmed. You can resend.';
    } else if (definitelyNotDelivered) {
      transfer.state = 'not-delivered';
      transfer.status.textContent = ' Not delivered: ' + message + '. You can resend.';
    } else {
      transfer.state = 'unconfirmed';
      transfer.status.textContent = ' Delivery unconfirmed: ' + message + '. You can resend.';
    }
    transfer.button.disabled = false;
    transfer.button.textContent = 'Send again';
    recordTransferEvent('sender-status', {
      chunkId: transfer.chunkId,
      seq: transfer.chunk.seq,
      reason: message,
      state: transfer.state
    });
    log('Voice chunk ' + transfer.chunk.seq + ' (' + transfer.chunkId + ') status: ' + transfer.state +
      ' — ' + message);
  }

  function attemptVoiceTransfer(transfer) {
    if (transfer.state !== 'sending') return;
    if (transfer.attemptsThisCycle >= 3) {
      clearTimeout(transfer.timer);
      transfer.timer = null;
      transfer.state = 'timed-out';
      transfer.payload = null;
      transfer.status.textContent = transfer.everAcknowledged ?
        ' Previously delivered; this resend timed out without acknowledgement. You can resend.' :
        ' Timed out — no acknowledgement; delivery unconfirmed. You can resend.';
      transfer.button.disabled = false;
      transfer.button.textContent = 'Send again';
      recordTransferEvent('sender-timeout', {
        chunkId: transfer.chunkId,
        seq: transfer.chunk.seq,
        attempt: transfer.totalAttempts,
        state: transfer.everAcknowledged ? 'previously-delivered-resend-unconfirmed' : 'unconfirmed'
      });
      log('Voice chunk ' + transfer.chunk.seq + ' (' + transfer.chunkId + ') timed out; delivery is unconfirmed');
      return;
    }
    transfer.attemptsThisCycle += 1;
    transfer.totalAttempts += 1;
    var attempt = transfer.totalAttempts;
    transfer.attemptStates[attempt] = 'awaiting-server';
    if (!send({ type: 'voice-chunk', chunkId: transfer.chunkId, messageId: transfer.chunkId,
      attempt: attempt, payload: transfer.payload })) {
      transfer.attemptStates[attempt] = 'not-sent';
      recordTransferEvent('sender-local-error', {
        chunkId: transfer.chunkId,
        seq: transfer.chunk.seq,
        attempt: attempt,
        reason: 'signaling connection is unavailable'
      });
      failVoiceTransfer(transfer, 'signaling connection is unavailable');
      return;
    }
    transfer.status.textContent = ' Sending (attempt ' + transfer.attemptsThisCycle + '/3)';
    log('Sending voice chunk ' + transfer.chunk.seq + ' (' + transfer.chunkId + ') attempt ' +
      transfer.attemptsThisCycle + '/3');
    recordTransferEvent('sender-attempt', {
      chunkId: transfer.chunkId,
      seq: transfer.chunk.seq,
      attempt: attempt,
      size: transfer.chunk.size,
      durationMs: transfer.chunk.durationMs,
      mimeType: transfer.chunk.mimeType
    });
    transfer.timer = setTimeout(function () { attemptVoiceTransfer(transfer); }, 1800);
  }

  function sendVoiceChunk(transfer) {
    if (transfer.state === 'preparing' || transfer.state === 'sending') return;
    if (transfer.totalAttempts > 0) {
      recordTransferEvent('sender-manual-resend', {
        chunkId: transfer.chunkId,
        seq: transfer.chunk.seq,
        state: transfer.state
      });
    }
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      transfer.status.textContent = transfer.everAcknowledged ?
        ' Previously delivered; this resend was not sent (signaling unavailable).' :
        (hasPossibleDelivery(transfer) ?
          ' Resend was not sent; an earlier delivery attempt remains unconfirmed.' :
          ' Not sent: signaling is not connected.');
      return;
    }
    if (transfer.chunk.size > 192 * 1024) {
      transfer.status.textContent = ' Not delivered: chunk exceeds the 192 KiB limit.';
      return;
    }
    transfer.operation += 1;
    var operation = transfer.operation;
    transfer.state = 'preparing';
    transfer.attemptsThisCycle = 0;
    transfer.button.disabled = true;
    transfer.status.textContent = ' Preparing chunk for transfer…';
    var reader = new FileReader();
    reader.onerror = function () {
      if (operation !== transfer.operation) return;
      failVoiceTransfer(transfer, 'could not read this audio chunk');
    };
    reader.onload = function () {
      if (operation !== transfer.operation || transfer.state !== 'preparing') return;
      var dataUrl = String(reader.result || '');
      var comma = dataUrl.indexOf(',');
      if (comma < 0) {
        failVoiceTransfer(transfer, 'could not encode this audio chunk');
        return;
      }
      transfer.payload = {
        seq: transfer.chunk.seq,
        durationMs: transfer.chunk.durationMs,
        mimeType: transfer.chunk.mimeType,
        size: transfer.chunk.size,
        base64: dataUrl.slice(comma + 1)
      };
      transfer.state = 'sending';
      attemptVoiceTransfer(transfer);
    };
    reader.readAsDataURL(transfer.chunk.blob);
  }

  function receiveVoiceChunk(message) {
    var chunkId = message.chunkId || message.messageId;
    if (typeof chunkId !== 'string' || !chunkId) {
      log('Rejected received voice chunk without an identity');
      return;
    }
    if (receivedVoiceTransfers[chunkId]) {
      recordTransferEvent('receiver-duplicate', {
        chunkId: chunkId,
        seq: message.payload && message.payload.seq,
        attempt: message.attempt
      });
      var duplicateAckSent = send({ type: 'voice-ack', chunkId: chunkId,
        messageId: chunkId, attempt: message.attempt });
      recordTransferEvent('receiver-ack-sent', { chunkId: chunkId, attempt: message.attempt,
        state: duplicateAckSent ? 'duplicate' : 'duplicate-ack-not-sent' });
      return;
    }
    try {
      var payload = message.payload || {};
      var binary = atob(payload.base64 || '');
      var bytes = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      if (bytes.length !== payload.size || !bytes.length) throw new Error('chunk size check failed');
      var blob = new Blob([bytes], { type: payload.mimeType });
      var url = URL.createObjectURL(blob);
      var item = document.createElement('section');
      var title = document.createElement('p');
      var audio = document.createElement('audio');
      var download = document.createElement('a');
      var ext = /ogg/i.test(payload.mimeType) ? 'ogg' : (/mp4/i.test(payload.mimeType) ? 'm4a' : 'webm');
      title.textContent = 'Received chunk ' + payload.seq + ' — ' +
        (payload.durationMs / 1000).toFixed(1) + ' s, ' + payload.size + ' bytes — ID ' + chunkId;
      audio.controls = true;
      audio.preload = 'metadata';
      audio.src = url;
      download.href = url;
      download.download = 'avc-received-chunk-' + String(payload.seq).padStart(3, '0') + '.' + ext;
      download.textContent = 'Download received chunk';
      item.appendChild(title);
      item.appendChild(audio);
      item.appendChild(document.createElement('br'));
      item.appendChild(download);
      if (!Object.keys(receivedVoiceTransfers).length) receivedChunks.textContent = '';
      receivedChunks.appendChild(item);
      receivedVoiceTransfers[chunkId] = true;
      recordTransferEvent('receiver-decoded', {
        chunkId: chunkId,
        seq: payload.seq,
        size: payload.size,
        durationMs: payload.durationMs,
        mimeType: payload.mimeType,
        attempt: message.attempt
      });
      var ackSent = send({ type: 'voice-ack', chunkId: chunkId,
        messageId: chunkId, attempt: message.attempt });
      recordTransferEvent('receiver-ack-sent', { chunkId: chunkId, attempt: message.attempt,
        state: ackSent ? 'new' : 'ack-not-sent' });
      log('Received voice chunk ' + payload.seq + ' (' + chunkId + ') and acknowledged receipt');
    } catch (err) {
      recordTransferEvent('receiver-decode-error', {
        chunkId: chunkId,
        seq: message.payload && message.payload.seq,
        reason: err.message
      });
      log('Could not receive voice chunk: ' + err.message);
    }
  }

  function handleVoiceAck(message) {
    var chunkId = message.chunkId || message.messageId;
    var transfer = voiceTransfersByChunkId[chunkId];
    if (!transfer) return;
    clearTimeout(transfer.timer);
    transfer.timer = null;
    transfer.operation += 1;
    transfer.everAcknowledged = true;
    transfer.state = 'delivered';
    transfer.payload = null;
    transfer.status.textContent = ' Delivered — acknowledged by peer. You can resend; duplicate display is suppressed.';
    transfer.button.disabled = false;
    transfer.button.textContent = 'Send again';
    recordTransferEvent('sender-ack', {
      chunkId: transfer.chunkId,
      seq: transfer.chunk.seq,
      attempt: message.attempt,
      state: 'delivered'
    });
    log('Peer acknowledged voice chunk ' + transfer.chunk.seq + ' (' + transfer.chunkId + ')');
  }

  function handleVoiceForwarded(message) {
    var chunkId = message.chunkId || message.messageId;
    var transfer = voiceTransfersByChunkId[chunkId];
    if (!transfer) return;
    if (Number.isInteger(message.attempt) && transfer.attemptStates[message.attempt] === 'awaiting-server') {
      transfer.attemptStates[message.attempt] = 'forwarded';
    }
    transfer.everForwarded = true;
    recordTransferEvent('sender-forwarded', {
      chunkId: transfer.chunkId,
      seq: transfer.chunk.seq,
      attempt: message.attempt
    });
    if (transfer.state === 'sending') {
      transfer.status.textContent = ' Forwarded to peer; awaiting recipient acknowledgement.';
    } else if (transfer.state === 'timed-out') {
      transfer.state = transfer.everAcknowledged ? 'delivered' : 'unconfirmed';
      transfer.status.textContent = transfer.everAcknowledged ?
        ' Previously delivered; server forwarded this resend, but no new acknowledgement has arrived.' :
        ' Server forwarded the chunk after timeout; recipient delivery is unconfirmed. You can resend.';
      transfer.button.disabled = false;
    }
  }

  function handleVoiceError(message) {
    var chunkId = message.chunkId || message.messageId;
    var transfer = voiceTransfersByChunkId[chunkId];
    if (!transfer) return;
    if (transfer.everAcknowledged && transfer.state === 'delivered') return;
    var attempt = Number.isInteger(message.attempt) ? message.attempt : null;
    if (attempt !== null && transfer.attemptStates[attempt] !== 'awaiting-server') return;
    if (attempt !== null) {
      transfer.attemptStates[attempt] = message.notForwarded ? 'not-forwarded' : 'unknown';
    }
    recordTransferEvent('sender-server-error', {
      chunkId: chunkId,
      seq: transfer.chunk.seq,
      attempt: attempt,
      reason: message.message,
      state: message.notForwarded ? 'not-forwarded' : 'forwarding-unknown'
    });
    clearTimeout(transfer.timer);
    transfer.timer = null;
    failVoiceTransfer(transfer, message.message || 'server could not forward this attempt');
    transfer.payload = null;
  }

  asyncRecorder = AVC.asyncRecorder ? AVC.asyncRecorder.create({
    chunkMs: 3000,
    onChunk: handleRecordedChunk,
    onEvent: handleRecordingEvent
  }) : null;

  function renderModes(state) {
    if (!state) return;
    lastPeerMode = state.peerMode;
    peerModeStatus.textContent = 'Peer -> you: ' + (state.peerMode || 'unknown');
    renderHandoffState(handoff.getState());
    window.dispatchEvent(new CustomEvent('avc:mode-state', { detail: state }));
  }

  if (AVC.modes) AVC.modes.start({
    send: function (message) { send(message); },
    onChange: renderModes
  });

  function log(msg) {
    var t = new Date().toLocaleTimeString();
    logEl.textContent += '[' + t + '] ' + msg + '\n';
    logEl.scrollTop = logEl.scrollHeight;
  }

  function safeDiagnosticReason(reason) {
    return String(reason || '').replace(/[\r\n\t\x00-\x1f\x7f]/g, ' ')
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]')
      .replace(/\b(?:bearer\s+)?[A-Za-z0-9_-]{40,}\b/gi, '[redacted-token]')
      .slice(0, 96);
  }

  function recordCallLifecycleDiagnostic(eventName, details) {
    var call = AVC.productCall || {};
    var payload = Object.assign({ event: eventName, callId: call.id || call.callId || null,
      participantRole: call.role || 'unknown', at: Date.now() }, details || {});
    if (payload.closeReason !== undefined) payload.closeReason = safeDiagnosticReason(payload.closeReason);
    if (payload.reason !== undefined && ['missed', 'rejected', 'busy', 'cancelled',
        'connection-failed', 'reconnect-timeout', 'ended', 'local-hangup',
        'signaling-websocket-closed', 'room-full-signal', 'peer-left-signal',
        'peer-recreated-for-negotiation', 'cleanup-unspecified', 'unspecified'].indexOf(payload.reason) === -1) {
      payload.reason = 'other';
    }
    if (AVC.decisionLog) AVC.decisionLog.recordInputEvent('call-lifecycle', payload);
    log('Call lifecycle: ' + JSON.stringify(payload));
  }
  AVC.recordCallLifecycleDiagnostic = recordCallLifecycleDiagnostic;

  function audioTrackInfo(track) {
    if (!track) return 'none';
    var settings = {};
    try { settings = track.getSettings ? track.getSettings() : {}; } catch (_) {}
    var constraints = {};
    try { constraints = track.getConstraints ? track.getConstraints() : {}; } catch (_) {}
    return JSON.stringify({ id: track.id, kind: track.kind, state: track.readyState,
      enabled: track.enabled, muted: track.muted,
      deviceId: settings.deviceId || null, label: track.label || '',
      echoCancellation: settings.echoCancellation, noiseSuppression: settings.noiseSuppression,
      autoGainControl: settings.autoGainControl, constraints: constraints });
  }

  function observeAudioTrack(track, direction) {
    if (!track || track.kind !== 'audio' || observedAudioTracks.has(track)) return;
    observedAudioTracks.add(track);
    ['mute', 'unmute', 'ended'].forEach(function (type) {
      track.addEventListener(type, function () {
        log('Audio track ' + type + ' (' + direction + '): ' + audioTrackInfo(track) + ' at ' + Date.now());
        dumpAudioGraph('track-' + type);
      });
    });
    log('Observed audio track (' + direction + '): ' + audioTrackInfo(track));
  }

  function stopMediaTrack(track, reason) {
    if (!track || track.readyState === 'ended') return;
    log('Stopping audio/media track (' + reason + '): ' + audioTrackInfo(track) + ' at ' + Date.now());
    track.stop();
    log('Track stop returned (' + reason + '): id=' + track.id + ', state=' + track.readyState + ' at ' + Date.now());
  }

  function dumpAudioGraph(reason) {
    if (!pc) return;
    var senders = pc.getSenders ? pc.getSenders() : [];
    var receivers = pc.getReceivers ? pc.getReceivers() : [];
    var transceivers = pc.getTransceivers ? pc.getTransceivers() : [];
    var audioSenders = senders.filter(function (sender) {
      return sender === audioSender || (sender.track && sender.track.kind === 'audio');
    });
    var audioReceivers = receivers.filter(function (receiver) { return receiver.track && receiver.track.kind === 'audio'; });
    var summary = {
      reason: reason, at: Date.now(), connectionState: pc.connectionState,
      signalingState: pc.signalingState, handoffMode: handoff.getState().appliedMode,
      audioSenders: audioSenders.map(function (sender) { return { active: sender === audioSender,
        track: audioTrackInfo(sender.track), transceiverMid: (transceivers.find(function (item) { return item.sender === sender; }) || {}).mid || null }; }),
      audioReceivers: audioReceivers.map(function (receiver) { return audioTrackInfo(receiver.track); }),
      remoteAudioStreamId: remoteAudio.srcObject && remoteAudio.srcObject.id || null,
      remoteAudioPaused: remoteAudio.paused, remoteAudioSinkId: remoteAudio.sinkId || 'default'
    };
    log('Audio graph: ' + JSON.stringify(summary));
  }

  function logAudioDevices(reason) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    navigator.mediaDevices.enumerateDevices().then(function (devices) {
      var currentTrack = localStream && localStream.getAudioTracks()[0];
      var settings = currentTrack && currentTrack.getSettings ? currentTrack.getSettings() : {};
      var selectedInput = settings.deviceId || '';
      var selectedOutput = remoteAudio.sinkId || '';
      var list = devices.filter(function (device) { return device.kind === 'audioinput' || device.kind === 'audiooutput'; })
        .map(function (device) { return { kind: device.kind, label: device.label || '(label unavailable)',
          deviceId: device.deviceId || '', selected: device.kind === 'audioinput'
            ? (!!selectedInput && device.deviceId === selectedInput)
            : (selectedOutput ? device.deviceId === selectedOutput : device.deviceId === 'default') }; });
      log('Audio devices (' + reason + '): ' + JSON.stringify({ at: Date.now(), devices: list,
        selectedInput: selectedInput || '(browser default/unknown)', selectedOutput: selectedOutput || 'default',
        outputSelectionSupported: typeof remoteAudio.setSinkId === 'function' }));
    }).catch(function (error) { log('Audio device enumeration failed (' + reason + '): ' + error.message); });
  }

  function setStatus(text) {
    statusEl.textContent = text;
    window.dispatchEvent(new CustomEvent('avc:status', { detail: text }));
  }

  function send(obj) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  AVC.changeMicrophone = function (deviceId) {
    if (!audioDeviceController) return Promise.reject(new Error('Microphone selection is unavailable.'));
    return audioDeviceController.selectInput(deviceId).then(function () {
      updateRecordingControls();
      AVC.audioDiagnostics('microphone-selected');
      return localStream && localStream.getAudioTracks()[0];
    });
  };
  AVC.changeAudioProcessing = function (name, enabled) {
    if (!audioDeviceController) return Promise.reject(new Error('Audio processing controls are unavailable.'));
    return audioDeviceController.setProcessing(name, enabled).then(function () {
      AVC.audioDiagnostics('processing-' + name + '-' + enabled);
      return audioDeviceController.effectiveSettings(localStream && localStream.getAudioTracks()[0]);
    });
  };
  AVC.changeAudioOutput = function (deviceId) {
    if (!audioDeviceController) return Promise.reject(new Error('Audio output selection is unavailable.'));
    return audioDeviceController.selectOutput(deviceId, remoteAudio).then(function () {
      AVC.audioDiagnostics('output-selected');
      return true;
    });
  };

  // ---------- Monitor display ----------

  function roundReplacer(key, value) {
    return typeof value === 'number' ? Math.round(value * 1000) / 1000 : value;
  }

  function fmt(v, unit) {
    return (v === null || v === undefined) ? 'n/a' : v + (unit || '');
  }

  function renderSample(stats, dbg) {
    var statsSource = AVC.simulator ? AVC.simulator.getSource() : 'real';
    var policyStats = AVC.simulator ? AVC.simulator.apply(stats) : stats;
    var simulatorMetadata = AVC.simulator ? AVC.simulator.getMetadata() : {};
    statsView.textContent = JSON.stringify(policyStats, roundReplacer, 2);
    var decision = AVC.engine ? AVC.engine.evaluate(policyStats) : null;
    if (decision) {
      var handoffRequested = false;
      if (decision.changed || !activePolicyDecisionId) {
        activePolicyDecisionId = 'policy-' + String(policyStats.tick || Date.now()) + '-' + decision.from + '-' + decision.mode;
      }
      var decisionId = activePolicyDecisionId;
      var outcome = 'requested';
      var holdReason = null;
      if (statsSource === 'simulated') {
        simulatedProposal = decision.mode;
        outcome = 'dry-run';
      } else {
        simulatedProposal = null;
        if (AVC.productCall && AVC.productCall.continuityEnabled === true && AVC.productCall.continuityReady !== true && decision.mode === 'ASYNC') {
          handoff.setPolicyMode('LIVE', 'continuity-storage-unavailable', decisionId);
          handoffRequested = true;
          outcome = 'held-storage';
          holdReason = 'voice-storage-unavailable';
        } else if (AVC.productCall && AVC.productCall.continuityEnabled !== true && decision.mode === 'ASYNC') {
          handoffRequested = false;
          outcome = 'held-consent';
          holdReason = 'both-participants-must-consent';
        } else if (AVC.productCall && continuityCircuitOpen && decision.mode === 'ASYNC') {
          handoff.setPolicyMode('LIVE', 'continuity-safety', decisionId);
          if (handoff.getState().error && handoff.getState().failedMode === 'LIVE') scheduleSafetyRetry();
          handoffRequested = true;
          outcome = 'held-safety';
          holdReason = 'continuity-safety-fallback';
        } else {
          if (decision.mode === 'LIVE') continuityCircuitOpen = false;
          handoff.setPolicyMode(decision.mode, 'real', decisionId);
          handoffRequested = true;
        }
      }
      var handoffState = handoff.getState();
      if (outcome === 'requested') {
        if (handoffState.error) outcome = 'failed';
        else if (handoffState.pending) outcome = 'pending';
        else if (handoffState.appliedMode === decision.mode) outcome = 'applied';
        else if (!handoffState.connected) { outcome = 'unavailable'; holdReason = 'handoff-context-unavailable'; }
      }
      var runtimeState = {
        decisionId: decisionId, outcome: outcome, holdReason: holdReason,
        policyMode: decision.mode, desiredMode: handoffState.desiredMode,
        appliedMode: handoffState.appliedMode, transitionPending: handoffState.pending,
        handoffError: handoffState.error, consentEnabled: !!(AVC.productCall && AVC.productCall.continuityEnabled),
        storageReady: !!(AVC.productCall && AVC.productCall.continuityReady), statsSource: statsSource
      };
      if (AVC.decisionLog && AVC.decisionLog.recordDecision) {
        AVC.decisionLog.recordDecision(decision, policyStats, statsSource, simulatorMetadata, runtimeState);
      }
      policyView.textContent = 'Policy: ' + decision.policy + '\n' +
        'Policy send-mode proposal: ' + decision.mode + '\n' +
        'Applied runtime mode: ' + handoffState.appliedMode + '\n' +
        'Measured send mode (sample): ' + policyStats.sendMode + '\n' +
        'Input source: ' + statsSource + '\n' +
        'Parameters: ' + JSON.stringify(decision.params) + '\n' +
        'Reason: ' + decision.reason + '\n' +
        'Adaptive state: ' + JSON.stringify(decision.diagnostics) + '\n' +
        'Handoff desired/applied: ' + handoffState.desiredMode + '/' + handoffState.appliedMode +
        (handoffState.pending ? ' (pending)' : '') +
        (handoffState.error ? '\nHandoff failure: ' + handoffState.error : '') +
        (holdReason ? '\nNot applied: ' + holdReason : '') +
        (AVC.productCall && continuityCircuitOpen ? '\nContinuity safety fallback is holding LIVE.' : '') +
        (simulatedProposal ? '\nSimulated proposal (dry-run): ' + simulatedProposal : '');
      if (decision.changed) {
        var outcomeLabel = outcome === 'dry-run' ? 'dry-run proposal' :
          outcome === 'held-consent' ? 'held: both participants must consent' :
          outcome === 'held-storage' ? 'held: voice storage unavailable' :
          outcome === 'held-safety' ? 'held: safety recovery' :
          outcome === 'pending' ? 'handoff pending' :
          outcome === 'failed' ? 'handoff failed' :
          outcome === 'unavailable' ? 'handoff context unavailable' : 'runtime ' + handoffState.appliedMode.toLowerCase();
        var message = 'Policy decision: ' + decision.from + ' -> ' + decision.mode +
          ' (' + statsSource + '; ' + outcomeLabel +
          '; ' + decision.reason + ')';
        log(message);
        if (AVC.monitor) AVC.monitor.note(message);
        if (AVC.decisionLog) {
          AVC.decisionLog.recordTransition(decision, policyStats, statsSource, simulatorMetadata, runtimeState);
          AVC.decisionLog.recordInputEvent('continuity-policy-outcome', runtimeState);
        }
      }
      window.dispatchEvent(new CustomEvent('avc:policy-proposal', { detail: {
        mode: decision.mode, source: statsSource, applied: handoffState.appliedMode,
        continuityEnabled: runtimeState.consentEnabled, blocked: continuityCircuitOpen,
        storageReady: runtimeState.storageReady, decisionId: decisionId,
        outcome: outcome, holdReason: holdReason, desiredMode: handoffState.desiredMode,
        transitionPending: handoffState.pending, handoffError: handoffState.error,
        recording: automaticRecording && !!(asyncRecorder && asyncRecorder.isRecording())
      } }));
    }
    var rr = dbg.rawRemoteInbound || {};
    var lines = [];
    lines.push('sample interval: ' + fmt(dbg.dtMs, ' ms') + '    skipped ticks: ' + dbg.skippedTicks);
    lines.push('outbound-rtp audio: packetsSent=' + fmt(dbg.outbound.packetsSent) +
      '  bytesSent=' + fmt(dbg.outbound.bytesSent));
    lines.push('remote-inbound-rtp RAW: fractionLost=' + fmt(rr.fractionLost) +
      '  roundTripTime=' + fmt(rr.roundTripTime, ' s') +
      '  measurements=' + fmt(rr.roundTripTimeMeasurements) +
      '  packetsLost=' + fmt(rr.packetsLost) +
      '  jitter=' + fmt(rr.jitter, ' s'));
    lines.push('RTCP advance interval: last=' + fmt(dbg.rtcpLastIntervalMs, ' ms') +
      '  median=' + fmt(dbg.rtcpMedianIntervalMs, ' ms'));
    if (dbg.warnings.length) lines.push('WARNINGS: ' + dbg.warnings.join(' | '));
    debugView.textContent = lines.join('\n');
  }

  function startMonitor(conn) {
    if (!AVC.monitor) {
      log('monitor.js did not load (check the Network tab / script order in index.html)');
      return;
    }
    var started = AVC.monitor.start(conn, {
      getSignalingUp: function () { return !!(ws && ws.readyState === WebSocket.OPEN); },
      getProbeStats: function () { return probeSession ? probeSession.getStats() : null; },
      onSample: renderSample,
      onEvent: log
    });
    if (started) {
      var policyId = new URLSearchParams(location.search).get('policy') || 'p1-naive';
      if (AVC.engine) {
        var policyStarted = AVC.engine.start({
          policyId: policyId,
          onEvent: log
        });
        if (policyStarted && AVC.decisionLog) {
          var policyInfo = AVC.engine.describe();
          AVC.decisionLog.start({
            policy: policyInfo.policy,
            params: policyInfo.params,
            statsSource: AVC.simulator ? AVC.simulator.getSource() : 'real',
            simulator: AVC.simulator ? AVC.simulator.getMetadata() : {}
          });
          updateExperimentControls();
        }
      }
      log('Monitor started (1 s ticks, measurement only)');
    }
  }

  function stopMonitor() {
    if (AVC.monitor) AVC.monitor.stop();
    if (AVC.engine) AVC.engine.stop();
    if (policyView) policyView.textContent = '(policy stopped)';
  }

  // ---------- Dev-only VERIFY: replaceTrack(null) and back ----------

  async function toggleVerifySend() {
    var state = handoff.getState();
    if (!state.connected) { log('VERIFY: no active media sender'); return; }
    if (state.overrideMode) {
      handoff.clearManualOverride();
      log('VERIFY: returned control to the current policy proposal');
    } else {
      handoff.setManualOverride('ASYNC');
      log('VERIFY: temporarily detached live sending through the handoff controller');
    }
  }

  function buildReport() {
    var text = AVC.monitor ? AVC.monitor.buildVerifyReport() : 'monitor.js not loaded';
    var lines = logEl.textContent.split('\n');
    text += '\n\n--- page log (last 60 lines) ---\n' + lines.slice(-61).join('\n');
    reportOut.value = text;
    reportOut.scrollTop = 0;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        function () { log('VERIFY report copied to clipboard'); },
        function () { log('Clipboard blocked: select the text in the report box and copy it manually'); }
      );
    } else {
      log('No clipboard API: select the text in the report box and copy it manually');
    }
  }

  function handleSimulatorEvent(event) {
    var details = event.details || {};
    if (AVC.decisionLog) AVC.decisionLog.recordInputEvent(event.type, details);
    if (event.type === 'source') {
      var policyMode = handoff.getState().policyMode;
      if (AVC.engine) AVC.engine.reset(policyMode);
      simulatedProposal = null;
      log('Policy input source: ' + details.statsSource);
    } else if (event.type === 'script-start') {
      var currentPolicyMode = handoff.getState().policyMode;
      if (AVC.engine) AVC.engine.reset(currentPolicyMode);
      simulatedProposal = null;
      log('Started simulated sequence: ' + details.scriptId);
    } else if (event.type === 'script-complete') {
      log('Completed simulated sequence: ' + details.scriptId);
    } else if (event.type === 'script-stop') {
      log('Stopped simulated sequence: ' + details.scriptId);
    }
  }

  // ---------- Diagnostics helpers ----------

  // Candidate string: "candidate:1 1 udp 2122260223 192.168.1.5 54321 typ host ..."
  function parseCandidate(str) {
    var p = (str || '').split(' ');
    var ti = p.indexOf('typ');
    return {
      protocol: p[2] || '?',
      address: p[4] || '?',
      type: ti !== -1 ? p[ti + 1] : '?'
    };
  }

  function describeCandidate(str) {
    var c = parseCandidate(str);
    var where = /\.local$/.test(c.address) ? c.address + ' (mDNS name)' : c.address;
    return c.type + ' ' + c.protocol + ' ' + where;
  }

  function countCandidate(side, type) {
    candCount[side][type] = (candCount[side][type] || 0) + 1;
  }

  function summarize(side) {
    var keys = Object.keys(candCount[side]);
    if (keys.length === 0) return 'none';
    return keys.map(function (k) { return k + '=' + candCount[side][k]; }).join(' ');
  }

  function statLabel(c) {
    if (!c) return '?';
    return (c.candidateType || '?') + ' ' + (c.protocol || '') + ' ' + (c.address || c.ip || '(address hidden)');
  }

  async function logSelectedPair(conn) {
    try {
      var stats = await conn.getStats();
      var byId = {};
      stats.forEach(function (rep) { byId[rep.id] = rep; });

      var pair = null;
      stats.forEach(function (rep) {
        if (rep.type === 'transport' && rep.selectedCandidatePairId) {
          pair = byId[rep.selectedCandidatePairId];
        }
      });
      if (!pair) {
        stats.forEach(function (rep) {
          if (!pair && rep.type === 'candidate-pair' && rep.nominated && rep.state === 'succeeded') {
            pair = rep;
          }
        });
      }
      if (!pair) {
        log('Media path: selected pair not found in stats');
        return;
      }
      log('Media path: local ' + statLabel(byId[pair.localCandidateId]) +
          '  <->  remote ' + statLabel(byId[pair.remoteCandidateId]));
    } catch (err) {
      log('Media path check failed: ' + err.message);
    }
  }

  function scheduleAudioCheck(conn) {
    clearTimeout(audioCheckTimer);
    audioCheckTimer = setTimeout(async function () {
      if (pc !== conn) return;
      try {
        var stats = await conn.getStats();
        var bytes = 0;
        var packets = 0;
        stats.forEach(function (rep) {
          if (rep.type === 'inbound-rtp' && (rep.kind === 'audio' || rep.mediaType === 'audio')) {
            bytes += rep.bytesReceived || 0;
            packets += rep.packetsReceived || 0;
          }
        });
        log('Inbound audio after ' + (AUDIO_CHECK_MS / 1000) + ' s: ' + bytes + ' bytes, ' +
            packets + ' packets' + (bytes === 0 ? '  <-- NO MEDIA ARRIVING' : ''));
      } catch (err) {
        log('Audio check failed: ' + err.message);
      }
    }, AUDIO_CHECK_MS);
  }

  function pathHint(conn) {
    return 'connection=' + conn.connectionState + ', ICE=' + conn.iceConnectionState +
      '. Local candidates: ' + summarize('local') + '. Remote candidates: ' + summarize('remote') +
      '. If both sides logged offer/answer, signaling worked and this is a network-path problem.';
  }

  // ---------- Peer connection ----------

  function closePeer(onRecorderFinalized, reason) {
    recordCallLifecycleDiagnostic('peer-close', { reason: reason || 'unspecified',
      connectionState: pc && pc.connectionState || null, iceState: pc && pc.iceConnectionState || null,
      recorderActive: !!(asyncRecorder && asyncRecorder.isRecording()) });
    var recorderWasActive = asyncRecorder && asyncRecorder.isRecording();
    if (recorderWasActive || recorderStopping) recorderStopping = true;
    clearTimeout(iceStallTimer);
    clearTimeout(audioCheckTimer);
    if (pc) dumpAudioGraph('peer-close');
    recordCallLifecycleDiagnostic('handoff-context-invalidated', { reason: reason || 'unspecified' });
    handoff.invalidate();
    stopMonitor();
    if (probeSession) {
      probeSession.stop();
      probeSession = null;
    }
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.ondatachannel = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      pc.onnegotiationneeded = null;
      pc.close();
      pc = null;
    }
    remoteAudio.pause();
    remoteAudio.srcObject = null;
    remoteDescSet = false;
    pendingCandidates = [];
    candCount = { local: {}, remote: {} };
    audioSender = null;
    if (AVC.modes) AVC.modes.reset();
    verifyBtn.disabled = true;
    verifyBtn.textContent = VERIFY_BTN_STOP;
    updateRecordingControls();
    if (asyncRecorder) asyncRecorder.stop(onRecorderFinalized);
    else if (onRecorderFinalized) onRecorderFinalized();
  }

  function createPeer(isOfferer) {
    closePeer(null, 'peer-recreated-for-negotiation');
    var conn = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    pc = conn;
    if (AVC.probe) {
      probeSession = AVC.probe.create({ onEvent: log });
      if (isOfferer) {
        probeSession.attach(AVC.probe.createOffererChannel(conn));
        log('Probe data channel created by offerer');
      }
      conn.ondatachannel = function (event) {
        if (!probeSession || !probeSession.attach(event.channel)) {
          log('Unexpected data channel: ' + event.channel.label);
          event.channel.close();
        } else {
          log('Probe data channel received');
        }
      };
    }

    localStream.getTracks().forEach(function (track) {
      observeAudioTrack(track, 'local-sender');
      var sender = conn.addTrack(track, localStream);
      if (track.kind === 'audio') {
        audioSender = sender;
        log('WebRTC audio sender created with track ' + audioTrackInfo(track));
      }
    });
    dumpAudioGraph('after-addTrack');
    var senderForHandoff = audioSender;
    var microphoneTrack = localStream.getAudioTracks()[0];
    if (senderForHandoff && microphoneTrack) {
      handoff.attach({
        peerConnection: conn,
        sender: senderForHandoff,
        micTrack: microphoneTrack,
        isCurrent: function () {
          return pc === conn && audioSender === senderForHandoff &&
            conn.signalingState !== 'closed';
        }
      });
    }

    conn.onicecandidate = function (e) {
      if (e.candidate) {
        countCandidate('local', parseCandidate(e.candidate.candidate).type);
        log('Local candidate: ' + describeCandidate(e.candidate.candidate));
        send({ type: 'candidate', candidate: e.candidate });
      } else {
        log('Local candidate gathering done: ' + summarize('local'));
      }
    };

    conn.ontrack = function (e) {
      observeAudioTrack(e.track, 'remote-receiver');
      var incomingStream = e.streams && e.streams[0];
      log('Remote track event: ' + JSON.stringify({ at: Date.now(), track: audioTrackInfo(e.track),
        streamId: incomingStream && incomingStream.id || null,
        remoteAudioStreamId: remoteAudio.srcObject && remoteAudio.srcObject.id || null,
        activeRemoteAudioTracks: incomingStream && incomingStream.getAudioTracks ? incomingStream.getAudioTracks().map(function (track) { return track.id; }) : [] }));
      if (incomingStream && remoteAudio.srcObject === incomingStream) {
        log('Remote stream already attached; skipped duplicate audio playback start.');
      } else if (incomingStream) {
        remoteAudio.srcObject = incomingStream;
        var p = remoteAudio.play();
        if (p && p.catch) p.catch(function (err) { log('Autoplay blocked: ' + err.message); });
      } else {
        log('Remote track event has no associated stream; did not attach a fallback stream.');
      }
      dumpAudioGraph('remote-track');
    };

    conn.oniceconnectionstatechange = function () {
      recordCallLifecycleDiagnostic('ice-state-changed', { iceState: conn.iceConnectionState });
      log('ICE state: ' + conn.iceConnectionState);
    };

    conn.onconnectionstatechange = function () {
      recordCallLifecycleDiagnostic('peer-connection-state-changed', { connectionState: conn.connectionState });
      log('Connection state: ' + conn.connectionState);
      if (conn.connectionState === 'connected') {
        clearTimeout(iceStallTimer);
        setStatus('Live call connected');
        if (AVC.productCall && AVC.productCall.id) {
          send({ type: 'call-live', callId: AVC.productCall.id });
        }
        logSelectedPair(conn);
        scheduleAudioCheck(conn);
        startMonitor(conn);
        if (AVC.modes) AVC.modes.announceCurrent();
        renderHandoffState(handoff.getState());
        dumpAudioGraph('connection-connected');
        logAudioDevices('call-connected');
        updateRecordingControls();
      } else if (conn.connectionState === 'connecting') {
        setStatus('Connecting...');
      } else if (conn.connectionState === 'disconnected') {
        setStatus('Disconnected');
        updateRecordingControls();
      } else if (conn.connectionState === 'failed') {
        setStatus('Connection failed');
        updateRecordingControls();
        log('FAILED: ' + pathHint(conn));
      }
    };

    clearTimeout(iceStallTimer);
    iceStallTimer = setTimeout(function () {
      if (pc === conn && conn.connectionState !== 'connected') {
        log('WARNING: no media path after ' + (ICE_STALL_WARN_MS / 1000) + ' s: ' + pathHint(conn));
      }
    }, ICE_STALL_WARN_MS);
  }

  function flushCandidates() {
    var list = pendingCandidates;
    pendingCandidates = [];
    list.forEach(function (c) {
      pc.addIceCandidate(c).catch(function (err) { log('addIceCandidate error: ' + err.message); });
    });
  }

  async function startOffer() {
    createPeer(true);
    var offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    send({ type: 'offer', sdp: pc.localDescription });
    log('Offer sent');
  }

  async function handleOffer(msg) {
    createPeer(false); // synchronous: pc exists before any await below
    await pc.setRemoteDescription(msg.sdp);
    remoteDescSet = true;
    flushCandidates();
    var answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    send({ type: 'answer', sdp: pc.localDescription });
    log('Answer sent');
  }

  async function handleAnswer(msg) {
    if (!pc) return;
    await pc.setRemoteDescription(msg.sdp);
    remoteDescSet = true;
    flushCandidates();
    log('Answer received');
  }

  async function handleCandidate(msg) {
    if (!pc || !msg.candidate) return;
    var str = msg.candidate.candidate || '';
    if (str) {
      countCandidate('remote', parseCandidate(str).type);
      log('Remote candidate: ' + describeCandidate(str));
    }
    if (remoteDescSet) {
      await pc.addIceCandidate(msg.candidate);
    } else {
      pendingCandidates.push(msg.candidate); // arrived before the SDP; queue it
    }
  }

  // ---------- Signaling ----------

  async function handleSignal(msg) {
    switch (msg.type) {
      case 'joined':
        log('Joined room (' + msg.peers + ' other peer(s) present)');
        setStatus(msg.peers === 0 ? 'Waiting for the other peer...' : 'Peer present, waiting for offer...');
        break;
      case 'peer-joined':
        recordTransferEvent('peer-rejoined', {});
        log('Peer joined - creating offer');
        setStatus('Connecting...');
        await startOffer();
        break;
      case 'offer':
        log('Offer received');
        setStatus('Connecting...');
        await handleOffer(msg);
        break;
      case 'answer':
        await handleAnswer(msg);
        break;
      case 'candidate':
        await handleCandidate(msg);
        break;
      case 'mode':
        if (AVC.modes && AVC.modes.receive(msg)) {
          log('Peer announced mode: ' + msg.mode + ' (seq ' + msg.seq + ')');
        }
        break;
      case 'voice-chunk':
        receiveVoiceChunk(msg);
        break;
      case 'voice-ack':
        handleVoiceAck(msg);
        break;
      case 'voice-forwarded':
        handleVoiceForwarded(msg);
        break;
      case 'voice-error':
        handleVoiceError(msg);
        break;
      case 'peer-left':
        recordTransferEvent('peer-left', {});
        recordCallLifecycleDiagnostic('remote-participant-left-signaling-room', {});
        log('Peer left');
        closePeer(null, 'peer-left-signal');
        updateRecordingControls();
        setStatus(AVC.productCall ? 'Peer disconnected; reconnecting…' : 'Peer left. Waiting for the other peer...');
        break;
      case 'room-full':
        log('Room is full (max 2 peers)');
        setStatus('Room is full');
        cleanup('room-full-signal');
        break;
      case 'error':
        log('Server error: ' + msg.message);
        break;
    }
  }

  async function join() {
    var room = roomInput.value.trim();
    if (!room) { setStatus('Enter a room name'); return; }
    continuityCircuitOpen = false;
    clearTimeout(safetyRetryTimer); safetyRetryTimer = null; safetyRetryAttempts = 0;
    automaticRecording = false;
    continuityContext = null;

    log('Page: ' + location.origin + ' (secure context: ' + window.isSecureContext + ')');
    log('Browser: ' + navigator.userAgent);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      log('Microphone API unavailable: this page is not a secure context. ' +
          'Use the https:// tunnel URL, not http://<ip>:3000.');
      setStatus('Microphone API unavailable');
      return;
    }

    joinBtn.disabled = true;
    try {
      localStream = await navigator.mediaDevices.getUserMedia(audioDeviceController
        ? audioDeviceController.constraintsFor(audioDeviceController.read())
        : { audio: true, video: false });
    } catch (err) {
      log('Microphone error: ' + err.name + ' - ' + err.message);
      setStatus('Microphone unavailable');
      joinBtn.disabled = false;
      return;
    }
    localStream.getAudioTracks().forEach(function (track) {
      track.enabled = !microphoneMuted;
      log('Applied pending microphone mute state to acquired track: ' + JSON.stringify({
        muted: microphoneMuted, trackId: track.id, readyState: track.readyState,
        enabled: track.enabled, at: Date.now()
      }));
    });
    window.dispatchEvent(new CustomEvent('avc:media-ready'));
    updateExperimentControls();
    localStream.getAudioTracks().forEach(function (track) { observeAudioTrack(track, 'getUserMedia'); });
    log('Microphone ready. Requested constraints: ' + JSON.stringify(audioDeviceController
      ? audioDeviceController.constraintsFor(audioDeviceController.read()) : { audio: true, video: false }) +
      ' (browser defaults remain in effect for settings the user has not changed).');
    dumpAudioGraph('microphone-ready');
    logAudioDevices('microphone-ready');

    var scheme = location.protocol === 'https:' ? 'wss://' : 'ws://';
    ws = new WebSocket(scheme + location.host + (AVC.webSocketPath || ''));
    updateExperimentControls();

    ws.onopen = function () {
      log('Signaling connected (' + scheme + location.host + ')');
      if (AVC.productCall && AVC.productToken) {
        send({ type: 'product-auth', token: AVC.productToken, lobby: false });
        send({ type: 'join', room: AVC.productCall.room, callId: AVC.productCall.id });
      } else {
        send({ type: 'join', room: room });
      }
    };
    ws.onmessage = function (ev) {
      var msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      handleSignal(msg).catch(function (err) { log('Error: ' + err.message); });
    };
    ws.onclose = function (event) {
      recordCallLifecycleDiagnostic('signaling-websocket-closed', { closeCode: event && event.code || null,
        closeReason: safeDiagnosticReason(event && event.reason), wasClean: !!(event && event.wasClean) });
      log('Signaling closed');
      cleanup('signaling-websocket-closed');
    };
    ws.onerror = function () { log('Signaling error'); };

    hangupBtn.disabled = false;
  }

  function cleanup(reason) {
    var streamToStop = localStream;
    localStream = null;
    closePeer(function () {
      if (streamToStop) streamToStop.getTracks().forEach(function (track) { stopMediaTrack(track, 'call-cleanup'); });
    }, reason || 'cleanup-unspecified');
    updateRecordingControls();
    if (ws) {
      var old = ws;
      ws = null;
      old.onclose = null;
      old.close();
    }
    joinBtn.disabled = false;
    hangupBtn.disabled = true;
    updateExperimentControls();
  }

  function hangup() {
    log('Hung up');
    cleanup('local-hangup');
    setStatus('Not connected');
    window.dispatchEvent(new CustomEvent('avc:hangup'));
  }

  joinBtn.addEventListener('click', join);
  hangupBtn.addEventListener('click', hangup);
  window.addEventListener('avc:mute-request', function (event) {
    microphoneMuted = !!event.detail;
    if (localStream) localStream.getAudioTracks().forEach(function (track) { track.enabled = !microphoneMuted; });
    log('Local microphone mute changed to ' + microphoneMuted + ': ' +
      (localStream ? localStream.getAudioTracks().map(audioTrackInfo).join(', ') : 'no local stream') + ' at ' + Date.now());
    dumpAudioGraph('mute-' + (microphoneMuted ? 'on' : 'off'));
  });
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', function () { logAudioDevices('devicechange'); });
  }
  document.addEventListener('play', function (event) {
    var element = event.target;
    if (!element || String(element.tagName).toLowerCase() !== 'audio') return;
    var playing = Array.prototype.slice.call(document.querySelectorAll('audio')).filter(function (audio) { return !audio.paused; })
      .map(function (audio) { return { id: audio.id || null, src: audio === remoteAudio ? 'remote-live-stream' : (audio.currentSrc || audio.src || '(unknown)'),
        muted: audio.muted, volume: audio.volume }; });
    log('Audio element started playback: ' + JSON.stringify({ at: Date.now(), id: element.id || null,
      isRemoteLive: element === remoteAudio, concurrentAudioElements: playing }));
  }, true);
  verifyBtn.addEventListener('click', toggleVerifySend);
  recordChunksBtn.addEventListener('click', function () {
    if (!asyncRecorder || !localStream) return;
    if (!canRecordChunks()) return;
    clearRecordedChunks();
    if (!asyncRecorder.start(localStream)) {
      if (!window.MediaRecorder) recordingStatus.textContent = 'This browser does not support MediaRecorder.';
    }
  });
  stopChunksBtn.addEventListener('click', function () {
    if (asyncRecorder && asyncRecorder.stop()) {
      recorderStopping = true;
      updateRecordingControls();
    }
  });
  downloadTransferLogBtn.addEventListener('click', function () {
    if (AVC.transferLog && AVC.transferLog.download()) log('Transfer diagnostics downloaded (metadata only)');
  });
  markTransferPhaseBtn.addEventListener('click', function () {
    var phase = transferPhase.value;
    recordTransferEvent('manual-phase-marker', { phase: phase });
    log('Transfer test marker: ' + phase);
  });
  generateRunIdBtn.addEventListener('click', generateExperimentRunId);
  applyRunIdBtn.addEventListener('click', applyExperimentRunId);
  markImpairmentStartBtn.addEventListener('click', function () {
    recordExperimentMarker('impairment-start');
  });
  markRecoveryStartBtn.addEventListener('click', function () {
    recordExperimentMarker('recovery-start');
  });
  reportBtn.addEventListener('click', buildReport);
  downloadLogBtn.addEventListener('click', function () {
    if (AVC.decisionLog && AVC.decisionLog.download()) log('Decision log downloaded');
    else log('Decision log is available after a call starts');
  });
  if (AVC.simulator) AVC.simulator.start(handleSimulatorEvent);
  updateExperimentControls();
})();
