(function () {
  'use strict';
  var AVC = window.AVC = window.AVC || {};
  var $ = function (id) { return document.getElementById(id); };
  var tokenKey = 'avcp.guest-token.v1', nameKey = 'avcp.display-name.v1';
  var token = localStorage.getItem(tokenKey) || (crypto.randomUUID ? crypto.randomUUID() : crypto.getRandomValues(new Uint8Array(20)).reduce((s, b) => s + b.toString(16).padStart(2, '0'), ''));
  localStorage.setItem(tokenKey, token);
  AVC.productToken = token;
  var socket = null, reconnectTimer = null, contacts = [], selected = null, incoming = null, active = null;
  var online = Object.create(null), suppressNextHangup = false, toastTimer = null, callStarted = null, durationTimer = null;
  var delivery = null, deliveryTimer = null, timelineUrls = [], deliveryReady = false;
  var appliedMode = 'LIVE', peerMode = 'unknown', recordingActive = false, muted = false,
    manualVoiceRecording = false, manualVoiceError = null, manualVoiceCanRetry = false,
    manualVoiceFailureConversationId = null;
  var voiceSnapshot = [], snapshotRevision = 0, callHistory = [], callHistoryRevision = 0;
  var microphoneTestHandle = null, microphoneTestContext = null, microphoneTestFrame = 0,
    microphoneSampleUrl = null, microphoneSampleRecorder = null, microphoneSampleTimer = null,
    microphoneTestActive = false, microphoneTestLevel = 0, microphoneTestDetected = false,
    microphoneTestStarting = false, microphoneTestGeneration = 0, microphoneTestError = null,
    microphoneTestSampleRecording = false, microphoneTestLastPublish = 0;

  function toast(message) {
    var el = $('toast'); el.textContent = message; el.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { el.classList.remove('show'); }, 3600);
  }
  function request(path, method, body) {
    return fetch(path, { method: method || 'GET', credentials: 'same-origin', headers: Object.assign({ 'Authorization': 'Bearer ' + token }, body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined })
      .then(function (res) { return res.json().then(function (data) { if (!res.ok) throw new Error(data.error || 'Request failed.'); return data; }); });
  }
  function buildProductSnapshot() {
    var call = null;
    if (active) {
      var phase = active.serverStatus === 'reconnecting' || (active.startedAt && !active.mediaConnected) ? 'reconnecting' :
        active.mediaConnected && active.serverStatus === 'active' ? 'live' :
        active.serverStatus === 'ringing' || !active.startedAt && !active.mediaConnected ? 'outgoing' : 'connecting';
      call = { phase: phase, callId: active.id, conversationId: active.conversationId || null,
        peerName: active.person && active.person.displayName || null, peerId: active.person && active.person.id || null,
        startedAt: active.startedAt || null, serverClockOffset: active.serverClockOffset || 0,
        mediaHealthy: active.mediaConnected === true,
        appliedMode: appliedMode, peerMode: peerMode, recording: recordingActive,
        continuityEnabled: active.continuityEnabled === true, continuity: active.continuity || null, muted: muted };
    }
    return { serverConnection: socket && socket.readyState === WebSocket.OPEN ? 'online' : 'offline',
      profileName: AVC.productUserName || localStorage.getItem(nameKey) || null,
      needsProfile: !localStorage.getItem(nameKey),
      contacts: contacts.map(function (person) { return Object.assign({}, person, { online: !!online[person.id] }); }),
      selectedContactId: selected && selected.id || null, call: call,
      incoming: incoming ? { callId: incoming.call.id, conversationId: incoming.call.conversationId || null,
        peerId: incoming.person.id, peerName: incoming.person.displayName,
        continuityAvailable: incoming.call.callerContinuity === true } : null,
      calls: callHistory.slice(0, 50), voiceMessages: voiceSnapshot.slice(),
      manualVoiceRecording: manualVoiceRecording, manualVoiceError: manualVoiceError,
      manualVoiceCanRetry: manualVoiceCanRetry,
      manualVoiceFailureConversationId: manualVoiceFailureConversationId,
      audioTest: { active: microphoneTestActive, level: microphoneTestLevel, detected: microphoneTestDetected,
        recordingSample: microphoneTestSampleRecording, error: microphoneTestError },
      invitationCode: $('inviteCode') ? $('inviteCode').value || null : null,
      continuityStorageReady: deliveryReady };
  }
  function publishProductState(refreshMessages) {
    var revision = ++snapshotRevision;
    function emit() { window.dispatchEvent(new CustomEvent('avcp:product-state', { detail: buildProductSnapshot() })); }
    if (refreshMessages && delivery && selected && selected.conversationId) {
      delivery.listForConversation(selected.conversationId).then(function (messages) {
        if (revision !== snapshotRevision) return;
        voiceSnapshot = messages.map(function (message) { return { id: message.id, direction: message.direction,
          state: message.state, durationMs: message.durationMs || 0, createdAt: message.createdAt || message.acceptedAt || 0,
          senderName: message.senderName || null, lastError: message.lastError || null,
          hasAudio: !!message.blob && message.state !== 'expired' }; });
        emit();
      }).catch(emit);
      return;
    }
    emit();
  }
  function initials(name) { return String(name || '?').trim().split(/\s+/).slice(0, 2).map(function (part) { return part.charAt(0); }).join('').toUpperCase() || '?'; }
  function renderContacts() {
    var root = $('contacts'); root.textContent = '';
    if (!contacts.length) { root.innerHTML = '<div class="empty">No paired people yet. Invite someone or enter their code.</div>'; return; }
    contacts.forEach(function (person) {
      var button = document.createElement('button'); button.type = 'button'; button.className = 'contact' + (selected && selected.id === person.id ? ' selected' : '');
      var avatar = document.createElement('span'); avatar.className = 'avatar'; avatar.textContent = initials(person.displayName);
      var name = document.createElement('span'); name.textContent = person.displayName;
      var dot = document.createElement('span'); dot.className = 'presence' + (online[person.id] ? ' online' : ''); dot.title = online[person.id] ? 'Available now' : 'Offline';
      button.append(avatar, name, dot); button.addEventListener('click', function () { selected = person; renderContacts(); renderSelected(); }); root.appendChild(button);
    });
  }
  function renderSelected() {
    $('homeWelcome').hidden = !!selected; $('callSummary').hidden = !selected;
    if (selected) { $('selectedName').textContent = selected.displayName; $('callBtn').disabled = !socket || socket.readyState !== WebSocket.OPEN || !!active; $('continuityConsent').disabled = !deliveryReady || !!active; }
    $('conversationTimeline').hidden = !selected;
    renderTimeline();
  }
  function renderHistory() {
    var root = $('history'), items = callHistory;
    root.textContent = '';
    if (!items.length) { var p = document.createElement('p'); p.className = 'muted'; p.style.fontSize = '13px'; p.textContent = 'Your calls will appear here.'; root.appendChild(p); return; }
    items.slice(0, 8).forEach(function (item) {
      var row = document.createElement('div'); row.className = 'history-item'; var av = document.createElement('span'); av.className = 'avatar'; av.textContent = initials(item.name);
      var text = document.createElement('span'); text.textContent = item.name; var small = document.createElement('small');
      var date = new Date(item.at), labels = { completed: 'Completed', declined: 'Declined', busy: 'Busy', missed: 'Missed', cancelled: 'Cancelled', failed: 'Failed' };
      var duration = item.startedAt && item.durationMs !== null ? ' · ' + durationLabel(item.durationMs) : '';
      small.textContent = (labels[item.result] || 'Call ended') + ' · ' + date.toLocaleString() + duration; text.appendChild(small); row.append(av, text); root.appendChild(row);
    });
  }
  function refreshCallHistory() {
    var revision = ++callHistoryRevision;
    return request('/api/call-history').then(function (data) {
      if (revision !== callHistoryRevision) return;
      callHistory = (data.calls || []).map(function (call) { return { id: call.id, name: call.peer && call.peer.displayName || 'Contact',
        result: call.outcome, at: call.endedAt, startedAt: call.startedAt || null, durationMs: call.durationMs === undefined ? null : call.durationMs }; });
      renderHistory(); publishProductState(false);
    });
  }
  var timelineRenderId = 0;
  function deliveryLabel(message) {
    if (message.state === 'expired') return 'Audio removed after 7 days';
    if (message.direction === 'received') return message.state === 'delivered' ? 'Saved on this device' : 'Received';
    if (message.state === 'delivered') return 'Delivered to recipient device';
    if (message.state === 'accepted') return 'Stored securely · waiting for recipient';
    if (message.state === 'sending') return 'Sending…';
    if (message.state === 'failed') return 'Not delivered: ' + (message.lastError || 'retry available');
    return 'Queued on this device';
  }
  function renderTimeline() {
    var renderId = ++timelineRenderId;
    timelineUrls.forEach(function (url) { URL.revokeObjectURL(url); }); timelineUrls = [];
    var root = $('timelineItems');
    if (!selected || !delivery || !selected.conversationId) { root.innerHTML = '<div class="empty">Voice messages from this conversation will appear here.</div>'; return; }
    delivery.listForConversation(selected.conversationId).then(function (messages) {
      if (renderId !== timelineRenderId) return;
      root.textContent = '';
      if (!messages.length) { root.innerHTML = '<div class="empty">No voice messages yet. Automatic voice notes appear here when a call changes to ASYNC.</div>'; return; }
      messages.forEach(function (message) {
        var card = document.createElement('article'); card.className = 'timeline-item';
        var header = document.createElement('header'), speaker = document.createElement('span'), when = document.createElement('time');
        speaker.textContent = message.direction === 'sent' ? 'You' : (message.senderName || selected.displayName);
        when.textContent = new Date(message.createdAt || message.acceptedAt || Date.now()).toLocaleString();
        header.append(speaker, when);
        var audio = null;
        if (message.blob) { audio = document.createElement('audio'); audio.controls = true; audio.preload = 'metadata'; audio.src = URL.createObjectURL(message.blob); timelineUrls.push(audio.src); }
        var status = document.createElement('div'); status.className = 'delivery' + (message.state === 'failed' ? ' failed' : '');
        status.textContent = deliveryLabel(message) + ' · ' + ((message.durationMs || 0) / 1000).toFixed(1) + ' s';
        card.append(header); if (audio) card.appendChild(audio); card.appendChild(status);
        if (message.direction === 'sent' && message.state === 'failed') {
          var retry = document.createElement('button'); retry.type = 'button'; retry.className = 'btn secondary small'; retry.textContent = 'Retry delivery';
          retry.addEventListener('click', function () { delivery.retry(message.id).catch(function (error) { toast(error.message); }); }); card.appendChild(retry);
        }
        if (delivery && message.state !== 'expired') {
          var remove = document.createElement('button'); remove.type = 'button'; remove.className = 'btn quiet small'; remove.textContent = 'Delete stored message';
          remove.addEventListener('click', function () { delivery.deleteMessage(message.id).catch(function (error) { toast(error.message); }); }); card.appendChild(remove);
        }
        root.appendChild(card);
      });
    }).catch(function (error) { if (renderId === timelineRenderId) root.textContent = 'Local voice history is unavailable: ' + error.message; });
  }
  function startVoiceDelivery() {
    if (delivery || !AVC.voiceStore || !AVC.voiceDelivery) return;
    delivery = AVC.voiceDelivery.create({ store: AVC.voiceStore, token: token, onChange: function (event) {
      var message = event && event.message || {};
      if (AVC.decisionLog && (event.type === 'outbox-updated' || event.type === 'inbox-updated') && message.id) {
        AVC.decisionLog.recordInputEvent('voice-delivery-state', {
          decisionId: message.continuityDecisionId || null,
          event: event.type, messageId: message.id, conversationId: message.conversationId || null,
          state: message.state || null, acceptedAt: message.acceptedAt || null,
          deliveredAt: message.deliveredAt || null, lastError: message.lastError || null
        });
      }
      if (event.type === 'storage-error') toast('Voice queue storage error: ' + (event.message && event.message.lastError || 'check browser storage'));
      if (event.type === 'network-error') $('productCallState').textContent = 'Voice delivery will retry when this device reconnects.';
      renderTimeline();
      publishProductState(true);
    } });
    AVC.productVoiceDelivery = delivery;
    delivery.prepare().then(function () { deliveryReady = true; AVC.continuityStorageReady = true; renderSelected(); })
      .catch(function (error) { deliveryReady = false; AVC.continuityStorageReady = false; toast('Automatic voice continuity is unavailable: ' + error.message); renderSelected(); });
    delivery.start();
    deliveryTimer = setInterval(function () { if (document.visibilityState !== 'hidden') delivery.sync(); }, 5000);
    window.addEventListener('online', function () { delivery.sync(); });
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') delivery.sync(); });
  }
  function setOnline(ok) {
    $('connectionDot').classList.toggle('online', ok); $('connectionLabel').textContent = ok ? 'Ready to call' : 'Reconnecting…'; renderSelected();
    publishProductState(false);
  }
  function updateCallStatus() {
    if (!active) return;
    var elapsedMs = active.startedAt ? Math.max(0, Date.now() + (active.serverClockOffset || 0) - active.startedAt) : 0;
    if (!active.mediaConnected) {
      $('activeStatus').textContent = active.startedAt ? 'Reconnecting · ' + durationLabel(elapsedMs) : 'Connecting…';
      $('productCallState').textContent = active.startedAt ? 'Reconnecting media to the existing call…' : 'Connecting your live voice call…';
    } else if (active.serverStatus === 'active' && active.startedAt) {
      $('activeStatus').textContent = 'Live · ' + durationLabel(elapsedMs);
      $('productCallState').textContent = 'Live conversation';
    } else {
      $('activeStatus').textContent = 'Connecting media…';
      $('productCallState').textContent = 'Media connected locally; waiting for both participants to be ready.';
    }
  }
  function restoreActiveCall(call) {
    if (!call || active || incoming) return;
    var person = Object.assign({}, call.peer, { conversationId: call.conversationId });
    selected = contacts.find(function (contact) { return contact.id === person.id; }) || person;
    renderContacts();
    if (call.status === 'ringing' && call.role === 'recipient') {
      incoming = { call: call, person: person };
      $('incomingContinuityConsent').checked = false;
      $('acceptBtn').disabled = false;
      $('incomingTitle').textContent = person.displayName + ' is calling';
      $('incomingAvatar').textContent = initials(person.displayName);
      $('incomingOverlay').classList.add('show');
      toast('Restored the incoming call invitation.');
      return;
    }
    active = { id: call.id, room: call.room, conversationId: call.conversationId, role: call.role || 'unknown',
      startedAt: call.startedAt || null, serverStatus: call.status,
      serverClockOffset: Number.isFinite(call.serverNow) ? call.serverNow - Date.now() : 0,
      localContinuity: call.role === 'caller' ? call.callerContinuity === true : call.recipientContinuity === true,
      continuityEnabled: call.continuityEnabled === true,
      mediaConnected: false, person: person };
    if (call.status === 'ringing') {
      $('activeName').textContent = person.displayName; $('callAvatar').textContent = initials(person.displayName);
      $('activeStatus').textContent = 'Ringing…'; $('callbar').classList.add('show');
      $('callSummary').hidden = true; $('homeWelcome').hidden = true;
      $('productCallState').textContent = 'Restored the existing call invitation.';
      return;
    }
    beginMedia(call.id, call.room, person, call.conversationId, call.continuityEnabled === true,
      call.startedAt, true, call.status);
    toast('Reconnecting to your existing call.');
  }
  function recoverActiveCall() {
    request('/api/calls/active').then(function (data) { if (data.call) restoreActiveCall(data.call); })
      .catch(function (error) { toast('Could not check for an existing call: ' + error.message); });
  }
  function connectLobby() {
    clearTimeout(reconnectTimer);
    if (socket && socket.readyState < WebSocket.CLOSING) { socket.onclose = null; socket.close(); }
    var scheme = location.protocol === 'https:' ? 'wss://' : 'ws://';
    socket = new WebSocket(scheme + location.host + (AVC.webSocketPath || ''));
    socket.onopen = function () {
      if (AVC.recordCallLifecycleDiagnostic) AVC.recordCallLifecycleDiagnostic('product-lobby-websocket-open', {});
      socket.send(JSON.stringify({ type: 'product-auth', token: token, lobby: true }));
    };
    socket.onmessage = function (event) {
      var msg; try { msg = JSON.parse(event.data); } catch (_) { return; }
      if (msg.type === 'product-ready') { contacts = msg.contacts || contacts; renderContacts(); setOnline(true); refreshCallHistory().catch(function () {}); }
      else if (msg.type === 'presence') { online[msg.userId] = !!msg.online; renderContacts(); publishProductState(false); }
      else if (msg.type === 'contact-added') { request('/api/me').then(function (data) { contacts = data.contacts || []; renderContacts(); publishProductState(false); toast('You are now paired with ' + msg.contact.displayName + '.'); }); }
      else if (msg.type === 'call-incoming') {
        if (active || incoming) { socket.send(JSON.stringify({ type: 'call-reject', callId: msg.call.id, reason: 'busy' })); return; }
        $('incomingContinuityConsent').checked = false;
        incoming = { call: msg.call, person: msg.caller }; $('acceptBtn').disabled = false; $('incomingTitle').textContent = msg.caller.displayName + ' is calling'; $('incomingAvatar').textContent = initials(msg.caller.displayName); $('incomingOverlay').classList.add('show');
        publishProductState(false);
      } else if (msg.type === 'call-accepted') {
        if (active && active.id === msg.call.id) {
          var combinedConsent = active.localContinuity && msg.call.recipientContinuity === true;
          beginMedia(active.id, active.room, active.person, msg.call.conversationId, combinedConsent && deliveryReady);
        }
      } else if (msg.type === 'call-accepted-local') {
        if (incoming && incoming.call.id === msg.call.id) {
          var person = incoming.person, localConsent = $('incomingContinuityConsent').checked;
          $('incomingOverlay').classList.remove('show'); incoming = null;
          beginMedia(msg.call.id, msg.call.room, person, msg.call.conversationId,
            localConsent && deliveryReady && msg.call.callerContinuity === true);
          publishProductState(false);
        }
      } else if (msg.type === 'call-ended') {
        if (AVC.recordCallLifecycleDiagnostic) AVC.recordCallLifecycleDiagnostic('server-call-ended', { reason: msg.reason || 'ended' });
        refreshCallHistory().catch(function (error) { toast('Call history could not refresh: ' + error.message); });
        if (incoming && incoming.call.id === msg.callId) { $('incomingOverlay').classList.remove('show'); incoming = null; }
        if (active && active.id === msg.callId) endProductCall(msg.reason || 'ended', true);
      } else if (msg.type === 'call-live-state' && active && active.id === msg.callId) {
        if (AVC.recordCallLifecycleDiagnostic) AVC.recordCallLifecycleDiagnostic('server-call-state', { status: msg.status,
          startedAt: msg.startedAt || null });
        active.serverStatus = msg.status;
        active.startedAt = msg.startedAt || active.startedAt;
        if (Number.isFinite(msg.serverNow)) active.serverClockOffset = msg.serverNow - Date.now();
        updateCallStatus();
        refreshAudioSettings();
        publishProductState(false);
      } else if (msg.type === 'call-reconnecting' && active && active.id === msg.callId) {
        if (AVC.recordCallLifecycleDiagnostic) AVC.recordCallLifecycleDiagnostic('server-call-reconnecting', {
          reconnectUntil: msg.reconnectUntil || null, startedAt: msg.startedAt || null });
        active.serverStatus = 'reconnecting'; active.mediaConnected = false;
        if (Number.isFinite(msg.serverNow)) active.serverClockOffset = msg.serverNow - Date.now();
        updateCallStatus();
        refreshAudioSettings();
        publishProductState(false);
      } else if (msg.type === 'voice-available' || msg.type === 'voice-status') {
        if (delivery) delivery.sync();
      }
    };
    socket.onclose = function (event) {
      if (AVC.recordCallLifecycleDiagnostic) AVC.recordCallLifecycleDiagnostic('product-lobby-websocket-closed', {
        closeCode: event && event.code || null, closeReason: event && event.reason || '',
        wasClean: !!(event && event.wasClean) });
      setOnline(false); reconnectTimer = setTimeout(connectLobby, 1800);
    };
    socket.onerror = function () { setOnline(false); };
  }
  function beginMedia(id, room, person, conversationId, continuityEnabled, startedAt, reconnecting, serverStatus) {
    if (active && active.id !== id) return;
    var current = active && active.id === id ? active : {};
    active = Object.assign(current, { id: id, room: room, person: person, conversationId: conversationId,
      startedAt: startedAt || current.startedAt || null,
      serverStatus: serverStatus || (reconnecting ? 'reconnecting' : 'connecting'), mediaConnected: false,
      localContinuity: current.localContinuity === true || !!continuityEnabled, continuityEnabled: !!continuityEnabled });
    AVC.productCall = { id: id, room: room, conversationId: conversationId, role: active.role || 'unknown', startedAt: active.startedAt,
      continuityEnabled: !!continuityEnabled, continuityReady: deliveryReady };
    AVC.continuityEnabled = !!continuityEnabled;
    AVC.productPeerName = person.displayName;
    $('room').value = room; $('activeName').textContent = person.displayName; $('callAvatar').textContent = initials(person.displayName);
    $('activeStatus').textContent = reconnecting ? 'Reconnecting…' : 'Requesting microphone…'; $('callbar').classList.add('show'); $('callSummary').hidden = true; $('homeWelcome').hidden = true;
    $('muteBtn').disabled = false; renderMuteControl(); $('productCallState').textContent = 'Connecting your live voice call…';
    $('callLocalMode').textContent = 'You → ' + person.displayName + ': ' + (reconnecting ? 'Reconnecting' : 'Connecting'); $('callPeerMode').textContent = person.displayName + ' → you: ' + (reconnecting ? 'Reconnecting' : 'Connecting');
    $('recordingLive').classList.remove('show');
    clearInterval(durationTimer);
    durationTimer = setInterval(updateCallStatus, 1000);
    $('joinBtn').click();
    publishProductState(false);
  }
  function endProductCall(reason, remote) {
    if (!active) return;
    if (microphoneTestActive || microphoneTestStarting || microphoneTestSampleRecording) stopMicrophoneTest();
    var old = active; active = null; AVC.productCall = null; AVC.continuityEnabled = false; clearInterval(durationTimer); durationTimer = null;
    callStarted = null;
    if (!remote && socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'call-end', callId: old.id, reason: reason }));
    suppressNextHangup = true; $('hangupBtn').click();
    $('callbar').classList.remove('show'); $('productCallState').textContent = reason === 'rejected' ? 'The call was declined.' : reason === 'missed' ? 'The call was not answered.' : 'Call ended.';
    $('callStatusText').textContent = reason === 'connection-failed' ? 'The call could not connect. Check both connections and try again.' : reason === 'cancelled' ? 'Call cancelled.' : 'Live voice calls work while both people have AVCP open.'; $('callSummary').hidden = !selected; $('homeWelcome').hidden = !!selected;
    $('muteBtn').disabled = true; renderSelected();
    $('continuityConsent').checked = false;
    recordingActive = false; appliedMode = 'LIVE'; peerMode = 'unknown'; publishProductState(true);
  }
  function startCall(contactId, requestedContinuity) {
    if (microphoneTestStarting || microphoneTestSampleRecording) return Promise.resolve({ accepted: false, message: 'Finish the microphone test sample before starting a call.' });
    if (microphoneTestActive) stopMicrophoneTest();
    if (manualVoiceRecording || AVC.isManualVoiceRecording && AVC.isManualVoiceRecording()) return Promise.resolve({ accepted: false, message: 'Finish recording the voice note before starting a call.' });
    if (contactId) selected = contacts.find(function (person) { return person.id === contactId; }) || selected;
    if (!selected) return;
    $('callBtn').disabled = true; $('callStatusText').textContent = 'Calling ' + selected.displayName + '…';
    var consent = (typeof requestedContinuity === 'boolean' ? requestedContinuity : $('continuityConsent').checked) && deliveryReady;
    request('/api/calls', 'POST', { contactId: selected.id, continuityEnabled: consent }).then(function (data) {
      active = { id: data.call.id, room: data.call.room, conversationId: data.call.conversationId, role: data.call.role || 'caller',
        serverStatus: 'ringing', startedAt: null, mediaConnected: false,
        localContinuity: consent, continuityEnabled: false, person: Object.assign({}, data.call.contact, { conversationId: data.call.conversationId }) };
      $('activeName').textContent = selected.displayName; $('callAvatar').textContent = initials(selected.displayName); $('activeStatus').textContent = 'Ringing…'; $('callbar').classList.add('show'); $('callSummary').hidden = true; $('homeWelcome').hidden = true;
      $('callStatusText').textContent = 'Waiting for ' + selected.displayName + ' to answer.';
      publishProductState(false);
      return { accepted: true, callId: data.call.id };
    }).catch(function (err) { toast(err.message); $('callStatusText').textContent = 'Call could not be started.'; publishProductState(false); return { accepted: false, message: err.message }; }).finally(renderSelected);
  }
  function openAudioSettings() {
    $('audioSettingsOverlay').hidden = false; $('audioSettingsOverlay').classList.add('show'); refreshAudioSettings();
    if (AVC.audioDiagnostics) AVC.audioDiagnostics('settings-opened');
  }
  function closeAudioSettings() {
    stopMicrophoneTest(); $('audioSettingsOverlay').classList.remove('show'); $('audioSettingsOverlay').hidden = true;
  }
  function setDeviceOptions(select, list, selectedId, defaultLabel) {
    select.textContent = '';
    var defaultOption = document.createElement('option'); defaultOption.value = ''; defaultOption.textContent = defaultLabel; select.appendChild(defaultOption);
    list.forEach(function (device, index) {
      var option = document.createElement('option'); option.value = device.deviceId || '';
      option.textContent = device.label || ((device.kind === 'audiooutput' ? 'Output ' : 'Microphone ') + (index + 1) + ' (label hidden until permission)');
      select.appendChild(option);
    });
    if (selectedId && !list.some(function (device) { return device.deviceId === selectedId; })) {
      var missing = document.createElement('option'); missing.value = selectedId; missing.textContent = 'Saved device unavailable — choose another'; select.appendChild(missing);
    }
    select.value = selectedId || '';
  }
  var PROCESSING_SETTING_NAMES = ['echoCancellation', 'noiseSuppression', 'autoGainControl'];
  function refreshAudioSettings() {
    var controller = AVC.audioDeviceControllerInstance;
    if (!controller) { $('microphoneTestStatus').textContent = 'Audio device controls are unavailable.'; return; }
    var snapshot = AVC.audioSettingsState ? AVC.audioSettingsState() : {}, preferences = controller.read();
    var supported = controller.supported();
    $('microphoneTestStatus').textContent = navigator.mediaDevices && navigator.mediaDevices.getUserMedia
      ? 'Start the test to request microphone access and see the input level.' : window.isSecureContext === false
        ? 'Microphone, calls and voice recording are blocked on this LAN HTTP address. Open AVCP over trusted HTTPS; localhost is only secure on the device running the browser.'
        : 'Microphone access is unavailable. Check browser support and microphone permission.';
    $('audioInputSelect').disabled = !supported.inputSelection;
    $('audioInputHelp').textContent = supported.inputSelection
      ? 'Choose the input used for future calls and, while safely in LIVE, this call.' : window.isSecureContext === false
        ? 'Microphone access is blocked on this LAN HTTP address. Use a trusted HTTPS origin on Android.'
        : 'This browser does not expose microphone device selection.';
    var outputSelect = $('audioOutputSelect'), outputSupported = typeof $('remoteAudio').setSinkId === 'function';
    outputSelect.disabled = !outputSupported;
    $('audioOutputHelp').textContent = outputSupported
      ? 'Output selection is available in this browser. Some devices may expose only the system default.'
      : 'This browser does not expose output selection. On Android, use system audio routing or connected earphones.';
    PROCESSING_SETTING_NAMES.forEach(function (name) {
      var checkbox = $(name + 'Setting'), effective = $(name + 'Effective'), isSupported = supported.processing[name] === true;
      checkbox.disabled = !isSupported || !!snapshot.recording || !!snapshot.recorderStopping ||
        !!(snapshot.hasCall && (snapshot.mediaConnected === false || snapshot.appliedMode !== 'LIVE' || snapshot.transitionPending));
      checkbox.indeterminate = typeof preferences.processing[name] !== 'boolean' && !(snapshot.effective && typeof snapshot.effective[name] === 'boolean');
      if (checkbox.indeterminate) checkbox.setAttribute('aria-checked', 'mixed'); else checkbox.removeAttribute('aria-checked');
      checkbox.checked = typeof preferences.processing[name] === 'boolean' ? preferences.processing[name] :
        snapshot.effective && typeof snapshot.effective[name] === 'boolean' ? snapshot.effective[name] : false;
      effective.textContent = !isSupported ? 'Not configurable in this browser.' : snapshot.effective && typeof snapshot.effective[name] === 'boolean'
        ? 'Effective now: ' + (snapshot.effective[name] ? 'On' : 'Off')
        : (typeof preferences.processing[name] === 'boolean' ? 'Requested: ' + (preferences.processing[name] ? 'On' : 'Off') + '; effective value appears after microphone access.' : 'Browser default; effective value unavailable until microphone access.');
    });
    var blocked = controller.canReplace();
    $('audioInputSelect').disabled = !supported.inputSelection || !!blocked;
    if (blocked) $('audioInputHelp').textContent = blocked;
    $('audioProcessingHelp').textContent = blocked || 'Unchanged options keep browser defaults. Changing settings replaces the current microphone track when safe.';
    var sampleAllowed = AVC.canRecordMicrophoneTest && AVC.canRecordMicrophoneTest();
    $('recordMicrophoneSample').disabled = !window.MediaRecorder || !!microphoneSampleRecorder || !sampleAllowed;
    $('microphoneSampleHelp').textContent = !window.MediaRecorder ? 'Short sample recording is unsupported here. Live input level remains available.' :
      !sampleAllowed ? (snapshot.appliedMode === 'ASYNC' || snapshot.recording ? 'Sample recording is paused while AVCP records voice chunks; it will be available again in LIVE mode.' : 'Sample recording is paused until the audio transition finishes.') :
        'A sample stays on this device and is never played automatically. Use its player below to listen.';
    if (!window.MediaRecorder) $('microphoneTestStatus').textContent = 'Live input level can be tested; short recording is not supported in this browser.';
    controller.enumerate().then(function (result) {
      var latest = controller.read();
      setDeviceOptions($('audioInputSelect'), result.inputs, latest.inputDeviceId, 'System / browser default');
      setDeviceOptions(outputSelect, result.outputs, latest.outputDeviceId, 'System default output');
      if (!outputSupported && latest.outputDeviceId) $('audioOutputHelp').textContent += ' The saved output preference cannot be applied here.';
    }).catch(function (error) { $('audioInputHelp').textContent = 'Could not list audio devices: ' + error.message; });
  }
  function stopMicrophoneTest() {
    microphoneTestGeneration += 1; microphoneTestStarting = false;
    if (microphoneSampleRecorder && microphoneSampleRecorder.state === 'recording') microphoneSampleRecorder.stop();
    clearTimeout(microphoneSampleTimer); microphoneSampleTimer = null;
    if (microphoneTestFrame) cancelAnimationFrame(microphoneTestFrame);
    microphoneTestFrame = 0;
    if (microphoneTestContext) { microphoneTestContext.close().catch(function () {}); microphoneTestContext = null; }
    if (microphoneTestHandle && AVC.stopMicrophoneTest) AVC.stopMicrophoneTest(microphoneTestHandle);
    microphoneTestHandle = null;
    $('microphoneLevel').style.width = '0%'; $('microphoneLevel').parentNode.setAttribute('aria-valuenow', '0');
    $('stopMicrophoneTest').disabled = true; $('startMicrophoneTest').disabled = false;
    $('microphoneTestStatus').textContent = 'Microphone test stopped.';
    microphoneTestActive = false; microphoneTestLevel = 0; microphoneTestDetected = false;
    microphoneTestError = null; microphoneTestLastPublish = 0; publishProductState(false);
  }
  function startMicrophoneTest() {
    if (microphoneSampleRecorder) return Promise.reject(new Error('Finish the microphone sample before restarting the test.'));
    stopMicrophoneTest();
    var generation = ++microphoneTestGeneration;
    if (!AVC.startMicrophoneTest) return Promise.reject(new Error('Microphone testing is unavailable.'));
    if (window.isSecureContext === false || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      var accessMessage = window.isSecureContext === false
        ? 'Microphone access is blocked on this LAN HTTP address. Open AVCP over trusted HTTPS; localhost is only secure on the device running the browser.'
        : 'Microphone access is unavailable. Check browser support and microphone permission.';
      $('microphoneTestStatus').textContent = accessMessage; microphoneTestError = accessMessage; publishProductState(false);
      return Promise.reject(new Error(accessMessage));
    }
    var AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) { $('microphoneTestStatus').textContent = 'Live input visualization is not supported by this browser.'; microphoneTestError = $('microphoneTestStatus').textContent; publishProductState(false); return Promise.reject(new Error(microphoneTestError)); }
    try {
      microphoneTestContext = new AudioContextClass();
      if (microphoneTestContext.state === 'suspended') microphoneTestContext.resume().catch(function () {});
    } catch (error) { $('microphoneTestStatus').textContent = error.message; microphoneTestError = error.message; publishProductState(false); return Promise.reject(error); }
    microphoneTestStarting = true;
    return AVC.startMicrophoneTest().then(function (handle) {
      microphoneTestStarting = false;
      if (generation !== microphoneTestGeneration) {
        if (AVC.stopMicrophoneTest) AVC.stopMicrophoneTest(handle);
        return false;
      }
      microphoneTestHandle = handle;
      var track = handle.stream.getAudioTracks()[0];
      if (!track) throw new Error('No microphone audio track is available.');
      var analyser = microphoneTestContext.createAnalyser(); analyser.fftSize = 512;
      microphoneTestContext.createMediaStreamSource(handle.stream).connect(analyser);
      var samples = new Uint8Array(analyser.fftSize);
      $('stopMicrophoneTest').disabled = false; $('startMicrophoneTest').disabled = true;
      function drawLevel() {
        if (!microphoneTestContext) return;
        analyser.getByteTimeDomainData(samples);
        var sum = 0; for (var i = 0; i < samples.length; i++) { var value = (samples[i] - 128) / 128; sum += value * value; }
        var rms = Math.sqrt(sum / samples.length), percent = Math.max(0, Math.min(100, Math.round(rms * 320)));
        microphoneTestLevel = percent; microphoneTestDetected = rms > 0.012; microphoneTestActive = true; microphoneTestError = null;
        $('microphoneLevel').style.width = percent + '%'; $('microphoneLevel').parentNode.setAttribute('aria-valuenow', String(percent));
        $('microphoneTestStatus').textContent = microphoneTestDetected ? 'Microphone input detected.' : 'Waiting for microphone input…';
        if (Date.now() - microphoneTestLastPublish >= 250) { microphoneTestLastPublish = Date.now(); publishProductState(false); }
        microphoneTestFrame = requestAnimationFrame(drawLevel);
      }
      microphoneTestActive = true; drawLevel(); refreshAudioSettings(); publishProductState(false); return true;
    }).catch(function (error) { microphoneTestStarting = false; stopMicrophoneTest(); $('microphoneTestStatus').textContent = error.message; microphoneTestError = error.message; publishProductState(false); toast(error.message); throw error; });
  }
  function recordProductMicrophoneSample() {
    var state = audioSnapshot();
    if (microphoneTestStarting || microphoneTestSampleRecording || !(AVC.canRecordMicrophoneTest && AVC.canRecordMicrophoneTest()) || state.recording || state.recorderStopping || state.hasCall && (!state.mediaConnected || state.appliedMode !== 'LIVE' || state.transitionPending)) return Promise.reject(new Error('Sample recording is paused while voice continuity or an audio transition is active.'));
    if (!window.MediaRecorder) return Promise.reject(new Error('Short microphone recording is not supported by this browser.'));
    var existing = microphoneTestHandle;
    var acquire = existing ? Promise.resolve(existing) : AVC.startMicrophoneTest();
    return acquire.then(function (handle) {
      return new Promise(function (resolve, reject) {
        var chunks = [], settled = false, recorder;
        function finish(error, blob) {
          if (settled) return; settled = true; clearTimeout(microphoneSampleTimer); microphoneSampleTimer = null;
          microphoneSampleRecorder = null; microphoneTestSampleRecording = false; publishProductState(false);
          if (!existing && AVC.stopMicrophoneTest) AVC.stopMicrophoneTest(handle);
          if (error) reject(error); else resolve(blob);
        }
        try { recorder = new MediaRecorder(handle.stream); }
        catch (error) { finish(error); return; }
        microphoneSampleRecorder = recorder; microphoneTestSampleRecording = true; publishProductState(false);
        recorder.ondataavailable = function (event) { if (event.data && event.data.size) chunks.push(event.data); };
        recorder.onerror = function () { try { if (recorder.state === 'recording') recorder.stop(); } catch (_) {} finish(new Error('The microphone sample could not be recorded.')); };
        recorder.onstop = function () {
          var blob = new Blob(chunks, { type: chunks[0] && chunks[0].type || recorder.mimeType || 'audio/webm' });
          if (!blob.size) finish(new Error('The browser returned an empty sample.'));
          else finish(null, blob);
        };
        try { recorder.start(); microphoneSampleTimer = setTimeout(function () { if (recorder.state === 'recording') recorder.stop(); }, 5000); }
        catch (error) { finish(error); }
      });
    });
  }
  function recordMicrophoneSample() {
    if (!(AVC.canRecordMicrophoneTest && AVC.canRecordMicrophoneTest())) {
      $('microphoneTestStatus').textContent = 'Sample recording is paused while voice continuity recording or a mode transition is active.'; return;
    }
    if (!window.MediaRecorder) { $('microphoneTestStatus').textContent = 'Short microphone recording is not supported by this browser.'; return; }
    var acquire = microphoneTestHandle ? Promise.resolve(microphoneTestHandle) : AVC.startMicrophoneTest();
    acquire.then(function (handle) {
      if (!microphoneTestHandle) microphoneTestHandle = handle;
      var chunks = [], recorder = new MediaRecorder(handle.stream); microphoneSampleRecorder = recorder;
      recorder.ondataavailable = function (event) { if (event.data && event.data.size) chunks.push(event.data); };
      recorder.onerror = function () { $('microphoneTestStatus').textContent = 'The microphone sample could not be recorded.'; };
      recorder.onstop = function () {
        microphoneSampleRecorder = null; clearTimeout(microphoneSampleTimer); microphoneSampleTimer = null;
        $('recordMicrophoneSample').disabled = !(AVC.canRecordMicrophoneTest && AVC.canRecordMicrophoneTest());
        var blob = new Blob(chunks, { type: chunks[0].type || recorder.mimeType || '' });
        if (!blob.size) { $('microphoneTestStatus').textContent = 'The browser returned an empty sample.'; return; }
        if (microphoneSampleUrl) URL.revokeObjectURL(microphoneSampleUrl);
        microphoneSampleUrl = URL.createObjectURL(blob);
        var player = $('microphoneSamplePlayback'); player.src = microphoneSampleUrl; player.hidden = false;
        $('microphoneTestStatus').textContent = 'Sample ready. Press Play when you want to listen.';
      };
      recorder.start(); $('recordMicrophoneSample').disabled = true; $('startMicrophoneTest').disabled = true;
      $('microphoneTestStatus').textContent = 'Recording a short local microphone sample…';
      microphoneSampleTimer = setTimeout(function () { if (recorder.state === 'recording') recorder.stop(); }, 5000);
    }).catch(function (error) { $('recordMicrophoneSample').disabled = false; $('microphoneTestStatus').textContent = error.message; toast(error.message); });
  }
  function durationLabel(ms) { var sec = Math.floor(ms / 1000); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); }
  function initializeGuestProfile() {
    var savedName = localStorage.getItem(nameKey) || '';
    if (!savedName) { $('nameOverlay').classList.add('show'); $('displayNameInput').focus(); return; }
    request('/api/profile', 'POST', { token: token, displayName: savedName }).then(loadMe).catch(function (err) { toast(err.message); });
  }
  function initializeProfile() {
    fetch('/api/auth/session', { credentials: 'same-origin' }).then(function (response) { return response.ok ? response.json() : { user: null }; })
      .then(function (data) {
        if (!data.user) { initializeGuestProfile(); return; }
        AVC.accountUser = data.user;
        localStorage.setItem(nameKey, data.user.displayName);
        request('/api/profile', 'POST', { displayName: data.user.displayName }).then(function (profile) {
          localStorage.setItem(nameKey, profile.user.displayName); loadMe();
        }).catch(function (error) { toast(error.message); });
      }).catch(initializeGuestProfile);
  }
  function loadMe() {
    return request('/api/me').then(function (data) {
      $('identityLabel').textContent = data.user.displayName + (AVC.accountUser ? ' · account' : ' · guest');
      AVC.productUserName = data.user.displayName;
      contacts = data.contacts || []; renderContacts(); renderSelected(); connectLobby();
      refreshCallHistory().catch(function () { callHistory = []; renderHistory(); publishProductState(false); });
      recoverActiveCall();
      refreshAudioSettings();
      var audioPreferences = AVC.getAudioPreference && AVC.getAudioPreference();
      if (audioPreferences && audioPreferences.outputDeviceId && $('remoteAudio').setSinkId) {
        AVC.changeAudioOutput(audioPreferences.outputDeviceId).catch(function (error) { toast('Saved speaker preference could not be applied: ' + error.message); });
      }
      $('identityLabel').title = 'Click to change your display name'; $('identityLabel').style.cursor = 'pointer';
      startVoiceDelivery();
      publishProductState(true);
      return data;
    }).catch(function (err) { toast(err.message); publishProductState(false); throw err; });
  }
  $('nameForm').addEventListener('submit', function (event) {
    event.preventDefault(); var name = $('displayNameInput').value.trim(); if (!name) return;
    localStorage.setItem(nameKey, name); $('nameOverlay').classList.remove('show'); request('/api/profile', 'POST', { token: token, displayName: name }).then(loadMe).catch(function (err) { toast(err.message); });
  });
  $('identityLabel').addEventListener('click', function () { var name = window.prompt('Choose a display name', localStorage.getItem(nameKey) || ''); if (!name || !name.trim()) return; localStorage.setItem(nameKey, name.trim()); request('/api/profile', 'POST', { token: token, displayName: name.trim() }).then(loadMe).catch(function (e) { toast(e.message); }); });
  $('inviteBtn').addEventListener('click', function () { request('/api/invitations', 'POST', {}).then(function (data) { $('inviteCode').value = data.code; $('invitePanel').hidden = false; }).catch(function (e) { toast(e.message); }); });
  $('copyInviteBtn').addEventListener('click', function () { navigator.clipboard.writeText($('inviteCode').value).then(function () { toast('Invitation code copied.'); }).catch(function () { $('inviteCode').select(); toast('Select and copy the invitation code.'); }); });
  $('revokeInviteBtn').addEventListener('click', function () { var code = $('inviteCode').value; if (!code) return; request('/api/invitations/' + encodeURIComponent(code), 'DELETE').then(function () { $('invitePanel').hidden = true; $('inviteCode').value = ''; toast('Invitation revoked.'); }).catch(function (e) { toast(e.message); }); });
  $('pairForm').addEventListener('submit', function (event) { event.preventDefault(); request('/api/pair', 'POST', { code: $('pairCode').value.trim() }).then(function (data) { contacts = data.contacts || []; $('pairCode').value = ''; renderContacts(); toast('Paired with ' + data.contact.displayName + '.'); }).catch(function (e) { toast(e.message); }); });
  $('callBtn').addEventListener('click', startCall);
  $('audioSettingsTop').addEventListener('click', openAudioSettings);
  $('audioSettingsBefore').addEventListener('click', openAudioSettings);
  $('audioSettingsDuring').addEventListener('click', openAudioSettings);
  $('closeAudioSettings').addEventListener('click', closeAudioSettings);
  $('closeAudioSettingsBottom').addEventListener('click', closeAudioSettings);
  $('refreshAudioDevices').addEventListener('click', refreshAudioSettings);
  $('startMicrophoneTest').addEventListener('click', startMicrophoneTest);
  $('stopMicrophoneTest').addEventListener('click', stopMicrophoneTest);
  $('recordMicrophoneSample').addEventListener('click', recordMicrophoneSample);
  $('audioInputSelect').addEventListener('change', function () {
    stopMicrophoneTest();
    AVC.changeMicrophone($('audioInputSelect').value).then(function () { toast('Microphone preference saved and applied.'); refreshAudioSettings(); })
      .catch(function (error) { toast('Could not change microphone: ' + error.message); refreshAudioSettings(); });
  });
  $('audioOutputSelect').addEventListener('change', function () {
    AVC.changeAudioOutput($('audioOutputSelect').value).then(function () { toast('Speaker preference saved.'); })
      .catch(function (error) { toast(error.message); refreshAudioSettings(); });
  });
  PROCESSING_SETTING_NAMES.forEach(function (name) {
    $(name + 'Setting').addEventListener('change', function (event) {
      stopMicrophoneTest();
      AVC.changeAudioProcessing(name, event.target.checked).then(function (effective) {
        $('microphoneTestStatus').textContent = 'Audio processing updated. The browser reports its effective settings below.';
        refreshAudioSettings();
      }).catch(function (error) { toast('Could not update audio processing: ' + error.message); refreshAudioSettings(); });
    });
  });
  $('acceptBtn').addEventListener('click', function () { if (!incoming || !socket || socket.readyState !== WebSocket.OPEN) return toast('Reconnecting. Try answering again.'); socket.send(JSON.stringify({ type: 'call-accept', callId: incoming.call.id, continuityEnabled: $('incomingContinuityConsent').checked && deliveryReady })); $('acceptBtn').disabled = true; $('incomingTitle').textContent = 'Connecting…'; });
  $('rejectBtn').addEventListener('click', function () { if (incoming && socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'call-reject', callId: incoming.call.id, reason: 'rejected' })); $('incomingOverlay').classList.remove('show'); incoming = null; });
  $('hangupProductBtn').addEventListener('click', function () { endProductCall(active && $('activeStatus').textContent === 'Ringing…' ? 'cancelled' : 'ended', false); });
  $('muteBtn').addEventListener('click', function () { setMutedState(!muted); });
  $('hangupBtn').addEventListener('click', function () { if (!suppressNextHangup && active) endProductCall('ended', false); suppressNextHangup = false; });
  window.addEventListener('avc:status', function (event) {
    if (!active) return; var text = event.detail;
    if (text === 'Live call connected') {
      active.mediaConnected = true; $('muteBtn').disabled = false; refreshAudioSettings();
      updateCallStatus();
    }
    else if (text === 'Connecting...' || text === 'Waiting for the other peer...' || text === 'Peer present, waiting for offer...') {
      active.mediaConnected = false; $('activeStatus').textContent = active.startedAt ? 'Reconnecting · ' + durationLabel(Date.now() - active.startedAt) : 'Connecting…';
      $('productCallState').textContent = active.startedAt ? 'Reconnecting media to the existing call…' : 'Connecting your live voice call…';
      $('callLocalMode').textContent = 'You → ' + active.person.displayName + ': Connecting';
      $('callPeerMode').textContent = active.person.displayName + ' → you: Connecting';
    } else if (text === 'Disconnected' || text === 'Connection failed' || text.indexOf('Peer disconnected') === 0) {
      active.mediaConnected = false; $('activeStatus').textContent = active.startedAt ? 'Reconnecting · ' + durationLabel(Date.now() - active.startedAt) : 'Reconnecting…';
      $('productCallState').textContent = 'Media is unavailable. AVCP is waiting for the existing call to reconnect.';
      $('callLocalMode').textContent = 'You → ' + active.person.displayName + ': Reconnecting';
      $('callPeerMode').textContent = active.person.displayName + ' → you: Reconnecting';
      refreshAudioSettings();
    } else if (text === 'Microphone unavailable' || text === 'Microphone API unavailable') {
      active.mediaConnected = false; $('activeStatus').textContent = 'Reconnecting…';
      $('productCallState').textContent = 'Microphone unavailable. Allow microphone access, then refresh within the reconnect window to rejoin this call.';
      toast('Allow microphone access and refresh to rejoin the existing call.');
    } else $('activeStatus').textContent = text;
    publishProductState(false);
  });
  window.addEventListener('avc:mode-state', function (event) {
    if (!active || !event.detail) return;
    appliedMode = event.detail.localMode || appliedMode; peerMode = event.detail.peerMode || 'unknown';
    $('callLocalMode').textContent = 'You → ' + active.person.displayName + ': ' + event.detail.localMode;
    $('callPeerMode').textContent = active.person.displayName + ' → you: ' + (event.detail.peerMode || 'unknown');
    publishProductState(false);
  });
  window.addEventListener('avc:applied-mode', function (event) {
    if (!active) return;
    var details = event.detail || {};
    appliedMode = details.mode || appliedMode;
    if (!active.continuity || !active.continuity.decisionId || !details.decisionId || active.continuity.decisionId === details.decisionId) {
      if (!(active.continuity && active.continuity.status === 'failed' && active.continuity.decisionId === details.decisionId)) {
        active.continuity = { decisionId: details.decisionId || active.continuity && active.continuity.decisionId || null,
          policyMode: details.mode || appliedMode, status: details.mode === 'LIVE' ? 'applied' : (recordingActive ? 'recording' : 'pending'),
          message: details.mode === 'LIVE' ? 'Live audio is restored. Any saved voice notes will keep sending.' :
            recordingActive ? 'Live audio is paused. Recording voice notes while the connection recovers.' : 'Live audio is paused while voice notes start.' };
      }
    }
    $('callLocalMode').textContent = 'You → ' + active.person.displayName + ': ' + details.mode;
    $('productCallState').textContent = event.detail.mode === 'ASYNC' ?
      'Live audio is paused. Recording short voice chunks for delivery; chunk boundaries may have small gaps.' :
      'LIVE audio restored. Any pending voice chunks will keep delivering.';
    refreshAudioSettings();
    publishProductState(false);
  });
  window.addEventListener('avc:recording-state', function (event) {
    recordingActive = !!event.detail;
    $('recordingLive').classList.toggle('show', recordingActive && !!active);
    if (active && active.continuity && appliedMode === 'ASYNC' && recordingActive) {
      active.continuity.status = 'recording';
      active.continuity.message = 'Live audio is paused. Recording voice notes while the connection recovers.';
    }
    refreshAudioSettings(); publishProductState(false);
  });
  window.addEventListener('avc:policy-proposal', function (event) {
    if (!active) return;
    var detail = event.detail || {};
    if (detail.source !== 'real') return;
    var status = 'pending', message = 'AVCP is applying a voice continuity change.';
    if (detail.outcome === 'held-consent') { status = 'held'; message = 'Connection is unstable. Automatic voice notes are off because both people have not agreed.'; }
    else if (detail.outcome === 'held-storage') { status = 'held'; message = 'Connection is unstable. Voice-note storage is not ready, so live audio is staying on.'; }
    else if (detail.outcome === 'held-safety') { status = 'held'; message = 'Connection is unstable. AVCP is keeping live audio on while it recovers safely.'; }
    else if (detail.outcome === 'unavailable') { status = 'failed'; message = 'AVCP could not connect the voice continuity service. Live audio is unchanged.'; }
    else if (detail.outcome === 'failed') { status = 'failed'; message = 'AVCP could not change the call audio mode. Live audio is unchanged.'; }
    else if (detail.mode === 'LIVE' && detail.applied === 'ASYNC') { status = 'recovering'; message = 'Connection recovered. Saving the current voice note before live audio returns.'; }
    else if (detail.mode === 'ASYNC' && detail.applied === 'ASYNC' && recordingActive) { status = 'recording'; message = 'Live audio is paused. Recording voice notes while the connection recovers.'; }
    else if (detail.mode === 'ASYNC' && detail.applied !== 'ASYNC') { status = 'pending'; message = 'Connection is unstable. Switching to voice notes…'; }
    else if (detail.mode === 'LIVE' && detail.applied === 'LIVE' && !detail.transitionPending) { status = 'applied'; message = 'Live audio is active. Saved voice notes will keep sending.'; }
    active.continuity = { decisionId: detail.decisionId || null, policyMode: detail.mode || 'unknown', status: status, message: message };
    $('productCallState').textContent = message;
    publishProductState(false);
  });
  window.addEventListener('avc:continuity-error', function (event) {
    if (!active) return;
    var message = String(event.detail || 'Voice continuity could not start.');
    active.continuity = { decisionId: active.continuity && active.continuity.decisionId || null,
      policyMode: appliedMode, status: 'failed', message: message };
    $('productCallState').textContent = message;
    toast(message);
    publishProductState(false);
  });
  window.addEventListener('avc:hangup', function () { if (active && !suppressNextHangup) endProductCall('ended', false); });
  window.addEventListener('avc:media-ready', refreshAudioSettings);
  window.addEventListener('avc:audio-settings-applied', refreshAudioSettings);
  window.addEventListener('avc:manual-recording-state', function (event) {
    var detail = event.detail || {};
    manualVoiceRecording = detail.recording === true;
    manualVoiceError = detail.error || null;
    manualVoiceCanRetry = detail.retryAvailable === true;
    manualVoiceFailureConversationId = detail.error ? detail.conversationId || manualVoiceFailureConversationId : null;
    publishProductState(true);
  });
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', refreshAudioSettings);

  function saveDisplayName(name) {
    name = String(name || '').trim();
    if (!name || name.length > 48) return Promise.reject(new Error('Enter a name between 1 and 48 characters.'));
    localStorage.setItem(nameKey, name); $('displayNameInput').value = name; $('nameOverlay').classList.remove('show');
    return request('/api/profile', 'POST', { token: token, displayName: name }).then(loadMe);
  }
  function selectContact(contactId) {
    selected = contacts.find(function (person) { return person.id === contactId; }) || null;
    renderContacts(); renderSelected(); publishProductState(true);
    return !!selected;
  }
  function createInvitation() {
    return request('/api/invitations', 'POST', {}).then(function (data) {
      $('inviteCode').value = data.code; $('invitePanel').hidden = false; publishProductState(false); return data.code;
    });
  }
  function revokeInvitation(code) {
    return request('/api/invitations/' + encodeURIComponent(code || $('inviteCode').value), 'DELETE').then(function () {
      $('invitePanel').hidden = true; $('inviteCode').value = ''; publishProductState(false); return true;
    });
  }
  function pairWithCode(code) {
    return request('/api/pair', 'POST', { code: String(code || '').trim() }).then(function (data) {
      contacts = data.contacts || []; selected = data.contact || selected; $('pairCode').value = '';
      renderContacts(); renderSelected(); publishProductState(true); return data;
    });
  }
  function acceptIncoming(callId, continuityEnabled) {
    if (microphoneTestStarting || microphoneTestSampleRecording) return false;
    if (microphoneTestActive) stopMicrophoneTest();
    if (!incoming || incoming.call.id !== callId || !socket || socket.readyState !== WebSocket.OPEN) return false;
    $('incomingContinuityConsent').checked = continuityEnabled === true;
    socket.send(JSON.stringify({ type: 'call-accept', callId: incoming.call.id,
      continuityEnabled: continuityEnabled === true && deliveryReady }));
    $('acceptBtn').disabled = true; $('incomingTitle').textContent = 'Connecting…'; publishProductState(false); return true;
  }
  function declineIncoming(callId) {
    if (!incoming || incoming.call.id !== callId) return false;
    if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'call-reject', callId: incoming.call.id, reason: 'rejected' }));
    $('incomingOverlay').classList.remove('show'); incoming = null;
    publishProductState(true); return true;
  }
  function endActiveCall(callId) {
    if (!active || active.id !== callId) return false;
    endProductCall(active.serverStatus === 'ringing' ? 'cancelled' : 'ended', false); return true;
  }
  function renderMuteControl() {
    var button = $('muteBtn');
    if (!button) return;
    button.dataset.muted = muted ? 'true' : 'false';
    button.textContent = muted ? 'Unmute' : 'Mute';
  }
  function setMutedState(value) {
    muted = !!value;
    renderMuteControl();
    window.dispatchEvent(new CustomEvent('avc:mute-request', { detail: muted }));
    publishProductState(false);
    return true;
  }
  function audioSnapshot() {
    var state = AVC.audioSettingsState ? AVC.audioSettingsState() : {};
    return { preferences: AVC.getAudioPreference ? AVC.getAudioPreference() : {},
      supported: Object.assign({}, state.supported || {}, { microphoneTest: !!(window.AudioContext || window.webkitAudioContext),
        microphoneSample: !!window.MediaRecorder }), effective: state.effective || {},
      recording: !!state.recording, recorderStopping: !!state.recorderStopping,
      mediaConnected: !!state.mediaConnected, appliedMode: state.appliedMode || 'unknown',
      transitionPending: !!state.transitionPending, hasCall: !!state.hasCall };
  }
  AVC.productApp = {
    getSnapshot: buildProductSnapshot,
    subscribe: function (listener) {
      var handler = function (event) { listener(event.detail); };
      window.addEventListener('avcp:product-state', handler);
      listener(buildProductSnapshot());
      return function () { window.removeEventListener('avcp:product-state', handler); };
    },
    commands: {
      saveDisplayName: saveDisplayName, selectContact: selectContact,
      createInvitation: createInvitation, revokeInvitation: revokeInvitation, pairWithCode: pairWithCode,
      startCall: startCall, acceptCall: acceptIncoming, declineCall: declineIncoming,
      endCall: endActiveCall, setMuted: setMutedState,
      retryVoice: function (id) { return delivery ? delivery.retry(id) : Promise.reject(new Error('Voice delivery is not ready.')); },
      deleteVoice: function (id) { return delivery ? delivery.deleteMessage(id) : Promise.reject(new Error('Voice delivery is not ready.')); },
      getVoiceAudio: function (id) {
        if (!delivery || !selected || !selected.conversationId) return Promise.reject(new Error('Select a conversation first.'));
        return delivery.listForConversation(selected.conversationId).then(function (messages) {
          var message = messages.find(function (item) { return item.id === id; });
          if (!message || !message.blob) throw new Error('The audio for this voice message is unavailable.');
          return message.blob;
        });
      },
      refreshVoice: function () { return delivery ? delivery.sync() : Promise.resolve(); },
      startVoiceNote: function (conversationId) {
        var contact = contacts.find(function (person) { return person.conversationId === conversationId; });
        if (!contact || !selected || selected.conversationId !== conversationId) return Promise.reject(new Error('Select a paired conversation before recording a voice note.'));
        if (manualVoiceCanRetry) return Promise.reject(new Error('Retry saving the previous voice note before recording another one.'));
        if (!deliveryReady || !AVC.startManualVoiceNote) return Promise.reject(new Error('Voice note storage is not ready.'));
        manualVoiceError = null;
        manualVoiceCanRetry = false;
        manualVoiceFailureConversationId = null;
        return AVC.startManualVoiceNote({ conversationId: conversationId, callId: null,
          senderName: AVC.productUserName || 'You', recipientName: contact.displayName }).then(function (started) {
          manualVoiceRecording = started === true; publishProductState(false); return started;
        });
      },
      stopVoiceNote: function () { return AVC.stopManualVoiceNote ? AVC.stopManualVoiceNote() : Promise.reject(new Error('Voice note recording is unavailable.')); },
      retryVoiceNote: function (conversationId) {
        if (!manualVoiceCanRetry || !AVC.retryFailedManualVoiceNote) return Promise.reject(new Error('There is no saved voice note waiting to retry.'));
        if (!conversationId || conversationId !== manualVoiceFailureConversationId) return Promise.reject(new Error('Return to the conversation where this voice note was recorded to retry it.'));
        manualVoiceError = null;
        manualVoiceCanRetry = false;
        return AVC.retryFailedManualVoiceNote().then(function (message) { manualVoiceError = null; manualVoiceCanRetry = false; manualVoiceFailureConversationId = null; publishProductState(true); return message; }).catch(function (error) {
          manualVoiceError = error.message || String(error); manualVoiceCanRetry = true; publishProductState(false); throw error;
        });
      },
      showResearch: function (visible) {
        var details = document.querySelector('details.research');
        if (!details) return false;
        var style = document.getElementById('react-research-workspace-style');
        if (visible) {
          if (!style) {
            style = document.createElement('style'); style.id = 'react-research-workspace-style';
            style.textContent = [
              'body.react-research-workspace>*:not(details.research){display:none!important}',
              'body.react-research-workspace{margin:0;background:#eee8dc!important;color:#25372d!important;font:14px/1.5 system-ui,sans-serif!important}',
              'body.react-research-workspace details.research{position:static;inset:auto;z-index:auto;max-width:none;margin:0;padding:18px 20px 30px;overflow:visible;background:#eee8dc;color:#25372d}',
              'body.react-research-workspace details.research>summary{display:none}',
              'body.react-research-workspace details.research h1,body.react-research-workspace details.research h2,body.react-research-workspace details.research h3{color:#173c2d;font-family:Georgia,serif;font-weight:400}',
              'body.react-research-workspace details.research .dev{margin:12px 0;padding:14px;border:1px solid #c8bda9;background:#f6f1e8;color:#25372d}',
              'body.react-research-workspace details.research button{min-height:36px;margin:4px;padding:7px 11px;border:1px solid #173c2d;background:#173c2d;color:#fff8eb;font:inherit;cursor:pointer}',
              'body.react-research-workspace details.research button:disabled{opacity:.48;cursor:not-allowed}',
              'body.react-research-workspace details.research input,body.react-research-workspace details.research select,body.react-research-workspace details.research textarea{max-width:100%;padding:7px;border:1px solid #c8bda9;background:#fffaf1;color:#25372d;font:inherit}',
              'body.react-research-workspace details.research label,body.react-research-workspace details.research small{color:#655f54}',
              'body.react-research-workspace details.research pre,body.react-research-workspace details.research code{overflow:auto;background:#173c2d;color:#f6f1e8;padding:9px;font:12px/1.5 ui-monospace,Consolas,monospace}',
              'body.react-research-workspace details.research table{width:100%;border-collapse:collapse}body.react-research-workspace details.research th,body.react-research-workspace details.research td{padding:7px;border-bottom:1px solid #c8bda9;text-align:left}',
              '@media(max-width:600px){body.react-research-workspace details.research{padding:12px 12px 24px}body.react-research-workspace details.research .dev{padding:10px}body.react-research-workspace details.research button{margin:3px 2px}}'
            ].join('');
            document.head.appendChild(style);
          }
          document.body.classList.add('react-research-workspace'); details.open = true;
        } else { document.body.classList.remove('react-research-workspace'); details.open = false; if (style) style.remove(); }
        return true;
      },
      getAudioSettings: function () { return audioSnapshot(); },
      enumerateAudioDevices: function () {
        var controller = AVC.audioDeviceControllerInstance;
        return controller && controller.enumerate ? controller.enumerate().then(function (devices) {
          function clean(list) { return list.map(function (device) { return { deviceId: device.deviceId || '', label: device.label || '', kind: device.kind }; }); }
          return { inputs: clean(devices.inputs || []), outputs: clean(devices.outputs || []), capabilities: devices.capabilities || {} };
        }) : Promise.resolve({ inputs: [], outputs: [], capabilities: {} });
      },
      selectMicrophone: function (deviceId) { return AVC.changeMicrophone ? AVC.changeMicrophone(deviceId) : Promise.reject(new Error('Microphone selection is unavailable.')); },
      selectOutput: function (deviceId) { return AVC.changeAudioOutput ? AVC.changeAudioOutput(deviceId) : Promise.reject(new Error('Speaker selection is unavailable.')); },
      setAudioProcessing: function (name, enabled) { return AVC.changeAudioProcessing ? AVC.changeAudioProcessing(name, enabled) : Promise.reject(new Error('Audio processing settings are unavailable.')); },
      startMicrophoneTest: function () {
        var state = audioSnapshot();
        if (state.recording || state.recorderStopping || state.hasCall && (state.appliedMode !== 'LIVE' || state.transitionPending)) {
          return Promise.reject(new Error('Microphone testing is paused while voice recording or an audio transition is active.'));
        }
        return startMicrophoneTest();
      },
      stopMicrophoneTest: function () { stopMicrophoneTest(); return true; },
      recordMicrophoneSample: recordProductMicrophoneSample,
      renameIdentity: saveDisplayName
    }
  };
  publishProductState(false);
  renderHistory(); initializeProfile();
})();
