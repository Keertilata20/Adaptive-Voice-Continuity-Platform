// Phase 2a step 3: announce log-only mode proposals to the peer.
// This module deliberately does not control RTCRtpSender or audio tracks.
(function () {
  'use strict';

  var AVC = (window.AVC = window.AVC || {});
  var localMode = 'LIVE';
  var peerMode = null;
  var seq = 0;
  var lastPeerSeq = -1;
  var onChange = null;
  var send = null;

  function render() {
    if (onChange) onChange({ localMode: localMode, peerMode: peerMode });
  }

  function start(options) {
    options = options || {};
    send = options.send || null;
    onChange = options.onChange || null;
    localMode = 'LIVE';
    peerMode = null;
    seq = 0;
    lastPeerSeq = -1;
    render();
  }

  function setLocalMode(mode, source) {
    if (mode !== 'LIVE' && mode !== 'ASYNC') return false;
    if (mode === localMode) return true;
    localMode = mode;
    seq++;
    if (send) send({ type: 'mode', mode: localMode, seq: seq, t: Date.now(), source: source || 'real' });
    render();
    return true;
  }

  function announceCurrent() {
    if (send) send({ type: 'mode', mode: localMode, seq: seq, t: Date.now(), source: 'sync' });
  }

  function receive(message) {
    if (!message || (message.mode !== 'LIVE' && message.mode !== 'ASYNC') ||
        !Number.isInteger(message.seq) || message.seq < 0 || message.seq <= lastPeerSeq) return false;
    lastPeerSeq = message.seq;
    peerMode = message.mode;
    render();
    return true;
  }

  function reset() {
    localMode = 'LIVE';
    peerMode = null;
    seq = 0;
    lastPeerSeq = -1;
    render();
  }

  AVC.modes = { start: start, setLocalMode: setLocalMode, announceCurrent: announceCurrent,
    receive: receive, reset: reset };
})();
