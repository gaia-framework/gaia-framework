import { strict as assert } from 'node:assert';
import sinon from 'sinon';
import type { Account, Sources } from '../../application/Ports.js';
import { checkGoals, goalCandidates, progress } from '../../application/continuity/GoalProgress.js';
import { day, defaults, iso, personal } from '../../domain/Insight.js';
import { emptyContinuity, type Goal } from '../../domain/continuity/Continuity.js';
import { tracker, type Checks } from '../../domain/continuity/Tracking.js';
import type { Binding, Connector } from '../connected/Binding.js';
import { failureInvestigation } from '../connected/github/FailureInvestigation.js';
import { GitHubDependencies } from '../connected/github/GitHubDependencies.js';
import { goalChecks } from '../connected/github/GoalChecks.js';
import { npmProof, repositoryProof, type Reader } from '../connected/github/ReleaseChecks.js';

const now = Date.parse('2026-01-01T10:00:00Z');
const source = 'github:selected';
const repo = 'demo/client';
const pr = 'pr demo/client#12';
const release = 'release demo/client v1.2.3';
const pkg = { name: '@demo/example', version: '1.2.3' };
const npm = 'npm @demo/example@1.2.3';
const signal = new AbortController().signal;

function goal(...labels: string[]): Goal {
  return {
    ...personal,
    id: 'goal-1',
    title: 'Ship client',
    state: 'active',
    changedAt: now - day,
    steps: labels.map((label) => ({ label, done: false })),
  };
}

function account(...goals: Goal[]): Account {
  return {
    userId: 'synthetic',
    revision: 1,
    since: now - day,
    due: now,
    settings: { ...defaults(), enabled: true, investigate: true, sources: [source, 'recall'] },
    continuity: { ...emptyContinuity(), backgroundInvestigations: true, goals },
    grantedAt: { [source]: now - 60_000 },
  };
}

function sources(checkSteps: Sources['checkSteps']): Sources {
  return {
    checkSteps,
    catalog: async () => [],
    destinations: async () => [personal],
    valid: async () => true,
    collect: async () => [],
    voiceAllowed: async () => false,
    channels: async () => ({ toast: false, push: false }),
    notify: async () => {},
    investigate: async () => '',
    rank: async () => [],
  };
}

function read(expected: string, value: unknown): Reader {
  return async (path, token, schema, abort) => {
    assert.equal(path, expected);
    assert.equal(token, 'fixture');
    assert.equal(abort, signal);
    return schema.parse(value);
  };
}

