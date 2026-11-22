'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const clientDir = path.join(__dirname, '..', 'client');

function loadHandoff(options) {
  const context = { window: {}, Promise };
  context.window = context; context.AVC = {};
  vm.runInNewContext(fs.readFileSync(path.join(clientDir, 'handoff.js'), 'utf8'), context, { filename: 'handoff.js' });
  return context.AVC.handoff.create(options);
}

test('handoff waits for recorder finalization before restoring the live microphone', async () => {
  const order = [];
  let releaseFinalize;
  const finalization = new Promise(resolve => { releaseFinalize = resolve; });
  const sender = { replaceTrack: track => { order.push(track ? 'live-track-restored' : 'live-track-paused'); return Promise.resolve(); } };
  const handoff = loadHandoff({
    beforeApply: (to, from) => { if (from === 'ASYNC' && to === 'LIVE') { order.push('finalize-started'); return finalization; } },
    onApplied: mode => order.push('applied-' + mode)
  });
  handoff.attach({ sender, micTrack: { readyState: 'live' } });
  await handoff.setPolicyMode('ASYNC', 'real');
  const recovery = handoff.setPolicyMode('LIVE', 'real');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order.slice(-1), ['finalize-started']);
  assert.equal(handoff.getState().appliedMode, 'ASYNC');
  releaseFinalize();
  assert.equal(await recovery, true);
  assert.deepEqual(order.slice(-3), ['finalize-started', 'live-track-restored', 'applied-LIVE']);
});

test('LIVE recovery waits for an ASYNC recorder chunk to persist before restoring the microphone', async () => {
  const context = { window: {}, AVC: {}, Promise, Blob, Math, setTimeout, clearTimeout };
  context.window = context;
  class FakeMediaStream { constructor(tracks) { this.tracks = tracks; } }
  class FakeMediaRecorder {
    constructor(stream, options) { this.mimeType = options.mimeType; this.state = 'inactive'; }
    static isTypeSupported() { return true; }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.ondataavailable({ data: new Blob(['durable voice'], { type: this.mimeType }) }); this.onstop(); }
  }
  context.MediaStream = context.window.MediaStream = FakeMediaStream;
  context.MediaRecorder = context.window.MediaRecorder = FakeMediaRecorder;
  let clock = 1000;
  context.Date = { now: () => (clock += 1000) };
  for (const file of ['async-recorder.js', 'handoff.js']) {
    vm.runInNewContext(fs.readFileSync(path.join(clientDir, file), 'utf8'), context, { filename: file });
  }
  const order = [];
  const handoffEvents = [];
  let releaseSave;
  const save = new Promise(resolve => { releaseSave = resolve; });
  const recorder = context.AVC.asyncRecorder.create({ chunkMs: 10000,
    onChunk: () => { order.push('chunk-persist-start'); return save.then(() => order.push('chunk-persisted')); } });
  const micTrack = { id: 'mic-track-1', readyState: 'live' };
  const handoff = context.AVC.handoff.create({
    onEvent: (type, details) => handoffEvents.push({ type, details }),
    beforeApply: (to, from) => to === 'LIVE' && from === 'ASYNC' ? new Promise((resolve, reject) => {
      recorder.stop(error => error ? reject(error) : resolve());
    }) : Promise.resolve(),
    onApplied: mode => {
      order.push('applied-' + mode);
      if (mode === 'ASYNC') assert.equal(recorder.start({ getAudioTracks: () => [micTrack] }), true);
    }
  });
  handoff.attach({ sender: { replaceTrack: track => { order.push(track ? 'mic-restored' : 'mic-paused'); return Promise.resolve(); } }, micTrack });
  await handoff.setPolicyMode('ASYNC', 'real');
  const recovery = handoff.setPolicyMode('LIVE', 'real');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(handoff.getState().appliedMode, 'ASYNC');
  assert.equal(order.includes('mic-restored'), false);
  releaseSave();
  assert.equal(await recovery, true);
  assert.ok(order.indexOf('chunk-persisted') < order.indexOf('mic-restored'));
  assert.equal(handoff.getState().appliedMode, 'LIVE');
  assert.deepEqual(handoffEvents.filter(event => event.type === 'replaceTrack-start').map(event => event.details.mode), ['ASYNC', 'LIVE']);
  assert.equal(handoffEvents.find(event => event.type === 'replaceTrack-start' && event.details.mode === 'ASYNC').details.trackId, null);
  assert.equal(handoffEvents.find(event => event.type === 'replaceTrack-start' && event.details.mode === 'LIVE').details.trackId, micTrack.id);
  assert.ok(handoffEvents.every(event => !event.type.startsWith('replaceTrack-') || Number.isFinite(event.details.at)));
});

