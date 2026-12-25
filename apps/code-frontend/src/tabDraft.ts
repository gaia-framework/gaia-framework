import type { EditBuffer } from './drafts';

const prefix = 'gaia-code-edit-v1:';
const encoder = new TextEncoder();
const slot = (id: string) => prefix + id;
type Context = { scope: string; target: string; id: string };

export function clearTabEdits(store: Storage) {
  for (let i = store.length - 1; i >= 0; i--) {
    const key = store.key(i);
    if (key?.startsWith(prefix)) store.removeItem(key);
  }
}

export function hasTabEdit(store: Storage, id: string) {
  return store.getItem(slot(id)) !== null;
}

export function discardTabEdit(store: Storage, id: string) {
  store.removeItem(slot(id));
}

// Bind a deliberate stash to the current grant and authorized workspace.
// This protects against accidental reuse across pairings, not same-origin scripts.
async function keyFor(token: string, context: Context) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(token), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encoder.encode(prefix),
      info: encoder.encode(JSON.stringify([context.scope, context.target, context.id])),
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

function grant(store: Storage) {
  const token = store.getItem('gaia-code');
  if (!token) throw Error('Access ended');
  return token;
}

function encode(bytes: Uint8Array) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

export async function stashEdits(store: Storage, context: Context, files: EditBuffer[]) {
  const token = grant(store);
  const edits = files.filter(({ file, value }) => file.content !== value && file.revision !== 'new');
  if (!edits.length || files.some(({ file }) => file.revision === 'new')) throw Error('Existing files only');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await keyFor(token, context);
  const payload = encoder.encode(JSON.stringify(edits));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, payload);
  if (grant(store) !== token) throw Error('Access ended');
  store.setItem(slot(context.id), encode(iv) + '.' + encode(new Uint8Array(encrypted)));
}

export async function readEdits(
  store: Storage,
  context: Context,
  read: (path: string) => Promise<EditBuffer['file']>,
): Promise<EditBuffer[]> {
  const token = grant(store);
  const payload = store.getItem(slot(context.id));
  if (!payload) throw Error('Missing draft');
  const [iv, data] = payload.split('.').map((part) => Uint8Array.from(atob(part), (c) => c.charCodeAt(0)));
  const key = await keyFor(token, context);
  const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
  const files: EditBuffer[] = JSON.parse(new TextDecoder().decode(bytes));
  for (const { file } of files) {
    if (grant(store) !== token) throw Error('Access ended');
    const current = await read(file.path);
    if (current.path !== file.path || current.revision !== file.revision || current.content !== file.content)
      throw Error('File changed');
  }
  if (grant(store) !== token || store.getItem(slot(context.id)) !== payload) throw Error('Draft changed');
  return files;
}
