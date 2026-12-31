import assert from 'node:assert/strict';
import type { Grant } from '../../../../src/modules/code/domain/Session.js';
import { GithubPublication } from '../../../../src/modules/code/infrastructure/repository/GithubPublication.js';
import {
  executeOperation, githubOperations, operationPermissions, parseOperation, type Operation,
} from '../../../../src/modules/code/infrastructure/repository/GithubOperations.js';

type Context = Parameters<typeof executeOperation>[0];
type Data = Record<string, unknown>;
const sha = 'a'.repeat(40);
const branch = 'feature/day';
const repository = 'org/calendar';
const runPath = '/actions/runs/12';
const deploymentPath = runPath + '/pending_deployments';
const run = {
  id: 12, head_sha: sha, head_branch: branch, head_repository: { id: 42 }, repository: { id: 42 },
  path: '.github/workflows/ci.yml', run_attempt: 1, status: 'completed', conclusion: 'failure',
};
const environment = { id: 88, name: 'staging' };
const pending = { environment, current_user_can_approve: true };
const comment = { id: 5, pull_request_url: 'https://api.github.com/repos/org/calendar/pulls/23' };
const tagPath = '/git/ref/tags/v1';
const body = 'Keep the local date.';
const title = 'Calendar update';

function fixture(response: Data = {}) {
  const reads = new Map<string, unknown>([
    [runPath, run], [deploymentPath, [pending]], ['/pulls/comments/5', comment],
    [tagPath, { object: { type: 'commit', sha } }],
  ]);
  const events: string[] = [];
  const approvals: string[] = [];
  const writes: { path: string; payload: object; method: string }[] = [];
  const context: Context = {
    task: {
      id: 'calendar', owner: 'alice', version: 1, state: 'review', updatedAt: '', branch,
      targetId: 'calendar', title, repository: 'Calendar', host: 'managed', model: 'test',
      policy: 'v1', message: '', history: [], comments: [], checkpoints: [], pushed: sha, commitSha: sha, github: true,
    },
    repository,
    policy: { reviews: true, releases: true, logs: true, workflows: ['ci.yml'], deploymentEnvironments: ['staging'] },
    pull: async () => 23,
    logs: async job => { events.push('logs'); return 'Log ' + job; },
    approve: async detail => { approvals.push(detail); events.push('approve'); },
    verify: async () => { events.push('verify'); },
    api: async (path, payload, method) => {
      if (payload === undefined) {
        events.push(path);
        assert.ok(reads.has(path), 'Unexpected read ' + path);
        return reads.get(path) as Data;
      }
      events.push('write');
      writes.push({ path, payload, method: method ?? 'POST' });
      return response;
    },
  };
  return { context, events, approvals, reads, writes };
}

type Mutation = {
  op: Operation;
  input: Data;
  path: string;
  payload: Data;
  method?: 'PATCH';
  response: Data;
  summary: string[];
};

