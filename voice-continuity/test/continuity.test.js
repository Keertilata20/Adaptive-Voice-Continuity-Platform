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
  const context = { window, AVC: window.AVC, MediaRecorder: FakeMediaRecorder,
    MediaStream: FakeMediaStream, Promise, Blob, Date, Math, setTimeout, clearTimeout };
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
  await service.enqueue(chunk, { id: 'c'.repeat(64), callId: 'call-1', senderName: 'A', recipientName: 'B' });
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
