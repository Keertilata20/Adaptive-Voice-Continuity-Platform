// Low-rate, unordered, zero-retransmit data-channel probes. Each peer
// measures the path in its own sending direction, including while audio is off.
(function () {
  'use strict';

  var AVC = (window.AVC = window.AVC || {});
  var INTERVAL_MS = 200;
  var TIMEOUT_MS = 1000;
  var WINDOW = 25;
  var LABEL = 'avc-probe';

  function median(values) {
    if (!values.length) return null;
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    var middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  function create(options) {
    options = options || {};
    var channel = null;
    var timer = null;
    var stopped = false;
    var seq = 0;
    var sent = [];
    var sentBySeq = Object.create(null);
    var received = Object.create(null);
    var highestReceived = -1;
    var echoSamples = [];
    var latestLoss25 = null;
    var latestLoss5 = null;
    var latestLossHi = -1;
    var latestRtt = null;
    var lastEchoAt = null;
    var openedAt = null;

    function emit(message) {
      if (options.onEvent) options.onEvent(message);
    }

    function currentTime() { return performance.now(); }

    function pruneReceived() {
      var floor = Math.max(0, highestReceived - WINDOW + 1);
      Object.keys(received).forEach(function (key) {
        if (Number(key) < floor) delete received[key];
      });
    }

    function receiptCount(width) {
      if (highestReceived < 0) return 0;
      var floor = Math.max(0, highestReceived - width + 1);
      var count = 0;
      for (var n = floor; n <= highestReceived; n++) {
        if (received[n]) count++;
      }
      return count;
    }

    function sendPing() {
      if (stopped || !channel || channel.readyState !== 'open') return;
      var t = currentTime();
      var row = { seq: seq, sentAt: t, echoed: false, timedOut: false };
      sent.push(row);
      sentBySeq[seq] = row;
      if (sent.length > WINDOW) {
        var old = sent.shift();
        delete sentBySeq[old.seq];
      }

      try {
        channel.send(JSON.stringify({ k: 'p', s: seq, t: t }));
        seq++;
      } catch (err) {
        sent.pop();
        delete sentBySeq[row.seq];
        emit('probe send error: ' + err.message);
      }
    }

    function handlePing(msg) {
      if (typeof msg.s !== 'number' || msg.s < 0 || Math.floor(msg.s) !== msg.s ||
          typeof msg.t !== 'number') return;
      if (msg.s > highestReceived) highestReceived = msg.s;
      if (highestReceived - msg.s < WINDOW) received[msg.s] = true;
      pruneReceived();

      var rx25 = receiptCount(WINDOW);
      var rx5 = receiptCount(5);
      try {
        channel.send(JSON.stringify({ k: 'r', s: msg.s, t: msg.t, hi: highestReceived,
          rx: rx25, rx5: rx5 }));
      } catch (err) {
        emit('probe echo error: ' + err.message);
      }
    }

    function handleEcho(msg) {
      if (typeof msg.s !== 'number' || typeof msg.t !== 'number' ||
          typeof msg.hi !== 'number' || typeof msg.rx !== 'number' || typeof msg.rx5 !== 'number') return;
      var row = sentBySeq[msg.s];
      if (!row || row.echoed) return;
      var rtt = Math.max(0, currentTime() - row.sentAt);
      row.echoed = true;
      latestRtt = rtt;
      lastEchoAt = Date.now();

      var expected25 = Math.min(WINDOW, Math.max(0, msg.hi + 1));
      var expected5 = Math.min(5, Math.max(0, msg.hi + 1));
      if (msg.hi >= latestLossHi) {
        latestLossHi = msg.hi;
        latestLoss25 = expected25 ? 1 - Math.min(expected25, msg.rx) / expected25 : null;
        latestLoss5 = expected5 ? 1 - Math.min(expected5, msg.rx5) / expected5 : null;
      }
      echoSamples.push({ seq: msg.s, rttMs: rtt });
      if (echoSamples.length > WINDOW) echoSamples.shift();
    }

    function handleMessage(event) {
      var msg;
      try { msg = JSON.parse(event.data); } catch (err) { return; }
      if (!msg || (msg.k !== 'p' && msg.k !== 'r')) return;
      if (msg.k === 'p') handlePing(msg);
      else handleEcho(msg);
    }

    function onOpen() {
      if (stopped) return;
      clearInterval(timer);
      if (openedAt === null) openedAt = Date.now();
      emit('probe channel open (' + INTERVAL_MS + ' ms interval)');
      sendPing();
      timer = setInterval(sendPing, INTERVAL_MS);
    }

    function attach(dataChannel) {
      if (stopped || !dataChannel || dataChannel.label !== LABEL) return false;
      if (channel && channel !== dataChannel) return false;
      channel = dataChannel;
      channel.onmessage = handleMessage;
      channel.onopen = onOpen;
      channel.onclose = function () {
        clearInterval(timer);
        timer = null;
        emit('probe channel closed');
      };
      channel.onerror = function () { emit('probe channel error'); };
      if (channel.readyState === 'open') onOpen();
      return true;
    }

    function getStats() {
      var now = Date.now();
      sent.forEach(function (row) {
        if (!row.echoed && !row.timedOut && currentTime() - row.sentAt >= TIMEOUT_MS) {
          row.timedOut = true;
        }
      });
      var timedOut = sent.filter(function (row) { return row.timedOut; }).length;
      var orderedSamples = echoSamples.slice().sort(function (a, b) { return a.seq - b.seq; });
      var rtts = orderedSamples.map(function (sample) { return sample.rttMs; });
      var changes = [];
      for (var i = 1; i < rtts.length; i++) changes.push(Math.abs(rtts[i] - rtts[i - 1]));

      return {
        open: !!(channel && channel.readyState === 'open'),
        rttMs: latestRtt,
        rttMedianMs: median(rtts),
        lossFwd: latestLoss25,
        lossFwdShort: latestLoss5,
        lossRoundTrip: sent.length ? timedOut / sent.length : null,
        jitterMs: median(changes),
        sinceEchoMs: lastEchoAt === null
          ? (openedAt === null ? null : now - openedAt)
          : now - lastEchoAt
      };
    }

    function stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      timer = null;
      if (channel) {
        channel.onmessage = null;
        channel.onopen = null;
        channel.onclose = null;
        channel.onerror = null;
        if (channel.readyState === 'open' || channel.readyState === 'connecting') channel.close();
      }
      channel = null;
    }

    return { attach: attach, getStats: getStats, stop: stop };
  }

  function createOffererChannel(pc) {
    return pc.createDataChannel(LABEL, { ordered: false, maxRetransmits: 0 });
  }

  AVC.probe = { create: create, createOffererChannel: createOffererChannel, LABEL: LABEL };
})();
