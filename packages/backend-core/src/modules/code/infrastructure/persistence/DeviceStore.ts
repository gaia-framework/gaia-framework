import { randomBytes, randomInt } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { type DevicePolicy, deviceId, enrollment } from '../../domain/DevicePolicy.js';
import { requireCode } from '../../domain/Session.js';
import { DeviceProof, signingKey } from './DeviceProof.js';

type Fields = Record<string, unknown>;
type Approval = { session: string; authority: string; scope: string[]; authenticatedAt: Date };
const day = 86_400_000;
const iso = (time: number) => new Date(time).toISOString();
const unknown = 'Device is no longer paired';

export class DeviceStore {
  readonly proofs = new DeviceProof();

  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS code_devices (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, origin TEXT NOT NULL UNIQUE,
      platform TEXT NOT NULL, label TEXT NOT NULL, publicKey TEXT NOT NULL,
      verification TEXT, expiry INTEGER NOT NULL, lastUsed INTEGER NOT NULL,
      session TEXT, authority TEXT, scope TEXT, authenticated INTEGER, revision INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS code_device_owner ON code_devices(owner);`);
    if (!db.prepare('PRAGMA table_info(keys)').all().some(c => c.name === 'deviceId')) {
      db.exec('ALTER TABLE keys ADD COLUMN deviceId TEXT');
    }
    db.exec('CREATE INDEX IF NOT EXISTS code_device_tokens ON keys(deviceId)');
  }

  private expiration(row: Fields, policy: DevicePolicy) {
    if (row.verification) return Number(row.expiry);
    if (!row.expiry && policy.allowUntilRemoved && row.platform !== 'web') return Infinity;
    return Math.min(Number(row.expiry) || Infinity, Number(row.lastUsed) + policy.idleDays * day);
  }

  private details(row: Fields, policy: DevicePolicy) {
    const expiry = this.expiration(row, policy);
    return {
      id: String(row.id), label: String(row.label), platform: String(row.platform),
      state: row.verification ? 'pending' : 'trusted',
      ...(typeof row.verification === 'string' && row.verification ? { verificationCode: row.verification } : {}),
      lastUsedAt: iso(Number(row.lastUsed)), untilRemoved: !Number.isFinite(expiry),
      canStayUntilRemoved: policy.allowUntilRemoved && row.platform !== 'web',
      expiresAt: Number.isFinite(expiry) ? iso(expiry) : '9999-12-31T23:59:59.000Z',
    };
  }

  origins(owner: string) {
    return this.db.prepare('SELECT id,session,revision FROM code_devices WHERE owner=? AND session IS NOT NULL')
      .all(owner).map(row => ({ id: String(row.id), session: String(row.session), revision: Number(row.revision) }));
  }

  list(owner: string, policy: DevicePolicy) {
    const rows = this.db.prepare(`SELECT * FROM code_devices WHERE owner=? AND
      (verification IS NULL OR EXISTS(SELECT 1 FROM keys WHERE hash=origin AND expiry>?))
      ORDER BY lastUsed DESC`).all(owner, Date.now());
    return rows.filter(row => this.expiration(row, policy) > Date.now()).map(row => this.details(row, policy));
  }

  enroll(owner: string, origin: string, body: Fields, policy: DevicePolicy) {
    requireCode(policy.enabled, 'Remembered devices are disabled', 403);
    const { label, platform, publicKey } = enrollment(body);
    signingKey(publicKey);
    const now = Date.now();
    this.db.prepare('DELETE FROM code_devices WHERE expiry>0 AND expiry<=?').run(now);
    requireCode(this.list(owner, policy).length < 50, 'Remove an unused device first', 409);
    const id = randomBytes(32).toString('hex');
    const verificationCode = randomInt(1_000_000).toString().padStart(6, '0');
    const expiry = now + 300_000;
    const insert = this.db.prepare(`INSERT OR IGNORE INTO code_devices
      (id,owner,origin,platform,label,publicKey,verification,expiry,lastUsed)
      SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS
      (SELECT 1 FROM keys WHERE hash=? AND owner=? AND kind='access' AND deviceId IS NULL AND expiry>?)`)
      .run(id, owner, origin, platform, label, publicKey, verificationCode, expiry, now, origin, owner, now);
    requireCode(insert.changes, 'Use a new temporary pairing', 409);
    return { id, verificationCode, expiresAt: iso(expiry) };
  }

  get(input: unknown, policy: DevicePolicy, allowPending = false) {
    requireCode(policy.enabled, 'Remembered devices are disabled', 403);
    const id = deviceId(input);
    const row = this.db.prepare('SELECT * FROM code_devices WHERE id=?').get(id);
    requireCode(row && this.expiration(row, policy) > Date.now(), unknown, 401);
    requireCode(allowPending || !row.verification, 'Waiting for approval in GAIA Assistant', 409);
    return { ...this.details(row, policy), owner: String(row.owner), publicKey: String(row.publicKey),
      scope: JSON.parse(String(row.scope ?? '[]')) as string[],
      origin: String(row.origin), revision: Number(row.revision), session: String(row.session),
      authenticatedAt: new Date(Number(row.authenticated)), authority: String(row.authority) };
  }

  approve(owner: string, body: Fields, principal: Approval, policy: DevicePolicy) {
    const device = this.get(body.id, policy, true);
    requireCode(owner === device.owner, unknown, 404);
    const pending = device.state === 'pending';
    requireCode(device.verificationCode === body.verificationCode, 'Check the code on your device', 403);
    if (pending) {
      const valid = this.db.prepare(`SELECT 1 FROM keys WHERE hash=? AND owner=? AND kind='access' AND expiry>?`)
        .get(device.origin, owner, Date.now());
      requireCode(valid, 'Temporary pairing ended', 401);
    }
    requireCode(body.untilRemoved === undefined || (pending && typeof body.untilRemoved === 'boolean'));
    const unlimited = pending ? body.untilRemoved === true : device.untilRemoved;
    requireCode(!unlimited || device.canStayUntilRemoved, 'A time limit is required', 403);
    const now = Date.now();
    this.db.prepare(`UPDATE code_devices SET verification=NULL,session=?,authority=?,scope=?,authenticated=?,
      expiry=?,lastUsed=?,revision=revision+1 WHERE id=? AND owner=?`)
      .run(principal.session, principal.authority, JSON.stringify(principal.scope), principal.authenticatedAt.getTime(),
        unlimited ? 0 : now + policy.idleDays * day, now, device.id, owner);
    // A temporary credential never acquires a trusted device's authority.
    this.db.prepare('DELETE FROM keys WHERE hash=? OR deviceId=?').run(device.origin, device.id);
    return device.origin;
  }

  touch(id: string, revision: number, policy: DevicePolicy) {
    const device = this.get(id, policy);
    requireCode(device.revision === revision, 'Device authorization changed', 409);
    const now = Date.now();
    this.db.prepare('UPDATE code_devices SET lastUsed=?,expiry=? WHERE id=?')
      .run(now, device.untilRemoved ? 0 : now + policy.idleDays * day, id);
    return device;
  }

  cancelPending(hash: string) {
    this.db.prepare('DELETE FROM code_devices WHERE origin=? AND verification IS NOT NULL').run(hash);
  }

  remove(owner: string, id: string) {
    const removed = this.db.prepare('DELETE FROM code_devices WHERE owner=? AND id=? RETURNING origin').get(owner, id);
    if (!removed) return false;
    this.db.prepare('DELETE FROM keys WHERE deviceId=? OR hash=?').run(id, String(removed.origin));
    return String(removed.origin);
  }
}