test('handoff failure preserves the last applied mode and reports its recovery hook', async () => {
  const failures = [];
  const handoff = loadHandoff({ onFailure: (to, applied, error) => failures.push({ to, applied, error: error.message }) });
  handoff.attach({ sender: { replaceTrack: () => Promise.reject(new Error('track operation failed')) }, micTrack: { readyState: 'live' } });
  assert.equal(await handoff.setPolicyMode('ASYNC', 'real'), false);
  assert.equal(handoff.getState().appliedMode, 'LIVE');
  assert.deepEqual(failures, [{ to: 'ASYNC', applied: 'LIVE', error: 'track operation failed' }]);
});

test('MediaRecorder final chunks wait for durable queue acknowledgement before stop completes', async () => {
  class FakeMediaStream { constructor(tracks) { this.tracks = tracks; } }
  class FakeMediaRecorder {
    constructor(stream, options) { this.stream = stream; this.mimeType = options.mimeType; this.state = 'inactive'; }
    static isTypeSupported() { return true; }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.ondataavailable({ data: new Blob(['encoded voice'], { type: this.mimeType }) });
      this.onstop();
    }
  }
  const window = { AVC: {}, MediaRecorder: FakeMediaRecorder, MediaStream: FakeMediaStream,
    crypto: { randomUUID: () => 'recording-stable-id' } };
  let clock = 1000;
  const context = { window, AVC: window.AVC, MediaRecorder: FakeMediaRecorder,
    MediaStream: FakeMediaStream, Promise, Blob, Date: { now: () => (clock += 1000) }, Math, setTimeout, clearTimeout };
  vm.runInNewContext(fs.readFileSync(path.join(clientDir, 'async-recorder.js'), 'utf8'), context, { filename: 'async-recorder.js' });
  let saveChunk, stopError = undefined;
  const saved = new Promise(resolve => { saveChunk = resolve; });
  const recorder = context.AVC.asyncRecorder.create({ chunkMs: 10000, onChunk: chunk => { assert.equal(chunk.chunkId, 'recording-stable-id-1'); return saved; } });
  assert.equal(recorder.start({ getAudioTracks: () => [{ kind: 'audio', readyState: 'live' }] }), true);
  const stopped = new Promise(resolve => recorder.stop(error => { stopError = error; resolve(); }));
  await Promise.resolve();
  assert.equal(stopError, undefined);
  saveChunk(); await stopped;
  assert.equal(stopError, null);
  assert.equal(recorder.isRecording(), false);
});

