import { strict as assert } from 'node:assert';
import { knex, type Knex } from 'knex';
import sinon from 'sinon';
import { listGitHubInstallationOwners } from '../../../../integrations/infrastructure/persistence/dao/knex/GitHubInstallationOwners.js';
import { githubRepositoryChange } from '../../../../webhooks/domain/models/GitHubPullRequestObservation.js';
import { defaults } from '../../../domain/Insight.js';
import { up } from '../../persistence/db/knex/migrations/insights/20261213000100_create_insights.js';
import { gitHubGrant } from './GitHubDependencies.js';
import { GitHubInsightRefresh } from './GitHubInsightRefresh.js';

const now = 1780000000000;
const createdAt = new Date(now - 60000);
const source = { installationId: '18', repositoryId: '42', repository: 'org/repo' };
const link = { providerAccountId: '18', authType: 'app_installation', createdAt };
const grant = gitHubGrant(link, '54', source.repositoryId, source.repository);
const config = { getOptionalBoolean: () => true };

describe('Signed GitHub wake-ups', () => {
  let db: Knex;
  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.schema.createTable('users', (t) => t.string('id').primary());
    await up(db);
    // Deliberately omit every secret column. Scheduling never requires a token.
    await db.schema.createTable('oauth_tokens', (t) => {
      t.string('id').primary();
      t.string('userId');
      t.string('provider');
      t.string('authType');
      t.string('providerAccountId');
      t.boolean('isPrimary');
      t.string('metadata');
      t.timestamp('createdAt');
    });
  });
  afterEach(async () => {
    await db.destroy();
  });

  async function seed(userId: string, permission = grant) {
    const id = 'credential-' + userId;
    await db('users').insert({ id: userId });
    await db('oauth_tokens').insert([
      {
        id: 'installation-' + userId,
        provider: 'github',
        userId,
        ...link,
        isPrimary: true,
        metadata: JSON.stringify({ authorizingCredentialId: id, githubUserId: '54' }),
      },
      { id, provider: 'github', userId, authType: 'app_oauth', providerAccountId: '54', metadata: '{}' },
    ]);
    const settings = { ...defaults(), revision: 2, enabled: true, sources: ['memory', permission] };
    await db('insight_accounts').insert({
      userId,
      enabled: true,
      settings: JSON.stringify(settings),
      revision: 2,
      since: now - 20000,
      requested: now - 20000,
      due: now + 50000,
      grantedAt: '{}',
    });
  }

  it('derives routing only for supported changes from an installed repository', () => {
    const sha = 'a'.repeat(40);
    const payload = {
      installation: { id: 18 },
      repository: { id: 42, full_name: 'org/repo' },
      sender: { id: 99 },
      check_run: { head_sha: sha },
      check_suite: { head_sha: sha },
      after: sha,
      sha,
      pull_request: { number: 6, head: { sha }, base: { repo: { id: 42 } } },
    };
    for (const kind of ['push', 'check_suite', 'check_run', 'status', 'pull_request', 'pull_request_review'])
      assert.deepEqual(githubRepositoryChange(kind, payload), source);
    assert.equal(githubRepositoryChange('issue_comment', payload), undefined);
    assert.equal(githubRepositoryChange('push', { ...payload, installation: null }), undefined);
    assert.equal(githubRepositoryChange('status', { ...payload, sha: 'invalid' }), undefined);
    payload.pull_request.base.repo.id = 99;
    assert.equal(githubRepositoryChange('pull_request_review', payload), undefined);
  });

  it('moves only a consenting owner clock and coalesces a burst without adding evidence', async () => {
    for (const user of ['owner', 'paused', 'revoked', 'wrong', 'other', 'reconnected']) await seed(user);
    await seed('not-granted', 'github:unrelated');
    await db('insight_accounts').where({ userId: 'paused' }).update({ enabled: false });
    await db('oauth_tokens').where({ id: 'credential-revoked' }).del();
    await db('oauth_tokens').where({ id: 'credential-wrong' }).update({ providerAccountId: '0' });
    await db('oauth_tokens').where({ id: 'installation-other' }).update({ providerAccountId: '20' });
    await db('oauth_tokens')
      .where({ id: 'installation-reconnected' })
      .update({ createdAt: now - 10000 });
    let clock = now;
    const sender = new GitHubInsightRefresh(
      db,
      config,
      (id) => listGitHubInstallationOwners(db, id),
      () => clock,
    );
    const due = () => db('insight_accounts').where('due', '<=', clock).pluck('userId');
    await sender.changed({ ...source, repositoryId: '12' });
    await sender.changed({ ...source, repository: 'org/unrelated' });
    assert.deepEqual(await due(), []);
    await sender.changed(source);
    assert.deepEqual(await due(), ['owner']);
    clock += 500;
    await sender.changed(source);
    const row = await db('insight_accounts').where({ userId: 'owner' }).first();
    assert.equal(row.requested, now);
    assert.equal(row.revision, 2);
    assert.deepEqual(JSON.parse(row.settings).sources, ['memory', grant]);
    assert.deepEqual(await db('insight_items').select('*'), []);
  });

  it('skips disabled integrations, missing bindings and identities that require reconnect', async () => {
    await seed('owner');
    const owners = sinon.stub().resolves([]);
    await new GitHubInsightRefresh(
      db,
      { getOptionalBoolean: (path) => path !== 'proactiveIntelligence.githubEnabled' },
      owners,
    ).changed(source);
    await new GitHubInsightRefresh(db, config).changed(source);
    sinon.assert.notCalled(owners);
    await db('oauth_tokens')
      .where({ id: 'credential-owner' })
      .update({ metadata: '{"reconnectRequired":true}' });
    assert.deepEqual(await listGitHubInstallationOwners(db, '18'), []);
  });
});
