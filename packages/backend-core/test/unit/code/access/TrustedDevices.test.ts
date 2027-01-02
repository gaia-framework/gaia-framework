import 'reflect-metadata';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import request from 'supertest';
import sinon from 'sinon';
import { deviceHost } from '../fixtures/DeviceHost.js';
import { devicePolicy } from '../../../../src/modules/code/domain/DevicePolicy.js';

const hour = 3600_000;
const base = '/api/v1/code';
const assistant = 'fixture-assistant';
type Body = Record<string, unknown>;
function installation(platform = 'macos') {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(x!, 'base64url'), Buffer.from(y!, 'base64url')]);
  return {
    body: { platform, label: 'Office', publicKey: raw.toString('base64url') },
    proof: (id: string, challenge: string) => ({ id, challenge, signature:
      sign('sha256', Buffer.from(challenge), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') }),
  };
}

describe('GAIA Code remembered devices over HTTP', function () {
  this.timeout(60000);
  let lab: Awaited<ReturnType<typeof deviceHost>>;
  let clock: sinon.SinonFakeTimers;
  beforeEach(async () => {
    lab = await deviceHost();
    clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
  });
  afterEach(() => { clock.restore(); lab.close(); });

  function call(path: string, token?: string, body?: Body) {
    const endpoint = request(lab.app);
    const query = body ? endpoint.post(base + path).send(body) : endpoint.get(base + path);
    return token ? query.auth(token, { type: 'bearer' }) : query;
  }
  async function pair() {
    const { code } = (await call('/pairings', assistant, {}).expect(200)).body;
    const grant = (await call('/exchange', undefined, { code }).expect(200)).body;
    await call('/exchange', undefined, { code }).expect(401);
    return grant.token as string;
  }
  async function enroll(platform = 'macos') {
    const token = await pair();
    const key = installation(platform);
    const { id, verificationCode } = (await call('/devices/enroll', token, key.body).expect(200)).body;
    assert.match(verificationCode, /^\d{6}$/);
    const approve = (untilRemoved = false) => call('/devices/approve', assistant, { id, verificationCode, untilRemoved });
    const proof = async () => key.proof(id, (await call('/devices/challenge', undefined, { id }).expect(200)).body.challenge);
    const resume = async () => (await call('/devices/resume', undefined, await proof()).expect(200)).body.token as string;
    return { token, id, verificationCode, key, approve, proof, resume };
  }

  it('survives token expiry, 15 hours idle and natural Assistant expiry without replaying a task', async () => {
    const d = await enroll();
    await call('/devices/challenge', undefined, { id: d.id }).expect(409);
    await call('/devices/approve', d.token, { id: d.id, verificationCode: d.verificationCode }).expect(403);
    await call('/devices/approve', assistant, { id: d.id, verificationCode: 'wrong' }).expect(403);
    const list = (await d.approve().expect(200)).body.devices;
    assert.equal(list.length, 1);
    assert.equal(list[0].state, 'trusted');
    assert.equal(list[0].verificationCode, undefined);
    await call('/capabilities', d.token).expect(401);
    const first = await d.resume();
    const before = (await call('/sessions/sample', first).expect(200)).body;
    lab.identity.expired = true;
    clock.tick(15 * hour);
    await call('/capabilities', first).expect(401);
    const token = await d.resume();
    assert.deepEqual((await call('/sessions/sample', token).expect(200)).body, before);
    const renew = (await call('/renew', token, {}).expect(200)).body;
    assert.equal(renew.renewable, false);
    const step = await call('/schedules', token, {}).expect(403);
    assert.equal(step.body.reason, 'recent_login');
    lab.identity.expired = false;
    await call('/devices/approve', assistant, { id: d.id }).expect(403);
    lab.identity.authenticatedAt = new Date();
    await call('/devices/approve', assistant, { id: d.id }).expect(200);
    await call('/capabilities', token).expect(401);
    await call('/capabilities', await d.resume()).expect(200);
    clock.tick(91 * 24 * hour);
    await call('/devices/challenge', undefined, { id: d.id }).expect(401);
  });

  it('resumes across idle boundaries and accepts a racing proof only once', async () => {
    const device = await enroll('windows');
    await device.approve().expect(200);
    const proof = await device.proof();
    const requests = await Promise.all([
      call('/devices/resume', undefined, proof), call('/devices/resume', undefined, proof),
    ]);
    assert.deepEqual(requests.map(r => r.status).sort(), [200, 409]);
    const start = Date.now();
    let token = requests.find(r => r.status === 200)!.body.token;
    await call('/speech', token).expect(200);
    for (const hours of [1, 8, 12, 24]) {
      clock.setSystemTime(start + hours * hour + 60000);
      await call('/capabilities', token).expect(401);
      token = await device.resume();
      await call('/sessions/sample', token).expect(200);
    }
    clock.tick(89 * 24 * hour);
    await call('/capabilities', await device.resume()).expect(200);
    clock.tick(2 * 24 * hour);
    token = await device.resume();
    await call('/logout', token, {}).expect(200);
    await call('/devices/challenge', undefined, { id: device.id }).expect(401);
  });

  it('limits until-removed to approved native devices and handles offline sign-out', async () => {
    const browser = await enroll('web');
    await browser.approve(true).expect(403);
    await browser.approve().expect(200);
    const d = await enroll();
    lab.config.trustedDevices.allowUntilRemoved = false;
    lab.save();
    await d.approve(true).expect(403);
    lab.config.trustedDevices.allowUntilRemoved = true;
    lab.save();
    await d.approve(true).expect(200);
    clock.tick(400 * 24 * hour);
    await call('/devices/challenge', undefined, { id: browser.id }).expect(401);
    const token = await d.resume();
    const receipt = d.key.proof(d.id, 'GAIA-Code-forget-v1.' + d.id + '.offline');
    await call('/devices/resume', undefined, receipt).expect(400);
    await call('/devices/forget', undefined, receipt).expect(200);
    await call('/devices/forget', undefined, receipt).expect(401);
    await call('/capabilities', token).expect(401);
  });

  it('rejects stale proofs, isolates installations and revokes every child on removal', async () => {
    const d = await enroll();
    await d.approve().expect(200);
    const old = await d.proof();
    clock.tick(61000);
    await call('/devices/resume', undefined, old).expect(409);
    const used = await d.proof();
    const child = (await call('/devices/resume', undefined, used).expect(200)).body.token;
    await call('/devices/resume', undefined, used).expect(409);
    const unsigned = await d.proof();
    await call('/devices/resume', undefined, installation().proof(d.id, unsigned.challenge)).expect(401);
    const child2 = await d.resume();
    const inFlight = await d.proof();
    await call('/devices', assistant, { id: d.id }).expect(200);
    await call('/devices/resume', undefined, inFlight).expect(401);
    for (const token of [child, child2]) await call('/capabilities', token).expect(401);
  });

  it('narrows grants, blocks expansion and respects deliberate sign-out', async () => {
    const d = await enroll();
    await d.approve().expect(200);
    const first = await d.resume();
    lab.config.targets.shift();
    lab.save();
    await call('/capabilities', first).expect(401);
    const second = await d.resume();
    const response = await call('/capabilities', second).expect(200);
    assert.deepEqual(response.body.targets.map((t: {id: string}) => t.id), ['second']);
    assert.ok((await call('/sessions/sample', second)).status >= 400);
    lab.config.targets.push({ ...lab.config.targets[0], id: 'third' });
    lab.save();
    await call('/devices/resume', undefined, await d.proof()).expect(403);
    lab.config.targets.pop();
    lab.save();
    lab.identity.active = false;
    await call('/devices/resume', undefined, await d.proof()).expect(401);
    lab.identity.active = true;
    lab.identity.revoked = true;
    await call('/capabilities', second).expect(401);
    await call('/devices/resume', undefined, await d.proof()).expect(401);
  });

  it('keeps temporary rules and cancels pending enrollment on logout', async () => {
    const d = await enroll();
    await call('/logout', d.token, {}).expect(200);
    await d.approve().expect(401);
    lab.config.trustedDevices.enabled = false;
    lab.save();
    const token = await pair();
    await call('/devices/enroll', token, d.key.body).expect(403);
    lab.identity.expired = true;
    await call('/capabilities', token).expect(401);
    assert.equal(devicePolicy().enabled, false);
    assert.throws(() => devicePolicy({ idleDays: 0 }));
  });
});
