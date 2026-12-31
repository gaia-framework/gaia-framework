import { type Grant, ApprovalPrompt, approve, permitted, policy } from './access.ts';

// The optional Connect from chat build has its own desktop registration.
// The standard toolbar build has no debugger or persistent site permissions.
const alarm = 'gaia-chat-reconnect';
const host = 'org.gaiaframework.code.tab';
const origins = ['https://*/*', 'http://127.0.0.1/*'];
type Tab = Partial<chrome.tabs.Tab>;
export type Selected = Tab & { id: number; url: string };
type Selector = { list?: boolean; site?: string; title?: string; token?: string };
type Policy = { origins?: string[]; allowSelectedHttps?: boolean };
type Lookup = Policy & { id: string; selector: Selector };
type Connect = (tab: Selected, request: string, grant: Grant) => Promise<boolean>;
let listener: chrome.runtime.Port | undefined;
let starting = false;
let refreshNeeded = false;
const directory = new Map<string, { tab: number; url: string; until: number }>();

function eligible(tab: Tab): tab is Selected {
  if (tab.incognito || tab.discarded || tab.status !== 'complete' || !tab.url || !tab.id) return false;
  const url = new URL(tab.url);
  if (url.username || url.password || url.hostname === 'chromewebstore.google.com') return false;
  return url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1');
}

export function matches(tab: Tab, selector: Selector) {
  if (!eligible(tab)) return false;
  if (selector.title) return (tab.title || '').toLowerCase().includes(selector.title.toLowerCase());
  if (selector.site === 'active') return tab.active === true;
  if (!selector.site) return false;
  const domain = new URL(tab.url).hostname.toLowerCase();
  return domain === selector.site || domain.endsWith('.' + selector.site);
}

async function enabled() {
  return (
    (await chrome.storage.local.get('connectFromChat')).connectFromChat === true &&
    (await chrome.permissions.contains({ origins }))
  );
}

export function allowedTab(tab: Tab, lookup: Policy): tab is Selected {
  if (!eligible(tab)) return false;
  const url = new URL(tab.url);
  return (
    (url.protocol === 'https:' && lookup.allowSelectedHttps === true) ||
    lookup.origins?.includes(url.origin) === true
  );
}

async function listTabs(lookup: Lookup, prompt: ApprovalPrompt, port: chrome.runtime.Port) {
  const { id } = lookup;
  // Only a user-requested directory sends titles. Keep URL paths, query
  // strings, Chrome identifiers and other private browser state on-device.
  if (!lookup.allowSelectedHttps) return { id, failed: true };
  const consent = await approve(prompt, lookup, undefined, port);
  if (!consent) return { id, failed: true, denied: true };
  if (port !== listener || !(await enabled())) return { id, failed: true };
  const tabs = (await chrome.tabs.query({ windowType: 'normal' })).filter((tab) => allowedTab(tab, lookup));
  // Each directory belongs to its requesting turn. A second task looking up
  // titles must not invalidate the first task's pending choice.
  const issued: string[] = [];
  const items = [];
  for (const tab of tabs) {
    const token = crypto.randomUUID();
    issued.push(token);
    directory.set(token, { tab: tab.id, url: tab.url, until: Date.now() + 120000 });
    items.push({ id: token, site: new URL(tab.url).origin, title: (tab.title || '').slice(0, 120) });
  }
  setTimeout(() => {
    for (const token of issued) directory.delete(token);
  }, 120000);
  return { id, items };
}

async function handle(lookup: Lookup, connect: Connect, prompt: ApprovalPrompt, port: chrome.runtime.Port) {
  const { selector, id } = lookup;
  if (!(await enabled())) return { id, failed: true };
  if (selector.list) return listTabs(lookup, prompt, port);

  let choices;
  if (selector.token) {
    const entry = directory.get(selector.token);
    directory.delete(selector.token);
    if (!entry || entry.until < Date.now()) return { id, failed: true };
    const tab = await chrome.tabs.get(entry.tab);
    choices = tab.url === entry.url && allowedTab(tab, lookup) ? [tab] : [];
  } else {
    const query = selector.site === 'active' ? { active: true, lastFocusedWindow: true } : {};
    const tabs = await chrome.tabs.query({ ...query, windowType: 'normal' });
    choices = tabs.filter(
      (tab): tab is chrome.tabs.Tab & Selected => allowedTab(tab, lookup) && matches(tab, selector),
    );
  }
  if (choices.length !== 1) return { id, failed: true, ambiguous: choices.length > 1 };
  const grant = await approve(prompt, lookup, choices[0], port);
  if (!grant) return { id, failed: true, denied: true };
  if (port !== listener || !(await enabled()) || !permitted(grant, await policy()))
    return { id, failed: true };
  if (!(await connect(choices[0], id, grant))) return { id, failed: true };
  return { id };
}