describe('Goal progress in an authorized inbox', () => {
  it('checks only active tracked goals in the exact scope after both opt-ins and topic selection', async () => {
    const active = goal(pr);
    const owner = account(
      active,
      goal('Write notes'),
      { ...goal(pr), state: 'paused' },
      { ...goal(pr), state: 'completed' },
      { ...goal(pr), assistantId: 'other' },
      { ...goal(pr), projectId: 'other' },
    );
    const check = sinon.stub().resolves(new Map());
    const api = sources(check);
    for (const patch of [
      { paused: true },
      { shadow: true },
      { enabled: false },
      { investigate: false },
      { categories: [] },
    ]) {
      await checkGoals({ ...owner, settings: { ...owner.settings, ...patch } }, personal, api);
    }
    await checkGoals({ ...owner, continuity: { ...emptyContinuity(), goals: [active] } }, personal, api);
    await checkGoals(account(goal('Manual')), personal, api);
    sinon.assert.notCalled(check);
    await checkGoals(owner, personal, api);
    sinon.assert.calledOnceWithExactly(check, owner, personal, [active]);
    check.rejects(new Error('private provider error'));
    assert.equal((await checkGoals(owner, personal, api)).size, 0);
    assert.equal((await checkGoals(owner, personal, sources(undefined))).size, 0);
  });

  it('uses live proof for automated steps even if a caller supplied done', () => {
    const g = goal('Review notes', pr);
    for (const step of g.steps) step.done = true;
    const rows = progress(g, new Map(), true);
    assert.equal(rows[0].done, true);
    assert.equal(rows[1].done, false);
    assert.match(rows[1].detail, /Unverified/);
    const checks: Checks = new Map([[pr, { source, done: true, detail: 'Merged' }]]);
    assert.equal(progress(g, checks, true)[1].done, true);
    assert.equal(progress(g, checks, false)[1].done, false);
    assert.equal(progress({ ...g, state: 'paused' }, checks, true)[1].done, false);
  });

  it('stops at the first unresolved milestone, respects grant time and cannot trigger an action', () => {
    const g = goal(pr, 'Confirm release notes', release);
    const owner = account(g);
    const checks: Checks = new Map([[release, { source, done: true, detail: 'Published later' }]]);
    assert.deepEqual(goalCandidates(owner, personal, now, checks), []);
    checks.set(pr, { source, done: true, detail: 'Merged' });
    const [next] = goalCandidates(owner, personal, now, checks);
    assert.deepEqual(
      next.evidence.map((e) => [e.label, e.observedAt]),
      [[pr, iso(now - 60_000)]],
    );
    assert.match(next.summary, /Confirm release notes/);
    assert.doesNotMatch(next.investigation ?? '', /Published later/);
    assert.equal(next.urgent, false);
    assert.deepEqual(next.actions, []);
    g.steps[1].done = true;
    const [complete] = goalCandidates(owner, personal, now, checks);
    assert.equal(complete.evidence.length, 2);
    assert.match(complete.summary, /Review the goal/);
    assert.equal(g.state, 'active');
    assert.deepEqual(goalCandidates(owner, { ...personal, projectId: 'other' }, now, checks), []);
    owner.settings.paused = true;
    assert.deepEqual(goalCandidates(owner, personal, now, checks), []);
  });

  it('reports a failed check without claiming missing or unrelated evidence', () => {
    const owner = account(goal(pr), { ...goal(release), state: 'paused' });
    const checks: Checks = new Map([[pr, { source, done: false, actionable: true, detail: 'Check failed' }]]);
    const [item] = goalCandidates(owner, personal, now, checks);
    assert.match(item.summary, /Check failed/);
    checks.set(pr, { source, done: false, detail: 'Unavailable' });
    assert.deepEqual(goalCandidates(owner, personal, now, checks), []);
  });
});

