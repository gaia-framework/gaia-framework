import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import type { InsightService } from '../../../../proactive-intelligence/application/InsightService.js';
import type { WorkflowService } from '../../../../workflows/application/WorkflowService.js';
import type { Reminder } from '../../Reminder.js';
import { DelegationService } from '../../../application/DelegationService.js';
import { operations } from '../../../domain/ReleaseOperation.js';
import { ReleaseOperations } from '../../operations/ReleaseOperations.js';
import { KnexStore } from '../../persistence/KnexStore.js';
import { GaiaEvidence } from '../../GaiaEvidence.js';
import { RepositoryAction } from '../../RepositoryAction.js';
import { gitHubGrant } from '../../../../proactive-intelligence/infrastructure/connected/github/GitHubDependencies.js';
import { fixture } from './Worker.test.fixture.js';

export const head = 'a'.repeat(40),
  base = 'b'.repeat(40),
  merged = 'c'.repeat(40);
const tree = 'd'.repeat(40),
  patch = 'e'.repeat(40);
export const repo = 'demo/consumer';
export const actions = {
  patch: 'patch ' + repo + ' ' + head + ' @fixture/core@2.0.0',
  merge: 'merge ' + repo + '#42 ' + head + ' main ' + base,
  branch: 'branch ' + repo + ' ' + head + ' release/1.2.3',
  rerun: 'rerun ' + repo + ' 26 1 ' + head,
  dispatch: 'dispatch ' + repo + ' 34 v1.2.3 ' + head,
  publish: 'publish ' + repo + ' 70 v1.2.3 ' + head,
};
const identity = { id: 7 };
const account = {
  provider: 'github',
  authType: 'app_installation',
  providerAccountId: '90',
  providerAccountUsername: 'demo',
  createdAt: new Date(0),
  isPrimary: true,
};
const info = { id: 52, full_name: repo, archived: false, private: true, permissions: { push: true } };
const grant = gitHubGrant(account, '7', String(info.id), repo);
const blob = (bytes: Buffer) =>
  createHash('sha1')
    .update('blob ' + bytes.length + '\0')
    .update(bytes)
    .digest('hex');
const files = () => {
  const dependencies = { '@fixture/core': '1.9.2' };
  const project = { name: 'demo', private: true, dependencies };
  const lock = {
    name: 'demo',
    lockfileVersion: 3,
    packages: { '': { name: 'demo', dependencies }, 'node_modules/@fixture/core': { version: '1.9.2' } },
  };
  return [project, lock].map((value, i) => {
    const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
    return { path: i ? 'package-lock.json' : 'package.json', sha: blob(bytes), bytes };
  });
};
function npm(path: string) {
  const bytes = gzipSync('synthetic');
  if (path.endsWith('.tgz')) return new Response(new Uint8Array(bytes));
  return Response.json({
    name: '@fixture/core',
    version: '2.0.0',
    dist: {
      integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64'),
      tarball: 'https://registry.npmjs.org/@fixture/core/-/core-2.0.0.tgz',
    },
  });
}
function page(nodes: unknown[]) {
  return { nodes, totalCount: nodes.length, pageInfo: { hasNextPage: false } };
}
function policy(green: boolean) {
  const at = '2024-01-10T00:00:00Z';
  const pullRequest = {
    number: 42,
    headRefOid: head,
    baseRefOid: base,
    baseRefName: 'main',
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviewDecision: 'APPROVED',
    reviewThreads: page([]),
    latestReviews: page([{ state: 'APPROVED', submittedAt: at, commit: { oid: head } }]),
    commits: {
      nodes: [
        {
          commit: {
            oid: head,
            statusCheckRollup: {
              state: 'SUCCESS',
              contexts: page([
                {
                  __typename: 'CheckRun',
                  isRequired: true,
                  status: 'COMPLETED',
                  conclusion: green ? 'SUCCESS' : 'SKIPPED',
                  completedAt: at,
                },
              ]),
            },
          },
        },
      ],
    },
  };
  return { data: { repository: { nameWithOwner: repo, databaseId: info.id, pullRequest } } };
}

