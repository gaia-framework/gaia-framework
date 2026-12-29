import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { CodeError, requireCode, type Grant } from '../../../../modules/code/domain/Session.js';
import { ChatTabs, type Selector, type TabInfo } from '../chat/ChatTabs.js';
import { desktopBridgeRequest } from './DesktopBridgeRequest.js';
import type { BrowserDriver, Command, Frame } from '../Protocol.js';
import type { Access, Destination } from '../targets/Targets.js';

type Connection = NonNullable<NonNullable<Grant['browser']>['chrome']>[number];
type Delivery = {
  id: string;
  input: Command;
  offered: boolean;
  finish(frame?: Frame, rejected?: boolean): void;
};
type Share = {
  id: string;
  origin: string;
  seen: number;
  sequence: number;
  task?: string;
  request?: string;
  controller?: 'human' | 'agent';
  delivery?: Delivery;
  ending?: boolean;
  expires: NodeJS.Timeout;
};

function authenticate(key: Buffer, message: string) {
  return createHmac('sha256', key).update(message).digest();
}

function permits(connection: Connection, origin: string) {
  if (!URL.canParse(origin)) return false;
  const site = new URL(origin);
  if (site.origin !== origin) return false;
  const https = site.protocol === 'https:';
  const fixture = site.protocol === 'http:' && site.hostname === '127.0.0.1';
  return (
    (https && connection.allowSelectedHttps === true) ||
    ((https || fixture) && Array.isArray(connection.origins) && connection.origins.includes(origin))
  );
}

function observation(raw: Frame, origin: string): Frame {
  const { width, height, jpeg } = raw;
  requireCode(
    Number.isInteger(width) &&
      width > 0 &&
      width <= 8192 &&
      Number.isInteger(height) &&
      height > 0 &&
      height <= 8192 &&
      jpeg &&
      jpeg.length < 430000 &&
      jpeg.startsWith('/9j/') &&
      /^[a-zA-Z0-9+/=]+$/.test(jpeg),
    'Invalid tab capture.',
  );
  const tabs = raw.tabs;
  if (tabs !== undefined) {
    requireCode(
      Array.isArray(tabs) &&
        tabs.length > 0 &&
        tabs.length <= 8 &&
        tabs.every(
          (tab) =>
            tab &&
            typeof tab.id === 'string' &&
            /^[a-f0-9-]{36}$/.test(tab.id) &&
            typeof tab.title === 'string' &&
            typeof tab.active === 'boolean',
        ) &&
        new Set(tabs.map((tab) => tab.id)).size === tabs.length &&
        tabs.filter((tab) => tab.active).length === 1,
      'Invalid tab selection.',
    );
  }
  const elements = Array.isArray(raw.elements)
    ? raw.elements
        .slice(0, 48)
        .flatMap((item) =>
          item &&
          Number.isInteger(item.x) &&
          Number.isInteger(item.y) &&
          item.x >= 0 &&
          item.y >= 0 &&
          item.x < width &&
          item.y < height &&
          typeof item.role === 'string' &&
          typeof item.name === 'string'
            ? [{ name: item.name.slice(0, 100), role: item.role.slice(0, 24), x: item.x, y: item.y }]
            : [],
        )
    : [];
  return {
    address: origin,
    tabs: tabs?.map(({ id, title, active }, index) => ({
      id,
      title: title.trim().slice(0, 100) || 'Tab ' + (index + 1),
      active,
    })),
    width,
    height,
    jpeg,
    elements,
    page: typeof raw.page === 'string' ? raw.page.slice(0, 4000) : undefined,
  };
}

// Each host has an independent random key provisioned outside the extension.
// A task can bind a toolbar share or accept its own one-time chat request.
export class DesktopShares {
  private readonly chat: ChatTabs;
  private readonly live = new Map<string, Share>();
  private readonly retired = new Map<string, number>();

  constructor(
    private readonly grants: () => Grant[],
    lifetime: AbortSignal,
  ) {
    this.chat = new ChatTabs(lifetime);
    lifetime.addEventListener(
      'abort',
      () => {
        for (const name of this.live.keys()) this.remove(name);
      },
      { once: true },
    );
  }

  private remove(name: string) {
    const entry = this.live.get(name);
    this.live.delete(name);
    if (entry) {
      this.retired.set(entry.id, Date.now() + 31000);
      clearTimeout(entry.expires);
      entry.delivery?.finish();
    }
  }

