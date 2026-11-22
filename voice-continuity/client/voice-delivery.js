(function () {
  'use strict';
  var AVC = window.AVC = window.AVC || {};
  var MAX_ATTEMPTS = 8;
  var MAX_BACKOFF_MS = 30000;
  var MAX_MESSAGE_BYTES = 192 * 1024;

  function create(options) {
    options = options || {};
    var store = options.store || AVC.voiceStore;
    var token = options.token || function () { return AVC.productToken; };
    var onChange = options.onChange || function () {};
    var fetcher = options.fetch || window.fetch.bind(window);
    var inFlight = Object.create(null);
    var syncing = false;
    var disposed = false;

    function emit(type, record) { onChange({ type: type, message: record || null }); }
    function headers() { return { Authorization: 'Bearer ' + (typeof token === 'function' ? token() : token) }; }
    function authenticatedFetch(url, init) {
      init = init || {};
      init.headers = Object.assign(headers(), init.headers || {});
      return fetcher(url, init);
    }
    function backoff(attempt) { return Math.min(MAX_BACKOFF_MS, 1000 * Math.pow(2, Math.max(0, attempt - 1))); }

    function enqueue(chunk, conversation) {
      if (!store || !conversation || typeof conversation.conversationId !== 'string' || !/^[a-f0-9]{64}$/.test(conversation.conversationId)) {
        return Promise.reject(new Error('A valid paired conversation ID is required to queue voice.'));
      }
      if (!chunk || typeof chunk.chunkId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(chunk.chunkId) ||
          !chunk.blob || !chunk.blob.size || chunk.size !== chunk.blob.size || chunk.size > MAX_MESSAGE_BYTES ||
          !Number.isFinite(chunk.durationMs) || chunk.durationMs <= 0 || chunk.durationMs > 10000) {
        return Promise.reject(new Error('Voice chunk is empty or has invalid metadata; it was not queued.'));
      }
      const message = {
        id: chunk.chunkId, conversationId: conversation.conversationId, callId: conversation.callId || null,
        continuityDecisionId: conversation.continuityDecisionId || null,
        seq: chunk.seq, durationMs: chunk.durationMs, mimeType: chunk.mimeType,
        size: chunk.size, blob: chunk.blob, createdAt: chunk.tStart || Date.now(),
        senderName: conversation.senderName || '', recipientName: conversation.recipientName || '',
        state: 'queued', attempts: 0, nextAttemptAt: 0, acceptedAt: null, deliveredAt: null,
        retentionMs: 7 * 24 * 60 * 60 * 1000,
        expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000
      };
      return store.putOutbox(message).then(function () {
        emit('outbox-updated', message);
        flush();
        return message;
      });
    }

    function updateOutbox(record, updates) {
      Object.assign(record, updates);
      return store.putOutbox(record).then(function () { emit('outbox-updated', record); return record; });
    }

    function upload(record) {
      if (disposed || inFlight[record.id]) return Promise.resolve();
      inFlight[record.id] = true;
      return updateOutbox(record, { state: 'sending', lastError: null }).then(function () {
        var route = '/api/conversations/' + encodeURIComponent(record.conversationId) + '/voice';
        return authenticatedFetch(route, { method: 'POST', body: record.blob, headers: {
          'Content-Type': record.mimeType,
          'X-AVCP-Message-ID': record.id,
          'X-AVCP-Seq': String(record.seq),
          'X-AVCP-Duration-Ms': String(record.durationMs),
          'X-AVCP-Created-At': String(record.createdAt),
          'X-AVCP-Mime-Type': record.mimeType
        } });
      }).then(function (response) {
        return response.json().then(function (payload) {
          if (!response.ok) {
            var failure = new Error(payload.error || 'The server did not accept this voice chunk.');
            failure.permanent = response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429;
            throw failure;
          }
          var accepted = payload.message || {};
          return updateOutbox(record, { state: accepted.state === 'delivered' ? 'delivered' : 'accepted',
            acceptedAt: accepted.acceptedAt || Date.now(), deliveredAt: accepted.deliveredAt || null,
            attempts: (record.attempts || 0) + 1, nextAttemptAt: 0, lastError: null });
        });
      }).catch(function (error) {
        var attempts = (record.attempts || 0) + 1;
        var failed = error.permanent || attempts >= MAX_ATTEMPTS;
        var nextAttemptAt = failed ? 0 : Date.now() + backoff(attempts);
        return updateOutbox(record, { state: failed ? 'failed' : 'queued', attempts: attempts,
          nextAttemptAt: nextAttemptAt, lastError: error.message || 'Upload failed.' }).then(function () {
          if (!failed) setTimeout(flush, backoff(attempts));
        });
      }).finally(function () { delete inFlight[record.id]; });
    }

    function flush() {
      if (disposed || !store) return Promise.resolve();
      return store.listOutbox().then(function (records) {
        records.sort(function (a, b) { return a.createdAt - b.createdAt; });
        return records.reduce(function (chain, record) {
          return chain.then(function () {
            if (disposed || record.state === 'accepted' || record.state === 'delivered' || record.state === 'failed' || record.state === 'expired') return;
            if (record.state === 'sending') { record.state = 'queued'; }
            if (record.nextAttemptAt && record.nextAttemptAt > Date.now()) return;
            return upload(record);
          });
        }, Promise.resolve());
      }).catch(function (error) { emit('storage-error', { lastError: error.message }); });
    }

    function syncOutbox() {
      return authenticatedFetch('/api/voice/outbox').then(function (response) {
        if (!response.ok) throw new Error('Could not check voice delivery status.');
        return response.json();
      }).then(function (payload) {
        return store.listOutbox().then(function (records) {
          var remote = Object.create(null);
          (payload.messages || []).forEach(function (message) { remote[message.id] = message; });
          var localIds = Object.create(null);
          records.forEach(function (record) { localIds[record.id] = true; });
          var updates = records.map(function (record) {
            var serverMessage = remote[record.id];
            if (!serverMessage) return Promise.resolve();
            var state = serverMessage.state === 'delivered' ? 'delivered' : 'accepted';
            if (record.state === 'expired' || (record.state === state && record.deliveredAt === serverMessage.deliveredAt)) return Promise.resolve();
            return updateOutbox(record, { state: state, acceptedAt: serverMessage.acceptedAt,
              deliveredAt: serverMessage.deliveredAt, nextAttemptAt: 0 });
          });
          var restore = (payload.messages || []).filter(function (message) { return !localIds[message.id]; }).map(function (message) {
            // The server outbox is the durable record of accepted messages.
            // Rehydrate sender history after browser storage was cleared so
            // the UI timeline is not only the temporary upload queue.
            return authenticatedFetch('/api/voice/messages/' + encodeURIComponent(message.id) + '/audio').then(function (response) {
              if (!response.ok) throw new Error('Could not restore voice message ' + message.id + '.');
              return response.blob();
            }).then(function (blob) {
              var restored = Object.assign({}, message, { blob: blob, state: message.state === 'delivered' ? 'delivered' : 'accepted',
                attempts: 0, nextAttemptAt: 0, lastError: null, senderName: 'You',
                recipientName: message.otherUser && message.otherUser.displayName || 'Contact' });
              return store.putOutbox(restored).then(function () { emit('outbox-updated', restored); });
            });
          });
          return Promise.all(updates.concat(restore));
        });
      });
    }

    function syncInbox() {
      return authenticatedFetch('/api/voice/inbox').then(function (response) {
        if (!response.ok) throw new Error('Could not check incoming voice messages.');
        return response.json();
      }).then(function (payload) {
        return (payload.messages || []).reduce(function (chain, message) {
          return chain.then(function () {
            return store.getInbox(message.id).then(function (existing) {
              if (existing) return (existing.state === 'delivered' || existing.state === 'expired') ? undefined : acknowledge(message.id);
              return authenticatedFetch('/api/voice/messages/' + encodeURIComponent(message.id) + '/audio').then(function (response) {
                if (!response.ok) throw new Error('Could not download voice message ' + message.id + '.');
                return response.blob();
              }).then(function (blob) {
                var localMessage = Object.assign({}, message, { blob: blob, senderName: message.otherUser && message.otherUser.displayName || 'Contact', savedAt: Date.now() });
                return store.putInbox(localMessage).then(function () { emit('inbox-updated', localMessage); return acknowledge(message.id); });
              });
            });
          });
        }, Promise.resolve());
      });
    }

    function acknowledge(id) {
      return authenticatedFetch('/api/voice/messages/' + encodeURIComponent(id) + '/delivered', { method: 'POST' }).then(function (response) {
        if (!response.ok) throw new Error('The message is saved locally but its delivery receipt could not be sent.');
        return response.json();
      }).then(function (payload) {
        return store.getInbox(id).then(function (local) {
          if (!local) return;
          Object.assign(local, { state: 'delivered', deliveredAt: payload.message.deliveredAt });
          return store.putInbox(local).then(function () { emit('inbox-updated', local); });
        });
      });
    }

    function sync() {
      if (syncing || disposed) return Promise.resolve();
      syncing = true;
      return expireLocal().then(function () { return Promise.all([flush(), syncOutbox(), syncInbox()]); }).catch(function (error) {
        emit('network-error', { lastError: error.message });
      }).finally(function () { syncing = false; });
    }

    function expireLocal() {
      if (!store) return Promise.resolve();
      var now = Date.now();
      return Promise.all([store.listOutbox(), store.listInbox()]).then(function (lists) {
        return Promise.all(lists[0].concat(lists[1]).filter(function (record) {
          return record.expiresAt && record.expiresAt <= now && record.blob;
        }).map(function (record) {
          record.blob = null; record.state = 'expired'; record.lastError = 'Audio removed after the 7-day retention period.';
          var save = lists[0].some(function (item) { return item.id === record.id; }) ? store.putOutbox(record) : store.putInbox(record);
          return save.then(function () { emit('message-expired', record); });
        }));
      });
    }

    function deleteMessage(id) {
      return authenticatedFetch('/api/voice/messages/' + encodeURIComponent(id), { method: 'DELETE' }).then(function (response) {
        if (!response.ok && response.status !== 404) throw new Error('Could not delete this stored voice message.');
        return Promise.all([store.deleteOutbox(id), store.deleteInbox(id)]);
      }).then(function () { emit('message-deleted', { id: id }); });
    }

    function retry(id) {
      return store.getOutbox(id).then(function (record) {
        if (!record) throw new Error('This queued voice chunk is no longer available.');
        if (!record.blob || record.state === 'expired') throw new Error('This voice chunk expired and its audio was removed.');
        return updateOutbox(record, { state: 'queued', attempts: 0, nextAttemptAt: 0, lastError: null });
      }).then(flush);
    }

    function listForConversation(conversationId) {
      return Promise.all([store.listOutbox(), store.listInbox()]).then(function (lists) {
        return lists[0].filter(function (message) { return message.conversationId === conversationId; }).map(function (message) {
          return Object.assign({}, message, { direction: 'sent' });
        }).concat(lists[1].filter(function (message) { return message.conversationId === conversationId; }).map(function (message) {
          return Object.assign({}, message, { direction: 'received' });
        })).sort(function (a, b) { return (a.createdAt || a.acceptedAt || 0) - (b.createdAt || b.acceptedAt || 0); });
      });
    }

    function start() { sync(); }
    function stop() { disposed = true; }
    function prepare() { return Promise.all([store.listOutbox(), store.listInbox()]).then(function () { return true; }); }
    return { enqueue, flush, sync, retry, deleteMessage, listForConversation, start, stop, prepare, syncInbox, syncOutbox };
  }

  AVC.voiceDelivery = { create: create, maxAttempts: MAX_ATTEMPTS, maxBackoffMs: MAX_BACKOFF_MS };
})();
