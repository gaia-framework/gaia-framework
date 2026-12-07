import assert from 'node:assert/strict';
import type { Knex } from 'knex';
import sinon from 'sinon';
import { GithubService } from '../../../src/core/infrastructure/ai/tools/implementations/github/GithubService.js';
import { WatcherService } from '../../../src/modules/watchers/application/WatcherService.js';
import type { WatcherRuntime } from '../../../src/modules/watchers/application/WatcherRuntime.js';
import { KnexWatcherRepository } from '../../../src/modules/watchers/infrastructure/persistence/KnexWatcherRepository.js';
import {
  readDecision,
  evaluationEvidence,
} from '../../../src/modules/watchers/infrastructure/execution/WatcherEvidence.js';
import { pinnedRepository, pullRef } from './GitHubReviewFixture.ts';

export const testListArgs = {
  owner: 'warehouse',
  repo: 'inventory',
  state: 'open',
  installationId: '7',
  repositoryId: '19',
};
export const watcherReviewMapping = Object.fromEntries(
  Object.keys(pullRef(1)).map((key) => [key, ['item', 'reviewTarget', key]]),
);
type Pull = { number: number; title: string };
function providerRow(row: Pull) {
  const { number, title } = row;
  return {
    node_id: 'PR_' + number,
    number,
    title,
    state: 'open',
    base: { repo: { id: 19, full_name: pinnedRepository.repository } },
    head: { sha: pullRef(number).headSha },
    html_url: 'https://github.example.test/warehouse/inventory/pull/' + number,
  };
}
async function listFromProvider(owner: string, rows: Pull[]) {
  const creds = sinon
    .stub()
    .resolves({ token: 'local-test', strategy: 'github_app_user', grantIdentity: 'fixture-grant' });
  const github = new GithubService(
    { info: () => {} } as never,
    {} as never,
    {} as never,
    {} as never,
    { resolve: creds },
    {} as never,
  );
  const transport = sinon.stub(globalThis, 'fetch').callsFake(async (request, init) => {
    const url = new URL(String(request));
    assert.equal(url.hostname, 'api.github.com');
    assert.equal(url.pathname, '/repos/warehouse/inventory/pulls');
    assert.equal(init?.method, 'GET');
    return Response.json(rows.map(providerRow));
  });
  try {
    const observed = await github.getPullRequests(testListArgs, owner);
    sinon.assert.calledOnceWithExactly(creds, {
      userId: owner,
      repository: { owner: 'warehouse', name: 'inventory' },
      operation: 'read',
      installation: { id: '7', repositoryId: '19' },
    });
    return observed;
  } finally {
    transport.restore();
  }
}
export async function createReviewWatcher(db: Knex, owner: string) {
  let instant = new Date(),
    rows: Pull[] = [];
  const now = () => new Date(instant);
  const runtime: WatcherRuntime = {
    prepare: async (_owner, input) => input,
    observe: async () => listFromProvider(owner, rows),
    evaluate: async (w, previous, current) => {
      const evidence = evaluationEvidence(w, previous, current);
      const added = 'additions' in evidence ? (evidence.additions ?? []) : [];
      const ids = added.filter((item) => 'title' in item && item.title === 'Review stock').map((item) => item.id);
      return readDecision(
        [
          {
            type: 'text',
            text: JSON.stringify({
              decision: ids.length ? 'notify' : 'quiet',
              summary: 'Stock changes',
              matchedIds: ids,
            }),
          },
        ],
        undefined,
        added,
      );
    },
    deliver: async (_w, id) => id,
  };
  const service = new WatcherService(new KnexWatcherRepository(db), runtime, now);
  const watcher = await service.create(owner, {
    instruction: 'Review new stock pull requests',
    observe: { kind: 'tool', function: 'get_repo_pull_requests', arguments: testListArgs },
    schedule: { intervalSeconds: 60 },
    matchBehavior: 'new_match',
  });
  return {
    id: watcher.id,
    async observe(next: Pull[]) {
      rows = next;
      instant = new Date(+instant + 60_000);
      await service.runCycle();
    },
  };
}
