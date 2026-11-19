'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function harness() {
  const listeners = new Map();
  const sent = [];
  const parent = { postMessage: (message, origin) => sent.push({ message, origin }) };
  const allowed = {
    getSnapshot: () => ({ profileName: 'Ava' }),
    subscribe: (listener) => { harness.snapshotListener = listener; return () => {}; },
    commands: { endCall: async (callId) => ({ accepted: true, callId }) },
  };
  const window = {
    parent,
    location: { origin: 'https://avcp.test' },
    AVC: { productApp: allowed },
    addEventListener: (name, handler) => listeners.set(name, handler),
  };
  const source = fs.readFileSync(path.join(__dirname, '../client/legacy-runtime-bridge.js'), 'utf8');
  vm.runInNewContext(source, { window, Promise, Array, Object, String });
  return { listeners, sent, parent, window };
}

test('legacy runtime bridge only accepts same-origin parent commands and allowlisted product actions', async () => {
  const h = harness();
  const handler = h.listeners.get('message');
  assert.equal(h.sent[0].message.type, 'ready');
  assert.equal(h.sent[0].origin, 'https://avcp.test');

  handler({ source: {}, origin: 'https://avcp.test', data: { source: 'avcp-ui', type: 'command', id: 'ignored', name: 'endCall', args: ['call-1'] } });
  handler({ source: h.parent, origin: 'https://attacker.test', data: { source: 'avcp-ui', type: 'command', id: 'ignored-2', name: 'endCall', args: ['call-1'] } });
  assert.equal(h.sent.length, 1, 'messages from other sources or origins are ignored');

  handler({ source: h.parent, origin: 'https://avcp.test', data: { source: 'avcp-ui', type: 'subscribe' } });
  assert.equal(h.sent.at(-1).message.type, 'ready');
  harness.snapshotListener({ profileName: 'Sam' });
  assert.deepEqual(h.sent.at(-1).message.snapshot, { profileName: 'Sam' });

  handler({ source: h.parent, origin: 'https://avcp.test', data: { source: 'avcp-ui', type: 'command', id: '1', name: 'endCall', args: ['call-1'] } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.sent.at(-1).message.value, { accepted: true, callId: 'call-1' });

  handler({ source: h.parent, origin: 'https://avcp.test', data: { source: 'avcp-ui', type: 'command', id: '2', name: 'deleteEverything', args: [] } });
  assert.equal(h.sent.at(-1).message.ok, false);
});