test('ASYNC handoff recording finalizes a nonempty paired chunk while the peer is closing', async () => {
  const context = { window: {}, AVC: {} }; context.window = context;
  for (const file of ['continuity-context.js', 'voice-delivery.js', 'async-recorder.js']) {
    vm.runInNewContext(fs.readFileSync(path.join(clientDir, file), 'utf8'), context, { filename: file });
  }
  const conversationId = 'a'.repeat(64);
  const callerAccepted = { id: 'call-accepted-1', conversationId, callerContinuity: true, recipientContinuity: true };
  const recipientAccepted = { id: 'call-accepted-1', conversationId, callerContinuity: true, recipientContinuity: true };
  const callerContext = context.AVC.continuityContext.fromProductCall(callerAccepted);
  const recipientContext = context.AVC.continuityContext.fromProductCall(recipientAccepted);
  assert.equal(callerContext.conversationId, recipientContext.conversationId);
  assert.equal(callerContext.callId, recipientContext.callId);

  const records = new Map();
  const store = { putOutbox: async record => records.set(record.id, record),
    listOutbox: async () => Array.from(records.values()), listInbox: async () => [],
    getOutbox: async id => records.get(id), deleteOutbox: async id => records.delete(id),
    putInbox: async () => {}, getInbox: async () => null, deleteInbox: async () => {} };
  let uploaded = null;
  const fetcher = async (url, init) => {
    uploaded = { url, size: init.body.size, headers: init.headers };
    return { ok: true, status: 201,
      json: async () => ({ message: { state: 'accepted', acceptedAt: Date.now() } }) };
  };
  const delivery = context.AVC.voiceDelivery.create({ store, token: 'device', fetch: fetcher });
  class FakeMediaStream { constructor(tracks) { this.tracks = tracks; } }
  class FakeMediaRecorder {
    constructor(stream, options) { this.stream = stream; this.mimeType = options.mimeType; this.state = 'inactive'; }
    static isTypeSupported() { return true; }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.ondataavailable({ data: new Blob(['actual chunk'], { type: this.mimeType }) }); this.onstop(); }
  }
  context.window.MediaRecorder = FakeMediaRecorder;
  context.window.MediaStream = FakeMediaStream;
  context.window.crypto = { randomUUID: () => 'call-recorder-id' };
  context.MediaRecorder = FakeMediaRecorder;
  context.MediaStream = FakeMediaStream;
  context.setTimeout = setTimeout;
  context.clearTimeout = clearTimeout;
  context.Blob = Blob;
  let clock = 1000;
  context.Date = { now: () => (clock += 1000) };
  let persisted = null;
  const recorderEvents = [];
  const recorder = context.AVC.asyncRecorder.create({ chunkMs: 10000, onChunk: chunk => {
    persisted = delivery.enqueue(chunk, callerContext);
    return persisted;
  }, onEvent: event => recorderEvents.push(event) });
  assert.equal(recorder.start({ getAudioTracks: () => [{ readyState: 'live' }] }), true, JSON.stringify(recorderEvents));
  let microphoneReleased = false;
  const closingPeer = new Promise((resolve, reject) => recorder.stop(error => {
    if (error) return reject(error);
    microphoneReleased = true;
    resolve();
  }));
  await closingPeer;
  assert.equal(microphoneReleased, true, 'media cleanup waits for final chunk persistence');
  assert.equal(records.size, 1);
  await persisted;
  for (let n = 0; n < 40 && records.values().next().value.state !== 'accepted'; n += 1) await new Promise(resolve => setTimeout(resolve, 5));
  const queued = records.values().next().value;
  assert.equal(queued.conversationId, conversationId);
  assert.equal(queued.callId, 'call-accepted-1');
  assert.equal(queued.id, 'call-recorder-id-1');
  assert.equal(queued.seq, 1);
  assert.ok(queued.durationMs > 0);
  assert.ok(queued.size > 0);
  assert.equal(queued.size, queued.blob.size);
  assert.equal(queued.state, 'accepted');
  assert.equal(uploaded.url, '/api/conversations/' + conversationId + '/voice');
  assert.equal(uploaded.size, queued.size);
  assert.equal(uploaded.headers['X-AVCP-Message-ID'], queued.id);
  assert.equal(uploaded.headers['X-AVCP-Seq'], '1');
  assert.equal(uploaded.headers['X-AVCP-Duration-Ms'], String(queued.durationMs));
  assert.equal(uploaded.headers['X-AVCP-Mime-Type'], queued.mimeType);
  delivery.stop();
});

test('empty and zero-duration MediaRecorder chunks are filtered before the queue callback', async () => {
  class FakeMediaStream { constructor(tracks) { this.tracks = tracks; } }
  class FakeMediaRecorder {
    constructor(stream, options) { this.mimeType = options.mimeType; this.state = 'inactive'; }
    static isTypeSupported() { return true; }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.ondataavailable({ data: new Blob(['nonempty'], { type: this.mimeType }) }); this.onstop(); }
  }
  const window = { AVC: {}, MediaRecorder: FakeMediaRecorder, MediaStream: FakeMediaStream,
    crypto: { randomUUID: () => 'zero-duration' } };
  const events = []; let callbacks = 0;
  const context = { window, AVC: window.AVC, MediaRecorder: FakeMediaRecorder, MediaStream: FakeMediaStream,
    Promise, Blob, Date: { now: () => 1000 }, Math, setTimeout, clearTimeout };
  vm.runInNewContext(fs.readFileSync(path.join(clientDir, 'async-recorder.js'), 'utf8'), context);
  const recorder = context.AVC.asyncRecorder.create({ onChunk: () => { callbacks += 1; }, onEvent: event => events.push(event) });
  recorder.start({ getAudioTracks: () => [{ readyState: 'live' }] });
  await new Promise(resolve => recorder.stop(resolve));
  assert.equal(callbacks, 0);
  assert.ok(events.some(event => event.type === 'empty-chunk'));
});

