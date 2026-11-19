(function () {
  'use strict';

  // The existing communication engine remains in a persistent same-origin
  // frame while React owns presentation. Only this small, allow-listed message
  // protocol crosses that boundary; media objects and sockets never do.
  if (window.parent === window || !window.AVC || !window.AVC.productApp) return;
  var productApp = window.AVC.productApp;
  var stopSubscription = null;
  var targetOrigin = window.location.origin;

  function post(message) {
    window.parent.postMessage(Object.assign({ source: 'avcp-engine' }, message), targetOrigin);
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent || event.origin !== targetOrigin) return;
    var message = event.data;
    if (!message || message.source !== 'avcp-ui' || typeof message.type !== 'string') return;

    if (message.type === 'subscribe') {
      if (!stopSubscription) {
        stopSubscription = productApp.subscribe(function (snapshot) { post({ type: 'snapshot', snapshot: snapshot }); });
      }
      post({ type: 'ready' });
      return;
    }
    if (message.type === 'snapshot') {
      post({ type: 'snapshot', snapshot: productApp.getSnapshot() });
      return;
    }
    if (message.type !== 'command' || typeof message.id !== 'string' || typeof message.name !== 'string') return;

    var command = productApp.commands[message.name];
    if (typeof command !== 'function') {
      post({ type: 'command-result', id: message.id, ok: false, error: 'This action is unavailable.' });
      return;
    }
    Promise.resolve().then(function () { return command.apply(null, Array.isArray(message.args) ? message.args : []); })
      .then(function (value) { post({ type: 'command-result', id: message.id, ok: true, value: value }); })
      .catch(function (error) { post({ type: 'command-result', id: message.id, ok: false,
        error: error && error.message ? error.message : String(error) }); });
  });
  post({ type: 'ready' });
})();