export function listenForChat(
  connect: Connect,
  stop: () => void,
  detached: (tabId?: number) => void,
  activeGrant: () => Grant | undefined,
) {
  if (!chrome.debugger || !chrome.runtime.getManifest?.().permissions?.includes('debugger')) return;

  const prompt = new ApprovalPrompt();
  void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

  async function refresh() {
    if (starting) {
      refreshNeeded = true;
      return;
    }
    starting = true;
    try {
      if (!(await enabled())) {
        prompt.cancel();
        listener?.disconnect();
        listener = undefined;
        directory.clear();
        stop();
        await chrome.alarms.clear(alarm);
        return;
      }
      const grant = activeGrant();
      if (grant && !permitted(grant, await policy())) stop();
      if (listener) return;
      const port = chrome.runtime.connectNative(host);
      listener = port;
      port.onDisconnect.addListener(() => {
        if (chrome.runtime.lastError) console.debug('Chat disconnected from the desktop.');
        if (listener !== port) return;
        listener = undefined;
        prompt.cancel();
        chrome.alarms.create(alarm, { delayInMinutes: 1 });
      });
      port.onMessage.addListener(async ({ lookup, cancel, waiting }) => {
        if (listener !== port) return;
        if (cancel) return prompt.cancel(cancel);
        if (waiting) return prompt.waiting(waiting);
        if (!lookup) return;
        const result = await handle(lookup, connect, prompt, port).catch(() => ({
          id: lookup.id,
          failed: true,
        }));
        if (listener === port) port.postMessage(result);
      });
      port.postMessage({ listen: true });
    } finally {
      starting = false;
      if (refreshNeeded) {
        refreshNeeded = false;
        void refresh();
      }
    }
  }

  chrome.alarms.onAlarm.addListener((item) => {
    if (item.name === alarm) void refresh();
  });
  chrome.runtime.onStartup.addListener(refresh);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.connectFromChat || changes.accessMode || changes.allowedOrigins) {
      prompt.cancel();
      directory.clear();
      void refresh();
    }
  });
  chrome.permissions.onRemoved.addListener(refresh);
  chrome.debugger.onDetach.addListener(({ tabId }) => detached(tabId));
  void refresh();
}

export async function captureSelected(tabId: number, width: number, height: number) {
  // No protocol commands from callers. Only the selected surface is captured.
  const capture = await chrome.debugger.sendCommand({ tabId }, 'Page.captureScreenshot', {
    format: 'jpeg',
    quality: 72,
    captureBeyondViewport: false,
  });
  if (!capture || !('data' in capture) || typeof capture.data !== 'string')
    throw new Error('Frame unavailable');
  const { data } = capture;
  if (!data || data.length > 12000000) throw new Error('Frame unavailable');
  if (data.length < 430000 && Math.max(width, height) <= 1664) return data;
  const image = await createImageBitmap(await (await fetch('data:image/jpeg;base64,' + data)).blob());
  try {
    const scale = Math.min(1, 1664 / Math.max(width, height));
    const canvas = new OffscreenCanvas(
      Math.max(1, Math.round(width * scale)),
      Math.max(1, Math.round(height * scale)),
    );
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Frame unavailable');
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.64, 0.4, 0.25]) {
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      if (blob.size >= 320000) continue;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let text = '';
      for (let i = 0; i < bytes.length; i += 8192)
        text += String.fromCodePoint(...bytes.subarray(i, i + 8192));
      return btoa(text);
    }
    throw new Error('Frame too large');
  } finally {
    image.close();
  }
}
