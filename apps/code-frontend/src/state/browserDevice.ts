import { CodeClient, type CodeDeviceProof } from '@gaia-framework/code-preview-client';

type Installation = {
  id: string;
  key: CryptoKey;
  promptKey?: CryptoKey;
  prompt?: { iv: Uint8Array<ArrayBuffer>; ciphertext: ArrayBuffer };
  pending?: { verificationCode: string; expiresAt: string };
};
type Slot = { device?: Installation; removals?: CodeDeviceProof[] };
const store = 'code';
const key = 'installation';
const encoder = new TextEncoder();

function encode(bytes: ArrayBuffer) {
  return btoa(String.fromCodePoint(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

// IndexedDB clones a non-exportable Web Crypto handle. No bearer or serialised
// private key enters browser storage. A single transaction also coordinates tabs.
function update(fn?: (value: Slot) => void) {
  return new Promise<Slot>((resolve, reject) => {
    const open = indexedDB.open('gaia-code-devices', 1);
    open.onupgradeneeded = () => open.result.createObjectStore(store);
    open.onerror = () => reject(open.error ?? new Error('Cannot open device storage'));
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(store, fn ? 'readwrite' : 'readonly');
      const data = tx.objectStore(store);
      const read = data.get(key);
      let slot: Slot = {};
      read.onsuccess = () => {
        slot = read.result ?? {};
        if (fn) {
          fn(slot);
          data.put(slot, key);
        }
      };
      tx.oncomplete = () => { db.close(); resolve(slot); };
      tx.onabort = () => { db.close(); reject(tx.error ?? new Error('Device storage update failed')); };
    };
  });
}

export function codeTransport(access?: () => Promise<string>, rejected?: (status: number, token: string, path: string, verification: boolean) => void) {
  return new CodeClient({
    request: async (path, init) => {
      const headers = new Headers(init.headers);
      const token = await access?.();
      if (token) headers.set('Authorization', 'Bearer ' + token);
      const signal = access ? init.signal : AbortSignal.timeout(12000);
      const res = await fetch('/api/v1' + path, { ...init, headers, signal, credentials: 'omit', redirect: 'error' });
      if (token && rejected && (res.status === 401 || res.status === 403)) {
        const reason = res.status === 403 ? (await res.clone().json().catch(() => null))?.reason : undefined;
        const verification = ['recent_login', 'stronger_authentication', 'phishing_resistant'].includes(reason);
        if (!init.signal?.aborted) rejected(res.status, token, path, verification);
      }
      return res;
    },
  });
}

const api = codeTransport();
function failed(cause: unknown, status: number) {
  return (cause as { status?: number })?.status === status;
}

async function sign(device: Installation, challenge: string) {
  const bytes = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, device.key, encoder.encode(challenge));
  return { id: device.id, challenge, signature: encode(bytes) };
}

export async function sendRemovals() {
  for (const proof of (await update()).removals ?? []) {
    try {
      await api.forgetDevice(proof);
    } catch (cause) {
      if (!failed(cause, 401)) return false;
    }
    await update(slot => { slot.removals = slot.removals?.filter(item => item.id !== proof.id); });
  }
  return true;
}

export async function enrollBrowser(temporary: CodeClient) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const publicKey = encode(await crypto.subtle.exportKey('raw', pair.publicKey));
  const { id, ...pending } = await temporary.enrollBrowser(publicKey);
  const promptKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const device = { id, pending, key: pair.privateKey, promptKey };
  const saved = await update(slot => { slot.device ??= device; });
  if (saved.device?.id !== id) throw new Error('Another tab has already paired');
  return new BrowserDevice(device);
}

// Keep only the most recent unsent text on a remembered browser. The app
// supplies this context only after re-reading the task and current grants.
export function browserPrompt(context: string) {
  const id = sessionStorage.getItem('code-device');
  const additionalData = encoder.encode(JSON.stringify([id, context]));
  const matches = (device?: Installation) => !!device && device.id === id;
  const read = async () => {
    const { device } = await update();
    if (!matches(device) || !device?.prompt || !device.promptKey) return;
    const { iv, ciphertext } = device.prompt;
    const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData }, device.promptKey, ciphertext);
    if (sessionStorage.getItem('code-device') === id) return new TextDecoder().decode(bytes);
  };
  const write = async (text: string) => {
    const { device } = await update();
    if (!matches(device) || !device?.promptKey) return;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = text && await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData }, device.promptKey, encoder.encode(text),
    );
    await update(slot => {
      if (!slot.device || !matches(slot.device)) return;
      if (ciphertext) slot.device.prompt = { iv, ciphertext };
      else delete slot.device.prompt;
    });
  };
  return { read, write };
}

export async function readBrowser() {
  const { device } = await update();
  return device && new BrowserDevice(device);
}

export class BrowserDevice {
  private token = '';
  private expires = 0;
  private request?: Promise<string>;
  private closed = false;

  constructor(private readonly device: Installation) {}

  get id() { return this.device.id; }
  get pending() { return this.device.pending; }

  async forget(revoked = false) {
    this.closed = true;
    this.token = '';
    const receipt = revoked ? undefined : await sign(this.device, 'GAIA-Code-forget-v1.' + this.id + '.offline').catch(() => undefined);
    await update(slot => {
      if (slot.device?.id !== this.id) return;
      delete slot.device;
      if (receipt) {
        slot.removals ??= [];
        slot.removals.push(receipt);
      }
    });
    localStorage.removeItem('code-last-' + this.id);
    localStorage.setItem('code-forgotten', this.id);
    if (!receipt && !revoked) throw new Error('Remove this device in Assistant');
    return !receipt || sendRemovals();
  }

  invalidate(token: string) {
    if (!token || this.token !== token || this.closed) return false;
    this.token = '';
    return true;
  }

  get needsProof() {
    return !this.token || this.expires <= Date.now() + 15000;
  }

  access() {
    if (this.closed) return Promise.reject(new Error('Signed out'));
    if (!this.needsProof) return Promise.resolve(this.token);
    this.request ??= this.resume().finally(() => { this.request = undefined; });
    return this.request;
  }

  private async resume() {
    const { challenge } = await api.challenge(this.id);
    const expected = 'GAIA-Code-v1.' + this.id + '.';
    if (!challenge.startsWith(expected) || !/^[\w.-]{1,512}$/.test(challenge)) throw new Error('Invalid challenge');
    const response = await api.resumeDevice(await sign(this.device, challenge));
    const saved = await update(slot => {
      if (slot.device?.id === this.id) delete slot.device.pending;
    });
    if (this.closed || saved.device?.id !== this.id) throw new Error('Device changed');
    delete this.device.pending;
    this.expires = Date.parse(response.expiresAt);
    this.token = response.token;
    return this.token;
  }
}
