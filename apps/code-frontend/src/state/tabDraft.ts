import { modified, type EditBuffer } from './drafts.ts';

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
  const token = store.getItem('gaia-code') ?? store.getItem('code-stash');
  if (!token) throw new Error('Access ended');
  return token;
}

function encode(bytes: Uint8Array) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCodePoint(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

export async function stashEdits(store: Storage, context: Context, files: EditBuffer[]) {
  const token = grant(store);
  const edits = files.filter(modified).map(({ file, value }) => ({ file, value }));
  if (!edits.length) throw new Error('No edits to keep');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await keyFor(token, context);
  const payload = encoder.encode(JSON.stringify(edits));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, payload);
  if (grant(store) !== token) throw new Error('Access ended');
  store.setItem(slot(context.id), encode(iv) + '.' + encode(new Uint8Array(encrypted)));
}

export type DraftConflict = { path: string; draft: string; current: string };
type Recovery = { edits: EditBuffer[]; conflicts: DraftConflict[]; saved: number; skipped: number };
type ReadFile = (path: string) => Promise<EditBuffer['file']>;
type AvailablePath = (path: string) => Promise<boolean>;

async function checkDraft(edit: EditBuffer, read: ReadFile, available: AvailablePath) {
  const { file } = edit;
  if (file.revision === 'new' && (await available(file.path))) return edit;
  const current = await read(file.path).catch((error) => {
    if (error?.status !== 404 && error?.status !== 422) throw error;
  });
  if (!current) return 'skipped';
  if (current.path !== file.path) throw new Error('Unexpected file');
  if (current.content === edit.value) return 'saved';
  if (current.revision === file.revision && current.content === file.content) return edit;
  return { path: file.path, draft: edit.value, current: current.content };
}

export async function readEdits(
  store: Storage,
  context: Context,
  read: ReadFile,
  available: AvailablePath,
): Promise<Recovery> {
  const token = grant(store);
  const payload = store.getItem(slot(context.id));
  if (!payload) throw new Error('Missing draft');
  const [iv, data] = payload
    .split('.')
    .map((part) => Uint8Array.from(atob(part), (c) => c.codePointAt(0)!));
  const key = await keyFor(token, context);
  const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
  const files: EditBuffer[] = JSON.parse(new TextDecoder().decode(bytes));
  const result: Recovery = { edits: [], conflicts: [], saved: 0, skipped: 0 };
  // Limit concurrent reads, never the number of drafts. Verify every baseline
  // independently so a save or concurrent edit cannot block unrelated drafts.
  const parallelReads = 4;
  for (let i = 0; i < files.length; i += parallelReads) {
    if (grant(store) !== token) throw new Error('Access ended');
    const batch = files.slice(i, i + parallelReads);
    const checked = await Promise.all(batch.map((edit) => checkDraft(edit, read, available)));
    for (const item of checked) {
      if (typeof item === 'string') result[item]++;
      else if ('draft' in item) result.conflicts.push(item);
      else result.edits.push(item);
    }
  }
  if (grant(store) !== token || store.getItem(slot(context.id)) !== payload) throw new Error('Draft changed');
  return result;
}
