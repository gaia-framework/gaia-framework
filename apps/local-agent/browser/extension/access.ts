// Browser access and GAIA policy are independent. A local approval can narrow
// the origins offered by the host, never add one.
export type Decision = 'once' | 'site' | 'all' | 'deny';
export interface Grant {
  origin?: string;
  decision?: Decision;
}
type Source = { id: number; url: string; title?: string };
type PromptInfo = { origin?: string; title?: string; directory?: boolean };
type Pending = {
  id: string;
  url: string;
  info: PromptInfo;
  resolve: (value: Decision) => void;
  timer?: ReturnType<typeof setTimeout>;
  windowId?: number;
  decision?: Decision;
};
type Port = Pick<chrome.runtime.Port, 'postMessage'>;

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

export function permitted(grant: Grant, scope: Awaited<ReturnType<typeof policy>>) {
  return (
    scope.enabled &&
    (scope.all || (grant.origin && scope.saved.includes(grant.origin)) || grant.decision === 'once')
  );
}

// A prompt has no authority of its own. The signed listener must still
// confirm the same request after the user's decision.
export class ApprovalPrompt {
  pending?: Pending;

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

  cancel(id?: string) {
    const prompt = this.pending;
    if (!prompt || (id && prompt.id !== id)) return;
    this.finish(prompt, 'deny');
  }

  finish(prompt: Pending, decision: Decision) {
    if (this.pending !== prompt) return;
    this.pending = undefined;
    clearTimeout(prompt.timer);
    if (prompt.windowId !== undefined) void chrome.windows.remove(prompt.windowId).catch(() => {});
    prompt.resolve(decision);
  }

  waiting(id: string) {
    const prompt = this.pending;
    if (prompt && prompt.id === id && prompt.decision) this.finish(prompt, prompt.decision);
  }

  async ask(id: string, info: PromptInfo, port: Port): Promise<Decision> {
    if (this.pending) return 'deny';
    const url = chrome.runtime.getURL('approval.html') + '#' + encodeURIComponent(id);
    let resolve!: (choice: Decision) => void;
    const answer = new Promise<Decision>((done) => {
      resolve = done;
    });
    const prompt: Pending = { id, info, resolve, url };
    this.pending = prompt;
    prompt.timer = setTimeout(() => this.cancel(id), 110000);
    try {
      port.postMessage({ id, pending: true });
      const created = await chrome.windows.create({ type: 'popup', url, width: 470, height: 540 });
      if (!created || created.id === undefined || !Number.isInteger(created.id)) this.cancel(id);
      else if (this.pending !== prompt) await chrome.windows.remove(created.id).catch(() => {});
      else prompt.windowId = created.id;
    } catch {
      this.cancel(id);
    }
    return answer;
  }
}

export async function approve(
  prompt: ApprovalPrompt,
  lookup: { id: string },
  tab: Source | undefined,
  port: Port,
): Promise<Grant | undefined> {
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
