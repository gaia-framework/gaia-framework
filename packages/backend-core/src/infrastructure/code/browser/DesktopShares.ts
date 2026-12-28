import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { CodeError, field, requireCode, type Grant } from '../../../modules/code/domain/Session.js';
import type { BrowserDriver, Command, Frame } from './Protocol.js';
import type { Access, Destination } from './Targets.js';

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
  controller?: 'human' | 'agent';
  delivery?: Delivery;
  ending?: boolean;
  expires: NodeJS.Timeout;
};

function authenticate(key: Buffer, message: string) {
  return createHmac('sha256', key).update(message).digest();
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
// A task can only bind to a share initiated in that desktop's current tab.
export class DesktopShares {
  private readonly live = new Map<string, Share>();
  private readonly retired = new Map<string, number>();

  constructor(
    private readonly grants: () => Grant[],
    lifetime: AbortSignal,
  ) {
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

  async poll(input: { host: string; body: string; signature: string }) {
    const name = field(input.host, 64);
    const configured = this.grants().flatMap((g) =>
      (g.browser?.chrome ?? []).filter(
        (c) => g.interactive === true && c.id === name && g.users.includes(c.owner),
      ),
    );
    requireCode(configured.length === 1, 'Unknown host.', 403);
    const connection = configured[0];
    const key = await readFile(connection.keyFile);
    const payload = field(input.body, 490000);
    const mac = Buffer.from(field(input.signature, 64), 'hex');
    requireCode(
      key.length === 32 &&
        mac.length === 32 &&
        timingSafeEqual(mac, authenticate(key, 'request/' + name + '/' + payload)),
      'Untrusted host.',
      403,
    );

    const { id, sequence, at, origin, reply, end } = JSON.parse(payload);
    requireCode(
      typeof id === 'string' &&
        /^[a-f0-9-]{36}$/.test(id) &&
        Number.isSafeInteger(at) &&
        Math.abs(at - Date.now()) <= 30000 &&
        Number.isSafeInteger(sequence) &&
        typeof origin === 'string' &&
        connection.origins.includes(origin),
      'Invalid share.',
      403,
    );
    for (const [id, expiry] of this.retired) {
      if (expiry < Date.now()) this.retired.delete(id);
    }
    requireCode(!this.retired.has(id), 'Closed desktop share.', 409);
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
      share = {
        id,
        origin,
        seen: Date.now(),
        sequence: 0,
        expires: setTimeout(() => this.remove(name), 65000).unref(),
      };
      this.live.set(name, share);
    }
    requireCode(
      share && share.id === id && share.origin === origin && sequence > share.sequence,
      'Desktop sharing expired.',
      409,
    );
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

  targets({ grant, task }: Access): Destination[] {
    return (grant.browser?.chrome ?? []).flatMap((connection) => {
      const share = this.live.get(connection.id);
      if (
        !share ||
        share.ending ||
        Date.now() - share.seen > 10000 ||
        connection.owner !== task.owner ||
        !connection.origins.includes(share.origin) ||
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
          open: async () => {
            requireCode(
              !share.task && this.live.get(connection.id) === share && !share.ending,
              'Tab unavailable.',
              409,
            );
            share.task = task.id;
            share.controller = 'human';
            return this.driver(connection, share);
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
              if (rejected)
                reject(new CodeError(422, 'Unsupported control. Select a page control and try again.'));
              else if (frame) {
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
