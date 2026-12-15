import { strict as assert } from 'node:assert';
import sinon from 'sinon';
import type { Account } from '../../application/Ports.js';
import { goalCandidates } from '../../application/continuity/GoalProgress.js';
import { day, defaults, personal } from '../../domain/Insight.js';
import { emptyContinuity, type Goal } from '../../domain/continuity/Continuity.js';
import { defaultPolicy } from '../../domain/reliability/Policy.js';
import { compareDeclarations } from '../../domain/continuity/Tracking.js';
import { GitHubDependencies } from '../connected/github/GitHubDependencies.js';
import { goalChecks } from '../connected/github/GoalChecks.js';

const publication = 'npm @demo/example@1.2.3';
const repo = { id: 123, full_name: 'demo/consumer' };
const sha = 'a'.repeat(40);
const head = [{ sha, html_url: 'https://github.com/demo/consumer/commit/' + sha }];
const now = Date.parse('2026-01-01T10:00:00Z');
const goal: Goal = {
  ...personal,
  id: 'review',
  title: 'Release the client',
  state: 'active',
  changedAt: now - day,
  steps: [{ label: publication, done: false }],
};
const report = {
  name: 'API compatibility',
  head_sha: sha,
  status: 'completed',
  conclusion: 'failure',
  completed_at: '2025-12-31T15:00:00Z',
};

function file(path: string, body: unknown) {
  return {
    path,
    type: 'file',
    encoding: 'base64',
    content: Buffer.from(JSON.stringify(body)).toString('base64'),
  };
}

function fixture() {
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
  const github = new GitHubDependencies({ listConnectedIntegrations }, { resolve });
  const owner: Account = {
    userId: 'fixture',
    revision: 1,
    since: now - day,
    due: now,
    settings: {
      ...defaults(),
      enabled: true,
      investigate: true,
      reliability: { ...defaultPolicy(), discoverDependencies: true },
    },
    continuity: { ...emptyContinuity(), goals: [goal], backgroundInvestigations: true },
  };
  return { owner, github, listConnectedIntegrations };
}

describe('Consumer version evidence', () => {
  it('does not confuse a newer pin, an allowing range, prereleases and unknown declarations', () => {
    assert.equal(compareDeclarations(['^2.11.2'], '2.11.1'), 'newer');
    assert.equal(compareDeclarations(['^2.11.2'], '2.12.0'), 'allows');
    assert.equal(compareDeclarations(['~2.11.2'], '2.12.0'), 'older');
    assert.equal(compareDeclarations(['~0.0.2'], '0.0.3'), 'allows');
    assert.equal(compareDeclarations(['^0.0.2'], '0.0.3'), 'older');
    assert.equal(compareDeclarations(['^0.1.2'], '0.1.3'), 'allows');
    assert.equal(compareDeclarations(['^0.1.2'], '0.2.3'), 'older');
    assert.equal(compareDeclarations(['1.0.0', '2.0.0'], '1.0.0'), 'review');
    assert.equal(compareDeclarations(['1.0.0', '^1.0.0'], '1.0.0'), 'allows');
    assert.equal(compareDeclarations(['^1.0.0'], '1.1.0-beta.1'), 'review');
    assert.equal(compareDeclarations(['workspace:^1.0.0'], '1.1.0'), 'review');
  });
});