const mutations: Mutation[] = [
  {
    op: 'comment', input: { path: 'day.ts', line: 7, body }, path: '/pulls/23/comments',
    payload: { path: 'day.ts', line: 7, side: 'RIGHT', commit_id: sha, body }, response: { id: 6 },
    summary: ['day.ts', 'line 7', '#23', body],
  },
  {
    op: 'reply', input: { commentId: 5, body }, path: '/pulls/23/comments/5/replies',
    payload: { body }, response: { id: 7 }, summary: ['comment 5', '#23', body],
  },
  {
    op: 'update_pr', input: { title, body }, path: '/pulls/23', method: 'PATCH',
    payload: { title, body }, response: { number: 23, title }, summary: ['#23', title, body],
  },
  {
    op: 'tag', input: { tag: 'v1' }, path: '/git/refs', payload: { ref: 'refs/tags/v1', sha },
    response: { ref: 'refs/tags/v1', object: { sha } }, summary: ['v1'],
  },
  {
    op: 'release', input: { tag: 'v1', title, body, draft: true }, path: '/releases',
    payload: { name: title, body, tag_name: 'v1', draft: true, target_commitish: sha },
    response: { id: 9, tag_name: 'v1', draft: true }, summary: ['Draft', 'v1', title, body],
  },
  {
    op: 'dispatch', input: { workflow: 'ci.yml', inputs: { test: true }, ref: 'other' },
    path: '/actions/workflows/ci.yml/dispatches', payload: { ref: branch, inputs: { test: true } },
    response: { workflow_run_id: 44 }, summary: ['ci.yml', '"test":true'],
  },
  {
    op: 'rerun_failed', input: { runId: 12 }, path: runPath + '/rerun-failed-jobs',
    payload: {}, response: {}, summary: ['run 12', 'attempt 1'],
  },
  {
    op: 'approve_deployment', input: { runId: 12, environment: 'staging' }, path: deploymentPath,
    payload: { environment_ids: [88], state: 'approved', comment: 'Approved in GAIA Code' },
    response: {}, summary: ['staging', 'run 12', 'attempt 1'],
  },
];

