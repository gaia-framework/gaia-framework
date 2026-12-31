import { captureSelected, listenForChat } from './chat.ts';
import type { Selected } from './chat.ts';
import type { Grant } from './access.ts';
import { interact, type Input } from './page.ts';
import { TabGroup } from './groups.ts';

interface Entry {
  id: string;
  tabId: number;
  url: string;
  title: string;
  origin: string;
  documentId?: string;
}

interface Share {
  group: TabGroup;
  origin: string;
  windowId?: number;
  tabs: Map<number, Entry>;
  current: Entry;
  bound: boolean;
  controller?: 'human' | 'agent';
  request?: string;
  grant?: Grant;
  port?: chrome.runtime.Port;
  blockedTabs?: Set<number>;
  attached?: boolean;
}

interface Command {
  id: string;
  stopped?: boolean;
  connected?: boolean;
  controller?: NonNullable<Share['controller']>;
  input: Input | { op: 'selectTab'; tabId: string };
}

let share: Share | undefined;
let cleanup = Promise.resolve();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function bounded<T>(operation: Promise<T>) {
  let timer;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Capture did not respond')), 10000);
    });
    return await Promise.race([operation, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function badge(text: string, title: string, tabId?: number) {
  const scope = tabId === undefined ? {} : { tabId };
  void Promise.resolve(chrome.action.setBadgeText({ text, ...scope })).catch(() => {});
  void Promise.resolve(chrome.action.setTitle({ title, ...scope })).catch(() => {});
}

function indicate(session: Share) {
  if (share !== session) return;
  const agent = session.controller === 'agent';
  const label = session.bound ? 'Stop sharing from a shared tab' : 'Click to add another tab from this site';
  badge('', label);
  for (const entry of session.tabs.values()) {
    const selected = entry === session.current && agent;
    badge(
      selected ? '↖' : 'ON',
      (selected ? 'Agent controlling this tab. ' : '') + 'Click to stop sharing all selected tabs',
      entry.tabId,
    );
  }
  const index = Array.from(session.tabs.values()).indexOf(session.current);
  session.group.indicate(session.current.tabId, agent, index + 1, session.tabs.size);
}

function stop(problem = false) {
  const previous = share;
  share = undefined;
  previous?.port?.disconnect();
  for (const entry of previous?.tabs.values() ?? []) {
    badge('', 'Share this tab with GAIA Code', entry.tabId);
  }
  for (const tabId of previous?.blockedTabs ?? []) {
    badge('', 'Share this tab with GAIA Code', tabId);
  }
  cleanup = cleanup
    .then(async () => {
      if (previous?.request && previous.attached) {
        const target = { tabId: previous.current.tabId };
        await bounded(chrome.debugger.sendCommand(target, 'Page.stopScreencast')).catch(() => {});
        await chrome.debugger.detach(target).catch(() => {});
      } else {
        await chrome.offscreen.closeDocument().catch(() => {});
      }
      await previous?.group.restore(previous.tabs).catch(() => {});
    })
    .catch(() => {});
  badge(
    problem ? '!' : '',
    problem ? 'Sharing ended. Check the tabs and host connection.' : 'Share this tab with GAIA Code',
  );
}

function active(entry: Entry) {
  return share?.tabs.get(entry.tabId) === entry;
}

async function check(entry: Entry) {
  if (!active(entry)) throw new Error('Closed');
  const tab = await bounded(chrome.tabs.get(entry.tabId));
  if (tab.url !== entry.url || tab.status !== 'complete' || tab.discarded || !active(entry))
    throw new Error('Tab changed');
}

async function run(entry: Entry, input: Input) {
  await check(entry);
  const target = entry.documentId
    ? { tabId: entry.tabId, documentIds: [entry.documentId] }
    : { tabId: entry.tabId, frameIds: [0] };
  const [result] = await bounded(
    chrome.scripting.executeScript({ target, func: interact, args: [input, entry.origin] }),
  );
  if (!result?.documentId || !result.result) throw new Error('Unavailable');
  entry.documentId = result.documentId;
  return result.result;
}

async function respond(session: Share, command: Command) {
  if (share !== session || !session.port) return;
  if (command.stopped) return stop();
  if (command.connected) {
    indicate(session);
    return;
  }
  session.bound = true;
  if (command.controller) {
    session.controller = command.controller;
    indicate(session);
    return;
  }
  await cleanup;
  if (share !== session) return;
  const entries = [...session.tabs.values()];
  let input = command.input;
  if (input.op === 'selectTab') {
    const { tabId } = input;
    const selected = entries.find((tab) => tab.id === tabId);
    if (!selected) {
      session.port.postMessage({ id: command.id, rejected: true });
      return;
    }
    session.current = selected;
    indicate(session);
    input = { op: 'read' };
  }

  const entry = session.current;
  let frame = await run(entry, input);
  if (frame.rejected) {
    await check(entry);
    session.port.postMessage({ id: command.id, rejected: true });
    return;
  }
  if (input.op !== 'read') {
    await wait(180);
    frame = await run(entry, { op: 'read' });
  }
  await check(entry);
  if (frame.rejected) throw new Error('Capture unavailable');
  const { width, height } = frame;
  const jpeg = session.request
    ? await bounded(captureSelected(entry.tabId, width, height))
    : (await bounded(chrome.runtime.sendMessage({ to: 'capture', id: entry.id, width, height }))).jpeg;
  await check(entry);
  if (!jpeg) throw new Error('Capture unavailable');
  let tabs;
  if (entries.length > 1) {
    tabs = entries.map(({ id, title }, index) => ({
      id,
      title: index + 1 + ' · ' + title,
      active: entry.id === id,
    }));
  }
  session.port.postMessage({ id: command.id, frame: { ...frame, ...(tabs && { tabs }), jpeg } });
}

// Chrome can grant a stream before a newly foregrounded tab has painted.
// Wait for a paint opportunity in the exact document already checked by run().
// A tab hidden again during startup must not hold up the group.
function waitForPaint() {
  if (document.visibilityState !== 'visible') return;
  return new Promise<void>((resolve) => {
    let frame: number;
    const finish = () => {
      clearTimeout(timeout);
      cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', finish);
      resolve();
    };
    const timeout = setTimeout(finish, 200);
    document.addEventListener('visibilitychange', finish);
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(finish);
    });
  });
}

