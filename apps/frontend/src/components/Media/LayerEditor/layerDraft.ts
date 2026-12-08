import type { Edits } from './layerDocument';

type Draft = { svg: string; edits: Edits };

async function database(): Promise<IDBDatabase> {
  return new Promise((resolve,reject) => {
    const request = indexedDB.open('gaia-image-layer-drafts', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('drafts');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('Could not open layer draft storage.', { cause: request.error }));
  });
}

export async function layerDraft(key: string, value?: Draft): Promise<Draft | undefined> {
  const db = await database();
  try {
    return await new Promise((resolve,reject) => {
      const tx = db.transaction('drafts', value ? 'readwrite' : 'readonly');
      const store = tx.objectStore('drafts');
      const request = value ? store.put(value,key) : store.get(key);
      tx.oncomplete = () => resolve(value ?? request.result);
      tx.onabort = () => reject(tx.error ?? new Error('Draft storage unavailable.'));
      tx.onerror = () => reject(new Error('Could not access the layer draft.', { cause: tx.error }));
    });
  } finally {
    db.close();
  }
}
