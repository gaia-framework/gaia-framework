import * as allowance from '../persistence/db/knex/migrations/delegations/20261215000004_allowance.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import knex from 'knex';
import type { GitHubInteractiveCredentialProvider } from '../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js';
import type { InsightService } from '../../../proactive-intelligence/application/InsightService.js';
import { gitHubGrant } from '../../../proactive-intelligence/infrastructure/connected/github/GitHubDependencies.js';
import type { WorkflowService } from '../../../workflows/application/WorkflowService.js';
import { DelegationService } from '../../application/DelegationService.js';
import { verifyReport } from '../../application/Preparation.js';
import { GaiaEvidence } from '../GaiaEvidence.js';
import type { Reminder } from '../Reminder.js';
import { RepositoryAction } from '../RepositoryAction.js';
import { KnexStore } from '../persistence/KnexStore.js';
import { up } from '../persistence/db/knex/migrations/delegations/20261215000001_delegations.js';
import * as delivery from '../persistence/db/knex/migrations/delegations/20261215000006_delivery.js';
import { up as policy } from '../persistence/db/knex/migrations/delegations/20261215000003_policy.js';

const owner = randomUUID();
const head = '1'.repeat(40);
const other = '2'.repeat(40);
const source = '3'.repeat(40);
const target = '4'.repeat(40);
const blob = '5'.repeat(40);
const framework = { full_name: 'fixture/framework', id: 170 };
const consumer = { full_name: 'fixture/client', id: 180 };
const verify = 'checks fixture/framework#17 ' + head + ' SDK tests';
const asset = 'asset fixture/framework v2.0.0 sdk.zip';
const lock = 'lock fixture/client @fixture/sdk@2.0.0';
const draft = 'draft-pr fixture/client release/sdk develop';
const steps = [verify, asset, lock, draft];
const command = (revision: number, command: string) => ({ revision, command, requestId: randomUUID() });

function provider() {
  const account = {
    provider: 'github',
    authType: 'app_installation',
    providerAccountId: '90',
    providerAccountUsername: 'fixture',
    createdAt: new Date(0),
    isPrimary: true,
  };
  const repos = [framework, consumer];
  return {
    account,
    repos,
    identity: { id: '7', login: 'reviewer' },
    grants: repos.map((repo) => gitHubGrant(account, '7', String(repo.id), repo.full_name)),
    omitRepositoryIds: false,
    head,
    source,
    target,
    version: '2.0.0',
    assetSize: 4096,
    push: true,
    private: true,
    advanceOnCheck: false,
    lost: false,
    revokeOnRead: false,
    revoked: false,
    pulls: [] as Array<ReturnType<typeof createdPull>>,
    lookups: 0,
    writes: 0,
  };
}

type Provider = ReturnType<typeof provider>;

function createdPull(body: string, title: string, headSha: string, baseSha: string) {
  return {
    number: 55,
    user: { id: 7 },
    state: 'open',
    title,
    body,
    draft: true,
    head: { repo: consumer, ref: 'release/sdk', sha: headSha },
    base: { repo: consumer, ref: 'develop', sha: baseSha },
  };
}

function dispatch(state: Provider, url: URL, options: RequestInit) {
  state.writes++;
  assert.equal(url.pathname, '/repos/fixture/client/pulls');
  const input = JSON.parse(String(options.body));
  assert.deepEqual(Object.keys(input).sort(), ['base', 'body', 'draft', 'head', 'title']);
  assert.equal(input.title, 'Review release/sdk for develop');
  assert.equal(input.draft, true);
  assert.equal(input.head, 'release/sdk');
  assert.equal(input.base, 'develop');
  assert.match(input.body, /^<!-- GAIA review [a-f0-9]{64} -->$/);
  const created = createdPull(input.body, input.title, state.source, state.target);
  state.pulls.push(created);
  if (state.lost) throw new Error('Disconnected after the provider created the draft');
  return Response.json(created, { status: 201 });
}

function evidence(state: Provider, url: URL) {
  const lockfile = Buffer.from(
    JSON.stringify({
      lockfileVersion: 3,
      packages: { 'node_modules/@fixture/sdk': { version: state.version } },
    }),
  );
  switch (url.pathname) {
    case '/repos/fixture/framework/pulls/17':
      return { number: 17, head: { sha: state.head }, base: { repo: framework } };
    case '/repos/fixture/framework/commits/' + head + '/check-runs':
      assert.equal(url.searchParams.get('filter'), 'latest');
      if (state.advanceOnCheck) state.head = other;
      return {
        total_count: 1,
        check_runs: [{ name: 'SDK tests', head_sha: head, status: 'completed', conclusion: 'success' }],
      };
    case '/repos/fixture/framework/releases/tags/v2.0.0':
      return {
        tag_name: 'v2.0.0',
        draft: false,
        published_at: '2026-01-01T00:00:00Z',
        html_url: 'https://github.com/fixture/framework/releases/tag/v2.0.0',
        assets: [{ id: 22, name: 'sdk.zip', size: state.assetSize, state: 'uploaded' }],
      };
    case '/repos/fixture/client/git/trees/HEAD':
      return {
        truncated: false,
        tree: [{ path: 'package-lock.json', mode: '100644', size: lockfile.length, sha: blob }],
      };
    case '/repos/fixture/client/git/blobs/' + blob:
      return { sha: blob, encoding: 'base64', content: lockfile.toString('base64') };
    default:
      throw new Error('Unexpected provider path ' + url.pathname);
  }
}