  async poll(input: unknown) {
    const authenticateHost = async () => {
      const parsed = desktopBridgeRequest.safeParse(input);
      requireCode(parsed.success, 'Invalid share.', 403);
      const { host: name, body: payload, signature } = parsed.data;
      const configured = this.grants().flatMap((g) =>
        (g.browser?.chrome ?? []).filter(
          (c) => g.interactive === true && c.id === name && g.users.includes(c.owner),
        ),
      );
      requireCode(configured.length === 1, 'Unknown host.', 403);
      const connection = configured[0];
      const key = await readFile(connection.keyFile);
      const mac = Buffer.from(signature, 'hex');
      requireCode(
        key.length === 32 &&
          mac.length === 32 &&
          timingSafeEqual(mac, authenticate(key, 'request/' + name + '/' + payload)),
        'Untrusted host.',
        403,
      );
      return { name, connection, key, payload };
    };
    const { name, connection, key, payload } = await authenticateHost();

    const {
      id,
      sequence,
      at,
      origin,
      reply,
      end,
      listen,
      failed,
      ambiguous,
      denied,
      pending,
      request,
      result,
    } = JSON.parse(payload);
    requireCode(
      typeof id === 'string' &&
        /^[a-f0-9-]{36}$/.test(id) &&
        Number.isSafeInteger(at) &&
        Math.abs(at - Date.now()) <= 30000 &&
        Number.isSafeInteger(sequence) &&
        sequence > 0,
      'Invalid share.',
      403,
    );
    if (listen === true) {
      const pollChat = () => {
        requireCode(
          connection.allowTaskRequests === true && !origin && !reply && !end,
          'Chat connection disabled.',
          403,
        );
        if (result) {
          requireCode(
            connection.allowSelectedHttps === true &&
              Array.isArray(result.items) &&
              result.items.every(
                (item: TabInfo) =>
                  item &&
                  typeof item.id === 'string' &&
                  /^[a-f0-9-]{36}$/.test(item.id) &&
                  typeof item.site === 'string' &&
                  permits(connection, item.site) &&
                  typeof item.title === 'string' &&
                  item.title.length <= 120,
              ),
            'Invalid Chrome directory.',
            403,
          );
          result.items = result.items.map(({ id, title, site }: TabInfo) => ({ id, title, site }));
        }
        requireCode(
          pending === undefined || (typeof pending === 'string' && !result && !failed),
          'Invalid Chrome approval.',
          403,
        );
        const lookup =
          pending === undefined
            ? this.chat.check(name, { failed, ambiguous: ambiguous === true, denied: denied === true, result })
            : undefined;
        const body = JSON.stringify({
          id,
          sequence,
          waiting: pending === undefined ? undefined : this.chat.waiting(name, pending, id, sequence),
          lookup: lookup && {
            ...lookup,
            origins: connection.origins,
            allowSelectedHttps: connection.allowSelectedHttps === true,
          },
        });
        return { body, signature: authenticate(key, 'response/' + name + '/' + body).toString('hex') };
      };
      return pollChat();
    }
    requireCode(typeof origin === 'string' && permits(connection, origin), 'Invalid share.', 403);
    for (const [id, expiry] of this.retired) {
      if (expiry < Date.now()) this.retired.delete(id);
    }
    requireCode(!this.retired.has(id), 'Closed desktop share.', 409);
    const activeShare = () => {
      let share = this.live.get(name);
      // The signed first packet can replace a stale process after Chrome
      // closes its native port without waiting for a final HTTP round trip.
      if (
        share &&
        sequence === 1 &&
        !end &&
        id !== share.id &&
        (share.ending || Date.now() - share.seen > 10_000)
      ) {
        this.remove(name);
        share = undefined;
      }
      if (!share && sequence === 1 && !end) {
        if (request !== undefined) {
          requireCode(
            connection.allowTaskRequests === true && typeof request === 'string',
            'Not available.',
            403,
          );
          this.chat.accept(name, request);
        }
        share = {
          request,
          id,
          origin,
          seen: Date.now(),
          sequence: 0,
          expires: setTimeout(() => this.remove(name), 65000).unref(),
        };
        this.live.set(name, share);
      }
      return share;
    };
    const share = activeShare();
    requireCode(
      share?.id === id && share.origin === origin && sequence > share.sequence,
      'Desktop sharing expired.',
      409,
    );
    requireCode(!share.request || connection.allowTaskRequests === true, 'Chrome access disabled.', 403);
    share.seen = Date.now();
    share.sequence = sequence;
    share.expires.refresh();
    const delivery = share.delivery;
    if (reply && delivery && reply.id === delivery.id) {
      delivery.finish(reply.frame ? observation(reply.frame, origin) : undefined, reply.rejected === true);
    }
    const offer = share.delivery;
    const stop = !!(end || share.ending);
    if (stop) this.remove(name);
    const command = !stop && offer && !offer.offered ? { id: offer.id, input: offer.input } : undefined;
    if (offer) offer.offered = true;
    const body = JSON.stringify({ id, sequence, command, stop, controller: share.controller });
    return { body, signature: authenticate(key, 'response/' + name + '/' + body).toString('hex') };
  }