export class ReleaseProvider {
  writes: string[] = [];
  refs = new Map<string, string>();
  green = true;
  merged = false;
  published = false;
  revoked = false;
  retry = 1;
  run = 'success';
  lost = '';
  notes = 'Test release';
  sequence = false;
  draftCreated = false;
  tag = head;
  revision = head;
  head = head;
  changes: { path: string; content: string }[] = [];
  message = '';
  drafts: unknown[] = [];
  private release() {
    return {
      id: 70,
      name: this.sequence ? 'v1.2.3' : 'Demo release',
      author: identity,
      body: this.notes,
      assets: [],
      draft: !this.published,
      prerelease: false,
      tag_name: 'v1.2.3',
      published_at: this.published ? '2024-01-11T00:00:00Z' : null,
      html_url: 'https://github.com/' + repo + '/releases/tag/v1.2.3',
    };
  }
  private write(path: string, options: RequestInit) {
    const body = JSON.parse(String(options.body));
    this.writes.push(path);
    switch (path) {
      case '/pulls': {
        const draft = {
          number: 61,
          state: 'open',
          ...body,
          user: identity,
          head: { ref: body.head, repo: info, sha: patch },
          base: { ref: body.base, repo: info, sha: head },
        };
        this.drafts.push(draft);
        return draft;
      }
      case '/pulls/42/merge':
        assert.equal(options.method, 'PUT');
        assert.deepEqual(body, { sha: head, merge_method: 'merge' });
        this.merged = true;
        return { merged: true, sha: merged };
      case '/actions/runs/26/rerun-failed-jobs':
        this.retry++;
        return null;
      case '/actions/workflows/34/dispatches':
        assert.deepEqual(body, { ref: 'v1.2.3', inputs: {} });
        return { workflow_run_id: 55 };
      case '/releases':
        assert(this.sequence && !this.draftCreated);
        assert.equal(body.target_commitish, merged);
        assert.equal(body.tag_name, 'v1.2.3');
        assert.equal(body.draft, true);
        this.notes = body.body;
        this.draftCreated = true;
        return this.release();
      case '/releases/70':
        assert.equal(options.method, 'PATCH');
        assert.deepEqual(body, {
          tag_name: 'v1.2.3',
          target_commitish: this.sequence ? merged : head,
          draft: false,
          make_latest: 'false',
        });
        this.published = true;
        return this.release();
      case '/git/trees':
        assert.equal(body.base_tree, tree);
        this.changes = body.tree;
        return { sha: patch };
      case '/git/commits':
        assert.deepEqual(body.parents, [head]);
        this.message = body.message;
        return { sha: patch, tree: { sha: patch } };
      case '/git/refs':
        assert.ok(!this.refs.has(body.ref));
        this.refs.set(body.ref, body.sha);
        return { ref: body.ref, object: { type: 'commit', sha: body.sha } };
      default:
        throw new Error('Unexpected provider write ' + path);
    }
  }
  private read(path: string) {
    if (path.startsWith('/branches/gaia%2F')) {
      const name = decodeURIComponent(path.slice(10));
      return { name, commit: { sha: this.refs.get('refs/heads/' + name) } };
    }
    switch (path) {
      case '':
        return info;
      case '/commits':
        return [{ sha: this.revision, commit: { tree: { sha: tree } } }];
      case '/git/trees/' + tree:
        return {
          sha: tree,
          truncated: false,
          tree: files().map((f) => ({
            sha: f.sha,
            type: 'blob',
            mode: '100644',
            path: f.path,
            size: f.bytes.length,
          })),
        };
      case '/git/commits/' + head:
        return { sha: head, tree: { sha: tree } };
      case '/commits/' + patch:
        return {
          sha: patch,
          parents: [{ sha: head }],
          author: identity,
          committer: identity,
          commit: { message: this.message },
          files: this.changes.map((f) => ({
            filename: f.path,
            status: 'modified',
            sha: blob(Buffer.from(f.content)),
          })),
        };
      case '/git/ref/tags/v1.2.3':
        return { ref: 'refs/tags/v1.2.3', object: { type: 'commit', sha: this.tag } };
      case '/releases':
        return this.draftCreated ? [this.release()] : [];
      case '/releases/70':
      case '/releases/tags/v1.2.3':
        return this.release();
      case '/actions/workflows/34':
        return { id: 34, path: '.github/workflows/test.yml', state: 'active' };
      case '/actions/runs/55':
      case '/actions/runs/26': {
        const retry = path.endsWith('26');
        return {
          id: retry ? 26 : 55,
          status: 'completed',
          head_sha: this.sequence ? merged : head,
          repository: info,
          head_repository: info,
          triggering_actor: identity,
          run_attempt: retry ? this.retry : 1,
          workflow_id: 34,
          head_branch: 'v1.2.3',
          event: 'workflow_dispatch',
          conclusion: retry && this.retry === 1 ? 'failure' : this.run,
        };
      }
      case '/pulls/42':
        return {
          number: 42,
          head: { sha: this.head, repo: info },
          base: { sha: base, ref: 'main', repo: info },
          draft: false,
          merged: this.merged,
          merged_by: this.merged ? identity : null,
          state: this.merged ? 'closed' : 'open',
          merged_at: this.merged ? '2024-01-11T00:00:00Z' : null,
          merge_commit_sha: this.merged ? merged : null,
        };
      case '/git/commits/' + merged:
        return { sha: merged, parents: [{ sha: base }, { sha: head }] };
      case '/pulls':
        return this.drafts;
      case '/branches/develop':
        return { name: 'develop', commit: { sha: this.head } };
      case '/branches/main':
        return { name: 'main', commit: { sha: this.merged ? merged : base } };
    }
    const file = files().find((f) => path === '/git/blobs/' + f.sha);
    if (file) return { sha: file.sha, encoding: 'base64', content: file.bytes.toString('base64') };
    throw new Error('Unexpected provider read ' + path);
  }
  fetch: typeof fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    if (url.origin === 'https://registry.npmjs.org') return npm(url.pathname);
    assert.equal(url.origin, 'https://api.github.com');
    if (url.pathname === '/graphql') return Response.json(policy(this.green));
    if (url.pathname === '/user/installations/90/repositories')
      return Response.json({ repositories: [info] });
    const prefix = '/repos/' + repo;
    assert.ok(url.pathname.startsWith(prefix));
    const path = url.pathname.slice(prefix.length);
    if ((options.method ?? 'GET') !== 'GET') {
      const result = this.write(path, options);
      if (this.lost === path) throw new Error('Simulated loss after acceptance.');
      return Response.json(result);
    }
    if (this.sequence && path === '/git/ref/tags/v1.2.3') {
      const ref = 'refs/tags/v1.2.3';
      const sha = this.refs.get(ref);
      return sha
        ? Response.json({ ref, object: { type: 'commit', sha } })
        : new Response(null, { status: 404 });
    }
    if (this.sequence && !this.published && path === '/releases/tags/v1.2.3')
      return new Response(null, { status: 404 });
    if (path.startsWith('/git/ref/heads/')) {
      const ref = 'refs/heads/' + decodeURIComponent(path.slice(15));
      const value = this.refs.get(ref);
      return value
        ? Response.json({ ref, object: { sha: value, type: 'commit' } })
        : new Response(null, { status: 404 });
    }
    return Response.json(this.read(path));
  };
}

