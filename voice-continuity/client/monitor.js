// client/monitor.js
// Phase 2a step 1: Network Quality Monitor. MEASUREMENT ONLY.
// No thresholds, no decisions, no policy knowledge. Emits networkStats v1.
// Plain <script>; exposes window.AVC.monitor.

(function () {
  'use strict';

  var AVC = (window.AVC = window.AVC || {});

  var CFG = {
    TICK_MS: 1000,
    // Same-Wi-Fi verification showed RTCP advances every ~3-7 s on both
    // browser/browser and browser/Android. Keep a 3 s margin over that
    // observed maximum; revisit under shaped/degraded network conditions.
    RTCP_FRESH_MS: 10000,
    // Tested Chrome desktop/Android getStats() values are already 0..1.
    // If another browser returns 0..255, set this to 256. This is the ONLY place
    // that knows the browser-specific scale.
    FRACTION_LOST_SCALE: 1,
    ROW_BUFFER: 120,      // per-tick rows kept for the VERIFY report
    CADENCE_BUFFER: 40,   // RTCP advance intervals kept
    EVENT_BUFFER: 200
  };

  var st = null; // state of the current (or last) monitored connection

  // ---------- small helpers ----------

  function num(x) { return (typeof x === 'number' && isFinite(x)) ? x : null; }
  function secToMs(x) { var n = num(x); return n === null ? null : n * 1000; }

  function plain(rep) {
    if (!rep) return null;
    var o = {};
    for (var k in rep) { o[k] = rep[k]; }
    return o;
  }

  function median(arr) {
    if (!arr.length) return null;
    var a = arr.slice().sort(function (x, y) { return x - y; });
    var m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }

  function deepFreeze(o) {
    Object.keys(o).forEach(function (k) {
      if (o[k] && typeof o[k] === 'object') deepFreeze(o[k]);
    });
    return Object.freeze(o);
  }

  function findBad(o, path, out) {
    Object.keys(o).forEach(function (k) {
      var v = o[k];
      var p = path ? path + '.' + k : k;
      if (v === undefined || (typeof v === 'number' && !isFinite(v))) out.push(p);
      else if (v && typeof v === 'object') findBad(v, p, out);
    });
    return out;
  }

  // The ONE place fractionLost is normalised to 0..1.
  function normaliseFractionLost(raw) {
    if (typeof raw !== 'number' || !isFinite(raw)) return null;
    var v = raw / CFG.FRACTION_LOST_SCALE;
    if (v < 0) v = 0;
    if (v > 1) v = 1;
    return v;
  }

  // ---------- state + events ----------

  function newState(pc, opts) {
    return {
      pc: pc,
      getSignalingUp: opts.getSignalingUp || function () { return false; },
      getProbeStats: opts.getProbeStats || function () {
        return { open: false, rttMs: null, rttMedianMs: null, lossFwd: null,
          lossFwdShort: null, lossRoundTrip: null, jitterMs: null, sinceEchoMs: null };
      },
      onSample: opts.onSample || null,
      onEvent: opts.onEvent || null,
      timer: null,
      inFlight: false,
      stopped: false,
      skipped: 0,
      tick: 0,
      startedAt: Date.now(),
      lastPollT: null,
      sendMode: 'LIVE',
      modeChangedAt: Date.now(),
      prevIn: null,
      scaleWarned: false,
      firstRaw: null,
      lastRaw: null,
      rtcp: {
        present: false, everSeen: false, sig: null, lastAdvanceT: null,
        wasFresh: null, cadence: [], lastInterval: null
      },
      rows: [],
      events: []
    };
  }

  // note(): into the report only. event(): report + page log.
  function note(msg) {
    if (!st) return;
    st.events.push(new Date().toISOString() + ' tick ' + st.tick + ': ' + msg);
    if (st.events.length > CFG.EVENT_BUFFER) st.events.shift();
  }

  function event(msg) {
    note(msg);
    if (st && st.onEvent) {
      try { st.onEvent('monitor: ' + msg); } catch (e) { /* ignore UI errors */ }
    }
  }

  // ---------- reading getStats ----------

  function readReport(report) {
    var byId = {};
    var out = { inbound: null, remoteIn: null, outbound: null, pair: null };
    var transports = [];
    var pairs = [];

    report.forEach(function (rep) {
      byId[rep.id] = rep;
      var kind = rep.kind || rep.mediaType;
      if (rep.type === 'inbound-rtp' && kind === 'audio') out.inbound = rep;
      else if (rep.type === 'remote-inbound-rtp' && kind === 'audio') out.remoteIn = rep;
      else if (rep.type === 'outbound-rtp' && kind === 'audio') out.outbound = rep;
      else if (rep.type === 'transport') transports.push(rep);
      else if (rep.type === 'candidate-pair') pairs.push(rep);
    });

    transports.forEach(function (tr) {
      if (!out.pair && tr.selectedCandidatePairId) out.pair = byId[tr.selectedCandidatePairId] || null;
    });
    if (!out.pair) {
      pairs.forEach(function (p) {
        if (!out.pair && p.nominated && p.state === 'succeeded') out.pair = p;
      });
    }
    return out;
  }

  function setFresh(fresh, ageMs) {
    var s = st.rtcp;
    if (s.wasFresh !== fresh) {
      if (s.wasFresh !== null) {
        event('RTCP freshness ' + (s.wasFresh ? 'FRESH' : 'stale') + ' -> ' + (fresh ? 'FRESH' : 'STALE') +
          (typeof ageMs === 'number' ? ' (age ' + ageMs + ' ms)' : ''));
      }
      s.wasFresh = fresh;
    }
  }

  // rtcp section = the PEER's view of my outgoing audio (remote-inbound-rtp)
  function buildRtcp(now, rii) {
    var s = st.rtcp;
    var empty = { available: false, fresh: false, ageMs: null, fractionLost: null,
                  rttMs: null, jitterMs: null, packetsLost: null };

    if (!rii) {
      if (s.present) { event('remote-inbound-rtp no longer in stats'); s.present = false; }
      setFresh(false, null);
      return empty;
    }

    st.lastRaw = plain(rii);
    if (!st.firstRaw) st.firstRaw = st.lastRaw;

    if (!s.present) {
      event('remote-inbound-rtp ' + (s.everSeen ? 'is back' : 'first seen ' +
        Math.round((now - st.startedAt) / 1000) + ' s after monitor start') +
        '. RAW ' + JSON.stringify(st.lastRaw));
      s.present = true;
      s.everSeen = true;
    }

    // Freshness (design 3d): do NOT trust the report timestamp. A report counts
    // as new only if one of its counters advanced since the previous poll.
    var sig = [num(rii.roundTripTimeMeasurements), num(rii.totalRoundTripTime),
               num(rii.packetsLost), num(rii.packetsReceived)].join('|');
    var advanced = (s.sig === null) || (sig !== s.sig);
    if (advanced) {
      if (s.lastAdvanceT !== null && s.sig !== null) {
        var iv = now - s.lastAdvanceT;
        s.cadence.push(iv);
        if (s.cadence.length > CFG.CADENCE_BUFFER) s.cadence.shift();
        s.lastInterval = iv;
        event('RTCP advance (+' + iv + ' ms): raw fractionLost=' + rii.fractionLost +
          ' roundTripTime=' + rii.roundTripTime + ' s measurements=' + rii.roundTripTimeMeasurements +
          ' packetsLost=' + rii.packetsLost);
      }
      s.sig = sig;
      s.lastAdvanceT = now;
    }

    var ageMs = now - s.lastAdvanceT;
    var fresh = ageMs <= CFG.RTCP_FRESH_MS;
    setFresh(fresh, ageMs);

    var rawFL = num(rii.fractionLost);
    if (rawFL !== null && rawFL > 1 && CFG.FRACTION_LOST_SCALE === 1 && !st.scaleWarned) {
      st.scaleWarned = true;
      event('WARNING raw fractionLost=' + rawFL + ' is > 1 but FRACTION_LOST_SCALE=1. ' +
        'The 0..255 scale is likely: set FRACTION_LOST_SCALE to 256 in monitor.js.');
    }

    return {
      available: true,
      fresh: fresh,
      ageMs: ageMs,
      fractionLost: normaliseFractionLost(rawFL),
      rttMs: secToMs(rii.roundTripTime),
      jitterMs: secToMs(rii.jitter),
      packetsLost: num(rii.packetsLost)
    };
  }

  // inbound section = my inbound from the peer (other direction). Loss from DELTAS.
  function buildInbound(inb) {
    if (!inb) {
      st.prevIn = null;
      return { available: false, fractionLost: null, jitterMs: null, packetsReceivedDelta: null };
    }
    var recv = num(inb.packetsReceived);
    var lost = num(inb.packetsLost);
    var out = { available: true, fractionLost: null, jitterMs: secToMs(inb.jitter), packetsReceivedDelta: null };

    var p = st.prevIn;
    if (p && recv !== null && lost !== null && p.recv !== null && p.lost !== null) {
      var dRecv = Math.max(0, recv - p.recv);
      var dLost = Math.max(0, lost - p.lost);
      var total = dRecv + dLost;
      out.packetsReceivedDelta = dRecv;
      out.fractionLost = total > 0 ? dLost / total : null; // null = no packets in the interval
    }
    st.prevIn = { recv: recv, lost: lost };
    return out;
  }

  // ---------- one sample ----------

  function buildSample(report, now) {
    var r = readReport(report);
    var dtMs = st.lastPollT === null ? null : now - st.lastPollT;
    st.lastPollT = now;
    st.tick++;

    var rtcp = buildRtcp(now, r.remoteIn);
    var inbound = buildInbound(r.inbound);
    var pair = r.pair;
    var probe;
    try {
      probe = st.getProbeStats();
    } catch (err) {
      event('probe stats error: ' + err.message);
      probe = null;
    }
    if (!probe) {
      probe = { open: false, rttMs: null, rttMedianMs: null, lossFwd: null,
        lossFwdShort: null, lossRoundTrip: null, jitterMs: null, sinceEchoMs: null };
    }

    var stats = {
      v: 1,
      t: now,
      tick: st.tick,
      sendMode: st.sendMode,
      msInMode: now - st.modeChangedAt,
      conn: {
        connState: st.pc.connectionState || null,
        iceState: st.pc.iceConnectionState || null,
        signalingUp: !!st.getSignalingUp()
      },
      probe: {
        open: !!probe.open,
        rttMs: num(probe.rttMs),
        rttMedianMs: num(probe.rttMedianMs),
        lossFwd: num(probe.lossFwd),
        lossFwdShort: num(probe.lossFwdShort),
        lossRoundTrip: num(probe.lossRoundTrip),
        jitterMs: num(probe.jitterMs),
        sinceEchoMs: num(probe.sinceEchoMs)
      },
      rtcp: rtcp,
      inbound: inbound,
      ice: {
        currentRttMs: secToMs(pair && pair.currentRoundTripTime),
        availableOutgoingKbps: pair && num(pair.availableOutgoingBitrate) !== null
          ? pair.availableOutgoingBitrate / 1000 : null
      }
    };

    var bad = findBad(stats, '', []);
    var warnings = bad.length ? ['contract: undefined/NaN at ' + bad.join(', ')] : [];

    var rii = r.remoteIn;
    var sent = r.outbound ? num(r.outbound.packetsSent) : null;
    st.rows.push({
      tick: st.tick,
      tSec: Math.round((now - st.startedAt) / 100) / 10,
      sent: sent,
      rawFL: rii ? rii.fractionLost : null,
      rawRtt: rii ? rii.roundTripTime : null,
      meas: rii ? rii.roundTripTimeMeasurements : null,
      rLost: rii ? rii.packetsLost : null,
      probeOpen: stats.probe.open,
      probeRtt: stats.probe.rttMs,
      probeLoss: stats.probe.lossFwd,
      probeLoss5: stats.probe.lossFwdShort,
      probeAge: stats.probe.sinceEchoMs,
      fresh: rtcp.fresh,
      ageMs: rtcp.ageMs,
      inLoss: inbound.fractionLost === null ? null : Math.round(inbound.fractionLost * 1000) / 1000,
      inRecv: inbound.packetsReceivedDelta
    });
    if (st.rows.length > CFG.ROW_BUFFER) st.rows.shift();

    var debug = {
      dtMs: dtMs,
      skippedTicks: st.skipped,
      outbound: {
        packetsSent: sent,
        bytesSent: r.outbound ? num(r.outbound.bytesSent) : null
      },
      rawRemoteInbound: rii ? plain(rii) : null,
      probe: probe,
      rtcpLastIntervalMs: st.rtcp.lastInterval,
      rtcpMedianIntervalMs: median(st.rtcp.cadence),
      warnings: warnings
    };

    return { stats: deepFreeze(stats), debug: debug };
  }

  async function poll() {
    var mine = st;
    if (!mine || mine.stopped) return;
    if (mine.inFlight) { mine.skipped++; return; }
    mine.inFlight = true;
    try {
      var report = await mine.pc.getStats();
      if (st !== mine || mine.stopped) return;
      var out = buildSample(report, Date.now());
      if (mine.onSample) mine.onSample(out.stats, out.debug);
    } catch (err) {
      event('sample error: ' + err.message);
    } finally {
      mine.inFlight = false;
    }
  }

  // ---------- public API ----------

  // Returns true if a new monitor was started, false if already running on this pc.
  function start(pc, opts) {
    if (st && !st.stopped && st.pc === pc) return false;
    stop();
    st = newState(pc, opts || {});
    st.timer = setInterval(poll, CFG.TICK_MS);
    poll();
    return true;
  }

  function stop() {
    if (!st || st.stopped) return;
    clearInterval(st.timer);
    st.timer = null;
    st.stopped = true;
  }

  // For step 3. The mode controller will call this. Nothing calls it in step 1.
  function setSendMode(mode) {
    if (mode !== 'LIVE' && mode !== 'ASYNC') return;
    if (!st || st.sendMode === mode) return;
    st.sendMode = mode;
    st.modeChangedAt = Date.now();
  }

  function isRunning() { return !!(st && !st.stopped); }

  function pad(v, n) {
    return String(v === null || v === undefined ? '-' : v).padEnd(n);
  }

  function buildVerifyReport() {
    if (!st) return 'Monitor has not run yet (join a call and wait for "Live call connected").';
    var L = [];
    var cad = st.rtcp.cadence;
    L.push('AVC VERIFY REPORT - monitor contract v1 (phase 2a step 1)');
    L.push('generated: ' + new Date().toISOString() + (st.stopped ? '   (monitor stopped)' : ''));
    L.push('userAgent: ' + navigator.userAgent);
    L.push('CFG: ' + JSON.stringify(CFG));
    L.push('ticks emitted: ' + st.tick + '   skipped overlapping ticks: ' + st.skipped);
    L.push('');
    L.push('[V1] first remote-inbound-rtp RAW:');
    L.push(st.firstRaw ? JSON.stringify(st.firstRaw) : 'never seen');
    L.push('[V1] latest remote-inbound-rtp RAW:');
    L.push(st.lastRaw ? JSON.stringify(st.lastRaw) : 'never seen');
    L.push('[V1] RTCP advance intervals in ms (resolution ~' + CFG.TICK_MS + ' ms), oldest first:');
    L.push(cad.length ? cad.join(', ') +
      '   | min ' + Math.min.apply(null, cad) + ' / median ' + median(cad) + ' / max ' + Math.max.apply(null, cad)
      : 'none yet');
    L.push('');
    L.push('[V2/V4] events (newest last):');
    st.events.forEach(function (e) { L.push(e); });
    L.push('');
    L.push('per-tick rows (oldest first). raw* = unmodified remote-inbound-rtp values; sent = my outbound packetsSent:');
    L.push(pad('tick', 6) + pad('t(s)', 8) + pad('sent', 8) + pad('rawFL', 8) + pad('rawRtt(s)', 11) +
      pad('meas', 6) + pad('rLost', 7) + pad('probe', 7) + pad('pRtt', 8) + pad('pLoss', 8) +
      pad('pLoss5', 8) + pad('pAge', 8) + pad('fresh', 7) + pad('ageMs', 7) + pad('inLoss', 8) + pad('inRecv', 7));
    st.rows.forEach(function (w) {
      L.push(pad(w.tick, 6) + pad(w.tSec, 8) + pad(w.sent, 8) + pad(w.rawFL, 8) + pad(w.rawRtt, 11) +
        pad(w.meas, 6) + pad(w.rLost, 7) + pad(w.probeOpen, 7) + pad(w.probeRtt, 8) +
        pad(w.probeLoss, 8) + pad(w.probeLoss5, 8) + pad(w.probeAge, 8) + pad(w.fresh, 7) +
        pad(w.ageMs, 7) + pad(w.inLoss, 8) + pad(w.inRecv, 7));
    });
    return L.join('\n');
  }

  AVC.monitor = {
    CFG: CFG,
    start: start,
    stop: stop,
    setSendMode: setSendMode,
    note: note,
    isRunning: isRunning,
    buildVerifyReport: buildVerifyReport
  };
})();
