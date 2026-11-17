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
    if (selected) { $('selectedName').textContent = selected.displayName; $('callBtn').disabled = !socket || socket.readyState !== WebSocket.OPEN || !!active; }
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
  function addHistory(name, result) {
    var items = []; try { items = JSON.parse(localStorage.getItem(historyKey) || '[]'); } catch (_) {}
    items.unshift({ name: name || 'Contact', result: result || 'ended', at: Date.now() }); localStorage.setItem(historyKey, JSON.stringify(items.slice(0, 30))); renderHistory();
  }
  function setOnline(ok) {
    $('connectionDot').classList.toggle('online', ok); $('connectionLabel').textContent = ok ? 'Ready to call' : 'Reconnecting…'; renderSelected();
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
        incoming = { call: msg.call, person: msg.caller }; $('acceptBtn').disabled = false; $('incomingTitle').textContent = msg.caller.displayName + ' is calling'; $('incomingAvatar').textContent = initials(msg.caller.displayName); $('incomingOverlay').classList.add('show');
      } else if (msg.type === 'call-accepted') {
        if (active && active.id === msg.call.id) beginMedia(active.id, active.room, active.person);
      } else if (msg.type === 'call-accepted-local') {
        if (incoming && incoming.call.id === msg.call.id) { var person = incoming.person; $('incomingOverlay').classList.remove('show'); incoming = null; beginMedia(msg.call.id, msg.call.room, person); }
      } else if (msg.type === 'call-ended') {
        if (incoming && incoming.call.id === msg.callId) { $('incomingOverlay').classList.remove('show'); addHistory(incoming.person.displayName, ['rejected', 'busy', 'cancelled'].includes(msg.reason) ? msg.reason : 'missed'); incoming = null; }
        if (active && active.id === msg.callId) endProductCall(msg.reason || 'ended', true);
      }
    };
    socket.onclose = function () { setOnline(false); reconnectTimer = setTimeout(connectLobby, 1800); };
    socket.onerror = function () { setOnline(false); };
  }
  function beginMedia(id, room, person) {
    if (active && active.id !== id) return;
    active = { id: id, room: room, person: person };
    AVC.productCall = { id: id, room: room };
    $('room').value = room; $('activeName').textContent = person.displayName; $('callAvatar').textContent = initials(person.displayName);
    $('activeStatus').textContent = 'Requesting microphone…'; $('callbar').classList.add('show'); $('callSummary').hidden = true; $('homeWelcome').hidden = true;
    $('muteBtn').disabled = false; $('muteBtn').textContent = 'Mute'; $('productCallState').textContent = 'Connecting your live voice call…';
    $('joinBtn').click();
  }
  function endProductCall(reason, remote) {
    if (!active) return;
    var old = active; active = null; AVC.productCall = null; clearInterval(durationTimer); durationTimer = null;
    callStarted = null;
    if (!remote && socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'call-end', callId: old.id, reason: reason }));
    suppressNextHangup = true; $('hangupBtn').click();
    $('callbar').classList.remove('show'); $('productCallState').textContent = reason === 'rejected' ? 'The call was declined.' : reason === 'missed' ? 'The call was not answered.' : 'Call ended.';
    $('callStatusText').textContent = reason === 'connection-failed' ? 'The call could not connect. Check both connections and try again.' : reason === 'cancelled' ? 'Call cancelled.' : 'Live voice calls work while both people have AVCP open.'; $('callSummary').hidden = !selected; $('homeWelcome').hidden = !!selected;
    $('muteBtn').disabled = true; addHistory(old.person.displayName, reason); renderSelected();
  }
  function startCall() {
    if (!selected) return;
    $('callBtn').disabled = true; $('callStatusText').textContent = 'Calling ' + selected.displayName + '…';
    request('/api/calls', 'POST', { contactId: selected.id }).then(function (data) {
      active = { id: data.call.id, room: data.call.room, person: data.call.contact };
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
      contacts = data.contacts || []; renderContacts(); renderSelected(); connectLobby();
      $('identityLabel').title = 'Click to change your display name'; $('identityLabel').style.cursor = 'pointer';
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
  $('acceptBtn').addEventListener('click', function () { if (!incoming || !socket || socket.readyState !== WebSocket.OPEN) return toast('Reconnecting. Try answering again.'); socket.send(JSON.stringify({ type: 'call-accept', callId: incoming.call.id })); $('acceptBtn').disabled = true; $('incomingTitle').textContent = 'Connecting…'; });
  $('rejectBtn').addEventListener('click', function () { if (incoming && socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'call-reject', callId: incoming.call.id, reason: 'rejected' })); $('incomingOverlay').classList.remove('show'); if (incoming) addHistory(incoming.person.displayName, 'rejected'); incoming = null; });
  $('hangupProductBtn').addEventListener('click', function () { endProductCall(active && $('activeStatus').textContent === 'Ringing…' ? 'cancelled' : 'ended', false); });
  $('muteBtn').addEventListener('click', function () { var muted = $('muteBtn').dataset.muted !== 'true'; window.dispatchEvent(new CustomEvent('avc:mute-request', { detail: muted })); $('muteBtn').dataset.muted = muted ? 'true' : 'false'; $('muteBtn').textContent = muted ? 'Unmute' : 'Mute'; });
  $('micSelect').addEventListener('change', function () { AVC.changeMicrophone($('micSelect').value).then(function () { toast('Microphone changed.'); }).catch(function (err) { toast('Could not change microphone: ' + err.message); }); });
  $('hangupBtn').addEventListener('click', function () { if (!suppressNextHangup && active) endProductCall('ended', false); suppressNextHangup = false; });
  window.addEventListener('avc:status', function (event) {
    if (!active) return; var text = event.detail;
    $('activeStatus').textContent = text;
    if (text === 'Live call connected') {
      callStarted = Date.now(); $('muteBtn').disabled = false; $('productCallState').textContent = 'Live conversation'; loadMicrophones();
      if (active && socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'call-live', callId: active.id }));
      clearInterval(durationTimer); durationTimer = setInterval(function () { if (callStarted) $('activeStatus').textContent = 'Live · ' + durationLabel(Date.now() - callStarted); }, 1000);
    }
    else if (text === 'Connecting...') $('productCallState').textContent = 'Connecting your live voice call…';
    else if (text === 'Microphone unavailable' || text === 'Microphone API unavailable') { toast('Allow microphone access and use a secure HTTPS connection to call.'); endProductCall('failed', false); }
    else $('productCallState').textContent = text;
  });
  window.addEventListener('avc:hangup', function () { if (active && !suppressNextHangup) endProductCall('ended', false); });
  window.addEventListener('avc:media-ready', loadMicrophones);
  renderHistory(); initializeProfile();
})();