function read(state: Provider, url: URL) {
  state.lookups++;
  switch (url.pathname) {
    case '/user/installations/90/repositories':
      return {
        repositories: state.omitRepositoryIds
          ? state.repos.map(({ full_name }) => ({ full_name }))
          : state.repos,
      };
    case '/user/repos':
      return state.repos;
    case '/repos/fixture/framework':
      return { ...framework, archived: false, private: true };
    case '/repos/fixture/client':
      return { ...consumer, archived: false, private: state.private, permissions: { push: state.push } };
    case '/repos/fixture/client/branches/release%2Fsdk':
      return { name: 'release/sdk', commit: { sha: state.source } };
    case '/repos/fixture/client/branches/develop':
      return { name: 'develop', commit: { sha: state.target } };
    case '/repos/fixture/client/pulls':
      assert.equal(url.searchParams.get('head'), 'fixture:release/sdk');
      assert.equal(url.searchParams.get('base'), 'develop');
      if (state.revokeOnRead) state.revoked = true;
      return state.pulls;
    default:
      return evidence(state, url);
  }
}

function installProvider(state: Provider) {
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://api.github.com');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal);
    if (options.method === 'POST') return dispatch(state, url, options);
    assert.equal(options.method ?? 'GET', 'GET');
    return Response.json(read(state, url));
  };
}

function github(state: Provider, enabled = true) {
  const insights = {
    validScope: async (id: string) => id === owner,
    delegationRepositories: async (id: string) => (id === owner && !state.revoked ? state.grants : []),
  } as unknown as InsightService;
  const accounts = { listConnectedIntegrations: async () => ({ integrations: [state.account] }) };
  const credentials: GitHubInteractiveCredentialProvider = {
    async resolve(request) {
      assert.equal(request.userId, owner);
      assert.equal(request.includeIdentity, true);
      if (state.account.authType === 'oauth') {
        assert.equal(request.installation, undefined);
        return { token: 'fixture', identity: state.identity, strategy: 'oauth' };
      }
      assert.equal(request.installation?.id, '90');
      if (request.repository) {
        const fullName = request.repository.owner + '/' + request.repository.name;
        const selected = state.repos.find((repo) => repo.full_name === fullName);
        assert.ok(selected);
        assert.equal(request.installation?.repositoryId, String(selected.id));
      }
      if (request.operation === 'write')
        assert.deepEqual(request.repository, { owner: 'fixture', name: 'client' });
      return { token: 'fixture', identity: state.identity, strategy: 'github_app_user' };
    },
  };
  return { insights, repository: new RepositoryAction(insights, accounts, credentials, enabled) };
}

async function fixture() {
  const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
  await db.schema.createTable('users', (table) => table.string('id').primary());
  await db('users').insert({ id: owner });
  await up(db);
  await policy(db);
  await allowance.up(db);
  await delivery.up(db);
  const state = provider();
  installProvider(state);
  const { insights, repository } = github(state);
  const proof = new GaiaEvidence(insights, {} as WorkflowService, db, {} as Reminder, repository);
  let now = Date.now();
  const service = () =>
    new DelegationService(
      new KnexStore(db),
      proof,
      {
        enabled: true,
        mode: 'execute',
        context: true,
        drafts: true,
        maxSteps: 16,
      },
      () => now,
    );
  const app = service();
  async function start() {
    const plan = await app.propose(owner, {
      objective: 'Validate a downstream SDK update',
      permission: 'review',
      steps,
    });
    return app.change(owner, plan.id, command(plan.revision, 'start'));
  }
  return {
    app,
    repository,
    start,
    state,
    close: () => db.destroy(),
    async advance(id: string) {
      now += 6 * 60_000;
      const worker = service();
      await worker.sweep();
      return worker.read(owner, id);
    },
  };
}

