import { randomUUID } from 'node:crypto';
import { CodeError, requireCode } from '../../../../modules/code/domain/Session.js';
import { naturalChromeRequest } from './ChromeRequest.js';

// Only the direct text submitted by the paired user is parsed. A tool, a page,
// a queued follow-up or a model message cannot request a desktop connection.
export function chromeSelector(prompt: string) {
  if (/^@chrome\s+tabs(?:\s|$)/i.test(prompt)) return { list: true as const };
  if (!/^@chrome(?:\s|$)/i.test(prompt)) return naturalChromeRequest(prompt);
  const match = /^@chrome\s+(?:"([^"\r\n]{1,120})"|([a-z0-9.-]{1,120}))\s+\S/i.exec(prompt);
  requireCode(
    match && (match[1] ?? match[2]).trim(),
    'Use @chrome site.com or @chrome "tab title" followed by instructions.',
    422,
  );
  requireCode(
    match[1] || match[2].toLowerCase() === 'active' || /^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/i.test(match[2]),
    'Enter the full site name, such as youtube.com, or put the tab title in quotes.',
    422,
  );
  return match[1] ? { title: match[1].trim() } : { site: match[2].toLowerCase() };
}

export type Selector = NonNullable<ReturnType<typeof chromeSelector>> | { token: string };
export type TabInfo = { id: string; site: string; title: string };
type Response = {
  failed?: string;
  ambiguous?: boolean;
  denied?: boolean;
  result?: { id: string; items: TabInfo[] };
};
type Request = {
  id: string;
  selector: Selector;
  offered?: boolean;
  heartbeat?: { listener: string; sequence: number };
  refresh(): void;
  receive?: (tabs: TabInfo[]) => void;
  finish(error?: CodeError): void;
};

const responseMs = 12_000;
const approvalMs = 120_000;

// Only the requested title fragment or domain travels to the desktop.
// Named tabs are matched in Chrome. Only an explicit directory request can
// return titles and origins, never full URLs or native Chrome identifiers.
export class ChatTabs {
  private readonly pending = new Map<string, Request>();
  private readonly listeners = new Map<string, number>();

  constructor(private readonly lifetime: AbortSignal) {
    lifetime.addEventListener(
      'abort',
      () => {
        for (const request of this.pending.values()) request.finish(new CodeError(410, 'Browser closed.'));
        this.listeners.clear();
      },
      { once: true },
    );
  }

  online(host: string) {
    return (this.listeners.get(host) ?? 0) > Date.now() - responseMs;
  }

  // A heartbeat belongs only to the offered request. If that turn was
  // cancelled, the old listener must not take the next turn's lookup.
  waiting(host: string, id: string, listener: string, sequence: number) {
    const request = this.pending.get(host);
    if (!request?.offered || request.id !== id) return;
    const previous = request.heartbeat;
    if (previous && (previous.listener !== listener || previous.sequence >= sequence)) return;
    request.heartbeat = { listener, sequence };
    this.listeners.set(host, Date.now());
    request.refresh();
    return id;
  }

  check(host: string, { failed, ambiguous, denied, result }: Response = {}) {
    this.listeners.set(host, Date.now());
    const request = this.pending.get(host);
    if (!request) return;
    if (request.offered && request.receive && result?.id === request.id) {
      request.receive(result.items);
      request.finish();
      return;
    }
    if (failed === request.id) {
      if (denied) {
        request.finish(new CodeError(403, 'Chrome access was declined.'));
        return;
      }
      const message = ambiguous
        ? 'Several tabs match. Use @chrome "a more specific title" to choose one.'
        : 'No accessible tab matched. Check the title, site access and the open Chrome profile.';
      request.finish(new CodeError(409, message));
      return;
    }
    if (request.offered) return;
    request.offered = true;
    return { id: request.id, selector: request.selector };
  }

  async request(host: string, selector: Selector, signal: AbortSignal, receive?: (tabs: TabInfo[]) => void) {
    this.lifetime.throwIfAborted();
    signal.throwIfAborted();
    requireCode(!this.pending.has(host), 'Another Chrome request is in progress.', 409);
    const id = randomUUID();
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: CodeError) => {
        clearTimeout(timer);
        clearTimeout(deadline);
        signal.removeEventListener('abort', cancel);
        this.pending.delete(host);
        if (error) reject(error);
        else resolve();
      };
      const cancel = () => finish(new CodeError(410, 'Request stopped.'));
      const timer = setTimeout(
        () => finish(new CodeError(409, 'Chrome did not respond. Check Connect from chat.')),
        responseMs,
      );
      // Refresh only the liveness timer. An unanswered prompt has a fixed
      // upper bound even while its native host is still connected.
      const deadline = setTimeout(() => finish(new CodeError(409, 'Chrome approval timed out.')), approvalMs);
      signal.addEventListener('abort', cancel, { once: true });
      this.pending.set(host, { id, selector, finish, receive, refresh: () => timer.refresh() });
    });
    return id;
  }

  accept(host: string, id: string) {
    const request = this.pending.get(host);
    requireCode(request?.offered && !request.receive && request.id === id, 'Chrome request expired.', 409);
    request.finish();
  }
}