describe('Read-only release verification', () => {
  const sandbox = sinon.createSandbox();
  let respond: typeof fetch;
  beforeEach(() => {
    respond = async () => {
      throw new Error('Unexpected provider request');
    };
    sandbox.stub(globalThis, 'fetch').callsFake((input, init) => respond(input, init));
  });
  afterEach(() => sandbox.restore());

  it('confirms a merged pull request only while its original integration and repository still match', async () => {
    const primary = {
      isPrimary: true,
      provider: 'github',
      createdAt: new Date(0),
      authType: 'oauth',
      providerAccountId: '42',
      providerAccountUsername: 'test',
    };
    const listConnectedIntegrations = sinon.stub().resolves({ integrations: [primary] });
    const resolve = sinon
      .stub()
      .resolves({ strategy: 'oauth', token: 'fixture', identity: { id: '42', login: 'test' } });
    const connector = new GitHubDependencies({ listConnectedIntegrations }, { resolve });
    const repository = { id: 1000, full_name: repo };
    const pull = {
      number: 12,
      head: { sha: 'a'.repeat(40) },
      base: { repo: { ...repository } },
      state: 'closed',
      merged: true,
      merged_at: '2020-01-01T10:00:00Z',
    };
    const requests: Request[] = [];
    let disconnect = false;
    respond = async (input, init) => {
      const req = new Request(input, init);
      requests.push(req);
      const { pathname } = new URL(req.url);
      if (pathname === '/user/repos') return Response.json([repository]);
      if (pathname !== '/repos/demo/client/pulls/12') throw new Error('Unexpected repository path');
      if (disconnect) listConnectedIntegrations.resolves({ integrations: [] });
      return Response.json(pull);
    };
    const [binding] = await connector.bindings('synthetic', signal);
    const owner = account();
    owner.settings.sources = [binding.source.id];
    const check = async () => (await goalChecks(owner, [goal(pr)], connector)).get(pr);
    const proof = await check();
    assert.equal(proof?.source, binding.source.id);
    assert.equal(proof?.done, true);
    assert.equal(proof?.url, 'https://github.com/demo/client/pull/12');
    pull.base.repo.id++;
    assert.equal(await check(), undefined);
    pull.base.repo.id--;
    disconnect = true;
    assert.equal(await check(), undefined);
    assert.ok(
      requests.every(
        (r) =>
          new URL(r.url).origin === 'https://api.github.com' && r.method === 'GET' && r.redirect === 'error',
      ),
    );
    assert.equal(requests.filter((r) => r.url.endsWith('/pulls/12')).length, 3);
  });

  it('deduplicates work, checks the selected repository and discards a proof from another source', async () => {
    const verify = sinon
      .stub()
      .onFirstCall()
      .resolves({ source, done: true, detail: 'Merged' })
      .onSecondCall()
      .resolves({ source: 'github:other', done: true, detail: 'Wrong account' });
    const binding: Binding = {
      repository: repo.toUpperCase(),
      source: { id: source, kind: 'github', label: repo, description: '' },
      read: async () => [],
      verify,
    };
    const unselected = sinon.stub();
    const bindings = sinon
      .stub()
      .resolves([
        { ...binding, source: { ...binding.source, id: 'github:other' }, verify: unselected },
        binding,
      ]);
    const connector: Connector = { bindings };
    const owner = account(goal(pr, release), goal(pr, 'pr demo/unselected#45', 'Plain step'));
    const results = await goalChecks(owner, owner.continuity!.goals, connector);
    assert.deepEqual([...results.keys()], [pr]);
    assert.deepEqual(bindings.firstCall.args[2], [source]);
    assert.equal(bindings.firstCall.args[0], owner.userId);
    assert.deepEqual(
      verify.getCalls().map((c) => c.args[0]),
      [tracker(pr), tracker(release)],
    );
    sinon.assert.notCalled(unselected);
    owner.settings.sources = [];
    assert.equal((await goalChecks(owner, [goal(pr)], connector)).size, 0);
    sinon.assert.calledOnce(bindings);
  });

  it('queries only the encoded package and version without credentials or redirects, even when GitHub fails', async () => {
    const requests: Request[] = [];
    respond = async (input, init) => {
      requests.push(new Request(input, init));
      return Response.json({
        ...pkg,
        dist: {
          integrity: 'sha512-YQ==',
          tarball: 'https://registry.npmjs.org/@demo/example/-/example-1.2.3.tgz',
        },
      });
    };
    const bindings = sinon.stub().rejects(new Error('unavailable'));
    const checks = await goalChecks(account(), [goal(pr, npm), goal(npm)], { bindings });
    assert.deepEqual([...checks.keys()], [npm]);
    assert.equal(checks.get(npm)?.done, true);
    assert.equal(requests.length, 1);
    const [request] = requests;
    assert.equal(request.url, 'https://registry.npmjs.org/%40demo%2Fexample/1.2.3');
    assert.equal(request.redirect, 'error');
    assert.equal(request.method, 'GET');
    assert.deepEqual([...request.headers.keys()], ['accept']);
    assert.equal(request.body, null);
    await goalChecks(account(), [goal(npm)], { bindings });
    sinon.assert.calledOnce(bindings);
  });

  it('distinguishes absent versions, throttling and inconsistent package metadata', async () => {
    const subject = { kind: 'npm', ...pkg } as const;
    respond = async () => new Response(null, { status: 404 });
    assert.equal((await npmProof(subject, signal)).done, false);
    respond = async () => new Response(null, { status: 429 });
    await assert.rejects(npmProof(subject, signal), /rate_limited/);
    const dist = { integrity: 'sha512-YQ==', tarball: 'https://registry.npmjs.org/demo/example.tgz' };
    for (const data of [
      { ...pkg, dist, version: '1.2.4' },
      { ...pkg, dist, name: 'other' },
      { ...pkg, dist: { ...dist, tarball: 'https://other.invalid/file.tgz' } },
      { ...pkg, dist: { ...dist, tarball: 'https://user@registry.npmjs.org/file.tgz' } },
    ]) {
      respond = async () => Response.json(data);
      await assert.rejects(npmProof(subject, signal), /incomplete/);
    }
  });

  it('accepts only published releases for the exact repository and tag', async () => {
    const tag = 'v1.2.3';
    const url = 'https://github.com/demo/client/releases/tag/' + tag;
    const proof = (patch: Record<string, unknown>) =>
      repositoryProof(
        { kind: 'release', repo, tag },
        'fixture',
        signal,
        read('/repos/demo/client/releases/tags/' + tag, {
          tag_name: tag,
          draft: false,
          html_url: url,
          published_at: '2020-01-01T10:00:00Z',
          ...patch,
        }),
      );
    assert.equal((await proof({})).done, true);
    for (const patch of [{ draft: true }, { published_at: null }, { published_at: '2999-01-01T10:00:00Z' }]) {
      assert.equal((await proof(patch)).done, false);
    }
    await assert.rejects(proof({ tag_name: 'v1.2.4' }), /incomplete/);
    await assert.rejects(proof({ html_url: url.replace('client', 'different') }), /incomplete/);
  });

  it('requires every root manifest declaration to pin the exact version and never echoes nonstandard ranges', async () => {
    const proof = (manifest: unknown) =>
      repositoryProof(
        { kind: 'consumer', repo, ...pkg },
        'fixture',
        signal,
        read('/repos/demo/client/contents/package.json', {
          type: 'file',
          path: 'package.json',
          encoding: 'base64',
          content: Buffer.from(JSON.stringify(manifest)).toString('base64'),
        }),
      );
    const dependencies = { [pkg.name]: pkg.version };
    const pinned = await proof({ dependencies, optionalDependencies: dependencies });
    assert.equal(pinned.done, true);
    assert.match(pinned.detail, /installation are unverified/);
    assert.equal((await proof({ workspaces: ['packages/*'] })).done, false);
    const mismatch = await proof({ dependencies, peerDependencies: { [pkg.name]: '^1.2.3' } });
    assert.equal(mismatch.done, false);
    assert.match(mismatch.detail, /\^1\.2\.3/);
    const privateValue = await proof({ devDependencies: { [pkg.name]: 'file:private-fixture' } });
    assert.equal(privateValue.done, false);
    assert.doesNotMatch(privateValue.detail, /private-fixture/);
  });
});

