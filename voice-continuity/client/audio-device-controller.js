// Device-aware audio preferences and safe input/output replacement.
(function () {
  'use strict';
  var AVC = window.AVC = window.AVC || {};
  var PROCESSING = ['echoCancellation', 'noiseSuppression', 'autoGainControl'];

  function create(options) {
    options = options || {};
    var devices = options.mediaDevices || null;
    var storage = options.storage || null;
    var state = options.getState || function () { return {}; };
    var replace = options.replaceInput || function () { return Promise.reject(new Error('Microphone replacement is unavailable.')); };
    var log = options.log || function () {};
    var key = options.storageKey || 'avcp.audio-preferences.v1';

    function read() {
      try {
        var value = storage && JSON.parse(storage.getItem(key) || '{}');
        return { inputDeviceId: value && typeof value.inputDeviceId === 'string' ? value.inputDeviceId : '',
          outputDeviceId: value && typeof value.outputDeviceId === 'string' ? value.outputDeviceId : '',
          processing: value && value.processing && typeof value.processing === 'object' ? value.processing : {} };
      } catch (_) { return { inputDeviceId: '', outputDeviceId: '', processing: {} }; }
    }
    function write(value) {
      try {
        if (!storage) throw new Error('Local storage is unavailable.');
        storage.setItem(key, JSON.stringify(value)); return true;
      } catch (error) { log('Audio preferences could not be saved locally: ' + error.message); return false; }
    }
    function supported() {
      var constraints = {};
      try { constraints = devices && devices.getSupportedConstraints ? devices.getSupportedConstraints() : {}; } catch (_) {}
      return { secureContext: typeof window.isSecureContext === 'boolean' ? window.isSecureContext : null,
        inputEnumeration: !!(devices && devices.enumerateDevices), inputSelection: window.isSecureContext !== false && !!(devices && devices.getUserMedia),
        outputEnumeration: !!(devices && devices.enumerateDevices),
        outputSelection: !!(options.outputElement && typeof options.outputElement.setSinkId === 'function'),
        processing: PROCESSING.reduce(function (result, name) { result[name] = constraints[name] === true; return result; }, {}) };
    }
    function enumerate() {
      if (!devices || !devices.enumerateDevices) return Promise.resolve({ inputs: [], outputs: [], capabilities: supported() });
      return devices.enumerateDevices().then(function (list) {
        return { inputs: list.filter(function (item) { return item.kind === 'audioinput'; }),
          outputs: list.filter(function (item) { return item.kind === 'audiooutput'; }), capabilities: supported() };
      });
    }
    function constraintsFor(preferences) {
      var audio = {};
      if (preferences.inputDeviceId) audio.deviceId = { exact: preferences.inputDeviceId };
      var capabilities = supported().processing;
      PROCESSING.forEach(function (name) {
        if (capabilities[name] && typeof preferences.processing[name] === 'boolean') audio[name] = preferences.processing[name];
      });
      return Object.keys(audio).length ? { audio: audio, video: false } : { audio: true, video: false };
    }
    function canReplace() {
      var current = state() || {};
      if (current.recording || current.recorderStopping) return 'Stop recording before changing audio settings.';
      if (current.hasCall && current.mediaConnected === false) return 'Microphone settings are available after live call media connects.';
      if (current.hasCall && (current.appliedMode !== 'LIVE' || current.transitionPending)) {
        return current.appliedMode === 'ASYNC' ? 'Audio settings are paused while AVCP records and sends voice chunks. They will be available again in LIVE mode.' : 'Wait for the audio mode transition to finish before changing settings.';
      }
      return '';
    }
    function apply(next) {
      var currentState = state() || {};
      if (!devices || !devices.getUserMedia) return Promise.reject(new Error(window.isSecureContext === false
        ? 'Microphone access is blocked because this page is not secure. Open AVCP over HTTPS; localhost is only treated as secure on the device running the browser.'
        : 'Microphone access is unavailable in this browser. Check browser support and microphone permission.'));
      var previous = read();
      if (!currentState.stream) {
        if (!write(next)) return Promise.reject(new Error('Could not save audio preferences on this device.'));
        log('Audio preference saved for future calls: ' + JSON.stringify(next)); return Promise.resolve(next);
      }
      var blocked = canReplace();
      if (blocked) return Promise.reject(new Error(blocked));
      return devices.getUserMedia(constraintsFor(next)).then(function (stream) {
        var track = stream && stream.getAudioTracks && stream.getAudioTracks()[0];
        if (!track) {
          if (stream && stream.getTracks) stream.getTracks().forEach(function (item) { try { item.stop(); } catch (_) {} });
          throw new Error('The selected microphone did not provide an audio track.');
        }
        track.enabled = currentState.muted !== true;
        if (!write(next)) {
          stream.getTracks().forEach(function (item) { try { item.stop(); } catch (_) {} });
          throw new Error('Could not save audio preferences on this device; the current microphone was kept.');
        }
        return Promise.resolve(replace(stream, track, currentState)).then(function () {
          log('Audio settings applied: ' + JSON.stringify({ inputDeviceId: next.inputDeviceId || null,
            processing: next.processing, trackId: track.id, readyState: track.readyState }));
          return next;
        }).catch(function (error) {
          write(previous);
          stream.getTracks().forEach(function (item) { try { item.stop(); } catch (_) {} });
          throw error;
        });
      }).catch(function (error) { log('Audio settings change failed; prior microphone remains active: ' + error.message); throw error; });
    }
    function selectInput(deviceId) {
      var next = read(); next.inputDeviceId = typeof deviceId === 'string' ? deviceId : '';
      return apply(next);
    }
    function setProcessing(name, value) {
      if (PROCESSING.indexOf(name) < 0 || typeof value !== 'boolean') return Promise.reject(new Error('Unsupported audio processing setting.'));
      if (!supported().processing[name]) return Promise.reject(new Error('This browser does not expose ' + name + ' as a configurable microphone constraint.'));
      var next = read(); next.processing[name] = value;
      log('Audio processing configuration requested: ' + name + '=' + value);
      return apply(next);
    }
    function selectOutput(deviceId, element) {
      if (!element || typeof element.setSinkId !== 'function') {
        log('Output selection unsupported: HTMLMediaElement.setSinkId is unavailable.');
        return Promise.reject(new Error('This browser does not support choosing an output device. Use system audio settings or connected earphones.'));
      }
      var previous = read(), next = read(); next.outputDeviceId = deviceId || '';
      if (!write(next)) return Promise.reject(new Error('Could not save audio preferences on this device.'));
      return element.setSinkId(deviceId || '').then(function () {
        log('Audio output selected: ' + JSON.stringify({ deviceId: next.outputDeviceId || 'default' }));
        return next;
      }).catch(function (error) { write(previous); throw error; });
    }
    function effectiveSettings(track) {
      try { return track && track.getSettings ? track.getSettings() : {}; } catch (_) { return {}; }
    }
    return { read: read, enumerate: enumerate, supported: supported, constraintsFor: constraintsFor,
      selectInput: selectInput, setProcessing: setProcessing, selectOutput: selectOutput,
      effectiveSettings: effectiveSettings, canReplace: canReplace, processingNames: PROCESSING.slice() };
  }
  AVC.audioDeviceController = { create: create };
})();