test('a local queue failure is surfaced to recorder stop and leaves the captured blob available for recovery', async () => {
  class FakeMediaStream { constructor(tracks) { this.tracks = tracks; } }
  class FakeMediaRecorder {
    constructor(stream, options) { this.mimeType = options.mimeType; this.state = 'inactive'; }
    static isTypeSupported() { return true; }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.ondataavailable({ data: new Blob(['recoverable audio'], { type: this.mimeType }) }); this.onstop(); }
  }
  const window = { AVC: {}, MediaRecorder: FakeMediaRecorder, MediaStream: FakeMediaStream,
    crypto: { randomUUID: () => 'queue-failure' } };
  let captured = null;
  const context = { window, AVC: window.AVC, MediaRecorder: FakeMediaRecorder, MediaStream: FakeMediaStream,
    Promise, Blob, Date: { now: (() => { let now = 10; return () => (now += 1000); })() }, Math, setTimeout, clearTimeout };
  vm.runInNewContext(fs.readFileSync(path.join(clientDir, 'async-recorder.js'), 'utf8'), context);
  const recorder = context.AVC.asyncRecorder.create({ onChunk: chunk => { captured = chunk.blob; return Promise.reject(new Error('IndexedDB quota exceeded')); } });
  recorder.start({ getAudioTracks: () => [{ readyState: 'live' }] });
  const error = await new Promise(resolve => recorder.stop(resolve));
  assert.equal(error.message, 'IndexedDB quota exceeded');
  assert.ok(captured);
  assert.equal(await captured.text(), 'recoverable audio');
});

test('automatic voice queue persists, retries, then distinguishes accepted from delivered', async () => {
  const context = { window: {}, AVC: {} }; context.window = context;
  vm.runInNewContext(fs.readFileSync(path.join(clientDir, 'voice-delivery.js'), 'utf8'), context, { filename: 'voice-delivery.js' });
  const records = new Map(), inbox = new Map();
  const store = {
    putOutbox: async record => { records.set(record.id, record); },
    getOutbox: async id => records.get(id) || null,
    listOutbox: async () => Array.from(records.values()),
    deleteOutbox: async id => records.delete(id),
    putInbox: async record => inbox.set(record.id, record),
    getInbox: async id => inbox.get(id) || null,
    listInbox: async () => Array.from(inbox.values()),
    deleteInbox: async id => inbox.delete(id)
  };
  let posts = 0, remoteMessages = [];
  function reply(status, data) { return { ok: status >= 200 && status < 300, status, json: async () => data, blob: async () => new Blob() }; }
  const fakeFetch = async (url, init) => {
    if (init && init.method === 'POST') {
      posts += 1;
      if (posts === 1) return reply(503, { error: 'temporary outage' });
      return reply(201, { message: { id: 'recording-1', state: 'accepted', acceptedAt: Date.now() } });
    }
    if (url === '/api/voice/outbox') return reply(200, { messages: remoteMessages });
    if (url === '/api/voice/inbox') return reply(200, { messages: [] });
    throw new Error('Unexpected fetch: ' + url);
  };
  const service = context.AVC.voiceDelivery.create({ store, token: 'device-token', fetch: fakeFetch });
  const chunk = { chunkId: 'recording-1', seq: 1, durationMs: 3000, mimeType: 'audio/webm', size: 4, blob: new Blob(['opus']), tStart: Date.now() };
  await assert.rejects(service.enqueue(chunk, { id: 'c'.repeat(64) }), /valid paired conversation ID/);
  await assert.rejects(service.enqueue(Object.assign({}, chunk, { durationMs: 0 }), { conversationId: 'c'.repeat(64) }), /empty or has invalid metadata/);
  assert.equal(records.size, 0);
  await service.enqueue(chunk, { conversationId: 'c'.repeat(64), callId: 'call-1', senderName: 'A', recipientName: 'B' });
  for (let n = 0; n < 80 && records.get('recording-1').attempts !== 1; n += 1) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(records.get('recording-1').state, 'queued');
  assert.equal(records.get('recording-1').attempts, 1);
  assert.ok(records.get('recording-1').nextAttemptAt > Date.now());
  await service.retry('recording-1');
  assert.equal(records.get('recording-1').state, 'accepted');
  assert.equal(records.get('recording-1').attempts, 1);
  remoteMessages = [{ id: 'recording-1', state: 'delivered', acceptedAt: Date.now() - 100, deliveredAt: Date.now() }];
  await service.syncOutbox();
  assert.equal(records.get('recording-1').state, 'delivered');
  service.stop();
});

