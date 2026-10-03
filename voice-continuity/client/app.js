(function () {
  'use strict';

  // Phase 1: plain live WebRTC audio call. No network monitoring, no modes.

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

  // ---------- Peer connection ----------

  function closePeer() {
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      pc.close();
      pc = null;
    }
    remoteAudio.srcObject = null;
    remoteDescSet = false;
    pendingCandidates = [];
  }

  function createPeer() {
    closePeer();
    // No STUN/TURN: host candidates are enough for two tabs on one machine.
    var conn = new RTCPeerConnection({ iceServers: [] });
    pc = conn;

    localStream.getTracks().forEach(function (track) {
      conn.addTrack(track, localStream);
    });

    conn.onicecandidate = function (e) {
      if (e.candidate) send({ type: 'candidate', candidate: e.candidate });
    };

    conn.ontrack = function (e) {
      log('Remote audio track received');
      remoteAudio.srcObject = e.streams[0];
      var p = remoteAudio.play();
      if (p && p.catch) p.catch(function (err) { log('Autoplay blocked: ' + err.message); });
    };

    conn.onconnectionstatechange = function () {
      log('Connection state: ' + conn.connectionState);
      if (conn.connectionState === 'connected') setStatus('Live call connected');
      else if (conn.connectionState === 'connecting') setStatus('Connecting...');
      else if (conn.connectionState === 'disconnected') setStatus('Disconnected');
      else if (conn.connectionState === 'failed') setStatus('Connection failed');
    };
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
    if (!pc) return;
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
      log('Signaling connected');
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