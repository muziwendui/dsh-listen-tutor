/* Safari MV3 background event page. Credentials stay in private IndexedDB. */
(() => {
  'use strict';
  const api = globalThis.browser;
  let database;
  function openDatabase() {
    if (!database) database = new Promise((resolve, reject) => {
      const request = indexedDB.open('listen-tutor-private', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('settings');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => { database = null; reject(new Error('settings unavailable')); };
    });
    return database;
  }
  async function privateStore(key, value, write = false) {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('settings', write ? 'readwrite' : 'readonly');
      const store = tx.objectStore('settings');
      const request = write ? (value ? store.put(value, key) : store.delete(key)) : store.get(key);
      tx.oncomplete = () => resolve(write ? null : request.result || null);
      tx.onerror = tx.onabort = () => reject(new Error('settings unavailable'));
    });
  }
  const shared = {
    extensionId: api.runtime.id, optionsURL: api.runtime.getURL('options.html'),
    hasPermission: origin => api.permissions.contains({ origins: [origin] }),
    tabURL: async id => (await api.tabs.get(id)).url,
    fetch: (...args) => fetch(...args)
  };
  const engine = globalThis.ListenTutorEngine.createEngine({
    ...shared,
    getImage: () => privateStore('image'), setImage: v => privateStore('image', v, true),
    getProvider: () => privateStore('provider'), setProvider: value => privateStore('provider', value, true),
    getLesson: async key => (await api.storage.local.get(`lesson:${key}`))[`lesson:${key}`] || null,
    setLesson: (key, lesson) => api.storage.local.set({ [`lesson:${key}`]: lesson }),
    deleteLesson: key => api.storage.local.remove(`lesson:${key}`)
  });
  const voice = globalThis.ListenTutorVoice.createBridge({ ...shared,
    getToken: () => privateStore('voice-token'), setToken: value => privateStore('voice-token', value, true)
  });
  api.runtime.onMessage.addListener((message, sender) => typeof message?.type === 'string' && message.type.startsWith('voice.') ? voice.handle(message, sender) : engine.handle(message, sender));
  api.action.onClicked.addListener(() => { api.runtime.openOptionsPage().catch(() => {}); });
})();