async function begin(session: Share, entry: Entry, first: boolean) {
  await check(entry);
  await run(entry, { op: 'read' });
  await check(entry);
  if (session.request) {
    const target = { tabId: entry.tabId };
    await chrome.debugger.attach(target, '1.3');
    session.attached = true;
    await check(entry);
    // Chrome may stop producing frames for an occluded tab. Keep only the
    // selected surface rendering. No screencast events are forwarded or saved.
    await bounded(
      chrome.debugger.sendCommand(target, 'Page.startScreencast', {
        format: 'jpeg',
        quality: 25,
        maxWidth: 32,
        maxHeight: 32,
        everyNthFrame: 5,
      }),
    );
    await check(entry);
  } else {
    if (first) {
      if (await bounded(chrome.offscreen.hasDocument())) await bounded(chrome.offscreen.closeDocument());
      await check(entry);
      await bounded(
        chrome.offscreen.createDocument({
          url: 'capture.html',
          reasons: ['USER_MEDIA' as chrome.offscreen.Reason],
          justification:
            'Stream only the tabs explicitly shared with GAIA Code, even while another tab is active.',
        }),
      );
    }
    await check(entry);
    if (!entry.documentId) throw new Error('No shared document');
    await bounded(
      chrome.scripting.executeScript({
        target: { tabId: entry.tabId, documentIds: [entry.documentId] },
        func: waitForPaint,
      }),
    );
    await check(entry);
    const streamId = await bounded(chrome.tabCapture.getMediaStreamId({ targetTabId: entry.tabId }));
    await check(entry);
    const response = await bounded(chrome.runtime.sendMessage({ to: 'capture', id: entry.id, streamId }));
    if (!response?.ready) throw new Error('Could not capture this tab.');
    await check(entry);
  }
  await session.group.include(entry).catch(() => {});
  await check(entry);
  if (!first) {
    indicate(session);
    return;
  }

  const port = chrome.runtime.connectNative('org.gaiaframework.code.tab');
  session.port = port;
  port.onDisconnect.addListener(() => {
    if (chrome.runtime.lastError) console.debug('Tab sharing disconnected from the desktop.');
    if (share === session) stop(true);
  });
  port.onMessage.addListener((command) => {
    respond(session, command).catch(() => {
      if (share === session) stop(true);
    });
  });
  port.postMessage({ origin: entry.origin, ...(session.request ? { request: session.request } : {}) });
}

