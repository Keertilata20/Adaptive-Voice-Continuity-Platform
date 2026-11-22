// Applies a desired per-direction send mode to an existing RTCRtpSender.
(function () {
  'use strict';

  var AVC = (window.AVC = window.AVC || {});

  function create(options) {
    options = options || {};
    var onState = options.onState || function () {};
    var onApplied = options.onApplied || function () {};
    var onEvent = options.onEvent || function () {};
    var beforeApply = options.beforeApply || function () { return Promise.resolve(); };
    var onFailure = options.onFailure || function () {};
    var context = null;
    var generation = 0;
    var policyMode = 'LIVE';
    var policySource = 'real';
    var policyDecisionId = null;
    var overrideMode = null;
    var desiredMode = 'LIVE';
    var appliedMode = 'UNAVAILABLE';
    var pendingCount = 0;
    var error = null;
    var failedMode = null;
    var queue = Promise.resolve();
    var lastQueuedMode = null;

    function snapshot() {
      return {
        policyMode: policyMode,
        policySource: policySource,
        policyDecisionId: policyDecisionId,
        overrideMode: overrideMode,
        desiredMode: desiredMode,
        appliedMode: appliedMode,
        pending: pendingCount > 0,
        error: error,
        failedMode: failedMode,
        connected: !!context
      };
    }

    function render() { onState(snapshot()); }

    function setDesired() {
      desiredMode = overrideMode || policyMode;
      if (desiredMode !== failedMode) {
        error = null;
        failedMode = null;
      }
    }

    function isCurrent(expectedContext, expectedGeneration) {
      if (context !== expectedContext || generation !== expectedGeneration) return false;
      if (typeof expectedContext.isCurrent === 'function' && !expectedContext.isCurrent()) return false;
      return true;
    }

    function reconcile(forceRetry) {
      if (!context) {
        render();
        return Promise.resolve(false);
      }
      if (pendingCount && lastQueuedMode === desiredMode) return queue;
      if (!pendingCount && appliedMode === desiredMode) {
        error = null;
        failedMode = null;
        render();
        return Promise.resolve(true);
      }
      if (!forceRetry && error && failedMode === desiredMode) {
        render();
        return Promise.resolve(false);
      }

      var expectedContext = context;
      var expectedGeneration = generation;
      var queuedMode = desiredMode;
      var queuedSource = overrideMode ? 'verify' : policySource;
      var queuedDecisionId = policyDecisionId;
      var attemptedMode = queuedMode;
      var attemptedSource = queuedSource;
      var attemptedDecisionId = queuedDecisionId;
      lastQueuedMode = queuedMode;
      pendingCount += 1;
      error = null;
      failedMode = null;
      onEvent('transition-pending', { desiredMode: desiredMode, source: queuedSource, decisionId: queuedDecisionId });
      render();

      var job = queue.then(function () {
        if (!isCurrent(expectedContext, expectedGeneration)) return false;
        var targetMode = desiredMode;
        var targetSource = overrideMode ? 'verify' : policySource;
        var targetDecisionId = policyDecisionId;
        attemptedMode = targetMode;
        attemptedSource = targetSource;
        attemptedDecisionId = targetDecisionId;
        if (targetMode === appliedMode) return true;
        var previousMode = appliedMode;
        return Promise.resolve(beforeApply(targetMode, previousMode, {
          source: targetSource, context: expectedContext, decisionId: targetDecisionId
        })).then(function () {
          if (!isCurrent(expectedContext, expectedGeneration)) return false;
          var track = expectedContext.micTrack;
          if (!expectedContext.sender || typeof expectedContext.sender.replaceTrack !== 'function') {
            throw new Error('Audio sender is unavailable');
          }
          if (!track || track.readyState !== 'live') {
            throw new Error('Live microphone track is unavailable');
          }
          var replacement = targetMode === 'ASYNC' ? null : track;
          onEvent('replaceTrack-start', { mode: targetMode, source: targetSource,
            decisionId: targetDecisionId,
            trackId: replacement ? replacement.id : null,
            trackReadyState: replacement ? replacement.readyState : null, at: Date.now() });
          return expectedContext.sender.replaceTrack(replacement).then(function (result) {
            onEvent('replaceTrack-complete', { mode: targetMode, source: targetSource,
              decisionId: targetDecisionId,
              trackId: replacement ? replacement.id : null,
              trackReadyState: replacement ? replacement.readyState : null, at: Date.now() });
            return result;
          });
        }).then(function (result) {
          if (result === false) return false;
          if (!isCurrent(expectedContext, expectedGeneration)) return false;
          appliedMode = targetMode;
          error = null;
          failedMode = null;
          try {
            onApplied(targetMode, { source: targetSource, context: expectedContext, decisionId: targetDecisionId });
          } catch (callbackError) {
            onEvent('applied-callback-error', { mode: targetMode,
              message: callbackError && callbackError.message ? callbackError.message : String(callbackError) });
          }
          onEvent('transition-applied', { mode: targetMode, source: targetSource, decisionId: targetDecisionId });
          render();
          return true;
        });
      }).catch(function (err) {
        if (!isCurrent(expectedContext, expectedGeneration)) return false;
        var message = err && err.message ? err.message : String(err);
        if (desiredMode === attemptedMode) {
          error = message;
          failedMode = attemptedMode;
        }
        onEvent('transition-failed', { mode: attemptedMode, source: attemptedSource, decisionId: attemptedDecisionId, message: message });
        try { onFailure(attemptedMode, appliedMode, err, { source: attemptedSource, context: expectedContext, decisionId: attemptedDecisionId }); }
        catch (callbackError) { onEvent('failure-callback-error', { message: callbackError.message || String(callbackError) }); }
        render();
        return false;
      });

      queue = job.then(function () {}, function () {});
      job.then(function () {
        if (generation !== expectedGeneration) return;
        pendingCount = Math.max(0, pendingCount - 1);
        if (!pendingCount) lastQueuedMode = null;
        render();
        if (!pendingCount && appliedMode !== desiredMode && !error) reconcile();
      });
      return job;
    }

    function attach(nextContext) {
      generation += 1;
      context = nextContext || null;
      policyMode = 'LIVE';
      policySource = 'real';
      policyDecisionId = null;
      overrideMode = null;
      desiredMode = 'LIVE';
      appliedMode = context ? 'LIVE' : 'UNAVAILABLE';
      pendingCount = 0;
      error = null;
      failedMode = null;
      queue = Promise.resolve();
      lastQueuedMode = null;
      onEvent(context ? 'context-attached' : 'context-unavailable', {});
      render();
      return !!context;
    }

    function invalidate() {
      generation += 1;
      context = null;
      policyMode = 'LIVE';
      policySource = 'real';
      policyDecisionId = null;
      overrideMode = null;
      desiredMode = 'LIVE';
      appliedMode = 'UNAVAILABLE';
      pendingCount = 0;
      error = null;
      failedMode = null;
      queue = Promise.resolve();
      lastQueuedMode = null;
      onEvent('context-invalidated', {});
      render();
    }

    function updateMicTrack(track) {
      if (!context || !track || track.kind !== 'audio' || track.readyState !== 'live') return false;
      context.micTrack = track;
      return true;
    }

    function setPolicyMode(mode, source, decisionId) {
      if (mode !== 'LIVE' && mode !== 'ASYNC') return Promise.resolve(false);
      policyMode = mode;
      policySource = source || 'real';
      policyDecisionId = decisionId || null;
      setDesired();
      render();
      return reconcile();
    }

    function setManualOverride(mode) {
      if (mode !== 'LIVE' && mode !== 'ASYNC') return Promise.resolve(false);
      overrideMode = mode;
      setDesired();
      onEvent('manual-override', { mode: mode });
      render();
      return reconcile(true);
    }

    function clearManualOverride() {
      overrideMode = null;
      setDesired();
      onEvent('manual-override-cleared', { desiredMode: desiredMode });
      render();
      return reconcile(true);
    }

    function retry() {
      error = null;
      failedMode = null;
      return reconcile(true);
    }

    return {
      attach: attach,
      updateMicTrack: updateMicTrack,
      invalidate: invalidate,
      setPolicyMode: setPolicyMode,
      setManualOverride: setManualOverride,
      clearManualOverride: clearManualOverride,
      retry: retry,
      getState: snapshot
    };
  }

  AVC.handoff = { create: create };
})();