describe('Pull request failure investigations', () => {
  const note = {
    annotation_level: 'failure',
    path: 'src/client.ts',
    start_line: 23,
    message: 'error TS1234 private-marker',
  };
  const investigate = async (notes: unknown, filename = note.path) => {
    const paths: string[] = [];
    const reader: Reader = async (path, token, schema, abort) => {
      paths.push(path);
      assert.equal(token, 'fixture');
      assert.equal(abort, signal);
      return schema.parse(path.includes('/files?') ? [{ filename }] : notes);
    };
    const detail = await failureInvestigation('/repos/demo/client', 12, 45, 'fixture', signal, reader);
    assert.deepEqual(paths, [
      '/repos/demo/client/pulls/12/files?per_page=100',
      '/repos/demo/client/check-runs/45/annotations?per_page=50',
    ]);
    assert.doesNotMatch(detail, /private-marker/);
    return detail;
  };

  it('describes only a failing annotation overlapping a changed file, without assigning cause', async () => {
    const detail = await investigate([note]);
    assert.match(detail, /src\/client\.ts at line 23/);
    assert.match(detail, /type mismatch/);
    assert.match(detail, /does not prove/);
    assert.match(await investigate([{ ...note, annotation_level: 'warning' }]), /No failure annotation/);
    assert.match(await investigate([note], 'other.ts'), /No failure annotation/);
  });

  it('limits disclosure to known categories and suppresses unsafe paths, raw logs and provider errors', async () => {
    const path = 'generated/private-marker file.ts';
    for (const [message, pattern] of [
      ['Cannot find module', /Dependency resolution/],
      ['test failed', /assertion failed/],
      ['Prettier formatting', /style or formatting/],
      ['not classified', /Review the failing line/],
    ] as const) {
      const detail = await investigate([{ ...note, path, message: message + ' private-marker' }], path);
      assert.match(detail, pattern);
      assert.match(detail, /in a changed file/);
    }
    assert.match(await investigate([{ ...note, start_line: 0 }]), /cause is unverified/);
    assert.match(await investigate(Array(51).fill(note)), /cause is unverified/);
    const failure = await failureInvestigation('/repos/demo/client', 12, 45, 'fixture', signal, async () => {
      throw new Error('private-marker');
    });
    assert.match(failure, /cause is unverified/);
    assert.doesNotMatch(failure, /private-marker/);
  });
});