describe('Scoped GitHub operations', () => {
  it('parses a single known operation and requests only its required permissions', () => {
    assert.deepEqual(parseOperation('{"op":"jobs","runId":12}'), { op: 'jobs', input: { op: 'jobs', runId: 12 } });
    for (const input of ['', 'null', '[]', '{"op":"merge"}', '{"op":"jobs"}{}', 'x'.repeat(24001)]) {
      assert.throws(() => parseOperation(input));
    }
    const expected: Record<Operation, object> = {
      runs: { actions: 'read' }, jobs: { actions: 'read' }, logs: { actions: 'read' },
      dispatch: { actions: 'write' }, rerun_failed: { actions: 'write' },
      review_comments: { pull_requests: 'read' }, comment: { pull_requests: 'write' },
      reply: { pull_requests: 'write' }, update_pr: { pull_requests: 'write' },
      tag: { contents: 'write' }, release: { contents: 'write' },
      pending_deployments: { actions: 'read', deployments: 'read' },
      approve_deployment: { actions: 'read', deployments: 'write' },
    };
    for (const op of githubOperations) assert.deepEqual(operationPermissions(op), { contents: 'read', ...expected[op] });
  });

  for (const { op, input, path, method, payload, response, summary } of mutations) {
    it(op + ' shows a scoped approval and verifies access immediately before one exact write', async () => {
      const { context, events, approvals, writes } = fixture(response);
      await executeOperation(context, op, input);
      assert.equal(approvals.length, 1);
      for (const part of summary) assert.ok(approvals[0].includes(part), 'Missing approval detail ' + part);
      assert.ok(events.indexOf('approve') < events.lastIndexOf('verify'));
      assert.deepEqual(events.slice(-2), ['verify', 'write']);
      assert.deepEqual(writes, [{ path, payload, method: method ?? 'POST' }]);
    });

    it(op + ' denies missing grants, declined approvals and revoked authority', async () => {
      const { context, approvals, writes } = fixture(response);
      const policy = context.policy;
      context.policy = {};
      await assert.rejects(executeOperation(context, op, input), /unavailable|disabled|approved failed workflows/);
      assert.deepEqual(approvals, []);
      context.policy = policy;
      context.approve = async () => { throw new Error('Declined'); };
      await assert.rejects(executeOperation(context, op, input), /Declined/);
      let approved = false;
      context.approve = async () => { approved = true; };
      context.verify = async () => { if (approved) throw new Error('Revoked'); };
      await assert.rejects(executeOperation(context, op, input), /Revoked/);
      assert.deepEqual(writes, []);
    });
  }

  it('returns a bounded comment preview without exposing private response fields', async () => {
    const { context, reads } = fixture();
    const text = 'x'.repeat(900);
    reads.set('/pulls/23/comments?per_page=100', Array(100).fill({ ...comment, path: 'day.ts', line: 7, body: text }));
    assert.deepEqual(await executeOperation(context, 'review_comments', {}), {
      number: 23, truncated: true,
      comments: Array(100).fill({ id: 5, path: 'day.ts', line: 7, body: text.slice(0, 800), replyTo: undefined }),
    });
  });

  it('rejects replies to another PR or a nested reply and rechecks the approved PR number', async () => {
    const { context, reads, approvals, writes } = fixture();
    for (const change of [{ id: 6 }, { in_reply_to_id: 4 }, { pull_request_url: comment.pull_request_url + '4' }]) {
      reads.set('/pulls/comments/5', { ...comment, ...change });
      await assert.rejects(executeOperation(context, 'reply', { commentId: 5, body }), /top-level/);
    }
    assert.deepEqual(approvals, []);
    reads.set('/pulls/comments/5', comment);
    for (const { op, input } of mutations.filter(row => ['comment', 'reply', 'update_pr'].includes(row.op))) {
      let number = 23;
      context.pull = async () => number;
      context.approve = async () => { number = 24; };
      await assert.rejects(executeOperation(context, op, input), /PR changed/);
    }
    assert.deepEqual(writes, []);
  });

  it('rejects invalid tags and never publishes a release against a missing or moved commit', async () => {
    const { context, reads, approvals, writes } = fixture();
    for (const tag of ['-x', 'a/b', 'a..b', 'v1.lock', 'v1.']) {
      await assert.rejects(executeOperation(context, 'tag', { tag }), /valid tag/);
    }
    const release = { tag: 'v1', title, body };
    await assert.rejects(executeOperation(context, 'release', release), /draft or published/);
    assert.equal(approvals.length, 0);
    for (const object of [{}, { type: 'commit', sha: 'b'.repeat(40) }, { type: 'tag', sha }]) {
      reads.set(tagPath, { object });
      await assert.rejects(executeOperation(context, 'release', { ...release, draft: false }), /exact revision/);
    }
    assert.equal(approvals.length, 3);
    assert.ok(approvals.every(detail => detail.includes('Publish release')));
    assert.deepEqual(writes, []);
  });

  it('does not retry an ambiguous write or report a mismatched release as successful', async () => {
    const { context, writes } = fixture({ id: 15, tag_name: 'v1', draft: false });
    const input = { tag: 'v1', title, body, draft: true };
    await assert.rejects(executeOperation(context, 'release', input), /Check the release/);
    assert.equal(writes.length, 1);
    let attempts = 0;
    context.api = async () => { attempts++; throw new Error('Connection interrupted'); };
    await assert.rejects(executeOperation(context, 'tag', { tag: 'v1' }), /interrupted/);
    assert.equal(attempts, 1);
  });

  it('shows only the relevant runs and jobs and restricts logs to those exact jobs', async () => {
    const { context, reads, events } = fixture();
    reads.set('/actions/runs?head_sha=' + sha + '&per_page=100', {
      workflow_runs: [run, { ...run, head_sha: 'other' }, { ...run, head_branch: 'other' }], total_count: 101,
    });
    assert.deepEqual(await executeOperation(context, 'runs', {}), {
      runs: [{ runId: 12, workflow: run.path, status: run.status, conclusion: 'failure', attempt: 1 }], truncated: true,
    });
    const job = { id: 3, run_id: 12, head_sha: sha, status: 'completed', name: 'Build', conclusion: 'failure' };
    reads.set(runPath + '/jobs?per_page=100', { jobs: [job, { ...job, run_id: 13, id: 4 }, { ...job, head_sha: 'other', id: 5 }] });
    assert.deepEqual(await executeOperation(context, 'jobs', { runId: 12 }), {
      jobs: [{ jobId: 3, status: job.status, name: job.name, conclusion: job.conclusion }],
    });
    for (const jobId of [4, 5]) await assert.rejects(executeOperation(context, 'logs', { runId: 12, jobId }), /unavailable/);
    context.policy.logs = false;
    await assert.rejects(executeOperation(context, 'logs', { runId: 12, jobId: 3 }), /unavailable/);
    assert.ok(!events.includes('logs'));
    context.policy.logs = true;
    assert.deepEqual(await executeOperation(context, 'logs', { runId: 12, jobId: 3 }), { jobId: 3, untrustedOutput: 'Log 3' });
  });

  it('restricts dispatch to an approved workflow file with simple inputs', async () => {
    const { context, approvals, writes } = fixture();
    context.policy.workflows?.push('../ci.yml');
    for (const workflow of ['other.yml', '../ci.yml']) {
      await assert.rejects(executeOperation(context, 'dispatch', { workflow }), /unavailable/);
    }
    for (const inputs of [[], { job: {} }, { items: [1] }, { flag: null }]) {
      await assert.rejects(executeOperation(context, 'dispatch', { workflow: 'ci.yml', inputs }), /Invalid inputs/);
    }
    assert.deepEqual(approvals, []);
    assert.deepEqual(writes, []);
  });

  it('denies other pushes, forks and unapproved or successful reruns before approval', async () => {
    const { context, reads, approvals, writes } = fixture();
    for (const change of [{ id: 44 }, { head_sha: 'other' }, { head_branch: 'other' }, { head_repository: { id: 4 } },
      { repository: undefined }, { path: '.github/workflows/other.yml' }, { conclusion: 'success' }]) {
      reads.set(runPath, { ...run, ...change });
      await assert.rejects(executeOperation(context, 'rerun_failed', { runId: 12 }), /exact repository|approved failed/);
    }
    assert.deepEqual(approvals, []);
    assert.deepEqual(writes, []);
  });

  it('rechecks run identity and attempt after a delayed approval', async () => {
    for (const change of [{ id: 44 }, { head_sha: 'other' }, { head_branch: 'other' }, { head_repository: { id: 4 } },
      { repository: { id: 43 } }, { path: 'other.yml' }, { conclusion: 'success' }, { run_attempt: 2 }]) {
      const { context, reads, writes } = fixture();
      context.approve = async () => { reads.set(runPath, { ...run, ...change }); };
      await assert.rejects(executeOperation(context, 'rerun_failed', { runId: 12 }), /Run changed/);
      assert.deepEqual(writes, []);
    }
  });

  it('requires a still-pending, approved environment on the very same workflow attempt', async () => {
    const { context, reads, writes } = fixture();
    const input = { runId: 12, environment: 'staging' };
    assert.deepEqual(await executeOperation(context, 'pending_deployments', input), {
      pending: [{ ...environment, canApprove: true }],
    });
    await assert.rejects(executeOperation(context, 'approve_deployment', { ...input, environment: 'prod' }), /unavailable/);
    for (const after of [[], [{ ...pending, current_user_can_approve: false }], [{ ...pending, environment: { ...environment, id: 99 } }]]) {
      reads.set(deploymentPath, [pending]);
      context.approve = async () => { reads.set(deploymentPath, after); };
      await assert.rejects(executeOperation(context, 'approve_deployment', input), /Deployment changed/);
    }
    reads.set(deploymentPath, [pending]);
    context.approve = async () => { reads.set(runPath, { ...run, run_attempt: 2 }); };
    await assert.rejects(executeOperation(context, 'approve_deployment', input), /Run changed/);
    assert.deepEqual(writes, []);
  });
});

