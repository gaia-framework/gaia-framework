// Notes are private to a revision. Store a bounded text field, never markup
// or an unvalidated object that other browser state could interpret as settings.
export const reviewNoteLimit = 65_536;

// Keep code snippets, tabs and line breaks intact. Reject binary control
// characters and malformed UTF-16 before a note can be stored or restored.
export function validReviewNote(text: unknown): text is string {
  return (
    typeof text === 'string' &&
    text.length <= reviewNoteLimit &&
    !/(?![\t\r\n])[\p{Cc}\p{Cs}]/u.test(text)
  );
}

// The calendar preview previously persisted plain text in localStorage.
// Read it until the next successful edit, including the intermediate JSON format.
function legacyKeys(id: string, revision: string) {
  const suffix = encodeURIComponent(id) + '/' + encodeURIComponent(revision);
  return ['code-review-v1/' + suffix, 'code-review/' + suffix];
}

export function legacyNote(storage: Storage, id: string, revision: string) {
  const [encodedKey, plainKey] = legacyKeys(id, revision);
  const encoded = storage.getItem(encodedKey);
  if (encoded === null) {
    const text = storage.getItem(plainKey);
    return validReviewNote(text) ? text : '';
  }
  if (encoded.length > 9 * reviewNoteLimit + 2) return '';

  try {
    const stored: unknown = JSON.parse(encoded);
    if (typeof stored !== 'string') return '';
    const text = decodeURIComponent(stored);
    return validReviewNote(text) ? text : '';
  } catch {
    return '';
  }
}

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('gaia-code-review', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('notes');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Review note storage unavailable'));
  });
}

// Store structured notes separately from credentials and app preferences.
// Waiting for transaction completion also catches quota failures after put().
async function transact(id: string, revision: string, text?: string): Promise<unknown> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('notes', text === undefined ? 'readonly' : 'readwrite');
      const notes = tx.objectStore('notes');
      const key = [id, revision];
      const request = text === undefined ? notes.get(key) : notes.put({ text }, key);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error ?? new Error('Review note storage unavailable'));
    });
  } finally {
    db.close();
  }
}

export async function readNote(id: string, revision: string) {
  const row = await transact(id, revision);
  if (row === undefined) return legacyNote(localStorage, id, revision);
  return row && typeof row === 'object' && 'text' in row && validReviewNote(row.text) ? row.text : '';
}

export async function writeNote(id: string, revision: string, text: string) {
  if (!validReviewNote(text)) throw new RangeError('Invalid review note');
  // An empty record keeps a cleared legacy note from reappearing if browser
  // policy blocks access to localStorage during migration.
  await transact(id, revision, text);
  try {
    for (const key of legacyKeys(id, revision)) localStorage.removeItem(key);
  } catch {
    // The new record is already committed and takes precedence on load.
  }
}