export async function releaseFixture() {
  const { owner, db, close } = await fixture();
  const state = new ReleaseProvider();
  const insights = {
    validScope: async (id: string) => id === owner,
    delegationRepositories: async () => (state.revoked ? [] : [grant]),
  } as unknown as InsightService;
  const store = new KnexStore(db);
  const github = new RepositoryAction(
    insights,
    { listConnectedIntegrations: async () => ({ integrations: [account] }) },
    {
      resolve: async () => ({
        token: 'fixture',
        strategy: 'github_app_user',
        identity: { id: '7', login: 'test-owner' },
      }),
    },
    true,
  );
  const operationsPort = new ReleaseOperations(github.access.bind(github), store, () => false);
  const evidence = new GaiaEvidence(
    insights,
    {} as WorkflowService,
    db,
    {} as Reminder,
    github,
    undefined,
    operationsPort,
  );
  const caps = {
    mode: 'execute' as const,
    enabled: true,
    drafts: true,
    releases: true,
    releaseActions: [...operations],
    maxSteps: 16,
    context: false,
  };
  let now = Math.ceil(Date.now() / 86400000) * 86400000;
  const service = () => new DelegationService(store, evidence, caps, () => now);
  const original = globalThis.fetch;
  globalThis.fetch = state.fetch;
  return {
    state,
    owner,
    store,
    caps,
    service,
    app: service(),
    async advance(ms = 600000) {
      now += ms;
      await service().sweep();
    },
    async close() {
      globalThis.fetch = original;
      await close();
    },
  };
}