test('recipient saves an incoming message before acknowledging it and deduplicates later inbox syncs', async () => {
  const context = { window: {}, AVC: {} }; context.window = context;
  vm.runInNewContext(fs.readFileSync(path.join(clientDir, 'voice-delivery.js'), 'utf8'), context, { filename: 'voice-delivery.js' });
  const inbox = new Map();
  const order = [];
  const store = { listOutbox: async () => [], listInbox: async () => Array.from(inbox.values()),
    getInbox: async id => inbox.get(id) || null, putInbox: async record => { order.push('saved-locally'); inbox.set(record.id, record); },
    deleteOutbox: async () => {}, deleteInbox: async id => inbox.delete(id), putOutbox: async () => {}, getOutbox: async () => null };
  const remote = { id: 'incoming-1', conversationId: 'd'.repeat(64), senderId: 'peer', seq: 1,
    durationMs: 3000, mimeType: 'audio/webm', size: 4, state: 'accepted', acceptedAt: Date.now(),
    otherUser: { displayName: 'Peer' } };
  let downloads = 0, acknowledgements = 0;
  const fetcher = async (url, init) => {
    if (url === '/api/voice/outbox') return { ok: true, json: async () => ({ messages: [] }) };
    if (url === '/api/voice/inbox') return { ok: true, json: async () => ({ messages: [remote] }) };
    if (url.endsWith('/audio')) { downloads += 1; order.push('downloaded'); return { ok: true, blob: async () => new Blob(['voice']) }; }
    if (url.endsWith('/delivered')) { acknowledgements += 1; order.push('acknowledged'); return { ok: true, json: async () => ({ message: { deliveredAt: Date.now() } }) }; }
    throw new Error('Unexpected fetch: ' + url);
  };
  const service = context.AVC.voiceDelivery.create({ store, token: 'recipient-token', fetch: fetcher });
  await service.syncInbox();
  assert.equal(inbox.get('incoming-1').state, 'delivered');
  assert.equal(downloads, 1);
  assert.equal(acknowledgements, 1);
  assert.deepEqual(order.slice(0, 3), ['downloaded', 'saved-locally', 'acknowledged']);
  assert.equal(order.filter(item => item === 'downloaded').length, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(inbox.get('incoming-1'), 'playedAt'), false);
  await service.syncInbox();
  assert.equal(downloads, 1);
  assert.equal(acknowledgements, 1);
  service.stop();
});

test('sender history restores from the authenticated server outbox after local queue storage is cleared', async () => {
  const context = { window: {}, AVC: {} }; context.window = context;
  vm.runInNewContext(fs.readFileSync(path.join(clientDir, 'voice-delivery.js'), 'utf8'), context, { filename: 'voice-delivery.js' });
  const records = new Map();
  const store = { listOutbox: async () => Array.from(records.values()), putOutbox: async record => records.set(record.id, record),
    getOutbox: async id => records.get(id) || null, listInbox: async () => [], getInbox: async () => null,
    putInbox: async () => {}, deleteOutbox: async id => records.delete(id), deleteInbox: async () => {} };
  const remote = { id: 'restored-message-1', conversationId: 'e'.repeat(64), seq: 2, durationMs: 2400,
    mimeType: 'audio/webm', size: 5, state: 'delivered', acceptedAt: Date.now() - 2000,
    deliveredAt: Date.now() - 1000, expiresAt: Date.now() + 86400000, otherUser: { displayName: 'Sam' } };
  let audioDownloads = 0;
  const fetcher = async url => {
    if (url === '/api/voice/outbox') return { ok: true, json: async () => ({ messages: [remote] }) };
    if (url === '/api/voice/messages/restored-message-1/audio') { audioDownloads += 1; return { ok: true, blob: async () => new Blob(['audio']) }; }
    throw new Error('Unexpected fetch: ' + url);
  };
  const service = context.AVC.voiceDelivery.create({ store, token: 'sender-token', fetch: fetcher });
  await service.syncOutbox();
  const restored = records.get(remote.id);
  assert.equal(audioDownloads, 1);
  assert.equal(restored.state, 'delivered');
  assert.equal(restored.conversationId, remote.conversationId);
  assert.equal(restored.recipientName, 'Sam');
  assert.equal(restored.blob.size, 5);
  service.stop();
});