describe('Delegated release rehearsal with the real GitHub adapters and offline provider', () => {
  const original = globalThis.fetch;
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => {
    f = await fixture();
  });
  afterEach(async () => {
    globalThis.fetch = original;
    await f.close();
  });

  it('gates a single draft on the current PR head, published asset, exact lock and explicit approval', async () => {
    const { app, state, start, advance } = f;
    state.head = other;
    state.assetSize = 0;
    state.version = '1.8.0';
    const plan = await start();
    assert.equal(plan.status, 'monitoring');
    assert.equal(plan.done, 0);
    state.head = head;
    state.advanceOnCheck = true;
    assert.equal((await advance(plan.id)).steps[0].status, 'blocked');
    state.advanceOnCheck = false;
    state.head = head;
    assert.equal((await advance(plan.id)).steps[0].status, 'verified');
    state.assetSize = 4096;
    assert.equal((await advance(plan.id)).steps[2].status, 'blocked');
    state.version = '2.0.0';
    const review = await advance(plan.id);
    assert.equal(review.status, 'review');
    assert.match(review.detail, /private draft pull request/);
    assert.ok(review.detail.includes(source) && review.detail.includes(target));
    assert.equal(state.writes, 0);
    const consent = command(review.revision, 'approve');
    const accepted = await app.change(owner, review.id, consent);
    assert.equal(accepted.status, 'running');
    assert.equal(accepted.steps[3].executionId, '55');
    assert.equal((await app.change(owner, review.id, consent)).revision, accepted.revision);
    const final = await advance(plan.id);
    assert.equal(final.status, 'completed');
    assert.ok(final.result && verifyReport(final, final.result));
    assert.equal(state.writes, 1);
  });

  it('reconciles a dropped response without replaying the POST or trusting ambiguous and edited drafts', async () => {
    const { app, state, start, advance } = f;
    state.lost = true;
    const review = await start();
    const pending = await app.change(owner, review.id, command(review.revision, 'approve'));
    assert.equal(pending.status, 'uncertain');
    assert.equal(pending.steps[3].executionId, undefined);
    const [created] = state.pulls;
    assert.ok(created);
    state.pulls.push({ ...created, number: 56 });
    assert.equal((await advance(review.id)).status, 'uncertain');
    state.pulls.pop();
    created.head.sha = other;
    assert.equal((await advance(review.id)).status, 'uncertain');
    created.head.sha = source;
    created.user.id = 8;
    assert.equal((await advance(review.id)).status, 'uncertain');
    created.user.id = 7;
    state.revokeOnRead = true;
    await assert.rejects(advance(review.id), /unavailable/);
    await assert.rejects(app.get(owner, review.id), /unavailable/);
    state.revoked = state.revokeOnRead = false;
    const result = await advance(review.id);
    assert.equal(result.status, 'completed');
    assert.equal(result.steps[3].executionId, '55');
    assert.equal(state.writes, 1);
  });

  it('blocks dispatch on a changed release, branch, repository visibility or revoked source', async () => {
    const { app, state, start } = f;
    const review = await start();
    const approve = () => app.change(owner, review.id, command(review.revision, 'approve'));
    state.version = '1.0.0';
    await assert.rejects(approve);
    state.version = '2.0.0';
    state.source = other;
    await assert.rejects(approve);
    state.source = source;
    state.private = false;
    await assert.rejects(approve);
    state.private = true;
    state.revoked = true;
    await assert.rejects(approve);
    assert.equal(state.writes, 0);
  });

  it('pins the installation to the selected repository on reads and writes', async () => {
    const { repository, state } = f;
    for (const write of [false, true]) {
      const access = await repository.access(owner, {}, consumer.full_name, write);
      assert.equal(access.info.id, consumer.id);
    }
    // Both grants may still exist after a repository has been replaced under the same name.
    state.repos = [{ ...consumer, id: 181 }];
    state.grants.push(gitHubGrant(state.account, state.identity.id, '181', consumer.full_name));
    await assert.rejects(repository.access(owner, {}, consumer.full_name, true), /Check GitHub access/);
    state.omitRepositoryIds = true;
    await assert.rejects(repository.access(owner, {}, consumer.full_name));
    assert.equal(state.writes, 0);
  });

  it('retains primary OAuth access without an installation pin', async () => {
    const { repository, state } = f;
    state.account.authType = 'oauth';
    state.account.providerAccountId = state.identity.id;
    state.grants = [gitHubGrant(state.account, state.identity.id, String(consumer.id), consumer.full_name)];
    assert.equal((await repository.access(owner, {}, consumer.full_name, true)).grant, state.grants[0]);
    state.identity.id = '8';
    await assert.rejects(repository.access(owner, {}, consumer.full_name));
    assert.equal(state.writes, 0);
  });

  it('requires a live grant for this exact identity, installation and repository', async () => {
    const { repository, state } = f;
    await assert.rejects(github(state, false).repository.preview(owner, {}, draft));
    await assert.rejects(repository.preview(randomUUID(), {}, draft));
    assert.equal(state.lookups, 0);
    state.identity.id = '8';
    await assert.rejects(repository.preview(owner, {}, draft));
    state.identity.id = '7';
    state.account.createdAt = new Date(4000);
    await assert.rejects(repository.preview(owner, {}, draft));
    state.account.createdAt = new Date(0);
    state.repos = [framework];
    await assert.rejects(repository.preview(owner, {}, draft));
    assert.equal(state.writes, 0);
  });

  it('prevents creation without push rights and refuses a receipt if consent changes during readback', async () => {
    const { app, repository, state, start } = f;
    const review = await start();
    const plan = await app.read(owner, review.id);
    state.push = false;
    await assert.rejects(repository.dispatch(owner, plan, plan.steps[3]));
    assert.equal(state.writes, 0);
    state.revokeOnRead = true;
    await assert.rejects(repository.receipt(owner, plan, plan.steps[3]));
  });
});
