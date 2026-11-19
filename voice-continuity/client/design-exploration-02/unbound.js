(function () {
  'use strict';

  var destinations = [
    { id: 'conversations', label: 'Conversations', icon: 'conversation' },
    { id: 'contacts', label: 'Contacts', icon: 'people' },
    { id: 'call', label: 'On a call', icon: 'phone' },
    { id: 'settings', label: 'Settings', icon: 'settings' },
    { id: 'research', label: 'Research', icon: 'research' }
  ];
  var state = { screen: 'conversations', call: 'live' };
  var screenRoot = document.getElementById('screen');

  var icons = {
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 10 6-10 6z"/></svg>',
    phone: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h3l2 5-2 2c1 2 3 4 5 5l2-2 5 2v3c0 1-1 2-2 2C11 20 4 13 4 5c0-1 1-2 2-2z"/></svg>',
    mic: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11v1a7 7 0 0 0 14 0v-1m-7 8v3m-4 0h8"/></svg>',
    conversation: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5h16v11H9l-5 3v-14Z"/><path d="M8 9h8m-8 4h5"/></svg>',
    people: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0m1.5-13a3 3 0 0 1 0 5.8M17 14a5 5 0 0 1 3.5 5"/></svg>',
    settings: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1 1.1 1.8-1.7 2.9-2.1-.6a8 8 0 0 1-1.8 1.1l-.4 2.2h-3.3l-.4-2.2a8 8 0 0 1-1.8-1.1l-2.1.6-1.7-2.9L6.4 15a8 8 0 0 1 0-2l-1.1-1.8L7 8.3l2.1.6a8 8 0 0 1 1.8-1.1l.4-2.2h3.3l.4 2.2a8 8 0 0 1 1.8 1.1l2.1-.6 1.7 2.9-1.1 1.8a8 8 0 0 1-.1 2Z" transform="translate(-1 -1) scale(.95)"/></svg>',
    research: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19V5m0 14h16M8 15l3-4 3 2 5-7"/></svg>',
    arrow: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h13m-5-5 5 5-5 5"/></svg>'
  };

  function markSvg() {
    return '<svg viewBox="0 0 48 48"><path d="M14 8C8 12 5 18 5 24s3 12 9 16M34 8c6 4 9 10 9 16s-3 12-9 16"/><path d="M15 24h6m6 0h6M21 20c2-2 4-2 6 0m-6 8c2 2 4 2 6 0"/></svg>';
  }

  function navMarkup(className) {
    return '<div class="' + className + '">' + destinations.map(function (item) {
      var active = state.screen === item.id;
      return '<button type="button" class="nav-link ' + (active ? 'is-active' : '') + '" data-screen="' + item.id + '" aria-current="' + (active ? 'page' : 'false') + '"><span class="nav-symbol" aria-hidden="true">' + icons[item.icon] + '</span><span>' + item.label + '</span></button>';
    }).join('') + '</div>';
  }

  function heading(eyebrow, title, summary, extra) {
    return '<header class="page-heading"><div><p class="eyebrow">' + eyebrow + '</p><h1>' + title + '</h1>' + (summary ? '<p class="heading-summary">' + summary + '</p>' : '') + '</div>' + (extra || '') + '</header>';
  }

  function waveform(seed) {
    return '<span class="waveform" aria-hidden="true">' + Array.from({ length: 42 }, function (_, i) {
      var h = 5 + ((i * 13 + seed * 7) % 23);
      return '<i style="--bar:' + h + 'px"></i>';
    }).join('') + '</span>';
  }

  function voiceMessage(name, stamp, duration, delivery, seed, sent, savedState) {
    return '<article class="voice-message ' + (sent ? 'is-sent' : '') + '"><div class="message-author"><span class="mini-avatar ' + (name === 'Mia' ? 'avatar-mia' : 'avatar-self') + '">' + name.charAt(0) + '</span><span><b>' + name + '</b><small>' + stamp + '</small></span></div><div class="message-audio"><button class="play-button" aria-label="Play sample voice message" type="button" data-demo="audio">' + icons.play + '</button>' + waveform(seed) + '<span class="message-duration">' + duration + '</span></div><div class="message-meta"><span>VOICE NOTE</span><span class="delivery-mark ' + (delivery === 'Failed' ? 'delivery-failed' : '') + '">' + delivery + '</span></div>' + (savedState ? '<div class="message-save-state">' + savedState + '</div>' : '') + '</article>';
  }

  function conversations() {
    return '<div class="conversation-page">' + heading('RECENT ACTIVITY', 'Conversations', 'Call people you know and share voice notes. When your connection wavers, AVCP helps keep the conversation going.', '<span class="heading-count">3 people</span>') +
      '<div class="conversation-grid"><aside class="thread-index"><div class="section-overline">RECENT <span>03</span></div>' +
      '<button class="thread-person selected" type="button"><span class="person-monogram monogram-clay">MC</span><span class="thread-person-copy"><b>Mia Chen</b><small>Sent you a voice note</small></span><span class="unread-mark" aria-label="Unread"></span></button>' +
      '<button class="thread-person" type="button"><span class="person-monogram monogram-sage">NA</span><span class="thread-person-copy"><b>Noor Ali</b><small>Yesterday · 0:42</small></span><span class="thread-time">YEST.</span></button>' +
      '<button class="thread-person" type="button"><span class="person-monogram monogram-sand">EB</span><span class="thread-person-copy"><b>Eli Brooks</b><small>Call · Monday</small></span><span class="thread-time">MON</span></button>' +
      '</aside><section class="message-thread" aria-label="Conversation with Mia Chen"><div class="thread-title"><div><p class="section-overline">TODAY · 9:14 AM</p><h2>Mia Chen <span><i class="presence presence-online"></i> Available</span></h2></div><button class="text-action" type="button" data-demo="call">' + icons.phone + ' <span>Call</span></button></div>' +
      voiceMessage('Mia', '9:14 AM', '0:36', 'Delivered', 3, false) + voiceMessage('You', '9:18 AM', '0:12', 'Sending', 8, true, 'Saved on this device') +
      voiceMessage('Mia', '9:21 AM', '0:51', 'Delivered', 11, false) +
      '<div class="composer-preview"><span class="composer-mark">' + icons.mic + '</span><span><b>Voice message</b><small>No rush — leave a little hello.</small></span><button type="button" data-demo="record">Record</button></div></section></div></div>';
  }

  function contacts() {
    return '<div class="people-page">' + heading('YOUR PEOPLE', 'Contacts', '', '<span class="heading-count">3 people</span>') +
      '<div class="people-layout"><section class="people-list"><div class="section-overline">YOUR CONTACTS <span>03</span></div>' +
      '<article class="person-large"><span class="person-monogram monogram-clay">MC</span><div><h2>Mia Chen</h2><p><i class="presence presence-online"></i> Available now</p></div><span class="last-seen">HERE<br>NOW</span></article>' +
      '<article class="person-large"><span class="person-monogram monogram-sage">NA</span><div><h2>Noor Ali</h2><p><i class="presence presence-away"></i> Last here 18 minutes ago</p></div><span class="last-seen">18<br>MIN</span></article>' +
      '<article class="person-large"><span class="person-monogram monogram-sand">EB</span><div><h2>Eli Brooks</h2><p><i class="presence presence-away"></i> Last here yesterday</p></div><span class="last-seen">YESTER<br>DAY</span></article></section>' +
      '<aside class="invitation-essay"><p class="eyebrow">PAIR A DEVICE</p><h2>Invite someone</h2><p>Invite someone you’d like to hear from.</p><div class="invitation-code"><span>INVITATION CODE</span><b>— — — — — —</b></div><button type="button" class="clay-button" data-demo="invite">Create code <span>↗</span></button><label class="code-entry">Invitation code<input type="text" placeholder="Enter code" disabled></label><button type="button" class="join-button" data-demo="invite">Pair contact</button></aside></div></div>';
  }

  function call() {
    var statuses = { calling: ['Calling', 'Waiting for Mia to answer.', '—:—'], connecting: ['Connecting', 'Starting the call.', '—:—'], live: ['Live', 'Call connected.', '12:48'], reconnecting: ['Reconnecting', 'Trying to bring the call back.', '12:48'], ended: ['Ended', 'This call has ended.', '12:48'] };
    var status = statuses[state.call];
    var duration = state.call === 'calling' || state.call === 'connecting' ? '' : '<div class="call-elapsed"><b>' + status[2] + '</b><span>CALL DURATION</span></div>';
    return '<div class="call-page call-' + state.call + '"><div class="call-mast"><span class="call-state-label" role="status" aria-live="polite"><i></i>' + status[0] + '</span><span class="call-prototype-note">SAMPLE CALL</span></div><div class="call-portrait"><div class="call-orbit orbit-one"></div><div class="call-orbit orbit-two"></div><div class="call-orbit orbit-three"></div><span class="orbit-signal signal-a"></span><span class="orbit-signal signal-b"></span><div class="portrait-initials">M<span>C</span></div></div><div class="call-copy"><h1>Mia Chen</h1><p class="call-description">' + status[1] + '</p>' + duration + '</div><div class="call-bottom"><div class="call-controls"><button type="button" data-demo="mute"><span>' + icons.mic + '</span><small>Mute</small></button><button type="button" class="end-call" data-demo="end"><span>' + icons.phone + '</span><small>' + (state.call === 'ended' ? 'Call again' : 'End call') + '</small></button><button type="button" data-demo="speaker"><span>⌁</span><small>Audio</small></button></div><div class="call-footnote"><span>AVCP VOICE CALL</span><span>CONTROLS ARE FOR PREVIEW ONLY</span></div></div><div class="state-explorer"><label for="call-state">Preview call state</label><select id="call-state" aria-label="Preview an illustrative call state"><option value="calling" ' + (state.call === 'calling' ? 'selected' : '') + '>Calling</option><option value="connecting" ' + (state.call === 'connecting' ? 'selected' : '') + '>Connecting</option><option value="live" ' + (state.call === 'live' ? 'selected' : '') + '>Live</option><option value="reconnecting" ' + (state.call === 'reconnecting' ? 'selected' : '') + '>Reconnecting</option><option value="ended" ' + (state.call === 'ended' ? 'selected' : '') + '>Ended</option></select></div></div>';
  }

  function settings() {
    return '<div class="settings-page">' + heading('THIS DEVICE', 'Settings', '', '') +
      '<div class="settings-layout"><section class="settings-group"><div class="settings-group-head"><div><p class="section-overline">AUDIO</p><h2>Devices and processing</h2></div></div>' +
      '<label class="setting-row"><span><b>Microphone</b><small>For calls and voice notes</small></span><select disabled><option>Default microphone</option><option>USB headset</option></select></label>' +
      '<label class="setting-row"><span><b>Speaker</b><small>Output for calls</small></span><select disabled><option>System audio</option></select></label>' +
      '<div class="setting-row"><span><b>Echo cancellation</b><small>Browser audio processing</small></span><span class="setting-value">DEFAULT</span></div>' +
      '<div class="setting-row"><span><b>Noise suppression</b><small>Browser audio processing</small></span><span class="setting-value">DEFAULT</span></div>' +
      '<div class="setting-row"><span><b>Automatic gain control</b><small>Browser audio processing</small></span><span class="setting-value">DEFAULT</span></div></section>' +
      '<aside class="settings-note"><p class="eyebrow">PRIVACY</p><h2>Voice stays yours.</h2><p>Audio settings do not record sound. Recording is indicated before it starts.</p><div class="identity-line"><span class="person-monogram monogram-forest">A</span><span><b>Alex Morgan</b><small>Guest identity · this device</small></span></div></aside></div></div>';
  }

  function research() {
    return '<div class="research-page">' + heading('RESEARCH WORKSPACE', 'Research', '', '<span class="research-tag">EXAMPLE DATA</span>') +
      '<div class="research-alert"><b>ILLUSTRATIVE STUDY</b><span>Every figure below is a design example. No live measurements are collected.</span></div><div class="research-layout"><section class="policy-ledger"><div class="ledger-title"><span class="section-overline">POLICY NOTEBOOK</span><span>EXAMPLE / 03</span></div><h2>Continuity policies</h2>' +
      '<div class="policy-entry active"><span class="policy-id">P1</span><span><b>Persistence threshold</b><small>Simple, interpretable transitions</small></span><i>SELECTED · SAMPLE</i></div><div class="policy-entry"><span class="policy-id">P2</span><span><b>Adaptive margin</b><small>Baseline-aware persistence</small></span><i>AVAILABLE</i></div><div class="policy-entry"><span class="policy-id">P3</span><span><b>Trend sustained</b><small>Smoothed direction over time</small></span><i>AVAILABLE</i></div><p class="ledger-foot">Nine comparative runs documented in research evidence.<br>Historical study · not a live result.</p></section>' +
      '<section class="metrics-paper"><div class="ledger-title"><span class="section-overline">WEBRTC OBSERVATION</span><span>DEMO / 00:08:14</span></div><div class="metric-row"><span>Round-trip time</span><b>84 <small>ms</small></b><i><em style="width:32%"></em></i></div><div class="metric-row"><span>Packet loss</span><b>0.4 <small>%</small></b><i><em style="width:12%"></em></i></div><div class="metric-row"><span>Jitter</span><b>18 <small>ms</small></b><i><em style="width:24%"></em></i></div><div class="mode-ledger"><span>PROPOSED<br><b>ASYNC</b></span><i>→</i><span>APPLIED<br><b>LIVE</b></span></div><p class="ledger-foot">A policy suggestion is not a completed media handoff.</p></section></div></div>';
  }

  var views = { conversations: conversations, contacts: contacts, call: call, settings: settings, research: research };

  function render() {
    document.title = destinations.find(function (d) { return d.id === state.screen; }).label + ' — Humanist Unbound · AVCP';
    document.querySelector('.desktop-nav').innerHTML = navMarkup('nav-items');
    document.querySelector('.mobile-nav').innerHTML = navMarkup('nav-items');
    document.getElementById('wordmark-symbol').innerHTML = markSvg();
    screenRoot.innerHTML = views[state.screen]();
    screenRoot.className = 'screen screen-' + state.screen;
    screenRoot.focus({ preventScroll: true });
    bindScreenActions();
  }

  function explain(text) {
    var notice = document.getElementById('prototype-feedback');
    if (!notice) {
      notice = document.createElement('div');
      notice.id = 'prototype-feedback'; notice.className = 'prototype-feedback'; notice.setAttribute('role', 'status');
      document.body.appendChild(notice);
    }
    notice.textContent = text;
    window.clearTimeout(explain.timer);
    explain.timer = window.setTimeout(function () { notice.textContent = ''; }, 2800);
  }

  function bindScreenActions() {
    document.querySelectorAll('[data-screen]').forEach(function (button) { button.addEventListener('click', function () { state.screen = button.dataset.screen; render(); }); });
    var stateControl = document.getElementById('call-state');
    if (stateControl) stateControl.addEventListener('change', function () { state.call = stateControl.value; render(); });
    document.querySelectorAll('[data-demo]').forEach(function (button) {
      button.addEventListener('click', function () {
        var messages = { audio: 'Sample audio is illustrative and is not played.', call: 'Calls are not connected in this study.', record: 'Voice recording is not available in this study.', invite: 'Pairing is not connected in this study.', mute: 'No microphone is active in this study.', speaker: 'Audio routing is not connected in this study.' };
        if (button.dataset.demo === 'end') { state.call = state.call === 'ended' ? 'calling' : 'ended'; render(); return; }
        explain(messages[button.dataset.demo] || 'This prototype is not connected to AVCP services.');
      });
    });
  }

  render();
}());
