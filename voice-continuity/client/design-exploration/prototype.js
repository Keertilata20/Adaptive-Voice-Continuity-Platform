(function () {
  'use strict';
  var concepts = {
    'quiet-editorial': { name: 'Quiet editorial', note: 'Room to hear the thought.', mark: '<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M9 8v24M31 8v24M15 14h10M15 20h7M15 26h10"/></svg>', className: 'quiet' },
    atmospheric: { name: 'Atmospheric', note: 'A quieter kind of presence.', mark: '<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M24 5A15 15 0 1 0 35 27M22 9a11 11 0 0 1 8 13M26 14a6 6 0 0 1 3 6"/><circle cx="10" cy="29" r="1.5"/></svg>', className: 'atmo' },
    humanist: { name: 'Unconventional humanist', note: 'Small gestures, shared language.', mark: '<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M8 13c0-4 4-7 9-7h8c5 0 9 3 9 7v3c0 4-4 7-9 7h-2l-6 5v-5c-5 0-9-3-9-7zM15 15h12M18 19h6"/></svg>', className: 'human' }
  };
  var screens = [
    { id: 'conversations', label: 'Conversations', icon: '◌' },
    { id: 'contacts', label: 'Contacts', icon: '⌁' },
    { id: 'call', label: 'Active call', icon: '◖' },
    { id: 'settings', label: 'Settings', icon: '⚙' },
    { id: 'research', label: 'Research', icon: '⌘' }
  ];
  var root = document.getElementById('prototype-root');
  var concept = concepts[root.dataset.concept] || concepts['quiet-editorial'];
  var current = 'conversations';

  function icon(name) {
    var paths = {
      phone: '<path d="M5 4h4l2 5-2.4 1.6a15 15 0 0 0 5.8 5.8L16 14l5 2v4c0 1-1 2-2 2C10 21 3 14 3 5c0-1 1-1 2-1z"/>',
      play: '<path d="M7 5v14l12-7z"/>',
      mic: '<rect x="8" y="3" width="8" height="13" rx="4"/><path d="M5 11v2a7 7 0 0 0 14 0v-2M12 20v3m-4 0h8"/>',
      check: '<path d="m5 12 4 4L19 6"/>',
      plus: '<path d="M12 5v14M5 12h14"/>'
    };
    return '<svg class="line-icon" viewBox="0 0 24 24" aria-hidden="true">' + (paths[name] || paths.check) + '</svg>';
  }

  function voiceNote(time, length, status, from) {
    return '<article class="voice-note ' + (from === 'you' ? 'from-you' : '') + '"><div class="voice-play" aria-hidden="true">' + icon('play') + '</div><div class="voice-body"><div class="voice-top"><strong>' + from + '</strong><span>' + time + '</span></div><div class="wave" aria-hidden="true">' + Array.from({ length: 30 }, function (_, i) { return '<i style="--h:' + (7 + ((i * 7 + length) % 18)) + 'px"></i>'; }).join('') + '</div><div class="voice-foot"><span>' + length + '</span><span class="delivery"><b aria-hidden="true">' + (status === 'Delivered' ? '✓' : '↗') + '</b> ' + status + '</span></div></div></article>';
  }

  function conversationScreen() {
    return '<div class="screen-heading"><div><p class="screen-kicker">Your people / 03</p><h1>Conversations</h1></div><button class="icon-action" type="button" aria-label="Start a conversation" disabled>' + icon('plus') + '</button></div>' +
      '<div class="conversation-layout"><aside class="people-pane" aria-label="Recent conversations"><div class="pane-label">RECENTLY HERE</div>' +
      '<button class="person-row selected" type="button"><span class="avatar avatar-mia">M</span><span class="person-copy"><strong>Mia Chen</strong><small>Voice note · 2 min</small></span><span class="unread-dot" aria-label="Unread message"></span></button>' +
      '<button class="person-row" type="button"><span class="avatar avatar-noor">N</span><span class="person-copy"><strong>Noor Ali</strong><small>Yesterday · 0:42</small></span></button>' +
      '<button class="person-row" type="button"><span class="avatar avatar-eli">E</span><span class="person-copy"><strong>Eli Brooks</strong><small>Monday · Call ended</small></span></button>' +
      '<div class="local-note">Recent activity is shown from this device.</div></aside>' +
      '<section class="thread-pane"><header class="thread-head"><span class="avatar avatar-mia">M</span><div><strong>Mia Chen</strong><small><span class="online-mark"></span> Available</small></div><button class="call-icon" type="button" disabled aria-label="Call Mia (prototype only)">' + icon('phone') + '</button></header>' +
      '<div class="thread-day">TODAY · 9:14 AM</div><p class="thread-intro">A little voice from Mia</p>' + voiceNote('9:14', '0:36', 'Delivered', 'Mia') + voiceNote('9:18', '0:12', 'Delivered', 'you') +
      '<div class="thread-divider"><span>Earlier</span></div>' + voiceNote('8:42', '0:51', 'Delivered', 'Mia') + '<div class="recording-composer"><span class="mic-hint">' + icon('mic') + ' Hold a thought for later</span><button type="button" disabled>Voice message</button></div></section></div>';
  }

  function contactsScreen() {
    return '<div class="screen-heading"><div><p class="screen-kicker">The people you trust</p><h1>Contacts</h1></div><span class="count-note">03 PAIRED</span></div>' +
      '<div class="contacts-layout"><section class="contact-list"><div class="pane-label">YOUR CIRCLE</div>' +
      '<article class="contact-card"><span class="avatar avatar-mia">M</span><div><strong>Mia Chen</strong><small><span class="online-mark"></span> Available</small></div><span class="contact-action">Open conversation ↗</span></article>' +
      '<article class="contact-card"><span class="avatar avatar-noor">N</span><div><strong>Noor Ali</strong><small><span class="away-mark"></span> Last here 18 min ago</small></div><span class="contact-action">Open conversation ↗</span></article>' +
      '<article class="contact-card"><span class="avatar avatar-eli">E</span><div><strong>Eli Brooks</strong><small><span class="away-mark"></span> Last here yesterday</small></div><span class="contact-action">Open conversation ↗</span></article></section>' +
      '<section class="pairing-panel"><p class="screen-kicker">Bring someone in</p><h2>Make room<br>for one more.</h2><p>Create a one-time invitation code, then share it with the person you want to pair with.</p><button class="invite-button" type="button" disabled>Create invitation code</button><div class="pair-divider"><span>or enter a code</span></div><div class="code-field"><span>Invitation code</span><span>— — — — — —</span></div><button class="join-button" type="button" disabled>Pair device</button><small>Invitation codes expire after 30 minutes.</small></section></div>';
  }

  function callScreen() {
    return '<div class="call-screen"><div class="call-overline"><span class="call-live-dot"></span> LIVE · DESIGN EXPLORATION</div><div class="call-center"><div class="call-rings" aria-hidden="true"><span></span><span></span><span></span><div class="avatar avatar-mia call-avatar">M</div></div><p class="screen-kicker">A conversation with</p><h1>Mia Chen</h1><div class="call-time">12:48</div><p class="call-caption">Connected · audio is healthy</p></div><div class="call-actions"><button type="button" disabled><span>' + icon('mic') + '</span>Mute</button><button class="hangup-button" type="button" disabled><span>' + icon('phone') + '</span>End call</button><button type="button" disabled><span>' + icon('plus') + '</span>More</button></div><p class="design-only-note">Illustrative call screen. No microphone or call is active.</p></div>';
  }

  function settingsScreen() {
    return '<div class="screen-heading"><div><p class="screen-kicker">A few things, made yours</p><h1>Settings</h1><p class="heading-sub">Device preferences stay on this device. Browser support varies.</p></div></div>' +
      '<div class="settings-layout"><section class="settings-section"><div class="settings-section-head"><div><span class="pane-label">YOUR DEVICE</span><h2>Audio</h2></div><span class="settings-local">THIS DEVICE</span></div>' +
      '<label class="setting-control"><span><strong>Microphone</strong><small>Used for calls and voice notes</small></span><select disabled aria-label="Microphone selection preview"><option>Default microphone</option><option>USB headset</option></select></label>' +
      '<label class="setting-control"><span><strong>Speaker</strong><small>Choose a browser-supported output</small></span><select disabled aria-label="Speaker selection preview"><option>System audio</option></select></label>' +
      '<div class="setting-switch"><span><strong>Echo cancellation</strong><small>Browser setting · effective state shown when available</small></span><span class="switch-off" aria-hidden="true"></span></div>' +
      '<div class="setting-switch"><span><strong>Noise suppression</strong><small>Keep the browser default unless you change it</small></span><span class="switch-off" aria-hidden="true"></span></div>' +
      '</section><aside class="settings-aside"><p class="screen-kicker">Good to know</p><h2>Your audio stays yours.</h2><p>AVCP does not save microphone audio from this screen. A clear recording indicator appears during an opted-in continuity handoff.</p><div class="settings-identity"><span class="avatar avatar-mia">A</span><div><strong>Alex Morgan</strong><small>Guest identity · this device</small></div></div></aside></div>';
  }

  function researchScreen() {
    return '<div class="screen-heading research-heading"><div><p class="screen-kicker">A separate place to look closer</p><h1>Research <span class="research-label">EXPERIMENT SPACE</span></h1><p class="heading-sub">Policy behavior and network evidence, kept apart from everyday conversation.</p></div><div class="run-stamp">DEMO<br><b>EXAMPLE VALUES</b></div></div>' +
      '<div class="research-grid"><section class="study-panel"><header><div><span class="pane-label">POLICY STUDY</span><h2>Adaptive thresholds</h2></div><span class="evidence-tag">ILLUSTRATIVE VALUES</span></header><div class="policy-row active-policy"><span class="policy-code">P1</span><div><strong>Persistence threshold</strong><small>Simple, interpretable transitions</small></div><span>EXAMPLE</span></div><div class="policy-row"><span class="policy-code">P2</span><div><strong>Adaptive margin</strong><small>Baseline-aware persistence</small></div><span>—</span></div><div class="policy-row"><span class="policy-code">P3</span><div><strong>Trend sustained</strong><small>Smoothed direction over time</small></div><span>—</span></div><p class="study-foot">Nine paired runs documented · descriptive evidence only</p></section>' +
      '<section class="measure-panel"><div class="pane-label">WEBRTC · SAMPLE 00:08:14</div><div class="measure-line"><span>Round-trip time</span><strong>84 <small>ms</small></strong><i class="metric-track"><b style="--fill:32%"></b></i></div><div class="measure-line"><span>Packet loss</span><strong>0.4 <small>%</small></strong><i class="metric-track"><b style="--fill:12%"></b></i></div><div class="measure-line"><span>Jitter</span><strong>18 <small>ms</small></strong><i class="metric-track"><b style="--fill:24%"></b></i></div><div class="mode-evidence"><span>PROPOSED</span><b>LIVE</b><span>APPLIED</span><b>LIVE</b></div><p class="study-foot">Policy proposal and applied media mode are reported separately.</p></section></div>' +
      '<div class="research-disclaimer">Prototype content only · No live measurements are being collected.</div>';
  }

  function screenContent(id) {
    return id === 'contacts' ? contactsScreen() : id === 'call' ? callScreen() : id === 'settings' ? settingsScreen() : id === 'research' ? researchScreen() : conversationScreen();
  }

  function navMarkup(place) {
    return '<nav class="' + place + '" aria-label="' + (place === 'mobile-nav' ? 'Primary navigation' : 'Main navigation') + '">' + screens.map(function (screen) {
      return '<button class="nav-item ' + (current === screen.id ? 'is-current' : '') + '" type="button" data-screen="' + screen.id + '" aria-current="' + (current === screen.id ? 'page' : 'false') + '"><span class="nav-icon" aria-hidden="true">' + screen.icon + '</span><span>' + screen.label + '</span></button>';
    }).join('') + '</nav>';
  }

  function render() {
    document.body.dataset.concept = root.dataset.concept;
    document.title = concept.name + ' — AVCP identity study';
    var conceptLinks = [
      ['quiet-editorial', 'Quiet editorial', 'quiet-editorial.html'],
      ['atmospheric', 'Atmospheric', 'atmospheric.html'],
      ['humanist', 'Humanist', 'humanist.html']
    ].map(function (link) { return '<a href="' + link[2] + '" ' + (root.dataset.concept === link[0] ? 'aria-current="page"' : '') + '>' + link[1] + '</a>'; }).join('');
    root.innerHTML = '<div class="study-banner"><span><b>DESIGN EXPLORATION</b> · NOT CONNECTED TO AVCP</span><a href="index.html">All three directions <span aria-hidden="true">↗</span></a></div>' +
      '<div class="prototype-shell ' + concept.className + '"><header class="prototype-header"><a class="prototype-brand" href="index.html" aria-label="AVCP studies overview"><span class="brand-symbol">' + concept.mark + '</span><span class="brand-name">AVCP</span><span class="brand-divider">/</span><span class="brand-note">' + concept.note + '</span></a><div class="concept-switch" aria-label="Switch concept">' + conceptLinks + '</div></header>' +
      navMarkup('desktop-nav') + '<main id="prototype-screen" class="prototype-screen" tabindex="-1">' + screenContent(current) + '</main>' +
      '<footer class="prototype-footer"><span>' + concept.name + ' <i>—</i> visual identity study</span><span>Example content · controls are not connected</span></footer></div>' + navMarkup('mobile-nav');
    root.querySelectorAll('[data-screen]').forEach(function (button) {
      button.addEventListener('click', function () {
        current = button.dataset.screen;
        render();
        var screen = document.querySelector('#prototype-screen');
        if (screen) screen.focus({ preventScroll: true });
      });
    });
  }

  render();
}());