describe('Selected repository dependency discovery', () => {
  const sandbox = sinon.createSandbox();
  let requests: Request[];
  let responses: Map<string, unknown>;
  let current: ReturnType<typeof fixture>;
  let source: string;

  beforeEach(async () => {
    current = fixture();
    requests = [];
    responses = new Map<string, unknown>([
      ['/user/repos?sort=pushed&per_page=100&page=1', [repo, { id: 456, full_name: 'demo/unselected' }]],
      [
        '/%40demo%2Fexample/1.2.3',
        {
          name: '@demo/example',
          version: '1.2.3',
          dist: {
            integrity: 'sha512-YQ==',
            tarball: 'https://registry.npmjs.org/@demo/example/-/example-1.2.3.tgz',
          },
        },
      ],
      ['/repos/demo/consumer/commits?per_page=1', head],
      ['/repos/demo/consumer', repo],
      [
        '/repos/demo/consumer/contents/package.json?ref=' + sha,
        file('package.json', {
          dependencies: { '@demo/example': '^1.0.0', other: 'file:do-not-show' },
          workspaces: ['apps/*', '../escape'],
        }),
      ],
      [
        '/repos/demo/consumer/contents/package-lock.json?ref=' + sha,
        file('package-lock.json', {
          lockfileVersion: 3,
          packages: { 'node_modules/@demo/example': { version: '1.2.3' } },
        }),
      ],
      [
        '/repos/demo/consumer/contents/apps?ref=' + sha,
        [
          { type: 'dir', path: 'apps/site' },
          { type: 'dir', path: 'apps/../private' },
          { type: 'symlink', path: 'apps/secret' },
          { type: 'dir', path: 'other' },
        ],
      ],
      [
        '/repos/demo/consumer/contents/apps/site/package.json?ref=' + sha,
        file('apps/site/package.json', {
          devDependencies: { '@demo/example': '1.2.3' },
        }),
      ],
      [
        '/repos/demo/consumer/commits/' + sha + '/check-runs?filter=latest&per_page=100',
        {
          total_count: 1,
          check_runs: [report],
        },
      ],
    ]);
    sandbox.stub(globalThis, 'fetch').callsFake(async (input, init) => {
      const request = new Request(input, init);
      requests.push(request);
      const url = new URL(request.url);
      const response = responses.get(url.pathname + url.search);
      if (response === undefined) return new Response(null, { status: 404 });
      return Response.json(typeof response === 'function' ? response() : response);
    });
    const [binding] = await current.github.bindings('fixture', new AbortController().signal);
    source = binding.source.id;
    current.owner.settings.sources = [source];
    current.owner.grantedAt = { [source]: now - 500 };
    requests = [];
  });
  afterEach(() => sandbox.restore());

  async function check() {
    return goalChecks(current.owner, current.owner.continuity!.goals, current.github);
  }

  it('binds actual declarations and current compatibility failures to a published milestone', async () => {
    const results = await check();
    const [candidate] = goalCandidates(current.owner, personal, now, results);
    assert.match(candidate.summary, /compatibility check failed in demo\/consumer/);
    assert.doesNotMatch(candidate.summary, /Review the version declarations/);
    assert.equal(candidate.evidence.length, 3);
    assert.equal(candidate.evidence[1].source, source);
    assert.equal(candidate.evidence[1].observedAt, new Date(now - 500).toISOString());
    assert.match(candidate.evidence[1].excerpt, /\^1\.0\.0/);
    assert.match(candidate.evidence[1].excerpt, /allows 1\.2\.3/);
    assert.match(candidate.evidence[1].excerpt, /cause is unverified/);
    assert.match(candidate.evidence[1].excerpt, /lockfile resolves @demo\/example to 1\.2\.3/);
    assert.match(candidate.evidence[2].excerpt, /Pins @demo\/example@1\.2\.3/);
    assert.equal(
      candidate.evidence[2].url,
      'https://github.com/demo/consumer/blob/' + sha + '/apps/site/package.json',
    );
    assert.doesNotMatch(JSON.stringify(candidate), /do-not-show/);
    assert.deepEqual(candidate.actions, []);
    assert.equal(requests.filter((r) => r.url.startsWith('https://registry.npmjs.org/')).length, 1);
    for (const request of requests) {
      const url = new URL(request.url);
      assert.equal(request.method, 'GET');
      assert.equal(request.redirect, 'error');
      assert.ok(responses.has(url.pathname + url.search));
      assert.equal(
        request.headers.get('Authorization'),
        url.host === 'api.github.com' ? 'Bearer fixture' : null,
      );
    }
    current.owner.settings.sources = [];
    assert.equal(goalCandidates(current.owner, personal, now, results)[0].evidence.length, 1);
    assert.deepEqual(
      goalCandidates(current.owner, { ...personal, projectId: 'different' }, now, results),
      [],
    );
  });

  it('does not look at repositories until each permission and earlier milestone are satisfied', async () => {
    const { settings, continuity } = current.owner;
    for (const patch of [
      { ...settings, paused: true },
      { ...settings, shadow: true },
      { ...settings, investigate: false },
      { ...settings, sources: [] },
      { ...settings, categories: [] },
      { ...settings, reliability: defaultPolicy() },
    ]) {
      current.owner.settings = patch;
      await check();
    }
    current.owner.settings = settings;
    continuity!.backgroundInvestigations = false;
    await check();
    continuity!.backgroundInvestigations = true;
    continuity!.goals = [{ ...goal, steps: [{ label: 'Finish review', done: false }, ...goal.steps] }];
    await check();
    continuity!.goals = [goal];
    responses.delete('/%40demo%2Fexample/1.2.3');
    await check();
    assert.ok(requests.every((r) => new URL(r.url).host === 'registry.npmjs.org'));
  });

  it('drops a moved head, repository replacement and disconnected account while preserving npm proof', async () => {
    let count = 0;
    const other = 'b'.repeat(40);
    responses.set('/repos/demo/consumer/commits?per_page=1', () =>
      ++count === 1 ? head : [{ sha: other, html_url: 'https://github.com/demo/consumer/commit/' + other }],
    );
    assert.equal((await check()).get(publication)?.consumers, undefined);
    responses.set('/repos/demo/consumer/commits?per_page=1', head);
    responses.set('/repos/demo/consumer', { ...repo, id: 7 });
    assert.equal((await check()).get(publication)?.consumers, undefined);
    responses.set('/repos/demo/consumer', () => {
      current.listConnectedIntegrations.resolves({ integrations: [] });
      return repo;
    });
    const proof = (await check()).get(publication);
    assert.equal(proof?.done, true);
    assert.equal(proof?.consumers, undefined);
  });

  it('does not infer compatibility or disclose registry URLs from mismatched or incomplete checks', async () => {
    responses.set(
      '/repos/demo/consumer/contents/package.json?ref=' + sha,
      file('package.json', {
        dependencies: { '@demo/example': 'https://private.invalid/hidden' },
      }),
    );
    for (const entry of [
      { ...report, name: 'Lint' },
      { ...report, head_sha: 'b'.repeat(40) },
      { ...report, status: 'queued' },
      { ...report, completed_at: null },
      { ...report, conclusion: 'success' },
    ]) {
      responses.set('/repos/demo/consumer/commits/' + sha + '/check-runs?filter=latest&per_page=100', {
        total_count: 1,
        check_runs: [entry],
      });
      const [candidate] = goalCandidates(current.owner, personal, now, await check());
      assert.match(candidate.evidence[1].excerpt, /compatibility are unverified/);
      assert.doesNotMatch(JSON.stringify(candidate), /private\.invalid|hidden|check failed/);
    }
    responses.set(
      '/repos/demo/consumer/contents/package.json?ref=' + sha,
      file('package.json', { dependencies: {} }),
    );
    assert.equal((await check()).get(publication)?.consumers, undefined);
  });
});
