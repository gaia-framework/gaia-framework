const storeId = 'gdmfihlgaffpcdicfglppceflbikpmhg';

function origin(id) {
  if (typeof id !== 'string' || !/^[a-p]{32}$/.test(id)) {
    throw new Error('Check the configured Chrome extension ID.');
  }
  return 'chrome-extension://' + id + '/';
}

// Registration and the running host must agree even if Chrome has an older
// manifest. Adding the Store build never changes which websites are allowed.
export function extensionAccess({ extensionId, chatExtensionId, allowTaskRequests, allowStoreExtension }) {
  const access = new Map([[origin(extensionId), 'toolbar']]);
  if (allowTaskRequests === true) {
    access.set(origin(chatExtensionId), 'chat');
  }
  if (allowStoreExtension === true) {
    access.set(origin(storeId), allowTaskRequests === true ? 'chat' : 'toolbar');
  }
  return access;
}
