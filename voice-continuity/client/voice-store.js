(function () {
  'use strict';
  var AVC = window.AVC = window.AVC || {};
  var DB_NAME = 'avcp-voice-v1';
  var openPromise = null;

  function open() {
    if (openPromise) return openPromise;
    if (!window.indexedDB) return Promise.reject(new Error('This browser does not support local voice-message storage.'));
    openPromise = new Promise(function (resolve, reject) {
      var request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = function () {
        var db = request.result;
        if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('inbox')) db.createObjectStore('inbox', { keyPath: 'id' });
      };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error || new Error('Could not open local voice storage.')); };
      request.onblocked = function () { reject(new Error('Close AVCP in other tabs to update voice storage.')); };
    });
    return openPromise;
  }
  function run(storeName, mode, action) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(storeName, mode), store = tx.objectStore(storeName), result;
        try { result = action(store); } catch (error) { reject(error); return; }
        tx.oncomplete = function () { resolve(result && result.result !== undefined ? result.result : result); };
        tx.onerror = function () { reject(tx.error || new Error('Voice storage transaction failed.')); };
        tx.onabort = function () { reject(tx.error || new Error('Voice storage transaction was interrupted.')); };
      });
    });
  }
  function get(storeName, id) {
    return open().then(function (db) { return new Promise(function (resolve, reject) {
      var request = db.transaction(storeName, 'readonly').objectStore(storeName).get(id);
      request.onsuccess = function () { resolve(request.result || null); };
      request.onerror = function () { reject(request.error || new Error('Could not read voice storage.')); };
    }); });
  }
  function list(storeName) {
    return open().then(function (db) { return new Promise(function (resolve, reject) {
      var request = db.transaction(storeName, 'readonly').objectStore(storeName).getAll();
      request.onsuccess = function () { resolve(request.result || []); };
      request.onerror = function () { reject(request.error || new Error('Could not list voice storage.')); };
    }); });
  }
  function put(storeName, value) { return run(storeName, 'readwrite', function (store) { return store.put(value); }); }
  function remove(storeName, id) { return run(storeName, 'readwrite', function (store) { return store.delete(id); }); }
  AVC.voiceStore = {
    ready: function () { return open().then(function () { return true; }); },
    putOutbox: function (message) { return put('outbox', message); },
    getOutbox: function (id) { return get('outbox', id); },
    listOutbox: function () { return list('outbox'); },
    deleteOutbox: function (id) { return remove('outbox', id); },
    putInbox: function (message) { return put('inbox', message); },
    getInbox: function (id) { return get('inbox', id); },
    listInbox: function () { return list('inbox'); },
    deleteInbox: function (id) { return remove('inbox', id); }
  };
})();
