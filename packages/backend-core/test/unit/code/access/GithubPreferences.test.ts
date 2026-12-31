import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { GithubPreferences } from '../../../../src/infrastructure/code/workspace/GithubPreferences.js';
import { allowsPublication } from '../../../../src/infrastructure/code/workspace/RelatedRepositories.js';
import { githubActions, withGithubActions } from '../../../../src/modules/code/domain/GithubActions.js';
import type { Grant } from '../../../../src/modules/code/domain/Session.js';
import { githubRepository } from '../../../../src/modules/code/infrastructure/repository/GithubPublication.js';

const repo = 'example/calendar';
const levels = ['read', 'contribute', 'maintain'] as const;
type Level = (typeof levels)[number];

function target(access?: Level, owner = 'alice', repository = repo): Grant {
  return {
    id: 'app',
    name: 'App',
    branch: 'main',
    users: [owner],
    test: 'test',
    github: { account: true, repository, paired: true, allowMerge: true, access },
  };
}

describe('GitHub account preferences', () => {
  let db: DatabaseSync;
  let preferences: GithubPreferences;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    preferences = new GithubPreferences(db);
  });

  afterEach(() => db.close());

  function save(grants: Grant[], level: Level, repositories: Record<string, Level> = {}) {
    const { version } = preferences.settings('alice', grants);
    return preferences.settings('alice', grants, { version, level, repositories });
  }

  it('starts read-only and shows only the caller’s single-owner account targets', () => {
    const available = target();
    const other = target('maintain', 'bob');
    const shared = { ...available, users: ['alice', 'bob'] };
    const server = { ...available, github: { repository: repo, credential: 'GAIA_CODE_GITHUB_APP' } };
    const current = preferences.settings('alice', [available, other, shared, server]);
    assert.equal(current.level, 'read');
    assert.deepEqual(current.repositories, {});
    assert.deepEqual(current.choices, [
      { repository: repo, maximum: 'maintain', name: 'App', host: 'Managed Docker' },
    ]);
    assert.deepEqual(githubActions(preferences.apply(available), true), []);
    assert.equal(preferences.apply(server), server);
    assert.throws(() => githubRepository(shared), { status: 403 });
    assert.equal(githubRepository(available), repo);
  });

  it('applies the lower of the user preference and each host limit without mutating the grants', () => {
    for (const maximum of levels) {
      const grant = target(maximum);
      for (const level of levels) {
        save([grant], level);
        const effective = preferences.apply(grant);
        const expected = levels[Math.min(levels.indexOf(maximum), levels.indexOf(level))];
        assert.equal(effective.github?.access, expected);
        assert.equal(grant.github?.access, maximum);
        const actions = githubActions(effective, true);
        assert.equal(actions.includes('push'), expected !== 'read');
        assert.equal(actions.includes('merge'), expected === 'maintain');
      }
    }
  });

  it('applies repository overrides across distinct hosts and preserves owner isolation', () => {
    const cloud = target('maintain');
    const local = {
      ...target('contribute'),
      id: 'local',
      local: { deviceId: 'mac', label: 'Studio Mac', handle: 'calendar', revision: 'v1' },
    };
    const separate = target('maintain', 'alice', 'example/other');
    const grants = [cloud, local, separate];
    const saved = save(grants, 'read', { [repo]: 'maintain' });
    assert.equal(saved.choices[1].host, 'Studio Mac');
    assert.equal(preferences.apply(cloud).github?.access, 'maintain');
    assert.equal(preferences.apply(local).github?.access, 'contribute');
    assert.equal(preferences.apply(separate).github?.access, 'read');
    assert.equal(preferences.apply(target('maintain', 'bob')).github?.access, 'read');
    const reopened = new GithubPreferences(db);
    assert.deepEqual(reopened.settings('alice', grants), saved);
    save(grants, 'maintain', { [repo]: 'read' });
    assert.equal(reopened.apply(cloud).github?.access, 'read');
    assert.equal(reopened.apply(separate).github?.access, 'maintain');
    save(grants, 'contribute');
    assert.equal(reopened.apply(cloud).github?.access, 'contribute');
  });

  it('keeps offline limits when another host saves settings and normalizes case across hosts', () => {
    const local = target('maintain', 'alice', 'Example/Calendar');
    const other = target('maintain', 'alice', 'example/work');
    save([local, other], 'maintain', { 'Example/Calendar': 'read' });
    const partial = save([other], 'maintain');
    assert.deepEqual(partial.repositories, {});
    assert.equal(preferences.apply(target()).github?.access, 'read');
    assert.equal(preferences.apply(other).github?.access, 'maintain');
    assert.equal(preferences.settings('alice', [local]).repositories[repo], 'read');
    assert.throws(() => save([local], 'maintain', { [repo]: 'read', 'EXAMPLE/CALENDAR': 'maintain' }), { status: 403 });
    save([local], 'maintain', { [repo]: 'maintain' });
    save([other], 'read');
    assert.equal(preferences.apply(local).github?.access, 'read');
  });

  it('rejects stale, unlisted and malformed choices atomically', () => {
    const grants = [target('maintain')];
    const initial = preferences.settings('alice', grants);
    const saved = save(grants, 'contribute');
    const update = { level: 'maintain', repositories: {}, version: saved.version };
    assert.throws(() => preferences.settings('alice', grants, { ...update, version: initial.version }), { status: 409 });
    assert.throws(() => preferences.settings('alice', [target('read')], update), { status: 409 });
    for (const repositories of [{ [repo]: 'admin' }, { [repo]: 'read', 'other/repo': 'maintain' }]) {
      assert.throws(() => preferences.settings('alice', grants, { ...update, repositories }), { status: 403 });
    }
    for (const input of [{ level: 'admin' }, { repositories: [] }, { repositories: null }]) {
      assert.throws(() => preferences.settings('alice', grants, { ...update, ...input }), { status: 400 });
    }
    assert.deepEqual(preferences.settings('alice', grants), saved);
  });

  it('retains repository-level pairing, merge and explicit standard PR gates at maximum access', () => {
    const grant = target();
    assert.ok(grant.github);
    grant.github.allowMerge = false;
    const saved = save([grant], 'maintain');
    assert.equal(saved.choices[0].maximum, 'contribute');
    const configured = preferences.apply(grant);
    assert.deepEqual(githubActions(configured, true), ['push', 'draft', 'ready']);
    const unpaired = { ...grant, github: { ...grant.github, paired: false } };
    assert.deepEqual(githubActions(preferences.apply(unpaired), true), []);
    for (const allowChatDraft of [false, true]) {
      for (const allowChatReady of [false, true]) {
        const option = { ...grant, github: { ...grant.github, allowChatDraft, allowChatReady } };
        const effective = preferences.apply(option);
        assert.equal(allowsPublication(effective, true, 'draft'), allowChatDraft);
        assert.equal(allowsPublication(effective, true, 'standard'), allowChatDraft && allowChatReady);
      }
    }
    const session = { github: true, state: 'review', targetId: configured.id, accessMode: 'read' };
    assert.deepEqual(withGithubActions({ session }, [configured], true), {
      session: { ...session, githubActions: [] },
    });
  });
});
