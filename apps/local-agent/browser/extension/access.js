// Browser access and GAIA policy are independent. A local approval can narrow
// the origins offered by the host, never add one.
const settings = ['connectFromChat', 'accessMode', 'allowedOrigins'];

export async function policy() {
  const data = await chrome.storage.local.get(settings);
  // Earlier builds had a single explicit all-sites opt-in. Preserve that
  // choice on upgrade. Fresh activations always write an explicit mode.
  const enabled = data.connectFromChat === true;
  const all = enabled && (data.accessMode === 'all' || data.accessMode === undefined);
  const saved = Array.isArray(data.allowedOrigins) ? data.allowedOrigins : [];
  return { enabled, all, saved };
}

export function permitted(grant, scope) {
  return (
    scope.enabled &&
    (scope.all || (grant.origin && scope.saved.includes(grant.origin)) || grant.decision === 'once')
  );
}

// A prompt has no authority of its own. The signed listener must still
// confirm the same request after the user's decision.
export class ApprovalPrompt {
  pending;

  constructor() {
    chrome.windows.onRemoved.addListener((windowId) => {
      const prompt = this.pending;
      if (prompt && prompt.windowId === windowId && !prompt.decision) this.cancel();
    });
    chrome.runtime.onMessage.addListener((message, sender, respond) => {
      const prompt = this.pending;
      if (
        !prompt ||
        sender.id !== chrome.runtime.id ||
        sender.url !== prompt.url ||
        message?.id !== prompt.id
      )
        return;
      if (message.type === 'chromeApprovalInfo') {
        respond(prompt.info);
      } else if (message.type === 'chromeApprovalDecision') {
        const choices = prompt.info.directory ? ['once', 'deny'] : ['once', 'site', 'all', 'deny'];
        if (prompt.decision || !choices.includes(message.decision)) {
          respond({ ok: false });
          return;
        }
        prompt.decision = message.decision;
        respond({ ok: true });
        if (prompt.decision === 'deny') this.cancel();
      }
    });
  }

  cancel(id) {
    const prompt = this.pending;
    if (!prompt || (id && prompt.id !== id)) return;
    this.finish(prompt, 'deny');
  }

  finish(prompt, decision) {
    if (this.pending !== prompt) return;
    this.pending = undefined;
    clearTimeout(prompt.timer);
    if (prompt.windowId !== undefined) void chrome.windows.remove(prompt.windowId).catch(() => {});
    prompt.resolve(decision);
  }

  waiting(id) {
    const prompt = this.pending;
    if (prompt && prompt.id === id && prompt.decision) this.finish(prompt, prompt.decision);
  }

  async ask(id, info, port) {
    if (this.pending) return 'deny';
    const url = chrome.runtime.getURL('approval.html') + '#' + encodeURIComponent(id);
    let resolve;
    const answer = new Promise((done) => {
      resolve = done;
    });
    const prompt = { id, info, resolve, url };
    this.pending = prompt;
    prompt.timer = setTimeout(() => this.cancel(id), 110000);
    try {
      port.postMessage({ id, pending: true });
      const created = await chrome.windows.create({ type: 'popup', url, width: 470, height: 540 });
      if (!Number.isInteger(created?.id)) this.cancel(id);
      else if (this.pending !== prompt) await chrome.windows.remove(created.id).catch(() => {});
      else prompt.windowId = created.id;
    } catch {
      this.cancel(id);
    }
    return answer;
  }
}

export async function approve(prompt, lookup, tab, port) {
  const origin = tab ? new URL(tab.url).origin : undefined;
  const scope = await policy();
  if (!scope.enabled) return;
  if (permitted({ origin }, scope)) return { origin };
  const info = tab ? { origin, title: (tab.title || '').slice(0, 120) } : { directory: true };
  const decision = await prompt.ask(lookup.id, info, port);
  if (decision === 'deny') return;
  const current = await policy();
  if (!current.enabled) return;
  if (tab) {
    const selected = await chrome.tabs.get(tab.id);
    if (
      selected.url !== tab.url ||
      selected.status !== 'complete' ||
      selected.discarded ||
      selected.incognito
    )
      return;
  }
  if (decision === 'site' && origin && !current.saved.includes(origin)) {
    await chrome.storage.local.set({ allowedOrigins: [...current.saved, origin] });
  } else if (decision === 'all' && origin) {
    await chrome.storage.local.set({ accessMode: 'all' });
  }
  return { origin, decision };
}
