import type { Request } from 'express';
import { requireCode } from '../../modules/code/domain/Session.js';
import { deviceId, devicePolicy } from '../../modules/code/domain/DevicePolicy.js';
import { CodeHost } from './CodeHost.js';

type Authority = (owner: string, session: string) => Promise<string>;
type Fields = Record<string, unknown>;

/** The coordinator owns the challenge cache. No client may exchange a bearer
 * for a durable credential without an independent approval in Assistant. */
export class DeviceAccess {
  constructor(
    private readonly host: CodeHost,
    private readonly authority: Authority,
    private readonly revoked: (owner: string, sessions: string[]) => Promise<Set<string>>,
    private readonly disconnect: (key: string) => Promise<void>,
  ) {}

  policy() {
    return devicePolicy(this.host.config().trustedDevices);
  }

  get(id: string) {
    return this.host.journal.trusted.get(id, this.policy());
  }

  async publicRoute(req: Request) {
    if (req.method === 'GET' && req.path === '/devices/policy') return this.policy();
    if (req.method !== 'POST') return;
    const store = this.host.journal.trusted;
    const body: Fields = req.body ?? {};
    if (req.path === '/devices/challenge') {
      const forget = body.purpose === 'forget';
      requireCode(forget || body.purpose === undefined);
      const device = store.get(body.id, forget ? { ...this.policy(), enabled: true } : this.policy(), forget);
      return store.proofs.challenge(device.id, forget);
    }
    const forget = req.path === '/devices/forget';
    if (!forget && req.path !== '/devices/resume') return;
    const device = store.get(body.id, forget ? { ...this.policy(), enabled: true } : this.policy(), forget);
    const { id, owner, publicKey, revision, authenticatedAt } = device;
    store.proofs.consume(id, publicKey, body, forget);
    if (forget) {
      await this.host.write(() => this.remove(owner, id));
      return {};
    }
    const session = 'device:' + id;
    const authority = await this.authority(owner, session);
    return this.host.write(() => {
      store.touch(id, revision, this.policy());
      const lifetime = CodeHost.policy(this.host.config()).accessSeconds;
      const access = this.host.journal.issue(owner, 'access', authority, session, lifetime, authenticatedAt, {
        deviceId: id,
      });
      return { ...access, renewable: false };
    });
  }

  private async ended(owner: string) {
    const store = this.host.journal.trusted;
    const origins = store.origins(owner);
    if (!origins.length) return new Set<string>();
    const ended = await this.revoked(owner, [...new Set(origins.map(item => item.session))]);
    // A concurrent verification may have moved a device to a different session.
    return new Set(store.origins(owner).filter(item => ended.has(item.session)).map(item => item.id));
  }

  // Called inside the coordinator write fence only.
  async prune(owner: string) {
    for (const id of await this.ended(owner)) await this.remove(owner, id);
  }

  async list(owner: string) {
    const ended = await this.ended(owner);
    const journal = this.host.journal;
    const active = journal.trusted.list(owner, this.policy()).filter(item => !ended.has(item.id));
    return { devices: [...active, ...journal.devices(owner)] };
  }

  async remove(owner: string, id: string) {
    const journal = this.host.journal;
    const origin = journal.trusted.remove(owner, deviceId(id));
    if (origin) {
      await this.disconnect(origin);
      await this.disconnect(id);
    } else {
      await this.disconnect(journal.disconnect(owner, id));
    }
  }

  async approve(owner: string, body: Fields, session: string, authenticatedAt: Date | undefined,
    scope: () => string[]) {
    requireCode(session && authenticatedAt && Number.isFinite(authenticatedAt.getTime()), 'Sign in again', 401);
    const store = this.host.journal.trusted;
    const device = store.get(body.id, this.policy(), true);
    requireCode(device.owner === owner, 'Unknown device', 404);
    // Reverification cannot revive a device whose authorizing session was signed out.
    if (device.state === 'trusted') {
      await this.authority(owner, 'verify:' + device.id);
    } else {
      const source = this.host.journal.activeDevice(device.origin);
      requireCode(source.session && source.owner === owner &&
        source.authority === await this.authority(owner, source.session), 'Pairing ended', 401);
    }
    const authority = await this.authority(owner, session);
    const previous = store.get(device.id, this.policy(), true);
    requireCode(device.revision === previous.revision, 'Device authorization changed', 409);
    const origin = store.approve(owner, body, { session, authenticatedAt, authority, scope: scope() }, this.policy());
    await this.disconnect(origin);
    await this.disconnect(device.id);
    return this.list(owner);
  }
}
