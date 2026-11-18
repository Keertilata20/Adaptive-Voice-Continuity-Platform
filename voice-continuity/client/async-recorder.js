(function () {
  'use strict';

  var AVC = window.AVC = window.AVC || {};

  function chooseMimeType() {
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
    var candidates = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'];
    for (var i = 0; i < candidates.length; i++) {
      if (MediaRecorder.isTypeSupported(candidates[i])) return candidates[i];
    }
    return '';
  }

  function createRecordingId() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) +
      '-' + Math.random().toString(36).slice(2);
  }

  function create(options) {
    options = options || {};
    var chunkMs = options.chunkMs || 3000;
    var onChunk = options.onChunk || function () {};
    var onEvent = options.onEvent || function () {};
    var stream = null;
    var recorder = null;
    var timer = null;
    var active = false;
    var stopping = false;
    var seq = 0;
    var previousStopRequestedAt = null;
    var recordingId = null;
    var stopCallbacks = [];

    function finishStopCallbacks(error) {
      var callbacks = stopCallbacks;
      stopCallbacks = [];
      callbacks.forEach(function (callback) {
        try { callback(error || null); } catch (err) { emit('error', { message: err.message || String(err) }); }
      });
    }

    function emit(type, details) {
      onEvent({ type: type, details: details || {} });
    }

    function startChunk() {
      if (!active || stopping) return;
      var mimeType = chooseMimeType();
      try {
        recorder = new MediaRecorder(stream, mimeType ? { mimeType: mimeType } : undefined);
      } catch (err) {
        active = false;
        emit('error', { message: err.message || String(err) });
        return;
      }
      var thisRecorder = recorder;
      var startedAt = Date.now();
      var restartOverheadMs = previousStopRequestedAt === null ? null :
        Math.max(0, startedAt - previousStopRequestedAt);
      previousStopRequestedAt = null;
      var parts = [];
      var failed = false;
      var failureMessage = null;
      thisRecorder.ondataavailable = function (event) {
        if (event.data && event.data.size) parts.push(event.data);
      };
      thisRecorder.onerror = function (event) {
        active = false;
        stopping = true;
        failed = true;
        failureMessage = event.error ? event.error.message : 'MediaRecorder error';
        clearTimeout(timer);
        emit('error', { message: event.error ? event.error.message : 'MediaRecorder error' });
      };
      thisRecorder.onstop = function () {
        var endedAt = Date.now();
        var stopRequestedAt = thisRecorder._avcStopRequestedAt || endedAt;
        var persistence = Promise.resolve();
        if (parts.length) {
          var blob = new Blob(parts, { type: thisRecorder.mimeType || mimeType || 'application/octet-stream' });
          var durationMs = Math.max(0, stopRequestedAt - startedAt);
          if (blob.size && durationMs > 0) {
            seq += 1;
            try { persistence = Promise.resolve(onChunk({ chunkId: recordingId + '-' + seq, seq: seq, blob: blob,
              mimeType: blob.type, size: blob.size,
              tStart: startedAt, tEnd: stopRequestedAt,
              durationMs: durationMs })); }
            catch (chunkError) { persistence = Promise.reject(chunkError); }
          } else {
            emit('empty-chunk', { size: blob.size, durationMs: durationMs, seq: seq + 1 });
          }
        } else {
          emit('empty-chunk', { size: 0, durationMs: Math.max(0, stopRequestedAt - startedAt), seq: seq + 1 });
        }
        if (active && !stopping) {
          previousStopRequestedAt = stopRequestedAt;
          startChunk();
          persistence.catch(function (err) { emit('error', { message: err && err.message ? err.message : String(err) }); });
        } else {
          recorder = null;
          stopping = false;
          persistence.then(function () {
            if (failed) {
              emit('error', { message: failureMessage || 'MediaRecorder failed.' });
              finishStopCallbacks(new Error(failureMessage || 'MediaRecorder failed.'));
            } else {
              emit('stopped', { chunks: seq });
              finishStopCallbacks(null);
            }
          }).catch(function (err) {
            emit('error', { message: err && err.message ? err.message : String(err) });
            finishStopCallbacks(err);
          });
        }
      };
      try {
        thisRecorder.start();
        emit('chunk-start', { seq: seq + 1, tStart: startedAt,
          restartOverheadMs: restartOverheadMs });
        timer = setTimeout(function () {
          if (thisRecorder.state === 'recording') {
            thisRecorder._avcStopRequestedAt = Date.now();
            thisRecorder.stop();
          }
        }, chunkMs);
      } catch (err) {
        active = false;
        recorder = null;
        emit('error', { message: err.message || String(err) });
      }
    }

    return {
      start: function (audioStream) {
        if (active) return false;
        if (!window.MediaRecorder) {
          emit('error', { message: 'MediaRecorder is not supported in this browser.' });
          return false;
        }
        var tracks = audioStream && audioStream.getAudioTracks ? audioStream.getAudioTracks() : [];
        if (!tracks.length || tracks[0].readyState !== 'live') {
          emit('error', { message: 'A live microphone audio track is required.' });
          return false;
        }
        stream = new MediaStream(tracks);
        active = true;
        stopping = false;
        recordingId = createRecordingId();
        seq = 0;
        previousStopRequestedAt = null;
        emit('started', { chunkMs: chunkMs, mimeType: chooseMimeType() || 'browser default',
          recordingId: recordingId });
        startChunk();
        return active;
      },
      stop: function (onStopped) {
        if (typeof onStopped === 'function') stopCallbacks.push(onStopped);
        if (!active && !stopping) {
          finishStopCallbacks(null);
          return false;
        }
        if (stopping) return true;
        active = false;
        stopping = true;
        clearTimeout(timer);
        if (recorder && recorder.state === 'recording') {
          recorder._avcStopRequestedAt = Date.now();
          recorder.stop();
        }
        else {
          recorder = null;
          stopping = false;
          emit('stopped', { chunks: seq });
          finishStopCallbacks(null);
        }
        return true;
      },
      isRecording: function () { return active; }
    };
  }

  AVC.asyncRecorder = { create: create };
})();
