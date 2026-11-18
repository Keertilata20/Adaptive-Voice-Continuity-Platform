(function () {
  'use strict';
  var AVC = window.AVC = window.AVC || {};

  function fromProductCall(call, names) {
    if (!call || typeof call.id !== 'string' || !call.id ||
        typeof call.conversationId !== 'string' || !/^[a-f0-9]{64}$/.test(call.conversationId)) {
      throw new Error('The accepted product call has no valid paired conversation ID.');
    }
    names = names || {};
    return { conversationId: call.conversationId, callId: call.id,
      senderName: names.senderName || '', recipientName: names.recipientName || '' };
  }

  AVC.continuityContext = { fromProductCall: fromProductCall };
})();
