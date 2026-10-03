(function () {
  'use strict';

  // Phase 1 (tunnel build): plain live WebRTC audio call.
  // Added: STUN server, ICE / media-path diagnostics, secure-context check.
  // Still no network monitoring, no modes, no policy logic.
  // The diagnostics below are for debugging only; Phase 2's monitor.js replaces them.

  var ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];
  var ICE_STALL_WARN_MS = 15000;
  var AUDIO_CHECK_MS = 4000;

  var roomInput = document.getElementById('room');
  var joinBtn = document.getElementById('joinBtn');
  var hangupBtn = document.getElementById('hangupBtn');
  var statusEl = document.getElementById('status');
  var logEl = document.getElementById('log');
  var remoteAudio = document.getElementById('remoteAudio');

  var ws = null;
  var pc = null;
  var localStream = null;
  var remoteDescSet = false;
  var pendingCandidates = [];
  var iceStallTimer = null;
  var audioCheckTimer = null;
  var candCount = { local: {}, remote: {} };

  function log(msg) {
    var t = new Date().toLocaleTimeString();
    logEl.textContent += '[' + t + '] ' + msg + '\n';
    logEl.scrollTop = logEl.scrollHeight;
  }

  function setStatus(text) {
    statusEl.textContent = text;
  }

  function send(obj) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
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

  function closePeer() {
    clearTimeout(iceStallTimer);
    clearTimeout(audioCheckTimer);
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      pc.close();
      pc = null;
    }
    remoteAudio.srcObject = null;
    remoteDescSet = false;
    pendingCandidates = [];
    candCount = { local: {}, remote: {} };
  }

  function createPeer() {
    closePeer();
    var conn = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    pc = conn;

    localStream.getTracks().forEach(function (track) {
      conn.addTrack(track, localStream);
    });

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
      log('Remote audio track received');
      remoteAudio.srcObject = e.streams[0];
      var p = remoteAudio.play();
      if (p && p.catch) p.catch(function (err) { log('Autoplay blocked: ' + err.message); });
    };

    conn.oniceconnectionstatechange = function () {
      log('ICE state: ' + conn.iceConnectionState);
    };

    conn.onconnectionstatechange = function () {
      log('Connection state: ' + conn.connectionState);
      if (conn.connectionState === 'connected') {
        clearTimeout(iceStallTimer);
        setStatus('Live call connected');
        logSelectedPair(conn);
        scheduleAudioCheck(conn);
      } else if (conn.connectionState === 'connecting') {
        setStatus('Connecting...');
      } else if (conn.connectionState === 'disconnected') {
        setStatus('Disconnected');
      } else if (conn.connectionState === 'failed') {
        setStatus('Connection failed');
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
    createPeer();
    var offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    send({ type: 'offer', sdp: pc.localDescription });
    log('Offer sent');
  }

  async function handleOffer(msg) {
    createPeer(); // synchronous: pc exists before any await below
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
      case 'peer-left':
        log('Peer left');
        closePeer();
        setStatus('Peer left. Waiting for the other peer...');
        break;
      case 'room-full':
        log('Room is full (max 2 peers)');
        setStatus('Room is full');
        cleanup();
        break;
      case 'error':
        log('Server error: ' + msg.message);
        break;
    }
  }

  async function join() {
    var room = roomInput.value.trim();
    if (!room) { setStatus('Enter a room name'); return; }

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
      localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    } catch (err) {
      log('Microphone error: ' + err.name + ' - ' + err.message);
      setStatus('Microphone unavailable');
      joinBtn.disabled = false;
      return;
    }
    log('Microphone ready');

    var scheme = location.protocol === 'https:' ? 'wss://' : 'ws://';
    ws = new WebSocket(scheme + location.host);

    ws.onopen = function () {
      log('Signaling connected (' + scheme + location.host + ')');
      send({ type: 'join', room: room });
    };
    ws.onmessage = function (ev) {
      var msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      handleSignal(msg).catch(function (err) { log('Error: ' + err.message); });
    };
    ws.onclose = function () {
      log('Signaling closed');
      cleanup();
    };
    ws.onerror = function () { log('Signaling error'); };

    hangupBtn.disabled = false;
  }

  function cleanup() {
    closePeer();
    if (localStream) {
      localStream.getTracks().forEach(function (t) { t.stop(); });
      localStream = null;
    }
    if (ws) {
      var old = ws;
      ws = null;
      old.onclose = null;
      old.close();
    }
    joinBtn.disabled = false;
    hangupBtn.disabled = true;
  }

  function hangup() {
    log('Hung up');
    cleanup();
    setStatus('Not connected');
  }

  joinBtn.addEventListener('click', join);
  hangupBtn.addEventListener('click', hangup);
})();