async function connectFromChat(tab: Selected, request: string, grant: Grant) {
  if (share) return false;
  const entry = {
    id: crypto.randomUUID(),
    tabId: tab.id,
    origin: new URL(tab.url).origin,
    url: tab.url,
    title: (tab.title || 'Shared tab').slice(0, 90),
  };
  const session = {
    request,
    grant,
    group: new TabGroup(),
    origin: entry.origin,
    windowId: tab.windowId,
    tabs: new Map([[tab.id, entry]]),
    current: entry,
    bound: true,
  };
  share = session;
  badge('…', 'Connecting for this turn', tab.id);
  cleanup = cleanup
    .then(() => begin(session, entry, true))
    .catch(() => {
      if (share === session) stop(true);
    });
  await cleanup;
  return share === session;
}

listenForChat(
  connectFromChat,
  () => {
    if (share?.request) stop();
  },
  (id) => {
    if (share?.request && share.current.tabId === id) stop();
  },
  () => share?.grant,
);

// Only the chat package has a settings page and persistent storage. The
// separate development build remains a direct, gesture-only toolbar action.
const hasOptions = Boolean(chrome.runtime.getManifest().options_page);
let toolbarRevision = 0;
if (hasOptions) {
  chrome.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === 'install') void chrome.runtime.openOptionsPage();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.toolbarSharing || changes.toolbarSharing.newValue === true) return;
    toolbarRevision++;
    if (share && !share.request) stop();
  });
}

chrome.action.onClicked.addListener(async (tab) => {
  if (tab.id === undefined) return;
  if (share?.tabs.has(tab.id)) return stop();
  if (hasOptions) {
    const revision = toolbarRevision;
    const settings: { toolbarSharing?: boolean } = await chrome.storage.local
      .get('toolbarSharing')
      .catch(() => ({}));
    if (revision !== toolbarRevision || share?.tabs.has(tab.id)) return;
    if (settings.toolbarSharing !== true) return chrome.runtime.openOptionsPage();
  }
  startToolbarShare(tab);
});

function startToolbarShare(tab: chrome.tabs.Tab) {
  if (tab.id === undefined || !tab.active || !tab.url || tab.incognito || tab.status !== 'complete') {
    if (!share) stop(true);
    return;
  }
  const { origin, protocol, hostname } = new URL(tab.url);
  if (!(protocol === 'https:' || (protocol === 'http:' && hostname === '127.0.0.1'))) {
    return badge('!', 'Choose an approved website', tab.id);
  }
  if (
    share &&
    (share.bound || share.origin !== origin || share.windowId !== tab.windowId || share.tabs.size >= 8)
  ) {
    // A per-tab action overrides the default badge even after the share ends.
    share.blockedTabs ??= new Set();
    share.blockedTabs.add(tab.id);
    return badge('!', 'Stop the current share before sharing this tab', tab.id);
  }
  const entry = {
    id: crypto.randomUUID(),
    tabId: tab.id,
    origin,
    url: tab.url,
    title: (tab.title || 'Shared tab').slice(0, 90),
  };
  const first = !share;
  const session: Share = (share ??= {
    group: new TabGroup(),
    origin,
    windowId: tab.windowId,
    tabs: new Map(),
    current: entry,
    bound: false,
  });
  session.tabs.set(tab.id, entry);
  badge('…', 'Connecting to GAIA Code', tab.id);
  // A new group cannot reuse the previous offscreen document.
  cleanup = cleanup
    .then(() => begin(session, entry, first))
    .catch(() => {
      if (share === session) stop(true);
    });
}

chrome.runtime.onMessage.addListener(({ ended }, sender) => {
  if (
    sender.id === chrome.runtime.id &&
    ended &&
    share &&
    [...share.tabs.values()].some((t) => t.id === ended)
  )
    stop();
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (share?.tabs.has(id) && (change.status === 'loading' || change.url || change.discarded)) stop();
});
chrome.tabs.onRemoved.addListener((id) => {
  if (share?.tabs.has(id)) stop();
});
chrome.tabs.onReplaced.addListener((_, removed) => {
  if (share?.tabs.has(removed)) stop();
});
