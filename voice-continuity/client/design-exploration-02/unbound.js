(function () {
  'use strict';

  var destinations = [
    { id: 'conversations', label: 'Conversations', note: '01', symbol: '↗' },
    { id: 'contacts', label: 'People', note: '02', symbol: '◌' },
    { id: 'call', label: 'On a call', note: '03', symbol: '∿' },
    { id: 'settings', label: 'Settings', note: '04', symbol: '⌘' },
    { id: 'research', label: 'Research', note: '05', symbol: '⌁' }
  ];
  var state = { screen: 'conversations', call: 'live', mark: 'meeting' };
  var screenRoot = document.getElementById('screen');

  var icons = {
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 10 6-10 6z"/></svg>',
    phone: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h3l2 5-2 2c1 2 3 4 5 5l2-2 5 2v3c0 1-1 2-2 2C11 20 4 13 4 5c0-1 1-2 2-2z"/></svg>',
    mic: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11v1a7 7 0 0 0 14 0v-1m-7 8v3m-4 0h8"/></svg>',
    arrow: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h13m-5-5 5 5-5 5"/></svg>'
  };

  function markSvg(kind) {
    var marks = {
      meeting: '<svg viewBox="0 0 48 48"><path d="M8 13c0-4 4-7 9-7h5v14h-5c-5 0-9-3-9-7Zm32 22c0 4-4 7-9 7h-5V28h5c5 0 9 3 9 7Z"/><path d="M22 10h4m-4 28h4"/></svg>',
      interval: '<svg viewBox="0 0 48 48"><path d="M9 9v11a8 8 0 0 0 8 8h14a8 8 0 0 1 8 8v3M9 9l-4 4m4-4 4 4m26 26-4-4m4 4 4-4"/><path d="M21 20h6"/></svg>',
      shared: '<svg viewBox="0 0 48 48"><path d="M6 12c0-4 4-7 9-7h4v17h-4c-5 0-9-3-9-7Zm36 24c0 4-4 7-9 7h-4V26h4c5 0 9 3 9 7Z"/><path d="M19 11h5m0 26h5M24 10v6m0 16v6"/></svg>'
    };
    return marks[kind];
  }

  function navMarkup(className) {
    return '<div class="' + className + '">' + destinations.map(function (item) {
      var active = state.screen === item.id;
      return '<button type="button" class="nav-link ' + (active ? 'is-active' : '') + '" data-screen="' + item.id + '" aria-current="' + (active ? 'page' : 'false') + '"><span class="nav-symbol" aria-hidden="true">' + item.symbol + '</span><span>' + item.label + '</span><span class="nav-note" aria-hidden="true">' + item.note + '</span></button>';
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

  function voiceMessage(name, stamp, duration, delivery, seed, sent) {
    return '<article class="voice-message ' + (sent ? 'is-sent' : '') + '"><div class="message-author"><span class="mini-avatar ' + (name === 'Mia' ? 'avatar-mia' : 'avatar-self') + '">' + name.charAt(0) + '</span><span><b>' + name + '</b><small>' + stamp + '</small></span></div><div class="message-audio"><button class="play-button" aria-label="Play sample voice message" type="button" data-demo="audio">' + icons.play + '</button>' + waveform(seed) + '<span class="message-duration">' + duration + '</span></div><div class="message-meta"><span>VOICE NOTE</span><span class="delivery-mark">' + delivery + '</span></div></article>';
  }

  function conversations() {
    return '<div class="conversation-page">' + heading('A thread to return to', 'The things<br>we <em>keep</em>.', 'Your conversations, carried in small moments.', '<span class="heading-index">01 <i>/</i> 05</span>') +
      '<div class="conversation-grid"><aside class="thread-index"><div class="section-overline">WITH YOUR PEOPLE <span>03</span></div>' +
      '<button class="thread-person selected" type="button"><span class="person-monogram monogram-clay">MC</span><span class="thread-person-copy"><b>Mia Chen</b><small>Sent you a voice note</small></span><span class="unread-mark" aria-label="Unread"></span></button>' +
      '<button class="thread-person" type="button"><span class="person-monogram monogram-sage">NA</span><span class="thread-person-copy"><b>Noor Ali</b><small>Yesterday · 0:42</small></span><span class="thread-time">YEST.</span></button>' +
      '<button class="thread-person" type="button"><span class="person-monogram monogram-sand">EB</span><span class="thread-person-copy"><b>Eli Brooks</b><small>Call · Monday</small></span><span class="thread-time">MON</span></button>' +
      '<div class="index-footnote"><span class="orbit-dot"></span>Three people, close at hand.<small>Recent activity on this device.</small></div></aside>' +
      '<section class="message-thread" aria-label="Conversation with Mia Chen"><div class="thread-title"><div><p class="section-overline">A LITTLE WHILE AGO</p><h2>Mia Chen <span>is around</span></h2></div><button class="text-action" type="button" data-demo="call">Call Mia ' + icons.arrow + '</button></div>' +
      '<div class="day-marker"><span>THIS MORNING · 9:14</span></div>' + voiceMessage('Mia', '9:14 AM', '0:36', 'Delivered', 3, false) + voiceMessage('You', '9:18 AM', '0:12', 'Delivered · ✓', 8, true) +
      '<div class="note-in-thread">Some things sound better <em>said.</em></div>' + voiceMessage('Mia', '9:21 AM', '0:51', 'Delivered', 11, false) +
      '<div class="composer-preview"><span class="composer-mark">∿</span><span><b>Leave a voice note</b><small>Hold a thought for later</small></span><button type="button" data-demo="record">＋ <span>Record</span></button></div></section></div></div>';
  }

  function contacts() {
    return '<div class="people-page">' + heading('People make the platform', 'Room for<br><em>each other.</em>', 'A small, trusted circle. Pair by sharing an invitation.', '<span class="heading-index">02 <i>/</i> 05</span>') +
      '<div class="people-layout"><section class="people-list"><div class="section-overline">YOUR CIRCLE <span>03 PEOPLE</span></div>' +
      '<article class="person-large"><span class="person-monogram monogram-clay">MC</span><div><h2>Mia Chen</h2><p><i class="presence presence-online"></i> Available now</p></div><span class="last-seen">HERE<br>NOW</span></article>' +
      '<article class="person-large"><span class="person-monogram monogram-sage">NA</span><div><h2>Noor Ali</h2><p><i class="presence presence-away"></i> Last here 18 minutes ago</p></div><span class="last-seen">18<br>MIN</span></article>' +
      '<article class="person-large"><span class="person-monogram monogram-sand">EB</span><div><h2>Eli Brooks</h2><p><i class="presence presence-away"></i> Last here yesterday</p></div><span class="last-seen">YESTER<br>DAY</span></article></section>' +
      '<aside class="invitation-essay"><p class="eyebrow">A PLACE AT THE TABLE</p><h2>Some voices<br>belong <em>nearby.</em></h2><p>Invite someone you trust. Pairing connects their device to your AVCP circle.</p><div class="invitation-code"><span>ONE-TIME INVITATION</span><b>— — — — — —</b><small>Code appears here in the connected product.</small></div><button type="button" class="clay-button" data-demo="invite">Create an invitation <span>↗</span></button><div class="join-invite"><span>Already have a code?</span><button type="button" data-demo="invite">Enter invitation code →</button></div></aside></div></div>';
  }

  function call() {
    var statuses = { calling: ['Calling', 'The invitation is on its way.'], connecting: ['Connecting', 'Finding a clear path between you.'], live: ['Here with you', 'Connected · sound is carrying.'], reconnecting: ['Finding our way back', 'Your call is still here while sound reconnects.'], ended: ['Until next time', 'This conversation has ended.'] };
    var status = statuses[state.call];
    return '<div class="call-page call-' + state.call + '"><div class="call-mast"><span class="eyebrow">A MOMENT, TOGETHER</span><span class="call-state-label" role="status" aria-live="polite"><i></i>' + status[0] + '</span></div><div class="call-portrait"><div class="call-orbit orbit-one"></div><div class="call-orbit orbit-two"></div><div class="call-orbit orbit-three"></div><span class="orbit-signal signal-a"></span><span class="orbit-signal signal-b"></span><div class="portrait-initials">M<span>C</span></div></div><div class="call-copy"><p class="eyebrow">YOU AND</p><h1>Mia<br><em>Chen.</em></h1><p class="call-description">' + status[1] + '</p><div class="call-elapsed">' + (state.call === 'live' ? '12:48' : '— —') + '</div></div><div class="call-bottom"><div class="call-controls"><button type="button" data-demo="mute"><span>' + icons.mic + '</span><small>Mute</small></button><button type="button" class="end-call" data-demo="end"><span>' + icons.phone + '</span><small>' + (state.call === 'ended' ? 'Call again' : 'End call') + '</small></button><button type="button" data-demo="speaker"><span>⌁</span><small>Audio</small></button></div><div class="call-footnote"><span>CONNECTED WITH CARE</span><span>ILLUSTRATIVE CALL · NO MICROPHONE ACTIVE</span></div></div><div class="state-explorer"><label for="call-state">Preview the call experience</label><select id="call-state" aria-label="Preview an illustrative call state"><option value="calling" ' + (state.call === 'calling' ? 'selected' : '') + '>Calling</option><option value="connecting" ' + (state.call === 'connecting' ? 'selected' : '') + '>Finding a path</option><option value="live" ' + (state.call === 'live' ? 'selected' : '') + '>Here with you</option><option value="reconnecting" ' + (state.call === 'reconnecting' ? 'selected' : '') + '>Finding our way back</option><option value="ended" ' + (state.call === 'ended' ? 'selected' : '') + '>Until next time</option></select></div></div>';
  }

  function settings() {
    return '<div class="settings-page">' + heading('A few things, made yours', 'Your way of<br><em>being heard.</em>', 'Simple choices for the device you are using.', '<span class="heading-index">04 <i>/</i> 05</span>') +
      '<div class="settings-layout"><section class="settings-group"><div class="settings-group-head"><div><p class="section-overline">ON THIS DEVICE</p><h2>Audio</h2></div><span class="local-note">PREFERENCES STAY HERE</span></div>' +
      '<label class="setting-row"><span><b>Microphone</b><small>Input used for calls and voice notes</small></span><select disabled><option>Default microphone</option><option>USB headset</option></select></label>' +
      '<label class="setting-row"><span><b>Speaker</b><small>Available where your browser allows</small></span><select disabled><option>System audio</option></select></label>' +
      '<div class="setting-row"><span><b>Echo cancellation</b><small>Use the browser’s current preference</small></span><span class="setting-value">DEFAULT</span></div>' +
      '<div class="setting-row"><span><b>Noise suppression</b><small>Use the browser’s current preference</small></span><span class="setting-value">DEFAULT</span></div>' +
      '<div class="setting-row"><span><b>Automatic gain control</b><small>Use the browser’s current preference</small></span><span class="setting-value">DEFAULT</span></div></section>' +
      '<aside class="settings-note"><span class="large-note-mark">∿</span><p class="eyebrow">A NOTE ON PRIVACY</p><h2>Your voice<br>is <em>your own.</em></h2><p>Audio preferences on this screen do not record sound. AVCP shows a clear indicator before any voice is captured during a continuity change.</p><div class="identity-line"><span class="person-monogram monogram-forest">A</span><span><b>Alex Morgan</b><small>Guest identity · this device</small></span></div></aside></div></div>';
  }

  function research() {
    return '<div class="research-page">' + heading('A separate place to look closer', 'The craft<br><em>of continuity.</em>', 'Research, policy and network evidence. Kept apart from everyday conversation.', '<span class="heading-index">05 <i>/</i> 05</span>') +
      '<div class="research-alert"><b>ILLUSTRATIVE STUDY</b><span>Every figure below is a design example. No live measurements are collected.</span></div><div class="research-layout"><section class="policy-ledger"><div class="ledger-title"><span class="section-overline">POLICY NOTEBOOK</span><span>EXAMPLE / 03</span></div><h2>When the path<br>begins to <em>thin.</em></h2>' +
      '<div class="policy-entry active"><span class="policy-id">P1</span><span><b>Persistence threshold</b><small>Simple, interpretable transitions</small></span><i>SELECTED · SAMPLE</i></div><div class="policy-entry"><span class="policy-id">P2</span><span><b>Adaptive margin</b><small>Baseline-aware persistence</small></span><i>AVAILABLE</i></div><div class="policy-entry"><span class="policy-id">P3</span><span><b>Trend sustained</b><small>Smoothed direction over time</small></span><i>AVAILABLE</i></div><p class="ledger-foot">Nine comparative runs documented in research evidence.<br>Historical study · not a live result.</p></section>' +
      '<section class="metrics-paper"><div class="ledger-title"><span class="section-overline">WEBRTC OBSERVATION</span><span>DEMO / 00:08:14</span></div><div class="metric-row"><span>Round-trip time</span><b>84 <small>ms</small></b><i><em style="width:32%"></em></i></div><div class="metric-row"><span>Packet loss</span><b>0.4 <small>%</small></b><i><em style="width:12%"></em></i></div><div class="metric-row"><span>Jitter</span><b>18 <small>ms</small></b><i><em style="width:24%"></em></i></div><div class="mode-ledger"><span>PROPOSED<br><b>ASYNC</b></span><i>→</i><span>APPLIED<br><b>LIVE</b></span></div><p class="ledger-foot">A policy suggestion is not a completed media handoff.</p></section></div><p class="research-bottom-note">PRECISE ABOUT WHAT IS KNOWN · CLEAR ABOUT WHAT IS EXAMPLE</p></div>';
  }

  var views = { conversations: conversations, contacts: contacts, call: call, settings: settings, research: research };

  function render() {
    document.title = destinations.find(function (d) { return d.id === state.screen; }).label + ' — Humanist Unbound · AVCP';
    document.querySelector('.desktop-nav').innerHTML = navMarkup('nav-items');
    document.querySelector('.mobile-nav').innerHTML = navMarkup('nav-items');
    document.getElementById('wordmark-symbol').innerHTML = markSvg(state.mark);
    document.querySelectorAll('[data-mark]').forEach(function (button) { button.setAttribute('aria-pressed', String(button.dataset.mark === state.mark)); });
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

  document.querySelectorAll('[data-mark]').forEach(function (button) { button.addEventListener('click', function () { state.mark = button.dataset.mark; render(); }); });
  render();
}());
