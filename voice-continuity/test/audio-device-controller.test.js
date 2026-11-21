'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const clientDir = path.join(__dirname, '..', 'client');

function loadController() {
  const context = { window: {}, Promise };
  context.window = context; context.AVC = {};
  vm.runInNewContext(fs.readFileSync(path.join(clientDir, 'audio-device-controller.js'), 'utf8'), context,
    { filename: 'audio-device-controller.js' });
  return context.AVC.audioDeviceController;
}
function fakeStorage() {
  const values = new Map();
  return { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) };
}
function track(id) {
  return { id, kind: 'audio', readyState: 'live', enabled: true, stopped: false,
    stop() { this.stopped = true; this.readyState = 'ended'; }, getSettings() { return {}; } };
}

test('microphone and processing changes reuse the sender and persist device preferences', async () => {
  const create = loadController();
  const oldTrack = track('old');
  const oldStream = { getAudioTracks: () => [oldTrack], getTracks: () => [oldTrack] };
  let currentStream = oldStream, replacementCount = 0, capturedConstraints = [];
  const nextTracks = [];
  const storage = fakeStorage();
  const mediaDevices = { getSupportedConstraints: () => ({ echoCancellation: true, noiseSuppression: true, autoGainControl: true }),
    enumerateDevices: () => Promise.resolve([{ kind: 'audioinput', deviceId: 'mic-2', label: 'USB microphone' }]),
    getUserMedia: constraints => { capturedConstraints.push(constraints); const nextTrack = track('new-' + capturedConstraints.length); nextTracks.push(nextTrack);
      return Promise.resolve({ getAudioTracks: () => [nextTrack], getTracks: () => [nextTrack] }); } };
  const controller = create.create({ mediaDevices, storage,
    getState: () => ({ stream: currentStream, hasCall: true, appliedMode: 'LIVE', transitionPending: false, recording: false }),
    replaceInput: (stream, newTrack) => { replacementCount += 1; assert.equal(stream.getAudioTracks()[0], newTrack);
      currentStream.getTracks().forEach(item => item.stop()); currentStream = stream; return Promise.resolve(); } });
  await controller.selectInput('mic-2');
  await controller.setProcessing('echoCancellation', false);
  assert.equal(replacementCount, 2, 'each switch replaces the one current sender track');
  assert.equal(capturedConstraints[0].audio.deviceId.exact, 'mic-2');
  assert.equal(capturedConstraints[1].audio.deviceId.exact, 'mic-2');
  assert.equal(capturedConstraints[1].audio.echoCancellation, false);
  assert.equal(controller.read().inputDeviceId, 'mic-2');
  assert.equal(controller.read().processing.echoCancellation, false);
  assert.equal(oldTrack.stopped, true); assert.equal(nextTracks[1].readyState, 'live');
});

test('audio replacement is blocked during ASYNC recording and pending transitions', async () => {
  const create = loadController(); let captures = 0;
  const controller = create.create({ mediaDevices: { getSupportedConstraints: () => ({}), getUserMedia: () => { captures += 1; return Promise.resolve({ getAudioTracks: () => [track('new')], getTracks: () => [] }); } },
    getState: () => ({ stream: { getAudioTracks: () => [track('old')] }, hasCall: true, appliedMode: 'ASYNC', transitionPending: false, recording: true }) });
  await assert.rejects(controller.selectInput('mic-2'), /Stop recording before changing audio settings/);
  assert.equal(captures, 0);
  assert.match(controller.canReplace(), /recording/);
  const pending = create.create({ mediaDevices: { getSupportedConstraints: () => ({}), getUserMedia: () => { captures += 1; return Promise.resolve({ getAudioTracks: () => [track('next')], getTracks: () => [] }); } },
    getState: () => ({ stream: { getAudioTracks: () => [track('old')] }, hasCall: true, appliedMode: 'LIVE', transitionPending: true, recording: false }) });
  await assert.rejects(pending.selectInput('mic-2'), /transition to finish/);
  assert.equal(captures, 0);
});

test('unsupported output selection fails clearly without pretending it changed', async () => {
  const create = loadController(), storage = fakeStorage();
  const controller = create.create({ mediaDevices: { getSupportedConstraints: () => ({}) }, storage });
  await assert.rejects(controller.selectOutput('speaker-2', {}), /does not support choosing an output device/);
  assert.equal(controller.read().outputDeviceId, '');
  const selected = [];
  const supported = create.create({ mediaDevices: { getSupportedConstraints: () => ({}) }, storage,
    log: message => selected.push(message) });
  await supported.selectOutput('speaker-2', { setSinkId: id => Promise.resolve().then(() => selected.push(id)) });
  assert.equal(supported.read().outputDeviceId, 'speaker-2');
});

test('a disconnected microphone leaves the active track and saved preference intact', async () => {
  const create = loadController(), storage = fakeStorage(), oldTrack = track('still-active');
  const oldStream = { getAudioTracks: () => [oldTrack] };
  storage.setItem('avcp.audio-preferences.v1', JSON.stringify({ inputDeviceId: 'mic-1', outputDeviceId: '', processing: {} }));
  const controller = create.create({ storage, mediaDevices: { getSupportedConstraints: () => ({}),
    getUserMedia: () => Promise.reject(Object.assign(new Error('device not found'), { name: 'NotFoundError' })) },
    getState: () => ({ stream: oldStream, hasCall: true, appliedMode: 'LIVE' }) });
  await assert.rejects(controller.selectInput('removed-mic'), /device not found/);
  assert.equal(controller.read().inputDeviceId, 'mic-1');
  assert.equal(oldTrack.readyState, 'live');
});

test('unchanged processing controls preserve browser defaults and missing devices are enumerable', async () => {
  const create = loadController(), controller = create.create({ mediaDevices: {
    getSupportedConstraints: () => ({ echoCancellation: true }),
    enumerateDevices: () => Promise.resolve([{ kind: 'audioinput', deviceId: 'default', label: '' }, { kind: 'audiooutput', deviceId: 'default' }])
  } });
  assert.equal(JSON.stringify(controller.constraintsFor(controller.read())), JSON.stringify({ audio: true, video: false }));
  const devices = await controller.enumerate();
  assert.equal(devices.inputs.length, 1); assert.equal(devices.outputs.length, 1);
  assert.equal(devices.capabilities.processing.echoCancellation, true);
  assert.equal(devices.capabilities.processing.autoGainControl, false);
});

test('insecure LAN context is identified and microphone access explains the secure-origin requirement', async () => {
  const create = loadController();
  const context = { window: { isSecureContext: false }, Promise };
  context.window.window = context.window;
  context.window.AVC = {};
  vm.runInNewContext(fs.readFileSync(path.join(clientDir, 'audio-device-controller.js'), 'utf8'), context,
    { filename: 'audio-device-controller.js' });
  const controller = context.window.AVC.audioDeviceController.create({ mediaDevices: { enumerateDevices: () => Promise.resolve([]) } });
  assert.equal(controller.supported().secureContext, false);
  assert.equal(controller.supported().inputSelection, false);
  await assert.rejects(controller.selectInput('mic-1'), /not secure.*HTTPS/s);
});