  private desktop(access: Access) {
    const { grant, task } = access;
    const hosts = (grant.browser?.chrome ?? []).filter(
      (item) => item.owner === task.owner && item.allowTaskRequests === true && this.chat.online(item.id),
    );
    requireCode(hosts.length === 1, 'Enable Connect from chat on one approved Chrome desktop.', 409);
    const connection = hosts[0];
    const existing = this.live.get(connection.id);
    if (existing && Date.now() - existing.seen > 10_000) this.remove(connection.id);
    else
      requireCode(
        !existing || existing.ending,
        'Stop the current Chrome share before connecting another tab.',
        409,
      );
    return connection;
  }

  async directory(access: Access, signal: AbortSignal) {
    const connection = this.desktop(access);
    requireCode(connection.allowSelectedHttps === true, 'Chrome tab discovery is disabled.', 403);
    let items: TabInfo[] = [];
    await this.chat.request(connection.id, { list: true }, signal, (tabs) => {
      items = tabs;
    });
    return items;
  }

  async fromChat(access: Access, selector: Selector, signal: AbortSignal) {
    const connection = this.desktop(access);
    const id = await this.chat.request(connection.id, selector, signal);
    const share = this.live.get(connection.id);
    requireCode(share && share.request === id && !share.task, 'Chrome request expired.', 409);
    share.task = access.task.id;
    share.controller = 'human';
    return this.driver(connection, share);
  }

  targets({ grant, task }: Access): Destination[] {
    return (grant.browser?.chrome ?? []).flatMap((connection) => {
      const share = this.live.get(connection.id);
      if (
        !share ||
        share.request ||
        share.ending ||
        Date.now() - share.seen > 10000 ||
        connection.owner !== task.owner ||
        !permits(connection, share.origin) ||
        (share.task && share.task !== task.id)
      )
        return [];
      return [
        {
          target: {
            id: 'chrome-' + connection.id,
            label: connection.label,
            kind: 'chrome' as const,
            hint:
              'Explicitly shared tabs on ' +
              share.origin +
              '. Select each tab in Chrome before opening. Stop sharing in Chrome at any time.',
          },
          agent: grant.agentDebug === true,
          open: () => {
            requireCode(
              !share.task && this.live.get(connection.id) === share && !share.ending,
              'Tab unavailable.',
              409,
            );
            share.task = task.id;
            share.controller = 'human';
            return Promise.resolve(this.driver(connection, share));
          },
        },
      ];
    });
  }

  private driver(connection: Connection, share: Share): BrowserDriver {
    let tabs: string[] | undefined;
    return {
      get actions() {
        return ['click', 'scroll', 'text', 'key', ...((tabs?.length ?? 0) > 1 ? ['selectTab'] : [])];
      },
      control: (actor) => {
        share.controller = actor;
      },
      perform: (input) =>
        new Promise<Frame>((resolve, reject) => {
          requireCode(
            this.live.get(connection.id) === share &&
              !share.ending &&
              !share.delivery &&
              Date.now() - share.seen < 10000,
            'Tab disconnected.',
            410,
          );
          requireCode(input.op !== 'selectTab' || tabs?.includes(input.tabId!), 'Unknown tab.', 409);
          const timeout = setTimeout(() => share.delivery?.finish(), 15000).unref();
          share.delivery = {
            id: randomUUID(),
            input,
            offered: false,
            finish: (frame, rejected) => {
              clearTimeout(timeout);
              share.delivery = undefined;
              if (rejected) {
                const message =
                  input.op === 'scroll'
                    ? 'The page did not scroll. Try another area or direction.'
                    : 'Unsupported control. Select a page control and try again.';
                reject(new CodeError(422, message));
              } else if (frame) {
                const ids = frame.tabs?.map((tab) => tab.id) ?? [];
                if (tabs && (tabs.length !== ids.length || ids.some((id, i) => tabs![i] !== id))) {
                  reject(new CodeError(410, 'Shared tabs changed. Start a new share.'));
                  return;
                }
                tabs = ids;
                resolve(frame);
              } else reject(new CodeError(410, 'Desktop tab stopped sharing.'));
            },
          };
        }),
      close: async () => {
        share.ending = true;
        share.delivery?.finish();
      },
    };
  }
}
