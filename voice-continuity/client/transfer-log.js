// Client-side transfer diagnostics. Deliberately records metadata only, never audio bytes.
(function () {
  'use strict';

  var AVC = window.AVC = window.AVC || {};
  var allowedTypes = [
    'chunk-created', 'sender-manual-resend', 'sender-attempt', 'sender-timeout',
    'sender-forwarded', 'sender-server-error', 'sender-status', 'sender-ack', 'sender-local-error',
    'receiver-decoded', 'receiver-duplicate', 'receiver-ack-sent',
    'receiver-decode-error', 'manual-phase-marker', 'peer-left', 'peer-rejoined'
  ];
  var allowedFields = [
    'chunkId', 'seq', 'attempt', 'size', 'durationMs', 'mimeType',
    'reason', 'state', 'phase', 'direction'
  ];
  var startedAt = Date.now();
  var session = {
    id: 'avc-transfer-' + startedAt.toString(36) + '-' + Math.random().toString(36).slice(2, 8),
    startedAt: startedAt,
    userAgent: navigator.userAgent,
    protocol: 'avc-transfer-diagnostics-v1'
  };
  var events = [];

  function record(type, details) {
    if (allowedTypes.indexOf(type) === -1) return false;
    details = details || {};
    var t = Date.now();
    var event = { type: type, t: t, iso: new Date(t).toISOString() };
    allowedFields.forEach(function (key) {
      var value = details[key];
      if (typeof value === 'string') event[key] = value.slice(0, 160);
      else if (typeof value === 'number' && Number.isFinite(value)) event[key] = value;
    });
    events.push(event);
    return true;
  }

  function download() {
    var payload = { session: session, events: events.slice() };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    var stamp = new Date().toISOString().replace(/[:.]/g, '-');
    link.href = url;
    link.download = 'avc-transfer-diagnostics-' + stamp + '.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    return true;
  }

  function getSummary() {
    return { session: session, eventCount: events.length };
  }

  AVC.transferLog = { record: record, download: download, getSummary: getSummary };
})();
