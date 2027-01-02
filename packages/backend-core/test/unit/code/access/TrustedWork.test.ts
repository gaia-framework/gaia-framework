import 'reflect-metadata';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import sinon from 'sinon';
import request from 'supertest';
import { deviceHost } from '../fixtures/DeviceHost.js';

type Lab = Awaited<ReturnType<typeof deviceHost>>;
const hour = 3_600_000;
const assistant = 'fixture-assistant';

function call(lab: Lab, path: string, token?: string, body?: Record<string, unknown>) {
  const api = request(lab.app);
  const url = '/api/v1/code' + path;
  const query = body ? api.post(url).send(body) : api.get(url);
  return token ? query.auth(token, { type: 'bearer' }) : query;
}

async function trustedClient(lab: Lab) {
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { x, y } = keys.publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(x!, 'base64url'), Buffer.from(y!, 'base64url')]);
  const { code } = (await call(lab, '/pairings', assistant, {}).expect(200)).body;
  const temporary = (await call(lab, '/exchange', undefined, { code }).expect(200)).body.token;
  const enrollment = { platform: 'windows', label: 'Office PC', publicKey: point.toString('base64url') };
  const { id, verificationCode } = (await call(lab, '/devices/enroll', temporary, enrollment).expect(200)).body;
  await call(lab, '/devices/approve', assistant, { id, verificationCode }).expect(200);

  return async () => {
    const { challenge } = (await call(lab, '/devices/challenge', undefined, { id }).expect(200)).body;
    assert.ok(challenge.startsWith('GAIA-Code-v1.' + id + '.'));
    const signature = sign('sha256', Buffer.from(challenge), {
      key: keys.privateKey, dsaEncoding: 'ieee-p1363',
    }).toString('base64url');
    return (await call(lab, '/devices/resume', undefined, { id, challenge, signature }).expect(200)).body.token as string;
  };
}

function gate() {
  let release!: () => void;
  const reached = new Promise<void>(resolve => { release = resolve; });
  return { reached, release };
}

function slowWorkspace({ host }: Lab) {
  const started = gate();
  const finishModel = gate();
  const checking = gate();
  const finishCheck = gate();
  const completed = gate();
  const prompts: string[] = [];
  const checks: string[] = [];
  const repository = host.repository.bind(host);
  const base = 'a'.repeat(40);
  const revision = 'b'.repeat(40);

  // Only replace the external model, checkout and notification boundaries.
  // HTTP admission, receipts, perform(), validateJob() and the journal all run normally.
  host.repository = task => {
    const repo = repository(task);
    repo.clone = async () => { task.base = base; };
    repo.tree = async () => revision;
    repo.check = async () => {
      checks.push(task.id);
      checking.release();
      await finishCheck.reached;
      return { name: 'Calendar checks', status: 'passed', output: 'OK' };
    };
    repo.review = async (results = []) => ({ base, revision, checks: results, diff: '', files: [], truncated: false });
    return repo;
  };
  host['agent'] = async (job, prompt) => {
    prompts.push(prompt);
    started.release();
    await finishModel.reached;
    job.summary = 'Calendar review complete';
  };
  host['notifyOwner'] = async () => { completed.release(); };
  const phase = async (step: ReturnType<typeof gate>) => {
    const advanced = await Promise.race([step.reached.then(() => true), completed.reached.then(() => false)]);
    assert.ok(advanced, 'The accepted task finished before the expected phase');
  };
  return { started, finishModel, checking, finishCheck, completed, prompts, checks, phase };
}

describe('Trusted Code task lifetime over HTTP', () => {
  it('finishes one accepted task after 15 hours offline, restores its progress and enforces changed grants', async () => {
    const lab = await deviceHost();
    const time = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    const work = slowWorkspace(lab);
    const turn = { requestId: randomUUID(), targetId: lab.row.targetId, prompt: 'Check calendar defaults overnight' };
    let accepted = false;
    try {
      const resume = await trustedClient(lab);
      const first = await resume();
      const created = (await call(lab, '/sessions', first, turn).expect(202)).body;
      accepted = true;
      const path = '/sessions/' + created.id;
      assert.notEqual(created.id, lab.row.id);
      assert.equal(created.state, 'running');
      assert.ok(created.attempt);
      await work.phase(work.started);

      // No browser, client requests, keepalives or refreshes while the model is running.
      lab.identity.expired = true;
      time.tick(15 * hour + 60_000);
      work.finishModel.release();
      await work.phase(work.checking);
      await call(lab, path, assistant).expect(401);
      await call(lab, path, first).expect(401);

      const restored = await resume();
      assert.notEqual(restored, first);
      const progress = (await call(lab, path, restored).expect(200)).body;
      assert.equal(progress.id, created.id);
      assert.equal(progress.attempt, created.attempt);
      assert.equal(progress.state, 'running');
      assert.equal(progress.message, 'Verifying changes');
      assert.ok(progress.version > created.version);
      work.finishCheck.release();
      await work.completed.reached;

      const result = (await call(lab, path, restored).expect(200)).body;
      assert.equal(result.id, created.id);
      assert.equal(result.state, 'review');
      assert.ok(result.version > progress.version);
      assert.equal(result.historyTotal, 1);
      assert.equal(result.history[0].prompt, turn.prompt);
      assert.equal(result.history[0].summary, 'Calendar review complete');
      assert.equal(result.review.checks[0].status, 'passed');
      const receipts = lab.host.journal.db.prepare('SELECT job FROM receipts WHERE owner=? AND op=?')
        .all(lab.identity.owner, turn.requestId);
      assert.deepEqual(receipts.map(row => row.job), [created.id]);

      lab.config.targets.shift();
      lab.save();
      const next = { requestId: randomUUID(), version: result.version, prompt: 'Run the next review' };
      await call(lab, path + '/turns', restored, next).expect(401);
      const narrowed = await resume();
      const access = (await call(lab, '/capabilities', narrowed).expect(200)).body;
      assert.deepEqual(access.targets.map((target: { id: string }) => target.id), ['second']);
      // A removed target is hidden, even from a valid device that can still see the second repository.
      await call(lab, path + '/turns', narrowed, next).expect(404);
      assert.equal(lab.host.journal.db.prepare('SELECT 1 FROM receipts WHERE owner=? AND op=?')
        .get(lab.identity.owner, next.requestId), undefined);
      assert.equal(lab.host.journal.get(lab.identity.owner, created.id).version, result.version);
      assert.deepEqual(work.prompts, [turn.prompt]);
      assert.deepEqual(work.checks, [created.id]);
    } finally {
      work.finishModel.release();
      work.finishCheck.release();
      if (accepted) await work.completed.reached;
      time.restore();
      lab.close();
    }
  });
});
