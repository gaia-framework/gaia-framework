import { organize, type Organization } from '../../../../src/modules/code/domain/Organization.js';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CodeHost } from '../../../../src/infrastructure/code/CodeHost.js';
import { Journal, digest } from '../../../../src/modules/code/infrastructure/persistence/Journal.js';
import { project, projectSummary, type Task } from '../../../../src/modules/code/domain/Session.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('Managed Code session — Session Navigation', function () {
  this.timeout(30000);

  let session: ReturnType<typeof managedSession>;
  let dir: typeof session.dir;
  let row: typeof session.row;
  let conversationHost: typeof session.conversationHost;

  beforeEach(() => {
    session = managedSession();
    ({ dir, row, conversationHost } = session);
  });

  afterEach(() => rmSync(session.dir, { recursive: true, force: true }));

  it('keeps past and queued reasoning choices separate from the current model on refresh', () => {
    row.model = 'fixture/second';
    row.reasoningEffort = 'low';
    row.history = [
      { prompt: 'Investigate', model: 'fixture/first', reasoningEffort: 'xhigh' },
      { prompt: 'Summarize', model: row.model, reasoningEffort: row.reasoningEffort },
    ];
    row.queuedPrompt = 'Check';
    row.queuedModel = 'fixture/first';
    row.queuedReasoningEffort = 'high';

    const summary = project(row, false);
    assert.equal(summary.reasoningEffort, 'low');
    assert.equal('queuedReasoningEffort' in summary, false);
    const detail = project(row, true);
    assert.ok('history' in detail);
    assert.deepEqual(
      detail.history.map(({ model, reasoningEffort }) => [model, reasoningEffort]),
      [
        ['fixture/first', 'xhigh'],
        ['fixture/second', 'low'],
      ],
    );
    assert.equal(detail.queuedReasoningEffort, 'high');
    row.queuedReasoningEffort = undefined;
    assert.equal('queuedReasoningEffort' in JSON.parse(JSON.stringify(project(row, true))), false);
  });

  it('reports comparison availability independently of retained chat history', () => {
    function hasComparison() {
      const detail = project(row, true);
      assert.ok('hasLastTurn' in detail);
      assert.equal('lastTurn' in detail, false);
      return detail.hasLastTurn;
    }
    assert.equal(hasComparison(), false);
    row.history.push({ prompt: 'Check this file' });
    row.lastTurn = { start: 'before', end: 'after' };
    assert.equal(hasComparison(), true);
    delete row.lastTurn;
    assert.equal(hasComparison(), false);
  });

  describe('Listing managed Code sessions', () => {
    let host: CodeHost;
    let configReads: number;
    beforeEach(() => {
      host = conversationHost();
      const read = host.config.bind(host);
      configReads = 0;
      host.config = () => {
        configReads++;
        return read();
      };
    });
    afterEach(() => host.journal.close());

    it('reads configuration once per page including lookahead and refreshes it for the next cursor', () => {
      const config = host.config();
      configReads = 0;
      const insert = host.journal.db.prepare('INSERT INTO jobs VALUES(?,?,?,?)');
      for (let i = 0; i < 101; i++) {
        const task = { ...row, id: 'session-' + i, origin: 'chat' };
        insert.run(task.id, row.owner, row.updatedAt, JSON.stringify(task));
      }
      const page = host.listSessions(row.owner, undefined, 'chat');
      assert.equal(page.sessions.length, 100);
      assert.ok(page.next);
      assert.equal(configReads, 1);
      assert.equal(host.listSessions(row.owner, page.next, 'chat').sessions.length, 1);
      assert.equal(configReads, 2);
      config.targets[0].branch = 'changed';
      writeFileSync(join(dir, 'settings.json'), JSON.stringify(config));
      assert.deepEqual(host.listSessions(row.owner, page.next, 'chat').sessions, []);
      assert.equal(configReads, 3);
    });

    it('applies owner, target, policy and model restrictions to every result', () => {
      const config = host.config();
      const other = { ...config.targets[0], id: 'other', users: ['bob'] };
      config.targets.push(other);
      config.models = ['second'];
      const path = join(dir, 'settings.json');
      writeFileSync(path, JSON.stringify(config));
      host.journal.save({ ...row, id: 'other-owner', owner: 'bob' });
      const mismatched = { ...row, id: 'mismatched', owner: 'bob' };
      host.journal.db
        .prepare('INSERT INTO jobs VALUES(?,?,?,?)')
        .run(mismatched.id, row.owner, row.updatedAt, JSON.stringify(mismatched));
      host.journal.save({
        ...row,
        id: 'other-target',
        targetId: other.id,
        policy: digest(JSON.stringify([config.model, config.image, other])),
      });
      host.journal.save({ ...row, id: 'stale', policy: 'old' });
      host.journal.save({ ...row, id: 'second', model: 'second' });
      host.journal.save({ ...row, id: 'unavailable', model: 'removed' });
      const ids = () =>
        host
          .listSessions(row.owner, undefined)
          .sessions.map((task) => task.id)
          .sort();
      assert.deepEqual(ids(), [row.id, 'second']);
      config.models = [];
      writeFileSync(path, JSON.stringify(config));
      assert.deepEqual(ids(), [row.id]);
      config.models = [' '];
      writeFileSync(path, JSON.stringify(config));
      assert.deepEqual(ids(), []);
      assert.throws(() => host.models(), { status: 403, message: 'Invalid model configuration' });
    });

    it('shares checks across project items and review groups only for the current read', () => {
      const second = { ...row, id: 'second' };
      host.journal.save(second);
      const ids = [row.id, second.id];
      const receipts = ids.map((sessionId) => ({
        sessionId,
        version: 1,
        revision: 'a',
        requestId: sessionId,
      }));
      const state: Organization = {
        version: 1,
        projects: [],
        items: ids.map((sessionId) => ({ sessionId, pinned: true })),
        linkedChecks: receipts,
        checkBatch: receipts,
      };
      host.journal.db.prepare('INSERT INTO organizations VALUES(?,?)').run(row.owner, JSON.stringify(state));
      const get = host.journal.get.bind(host.journal);
      let sessionReads = 0;
      host.journal.get = (owner, id) => {
        sessionReads++;
        return get(owner, id);
      };
      assert.deepEqual(host.listProjects(row.owner), state);
      assert.equal(configReads, 1);
      assert.equal(sessionReads, 2);
      second.policy = 'changed';
      host.journal.save(second);
      const refreshed = host.listProjects(row.owner);
      assert.equal(configReads, 2);
      assert.deepEqual(refreshed.items, [state.items[0]]);
      assert.equal(refreshed.linkedChecks, undefined);
      assert.equal(refreshed.checkBatch, undefined);
      const config = host.config();
      config.targets[0].users = ['bob'];
      writeFileSync(join(dir, 'settings.json'), JSON.stringify(config));
      assert.deepEqual(host.listProjects(row.owner).items, []);
    });
  });

  it('renames a task without changing its prompt or reviving it from the archive', () => {
    const host = conversationHost();
    try {
      const read = () => host.read('alice', row.id);
      host.journal.organization('alice', read, {
        action: 'archive',
        version: 0,
        sessionId: row.id,
        sessionVersion: row.version,
        archived: true,
      });
      const rename = (title: string, owner = 'alice') =>
        host.updateConversation(owner, row.id, 'rename', { title, previousTitle: 'sample' });
      assert.throws(() => rename('stolen', 'bob'));
      assert.throws(() => rename('two\nlines'));
      rename('Project notes');
      assert.throws(() => rename('stale'));
      assert.equal(read().title, 'Project notes');
      assert.equal(read().history[0].prompt, 'Original prompt');
      assert.equal(host.journal.organization('alice', read).items[0].archivedVersion, read().version);
    } finally {
      host.journal.close();
    }
  });

  it('reuses only the list projection and rechecks permissions, updates and ownership', () => {
    const j = new Journal(dir);
    const second = new DatabaseSync(join(dir, 'sessions.db'));
    try {
      row.history = [{ prompt: 'Private prompt', summary: 'Private response' }];
      row.draftId = 'private-draft';
      j.save(row);
      const list = () => j.page(row.owner, undefined, (item) => item.policy === row.policy).sessions;
      const first = list();
      assert.equal(first.length, 1);
      assert.ok(!('history' in first[0]!));
      assert.deepEqual(JSON.parse(JSON.stringify(list())), JSON.parse(JSON.stringify(first)));
      assert.deepEqual(j.page(row.owner, undefined, () => false).sessions, []);
      assert.deepEqual(j.list('bob'), []);
      assert.equal(j.get(row.owner, row.id).history[0]?.prompt, 'Private prompt');

      row.title = 'New task title';
      j.save(row);
      assert.equal(list()[0]?.title, row.title);
      j.db.exec('BEGIN; DELETE FROM jobs; ROLLBACK');
      assert.equal(list()[0]?.title, row.title);
      second
        .prepare('UPDATE jobs SET data=? WHERE id=?')
        .run(JSON.stringify({ ...row, policy: 'changed' }), row.id);
      assert.deepEqual(list(), []);

      j.save(row);
      assert.equal(list().length, 1);
      j.db.prepare('DELETE FROM jobs WHERE id=?').run(row.id);
      assert.deepEqual(list(), []);
    } finally {
      second.close();
      j.close();
    }
  });

  it('keeps cached approval and origin fields scoped to the current state and caller', () => {
    const j = new Journal(dir);
    try {
      row.draftId = 'private-draft';
      row.approval = {
        id: 'review-check',
        summary: 'Start verification?',
        createdAt: new Date().toISOString(),
        tools: [{ name: 'checks', summary: 'Run tests' }],
      };
      j.save(row);
      const read = () => j.list(row.owner)[0]!;
      const first = read();
      first.approval!.summary = 'Client mutation';
      const cached = read();
      assert.equal(cached.approval?.summary, row.approval.summary);
      assert.equal(projectSummary(cached).origin, undefined);
      assert.equal(projectSummary(cached).draftId, undefined);
      assert.equal(projectSummary(cached, true).origin, row.origin);
      assert.equal(projectSummary(cached, true).draftId, row.draftId);
      assert.ok(!('policy' in projectSummary(cached, true)));
      assert.ok(!('owner' in projectSummary(cached, true)));
      row.state = 'stopped';
      j.save(row);
      const stopped = read();
      assert.equal(stopped.state, 'stopped');
      assert.equal(stopped.approval, undefined);
      assert.equal(read().approval, undefined);
    } finally {
      j.close();
    }
  });

  it('bounds cached listings across pages without evicting the underlying tasks', () => {
    const j = new Journal(dir);
    try {
      const insert = j.db.prepare('INSERT INTO jobs VALUES(?,?,?,?)');
      const updatedAt = new Date().toISOString();
      for (let i = 0; i < 1100; i++) {
        const id = 'sample-' + i;
        insert.run(id, row.owner, updatedAt, JSON.stringify({ ...row, id, updatedAt }));
      }
      function scan() {
        let cursor: string | undefined;
        const ids = new Set<string>();
        do {
          const page = j.page(row.owner, cursor, () => true);
          for (const item of page.sessions) ids.add(item.id);
          cursor = page.next;
        } while (cursor);
        return ids;
      }

      const changes = () => j.db.prepare('SELECT total_changes() AS n').get()!.n;
      const initial = scan();
      assert.equal(initial.size, 1100);
      assert.equal(j.db.prepare('SELECT count(*) AS n FROM temp.listings').get()!.n, 1000);
      const warm = changes();
      assert.deepEqual(scan(), initial);
      assert.equal(changes(), warm);

      const newest = { ...row, id: 'recent', updatedAt: '2099-01-01T00:00:00.000Z' };
      insert.run(newest.id, row.owner, newest.updatedAt, JSON.stringify(newest));
      assert.equal(j.list(row.owner)[0]?.id, newest.id);
      assert.ok(j.db.prepare('SELECT 1 FROM temp.listings WHERE job=?').get(newest.id));
      assert.equal(j.db.prepare('SELECT count(*) AS n FROM temp.listings').get()!.n, 1000);
      assert.equal(j.get(row.owner, 'sample-0').owner, row.owner);
    } finally {
      j.close();
    }
  });

  it('paginates tied updates with no missing, repeated or unauthorized sessions', () => {
    const j = new Journal(dir);
    try {
      const insert = j.db.prepare('INSERT INTO jobs VALUES(?,?,?,?)');
      const updatedAt = new Date().toISOString();
      for (let i = 0; i < 215; i++) {
        const id = 'task-' + i;
        const owner = i === 210 ? 'bob' : 'alice';
        insert.run(
          id,
          owner,
          updatedAt,
          JSON.stringify({ ...row, id, owner, updatedAt, origin: i % 2 === 0 ? 'chat-a' : 'chat-b' }),
        );
      }
      const eligible = (t: Pick<Task, 'id'>) => t.id !== 'task-150';
      const first = j.page('alice', undefined, eligible);
      const next = j.page('alice', first.next, eligible);
      const last = j.page('alice', next.next, eligible);
      assert.equal(first.sessions.length, 100);
      assert.equal(last.next, undefined);
      const ids = new Set([...first.sessions, ...next.sessions, ...last.sessions].map((t) => t.id));
      assert.equal(ids.size, 213);
      assert.ok(!ids.has('task-150') && !ids.has('task-210'));
      const chat = j.page('alice', undefined, eligible, 'chat-a');
      const tail = j.page('alice', chat.next, eligible, 'chat-a');
      const scoped = [...chat.sessions, ...tail.sessions];
      assert.equal(scoped.length, 106);
      assert.ok(scoped.every((task) => task.origin === 'chat-a' && ids.has(task.id)));
      assert.deepEqual(j.page('alice', undefined, eligible, 'missing').sessions, []);
      assert.throws(() => j.page('alice', ['invalid'], eligible));
    } finally {
      j.close();
    }
  });

  it('rejects stale project changes and unauthorized assignments, preserving pins on project removal', () => {
    const state: Organization = { version: 0, projects: [], items: [] };
    const apply = (action: string, data: Record<string, unknown>) =>
      organize(state, { action, version: state.version, ...data }, (id) => assert.equal(id, 'one'));
    apply('create', { name: 'Dev' });
    const projectId = state.projects[0].id;
    assert.throws(() => apply('create', { name: 'dev' }));
    assert.throws(() => apply('rename', { projectId, name: 'old', version: 0 }));
    assert.throws(() => apply('assign', { sessionId: 'two', projectId }));
    apply('assign', { sessionId: 'one', projectId });
    apply('pin', { sessionId: 'one', pinned: true });
    apply('remove', { projectId });
    assert.deepEqual(state.items, [{ sessionId: 'one', pinned: true }]);
    assert.equal(state.projects.length, 0);
    assert.throws(() => apply('archive', { sessionId: 'two', sessionVersion: 8, archived: true }));
    apply('archive', { sessionId: 'one', sessionVersion: 8, archived: true });
    assert.equal(state.items[0]?.archivedVersion, 8);
    apply('archive', { sessionId: 'one', sessionVersion: 8, archived: false });
    assert.deepEqual(state.items, [{ sessionId: 'one', pinned: true }]);
  });
});
