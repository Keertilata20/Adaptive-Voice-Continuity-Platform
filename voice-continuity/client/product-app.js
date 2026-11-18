(function () {
  'use strict';
  var AVC = window.AVC = window.AVC || {};
  var $ = function (id) { return document.getElementById(id); };
  var tokenKey = 'avcp.guest-token.v1', nameKey = 'avcp.display-name.v1', historyKey = 'avcp.call-history.v1';
  var token = localStorage.getItem(tokenKey) || (crypto.randomUUID ? crypto.randomUUID() : crypto.getRandomValues(new Uint8Array(20)).reduce((s, b) => s + b.toString(16).padStart(2, '0'), ''));
  localStorage.setItem(tokenKey, token);
  AVC.productToken = token;
  var socket = null, reconnectTimer = null, contacts = [], selected = null, incoming = null, active = null;
  var online = Object.create(null), suppressNextHangup = false, toastTimer = null, callStarted = null, durationTimer = null;
  var delivery = null, deliveryTimer = null, timelineUrls = [], deliveryReady = false;

  function toast(message) {
    var el = $('toast'); el.textContent = message; el.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { el.classList.remove('show'); }, 3600);
  }
  function request(path, method, body) {
    return fetch(path, { method: method || 'GET', headers: Object.assign({ 'Authorization': 'Bearer ' + token }, body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined })
      .then(function (res) { return res.json().then(function (data) { if (!res.ok) throw new Error(data.error || 'Request failed.'); return data; }); });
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
    var root = $('history'), items = [];
    try { items = JSON.parse(localStorage.getItem(historyKey) || '[]'); } catch (_) {}
    root.textContent = '';
    if (!items.length) { var p = document.createElement('p'); p.className = 'muted'; p.style.fontSize = '13px'; p.textContent = 'Your calls will appear here.'; root.appendChild(p); return; }
    items.slice(0, 8).forEach(function (item) {
      var row = document.createElement('div'); row.className = 'history-item'; var av = document.createElement('span'); av.className = 'avatar'; av.textContent = initials(item.name);
      var text = document.createElement('span'); text.textContent = item.name; var small = document.createElement('small');
      var date = new Date(item.at), labels = { rejected: 'Declined', busy: 'Busy', missed: 'Missed', cancelled: 'Cancelled', 'connection-failed': 'Could not connect' };
      small.textContent = (labels[item.result] || 'Call ended') + ' · ' + date.toLocaleString(); text.appendChild(small); row.append(av, text); root.appendChild(row);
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
      if (event.type === 'storage-error') toast('Voice queue storage error: ' + (event.message && event.message.lastError || 'check browser storage'));
      if (event.type === 'network-error') $('productCallState').textContent = 'Voice delivery will retry when this device reconnects.';
      renderTimeline();
    } });
    AVC.productVoiceDelivery = delivery;
    delivery.prepare().then(function () { deliveryReady = true; AVC.continuityStorageReady = true; renderSelected(); })
      .catch(function (error) { deliveryReady = false; AVC.continuityStorageReady = false; toast('Automatic voice continuity is unavailable: ' + error.message); renderSelected(); });
    delivery.start();
    deliveryTimer = setInterval(function () { if (document.visibilityState !== 'hidden') delivery.sync(); }, 5000);
    window.addEventListener('online', function () { delivery.sync(); });
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') delivery.sync(); });
  }
  function addHistory(name, result) {
    var items = []; try { items = JSON.parse(localStorage.getItem(historyKey) || '[]'); } catch (_) {}
    items.unshift({ name: name || 'Contact', result: result || 'ended', at: Date.now() }); localStorage.setItem(historyKey, JSON.stringify(items.slice(0, 30))); renderHistory();
  }
  function setOnline(ok) {
    $('connectionDot').classList.toggle('online', ok); $('connectionLabel').textContent = ok ? 'Ready to call' : 'Reconnecting…'; renderSelected();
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
    active = { id: call.id, room: call.room, conversationId: call.conversationId,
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
    socket = new WebSocket(scheme + location.host);
    socket.onopen = function () { socket.send(JSON.stringify({ type: 'product-auth', token: token, lobby: true })); };
    socket.onmessage = function (event) {
      var msg; try { msg = JSON.parse(event.data); } catch (_) { return; }
      if (msg.type === 'product-ready') { contacts = msg.contacts || contacts; renderContacts(); setOnline(true); }
      else if (msg.type === 'presence') { online[msg.userId] = !!msg.online; renderContacts(); }
      else if (msg.type === 'contact-added') { request('/api/me').then(function (data) { contacts = data.contacts || []; renderContacts(); toast('You are now paired with ' + msg.contact.displayName + '.'); }); }
      else if (msg.type === 'call-incoming') {
        if (active || incoming) { socket.send(JSON.stringify({ type: 'call-reject', callId: msg.call.id, reason: 'busy' })); return; }
        $('incomingContinuityConsent').checked = false;
        incoming = { call: msg.call, person: msg.caller }; $('acceptBtn').disabled = false; $('incomingTitle').textContent = msg.caller.displayName + ' is calling'; $('incomingAvatar').textContent = initials(msg.caller.displayName); $('incomingOverlay').classList.add('show');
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
        }
      } else if (msg.type === 'call-ended') {
        if (incoming && incoming.call.id === msg.callId) { $('incomingOverlay').classList.remove('show'); addHistory(incoming.person.displayName, ['rejected', 'busy', 'cancelled'].includes(msg.reason) ? msg.reason : 'missed'); incoming = null; }
        if (active && active.id === msg.callId) endProductCall(msg.reason || 'ended', true);
      } else if (msg.type === 'call-live-state' && active && active.id === msg.callId) {
        active.serverStatus = msg.status;
        active.startedAt = msg.startedAt || active.startedAt;
        if (Number.isFinite(msg.serverNow)) active.serverClockOffset = msg.serverNow - Date.now();
        updateCallStatus();
      } else if (msg.type === 'call-reconnecting' && active && active.id === msg.callId) {
        active.serverStatus = 'reconnecting'; active.mediaConnected = false;
        if (Number.isFinite(msg.serverNow)) active.serverClockOffset = msg.serverNow - Date.now();
        updateCallStatus();
      } else if (msg.type === 'voice-available' || msg.type === 'voice-status') {
        if (delivery) delivery.sync();
      }
    };
    socket.onclose = function () { setOnline(false); reconnectTimer = setTimeout(connectLobby, 1800); };
    socket.onerror = function () { setOnline(false); };
  }
  function beginMedia(id, room, person, conversationId, continuityEnabled, startedAt, reconnecting, serverStatus) {
    if (active && active.id !== id) return;
    var current = active && active.id === id ? active : {};
    active = Object.assign(current, { id: id, room: room, person: person, conversationId: conversationId,
      startedAt: startedAt || current.startedAt || null,
      serverStatus: serverStatus || (reconnecting ? 'reconnecting' : 'connecting'), mediaConnected: false,
      localContinuity: current.localContinuity === true || !!continuityEnabled, continuityEnabled: !!continuityEnabled });
    AVC.productCall = { id: id, room: room, conversationId: conversationId, startedAt: active.startedAt,
      continuityEnabled: !!continuityEnabled, continuityReady: deliveryReady };
    AVC.continuityEnabled = !!continuityEnabled;
    AVC.productPeerName = person.displayName;
    $('room').value = room; $('activeName').textContent = person.displayName; $('callAvatar').textContent = initials(person.displayName);
    $('activeStatus').textContent = reconnecting ? 'Reconnecting…' : 'Requesting microphone…'; $('callbar').classList.add('show'); $('callSummary').hidden = true; $('homeWelcome').hidden = true;
    $('muteBtn').disabled = false; $('muteBtn').textContent = 'Mute'; $('productCallState').textContent = 'Connecting your live voice call…';
    $('callLocalMode').textContent = 'You → ' + person.displayName + ': ' + (reconnecting ? 'Reconnecting' : 'Connecting'); $('callPeerMode').textContent = person.displayName + ' → you: ' + (reconnecting ? 'Reconnecting' : 'Connecting');
    $('recordingLive').classList.remove('show');
    clearInterval(durationTimer);
    durationTimer = setInterval(updateCallStatus, 1000);
    $('joinBtn').click();
  }
  function endProductCall(reason, remote) {
    if (!active) return;
    var old = active; active = null; AVC.productCall = null; AVC.continuityEnabled = false; clearInterval(durationTimer); durationTimer = null;
    callStarted = null;
    if (!remote && socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'call-end', callId: old.id, reason: reason }));
    suppressNextHangup = true; $('hangupBtn').click();
    $('callbar').classList.remove('show'); $('productCallState').textContent = reason === 'rejected' ? 'The call was declined.' : reason === 'missed' ? 'The call was not answered.' : 'Call ended.';
    $('callStatusText').textContent = reason === 'connection-failed' ? 'The call could not connect. Check both connections and try again.' : reason === 'cancelled' ? 'Call cancelled.' : 'Live voice calls work while both people have AVCP open.'; $('callSummary').hidden = !selected; $('homeWelcome').hidden = !!selected;
    $('muteBtn').disabled = true; addHistory(old.person.displayName, reason); renderSelected();
    $('continuityConsent').checked = false;
  }
  function startCall() {
    if (!selected) return;
    $('callBtn').disabled = true; $('callStatusText').textContent = 'Calling ' + selected.displayName + '…';
    var consent = $('continuityConsent').checked && deliveryReady;
    request('/api/calls', 'POST', { contactId: selected.id, continuityEnabled: consent }).then(function (data) {
      active = { id: data.call.id, room: data.call.room, conversationId: data.call.conversationId,
        localContinuity: consent, continuityEnabled: false, person: Object.assign({}, data.call.contact, { conversationId: data.call.conversationId }) };
      $('activeName').textContent = selected.displayName; $('callAvatar').textContent = initials(selected.displayName); $('activeStatus').textContent = 'Ringing…'; $('callbar').classList.add('show'); $('callSummary').hidden = true; $('homeWelcome').hidden = true;
      $('callStatusText').textContent = 'Waiting for ' + selected.displayName + ' to answer.';
    }).catch(function (err) { toast(err.message); $('callStatusText').textContent = 'Call could not be started.'; }).finally(renderSelected);
  }
  function loadMicrophones() {
    var select = $('micSelect');
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    navigator.mediaDevices.enumerateDevices().then(function (devices) {
      var inputs = devices.filter(function (device) { return device.kind === 'audioinput'; });
      if (inputs.length < 2) { select.hidden = true; return; }
      select.textContent = '';
      inputs.forEach(function (device, index) {
        var option = document.createElement('option'); option.value = device.deviceId; option.textContent = device.label || ('Microphone ' + (index + 1)); select.appendChild(option);
      });
      select.hidden = false;
    }).catch(function () { select.hidden = true; });
  }
  function durationLabel(ms) { var sec = Math.floor(ms / 1000); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); }
  function initializeProfile() {
    var savedName = localStorage.getItem(nameKey) || '';
    if (!savedName) { $('nameOverlay').classList.add('show'); $('displayNameInput').focus(); return; }
    request('/api/profile', 'POST', { token: token, displayName: savedName }).then(loadMe).catch(function (err) { toast(err.message); });
  }
  function loadMe() {
    request('/api/me').then(function (data) {
      $('identityLabel').textContent = data.user.displayName + ' · guest';
      AVC.productUserName = data.user.displayName;
      contacts = data.contacts || []; renderContacts(); renderSelected(); connectLobby();
      recoverActiveCall();
      $('identityLabel').title = 'Click to change your display name'; $('identityLabel').style.cursor = 'pointer';
      startVoiceDelivery();
    }).catch(function (err) { toast(err.message); });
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
  $('acceptBtn').addEventListener('click', function () { if (!incoming || !socket || socket.readyState !== WebSocket.OPEN) return toast('Reconnecting. Try answering again.'); socket.send(JSON.stringify({ type: 'call-accept', callId: incoming.call.id, continuityEnabled: $('incomingContinuityConsent').checked && deliveryReady })); $('acceptBtn').disabled = true; $('incomingTitle').textContent = 'Connecting…'; });
  $('rejectBtn').addEventListener('click', function () { if (incoming && socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'call-reject', callId: incoming.call.id, reason: 'rejected' })); $('incomingOverlay').classList.remove('show'); if (incoming) addHistory(incoming.person.displayName, 'rejected'); incoming = null; });
  $('hangupProductBtn').addEventListener('click', function () { endProductCall(active && $('activeStatus').textContent === 'Ringing…' ? 'cancelled' : 'ended', false); });
  $('muteBtn').addEventListener('click', function () { var muted = $('muteBtn').dataset.muted !== 'true'; window.dispatchEvent(new CustomEvent('avc:mute-request', { detail: muted })); $('muteBtn').dataset.muted = muted ? 'true' : 'false'; $('muteBtn').textContent = muted ? 'Unmute' : 'Mute'; });
  $('micSelect').addEventListener('change', function () { AVC.changeMicrophone($('micSelect').value).then(function () { toast('Microphone changed.'); }).catch(function (err) { toast('Could not change microphone: ' + err.message); }); });
  $('hangupBtn').addEventListener('click', function () { if (!suppressNextHangup && active) endProductCall('ended', false); suppressNextHangup = false; });
  window.addEventListener('avc:status', function (event) {
    if (!active) return; var text = event.detail;
    if (text === 'Live call connected') {
      active.mediaConnected = true; $('muteBtn').disabled = false; loadMicrophones();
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
    } else if (text === 'Microphone unavailable' || text === 'Microphone API unavailable') {
      active.mediaConnected = false; $('activeStatus').textContent = 'Reconnecting…';
      $('productCallState').textContent = 'Microphone unavailable. Allow microphone access, then refresh within the reconnect window to rejoin this call.';
      toast('Allow microphone access and refresh to rejoin the existing call.');
    } else $('activeStatus').textContent = text;
  });
  window.addEventListener('avc:mode-state', function (event) {
    if (!active || !event.detail) return;
    $('callLocalMode').textContent = 'You → ' + active.person.displayName + ': ' + event.detail.localMode;
    $('callPeerMode').textContent = active.person.displayName + ' → you: ' + (event.detail.peerMode || 'unknown');
  });
  window.addEventListener('avc:applied-mode', function (event) {
    if (!active) return;
    $('callLocalMode').textContent = 'You → ' + active.person.displayName + ': ' + event.detail.mode;
    $('productCallState').textContent = event.detail.mode === 'ASYNC' ?
      'Live audio is paused. Recording short voice chunks for delivery; chunk boundaries may have small gaps.' :
      'LIVE audio restored. Any pending voice chunks will keep delivering.';
  });
  window.addEventListener('avc:recording-state', function (event) { $('recordingLive').classList.toggle('show', !!event.detail && !!active); });
  window.addEventListener('avc:policy-proposal', function (event) {
    if (!active) return;
    if (event.detail.mode === 'ASYNC' && !event.detail.continuityEnabled) {
      $('productCallState').textContent = 'Network degraded. Voice recording is off because one or both participants did not consent; AVCP is keeping the LIVE track attached.';
    } else if (event.detail.mode === 'ASYNC' && event.detail.blocked) {
      $('productCallState').textContent = 'Continuity unavailable. AVCP is recovering the LIVE audio path.';
    } else if (event.detail.source === 'real' && event.detail.mode === 'ASYNC' && event.detail.applied !== 'ASYNC') {
      $('productCallState').textContent = 'Network degraded. Applying the ASYNC handoff…';
    } else if (event.detail.source === 'real' && event.detail.mode === 'LIVE' && event.detail.applied === 'ASYNC') {
      $('productCallState').textContent = 'Network recovered. Saving the final chunk before restoring LIVE audio…';
    }
  });
  window.addEventListener('avc:continuity-error', function (event) {
    if (!active) return;
    $('productCallState').textContent = String(event.detail || 'Voice continuity could not start.');
    toast(String(event.detail || 'Voice continuity could not start.'));
  });
  window.addEventListener('avc:hangup', function () { if (active && !suppressNextHangup) endProductCall('ended', false); });
  window.addEventListener('avc:media-ready', loadMicrophones);
  renderHistory(); initializeProfile();
})();