describe('GitHub operation publication boundary', () => {
  const apiRoot = 'https://api.github.com/repos/' + repository;
  const success = async () => undefined;
  const token = 'ephemeral-test-value';

  function publication() {
    const { task, policy } = fixture().context;
    task.branchName = branch;
    task.commitRevision = 'reviewed';
    task.review = { revision: 'reviewed', base: 'main', files: [], checks: [], truncated: false, diff: '' };
    const github: NonNullable<Grant['github']> = { repository, automation: policy, account: true, access: 'contribute' };
    const grant = { id: 'calendar', name: 'Calendar', users: ['alice'], branch: 'main', test: 'test', github };
    const remote = { ref: 'refs/heads/' + branch, object: { type: 'commit', sha } };
    const seen: string[] = [];
    const reads = new Map<string, () => Response>([
      [apiRoot, () => Response.json({ full_name: repository, archived: false, disabled: false })],
      [apiRoot + '/git/ref/heads/' + branch, () => Response.json(remote)],
      [apiRoot + runPath, () => Response.json(run)],
      [apiRoot + runPath + '/jobs?per_page=100', () => Response.json({ jobs: [{ id: 3, run_id: 12, head_sha: sha }] })],
    ]);
    const request: typeof fetch = async (url, options) => {
      seen.push(String(url));
      const read = reads.get(String(url));
      assert.ok(read, 'Unexpected request ' + url);
      const authorization = new Headers(options?.headers).get('authorization');
      if (String(url).startsWith(apiRoot)) assert.equal(authorization, 'Bearer ' + token);
      else {
        assert.equal(authorization, null);
        assert.equal(options?.redirect, 'error');
      }
      return read();
    };
    const client = new GithubPublication(grant, task, request, {
      resolve: async query => {
        seen.push('token:' + query.operation);
        assert.equal(query.userId, task.owner);
        assert.deepEqual(query.repository, { owner: 'org', name: 'calendar' });
        return { strategy: 'oauth', token };
      },
    });
    return { client, github, task, remote, reads, seen };
  }

  it('denies stale publications, read-only writes and maintenance actions before requesting a token', async () => {
    const { client, github, task, seen } = publication();
    for (const op of ['tag', 'release', 'approve_deployment']) {
      await assert.rejects(client.operate(JSON.stringify({ op }), success, success), /maintain access/);
    }
    github.access = 'read';
    await assert.rejects(client.operate('{"op":"comment"}', success, success), /read-only/);
    task.pushed = 'other';
    await assert.rejects(client.operate('{"op":"runs"}', success, success), /unavailable/);
    task.pushed = sha;
    task.mergedSha = sha;
    await assert.rejects(client.operate('{"op":"runs"}', success, success), /unavailable/);
    task.mergedSha = undefined;
    task.pendingPublication = { op: 'unconfirmed', action: 'draft', sha };
    await assert.rejects(client.operate('{"op":"runs"}', success, success), /unavailable/);
    assert.deepEqual(seen, []);
  });

  it('checks the remote branch again after approval and stops before dispatch if it moved', async () => {
    const { client, remote, seen } = publication();
    await assert.rejects(client.operate('{"op":"dispatch","workflow":"ci.yml"}', success, async () => {
      remote.object.sha = 'b'.repeat(40);
    }), /Remote changed/);
    const ref = apiRoot + '/git/ref/heads/' + branch;
    assert.deepEqual(seen, ['token:write', apiRoot, ref, ref]);
  });

  it('only downloads from an approved host, without forwarding authorization, and redacts the returned log', async () => {
    const { client, reads } = publication();
    const input = '{"op":"logs","runId":12,"jobId":3}';
    const logs = apiRoot + '/actions/jobs/3/logs';
    const signed = 'https://job.blob.core.windows.net/log';
    for (const origin of ['http://job.blob.core.windows.net/', 'https://example.org/', 'https://job.blob.core.windows.net.example.org/']) {
      reads.set(logs, () => Response.redirect(origin, 302));
      await assert.rejects(client.operate(input, success, success), /logs unavailable/);
    }
    reads.set(logs, () => Response.redirect(signed, 302));
    reads.set(signed, () => new Response(token + 'x'.repeat(20000)));
    assert.deepEqual(await client.operate(input, success, success), {
      jobId: 3, untrustedOutput: '[redacted]' + 'x'.repeat(15990),
    });
  });
});
