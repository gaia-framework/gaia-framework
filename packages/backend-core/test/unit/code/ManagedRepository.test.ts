import { approvedExtensions } from '../../../src/modules/code/domain/Extensions.js';
import { startActivity } from '../../../src/modules/code/domain/Activity.js';
import { SharedEdits } from '../../../src/infrastructure/code/agents/SharedEdits.js';
import { codeDelegation } from '../../../src/infrastructure/code/CodeDelegation.js';
import {
  accessPolicy,
  checkPrincipal,
  checkRecentLogin,
} from '../../../src/modules/code/domain/CodeAccess.js';
import { captureVolume, restoreVolume } from '../../../src/modules/code/infrastructure/VolumeSnapshot.js';
import { randomBytes, createCipheriv } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { codeObservation } from '../../../src/infrastructure/code/CodeObservation.js';
import { CodeAutomation } from '../../../src/modules/code/application/CodeAutomation.js';
import { RoutineStore } from '../../../src/modules/code/infrastructure/RoutineStore.js';
import { approvedRoutines } from '../../../src/modules/code/domain/Routine.js';
import { GithubPublication } from '../../../src/modules/code/infrastructure/GithubPublication.js';
import { organize, type Organization } from '../../../src/modules/code/domain/Organization.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CodeHost } from '../../../src/infrastructure/code/CodeHost.js';
import { voiceCommand, VoiceDelegation } from '../../../src/infrastructure/code/speech/VoiceDelegation.js';
import { VoiceCall } from '../../../src/infrastructure/code/speech/VoiceCall.js';
import { needsCodeReadback } from '../../../src/infrastructure/code/speech/CodeSpeech.js';
import { workspaceGroup } from '../../../src/infrastructure/code/WorkspaceQuestion.js';
import { LocalRepository } from '../../../src/infrastructure/code/LocalRepository.js';
import { Journal, digest } from '../../../src/modules/code/infrastructure/Journal.js';
import { Repository } from '../../../src/modules/code/infrastructure/Repository.js';
import { allowedPath, CodeError, project, type Task } from '../../../src/modules/code/domain/Session.js';

describe('Managed Code session', function () {
  this.timeout(30000);
  let dir: string;
  let row: Task;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'gaia-code-test-'));
    row = {
      id: 'sample',
      owner: 'alice',
      version: 0,
      state: 'running',
      updatedAt: '',
      branch: 'main',
      targetId: 'demo',
      title: 'sample',
      repository: 'sample',
      host: 'managed',
      model: 'test',
      origin: 'private',
      policy: 'v1',
      message: 'running',
      comments: [],
      checkpoints: [],
      history: [],
    };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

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

  function conversationHost() {
    const path = join(dir, 'settings.json');
    const image = 'test@sha256:' + 'a'.repeat(64);
    const grant = {
      id: 'demo',
      name: 'Example',
      source: dir,
      users: ['alice'],
      test: 'true',
      branch: 'main',
    };
    writeFileSync(
      path,
      JSON.stringify({ directory: dir, image, model: row.model, enabled: true, targets: [grant] }),
    );
    row.policy = digest(JSON.stringify([row.model, image, grant]));
    row.state = 'review';
    row.history.push({ prompt: 'Original prompt' });
    const host = new CodeHost(path);
    host.journal.save(row);
    return host;
  }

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

  describe('Steering a running Code task', () => {
    const scope = { actor: 'actor', runId: 'run', conversation: 'chat', after: 0 };
    const request = { requestId: 'note', attempt: 'first', prompt: 'Check the mobile layout too.' };
    let host: CodeHost;

    beforeEach(() => {
      host = conversationHost();
      Object.assign(row, {
        actor: scope.actor,
        run: scope.runId,
        conversation: scope.conversation,
        attempt: request.attempt,
        state: 'running',
        steerable: true,
        queuedPrompt: 'Separate follow-up',
      });
      row.history[0].activity = startActivity(request.attempt);
      host.journal.save(row);
      const job = { row, repo: host.repository(row), abort: new AbortController() };
      host['jobs'].set(row.id, job);
      host['jobs'].set(scope.conversation, job);
    });

    afterEach(() => host.journal.close());

    it('keeps one receipt across retries, with a distinct queue and a durable acknowledgement', async () => {
      const send = () => host.mutate('alice', row.id, 'steer', request, true);
      await send();
      await send();
      const expected = [{ sequence: 1, text: request.prompt }];
      assert.deepEqual(await host['steering'](scope), expected);
      assert.deepEqual(await host['steering'](scope), expected);
      const pending = host.read('alice', row.id).history[0].steering;
      assert.equal(pending?.length, 1);
      assert.equal(pending[0].status, 'pending');

      await host['steering']({ ...scope, after: 1, acknowledgeOnly: true });
      assert.deepEqual(await host['steering']({ ...scope, after: 1 }), []);
      const refreshed = host.read('alice', row.id);
      assert.equal(refreshed.history[0].steering?.[0].status, 'applied');
      assert.equal(refreshed.queuedPrompt, 'Separate follow-up');
      assert.equal(refreshed.history.length, 1);
    });

    it('binds guidance to a task, actor and attempt and never modifies permissions', async () => {
      const send = (fields = {}, owner = 'alice') =>
        host.mutate(owner, row.id, 'steer', { ...request, ...fields }, true);
      await assert.rejects(send({}, 'bob'));
      await assert.rejects(send({ attempt: 'previous' }), { status: 409 });
      await assert.rejects(send({ permissions: { autoApprove: true } }));
      await assert.rejects(send({ model: 'other' }));
      await assert.rejects(send({ prompt: ' ' }));
      await send();
      await assert.rejects(send({ prompt: 'Changed' }));
      assert.deepEqual(await host['steering']({ ...scope, actor: 'other' }), []);
      assert.deepEqual(await host['steering']({ ...scope, runId: 'other' }), []);
      await assert.rejects(host['steering']({ ...scope, after: 2 }), { status: 409 });
      assert.equal(row.permissions, undefined);
      assert.equal(row.history[0].steering?.[0].status, 'pending');
    });

    it('holds guidance during approvals and marks unread directions after an interrupted task', async () => {
      await host.mutate('alice', row.id, 'steer', request, true);
      row.approval = { id: 'pending', summary: 'Review', createdAt: new Date().toISOString(), tools: [] };
      host.journal.save(row);
      assert.deepEqual(await host['steering'](scope), []);
      await assert.rejects(host.mutate('alice', row.id, 'steer', { ...request, requestId: 'other' }, true), {
        status: 409,
      });
      host.journal.close();
      host = new CodeHost(join(dir, 'settings.json'));
      const interrupted = host.read('alice', row.id);
      assert.equal(interrupted.state, 'blocked');
      assert.equal(interrupted.history[0].steering?.[0].status, 'undelivered');
      assert.equal(interrupted.steerable, false);
    });
  });

  it('stops the selected attempt during a pending model read and drops queued work', async () => {
    const host = conversationHost();
    const repo = host.repository(row);
    const abort = new AbortController();
    Object.assign(row, {
      actor: 'actor',
      conversation: 'chat',
      base: 'base',
      attempt: 'first',
      state: 'running',
      queuedPrompt: 'Must never start',
      question: { id: 'question', text: 'Continue?', options: [] },
    });
    row.history[0].activity = startActivity('first');
    host.journal.save(row);
    const initial = row.version;
    const job = { row, repo, abort };
    host['jobs'].set(row.id, job);
    repo.tree = async () => 'tree';
    host['watchActivity'] = async () => undefined;
    let observing!: () => void;
    const started = new Promise<void>((resolve) => {
      observing = resolve;
    });
    const cancelled: string[] = [];
    Object.defineProperty(host, 'runs', {
      value: {
        createRun: async () => ({ runId: 'run' }),
        getRun: async () => {
          observing();
          return new Promise(() => {});
        },
        cancelRun: async (run: string, actor: string) => {
          cancelled.push(run + '/' + actor);
          return { runId: run, status: 'cancelled' };
        },
      },
    });
    const stop = (attempt: string, version: number, requestId: string) =>
      host.mutate('alice', row.id, 'stop', { requestId, version, attempt }, true);
    const work = host['perform'](job, 'Investigate');
    try {
      await started;
      assert.ok(row.version > initial);
      await assert.rejects(stop('older', row.version, 'wrong'), { status: 409 });
      await assert.rejects(
        host.mutate('bob', row.id, 'stop', { requestId: 'wrong-owner', attempt: 'first' }, true),
      );
      assert.equal(abort.signal.aborted, false);

      const receipt = await stop('first', initial, 'stop-first');
      assert.equal(receipt.state, 'stopping');
      assert.equal(receipt.attempt, 'first');
      assert.equal(receipt.queuedPrompt, undefined);
      assert.equal(receipt.question, undefined);
      assert.equal(abort.signal.aborted, true);
      await work;
      assert.deepEqual(cancelled, ['run/actor']);
      assert.equal(host.read('alice', row.id).state, 'stopped');
      assert.equal(row.history[0].activity.status, 'stopped');
      assert.equal(host['jobs'].size, 0);

      for (const id of ['stop-first', 'second-device']) {
        assert.equal((await stop('first', initial, id)).state, 'stopped');
      }
      row.state = 'running';
      row.attempt = 'next';
      host.journal.save(row);
      await assert.rejects(stop('first', initial, 'stop-first'), { status: 409 });
      await assert.rejects(stop('first', row.version, 'new-request'), { status: 409 });
      assert.equal(host.read('alice', row.id).state, 'running');
    } finally {
      abort.abort();
      await work;
      host.journal.close();
    }
  });

  it('keeps version-only clients safe and signals cancellation during checkout', async () => {
    const host = conversationHost();
    const repo = host.repository(row);
    const abort = new AbortController();
    row.state = 'running';
    row.attempt = 'checking-out';
    const job = { row, repo, abort };
    host['jobs'].set(row.id, job);
    host.journal.save(row);
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    repo.clone = async (signal) => {
      assert.equal(signal, abort.signal);
      entered();
      await new Promise<void>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    };
    const work = host['perform'](job, 'Inspect');
    try {
      await started;
      const stop = (version: number) =>
        host.mutate('alice', row.id, 'stop', { version, requestId: 'stop' }, true);
      await assert.rejects(stop(row.version - 1), { status: 409 });
      await stop(row.version);
      await work;
      assert.equal(host.read('alice', row.id).state, 'stopped');
      assert.equal(row.actor, undefined);
    } finally {
      abort.abort();
      await work;
      host.journal.close();
    }
  });

  it('only lets the owner revoke explicit session grants at the current version', () => {
    row.permissions = { debug: true, autoApprove: true };
    row.autoApprovalScope = ['code_workspace'];
    const host = conversationHost();
    try {
      const { version } = host.read('alice', row.id);
      const revoke = { version, permissions: { debug: false, autoApprove: false } };
      assert.throws(() => host.revokePermissions('bob', row.id, revoke));
      assert.throws(() => host.revokePermissions('alice', row.id, { ...revoke, version: version - 1 }));
      assert.throws(() => host.revokePermissions('alice', row.id, { version, permissions: row.permissions }));
      const before = project(host.read('alice', row.id), true);
      assert.deepEqual(before.permissions, row.permissions);
      assert.equal('autoApprovalScope' in before, false);
      const updated = host.revokePermissions('alice', row.id, revoke);
      assert.ok(updated.version > version);
      assert.equal(updated.permissions, undefined);
      const persisted = host.read('alice', row.id);
      assert.equal(persisted.permissions, undefined);
      assert.equal(persisted.autoApprovalScope, undefined);
      assert.throws(() => host.revokePermissions('alice', row.id, revoke));
    } finally {
      host.journal.close();
    }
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

  it('accepts only the current question once and skip does not launch a turn', () => {
    row.question = { id: 'one', text: 'Format?', options: ['Long', 'Short'] };
    const host = conversationHost();
    try {
      const skip = (questionId: string, extra = {}) =>
        host.updateConversation('alice', row.id, 'answer', { questionId, skip: true, ...extra });
      assert.throws(() => skip('stale'));
      assert.throws(() => skip('one', { answer: 'both' }));
      assert.throws(() =>
        host.updateConversation('bob', row.id, 'answer', { questionId: 'one', skip: true }),
      );
      skip('one');
      assert.throws(() => skip('one'));
      const task = host.read('alice', row.id);
      assert.equal(task.question, undefined);
      assert.equal(task.state, 'review');
      assert.equal(task.history.length, 1);
      assert.deepEqual(task.history[0].clarifications, [{ question: 'Format?' }]);
    } finally {
      host.journal.close();
    }
  });

  it('guides the lead past empty searches and rejects a duplicate worker create without replaying the write', async () => {
    const host = conversationHost();
    Object.assign(row, {
      actor: 'agent',
      run: 'run',
      conversation: 'conversation',
      attempt: 'attempt',
      state: 'running',
    });
    row.history[0].activity = startActivity('attempt');
    const repo = host.repository(row);
    const writes: string[] = [];
    repo.page = async () => ({ files: writes.length ? ['sunrise.txt'] : [] });
    repo.edit = async (_path, content) => {
      writes.push(content);
    };
    repo.file = async (path) => ({ path, content: 'Morning', revision: 'first' });
    const edits = new SharedEdits(row, repo, () => {}, {}, async () => true, () => {});
    const job = { row, repo, abort: new AbortController(), side: false, edits };
    host['jobs'].set('conversation', job);
    host['jobs'].set(row.id, job);
    host.journal.save(row);

    const tool = (action: string, path: string, revision = '') =>
      host['executeWorkspace']({
        actor: 'agent',
        conversation: 'conversation',
        runId: 'run',
        args: { action, path, content: '', revision },
      });
    try {
      const empty = await tool('list', 'sun');
      assert.match(JSON.stringify(empty), /No matching files.*assign the workers/);
      await edits.draft('worker', { action: 'write', path: 'sunrise.txt', content: 'Morning', revision: 'new' });
      assert.deepEqual(await tool('list', 'sun'), ['sunrise.txt']);
      for (const revision of ['new', '1', '', 'first']) {
        const duplicate = await tool('write', 'sunrise.txt', revision);
        assert.match(JSON.stringify(duplicate), /already applied/);
      }
      assert.deepEqual(writes, ['Morning']);
      assert.equal(edits.hasApplied('unrelated.txt'), false);

      await tool('read', 'sunrise.txt');
      assert.deepEqual(await tool('write', 'sunrise.txt', 'first'), { saved: true });
      assert.deepEqual(writes, ['Morning', '']);
      assert.match(JSON.stringify(await tool('write', 'sunrise.txt', 'first')), /already applied/);
      assert.equal(writes.length, 2);
    } finally {
      await edits.close();
      host.journal.close();
    }
  });

  it('can recover from a dictated filename without reading another file under the same approval', async () => {
    const host = conversationHost();
    Object.assign(row, {
      actor: 'agent',
      run: 'run',
      conversation: 'conversation',
      attempt: 'attempt',
      state: 'running',
    });
    const repo = host.repository(row);
    const job = { row, repo, abort: new AbortController(), side: false };
    host['jobs'].set('conversation', job);
    host['jobs'].set(row.id, job);
    host.journal.save(row);
    const reads: string[] = [];
    repo.file = async (path) => {
      reads.push(path);
      if (path === 'hello dot js') throw new CodeError(404, 'File unavailable');
      throw new CodeError(403, 'Access denied');
    };
    const read = (path: string) =>
      host['executeWorkspace']({
        actor: 'agent',
        conversation: 'conversation',
        runId: 'run',
        args: { action: 'read', content: '', path, revision: '' },
      });
    try {
      row.history[0].activity = startActivity('attempt');
      const feedback = await read('hello dot js');
      assert.match(JSON.stringify(feedback), /Use list/);
      assert.deepEqual(reads, ['hello dot js']);
      await assert.rejects(read('hello.js'), /Access denied/);
    } finally {
      host.journal.close();
    }
  });

  it('keeps clarifications scoped to the active coding run and delivers the reply once', async () => {
    const host = conversationHost();
    Object.assign(row, {
      actor: 'agent',
      run: 'run',
      conversation: 'conversation',
      attempt: 'attempt',
      state: 'running',
    });
    const job = { row, repo: host.repository(row), abort: new AbortController(), side: false };
    host['jobs'].set('conversation', job);
    host['jobs'].set(row.id, job);
    host.journal.save(row);
    const tool = (action: string, path = '', runId = 'run', content = 'Which region?') =>
      host['executeWorkspace']({
        actor: 'agent',
        conversation: 'conversation',
        runId,
        args: { action, content, path, revision: '' },
      });
    try {
      await assert.rejects(tool('ask', '', 'another-run'), /Run mismatch/);
      row.history[0].activity = startActivity('attempt');
      job.side = true;
      await assert.rejects(tool('progress'), /Updates unavailable/);
      await assert.rejects(tool('ask'), /Questions unavailable/);
      job.side = false;
      await tool('progress');
      assert.equal(host.read('alice', row.id).history[0].activity?.entries[0].kind, 'progress');
      await tool('ask', ['West', 'East'] as unknown as string);
      const question = host.read('alice', row.id).question!;
      assert.deepEqual(question.options, ['West', 'East']);
      assert.partialDeepStrictEqual(await tool('ask'), { status: 'pending', accepted: true });
      const second = await tool('ask', '', 'run', 'Which format?');
      assert.partialDeepStrictEqual(second, {
        status: 'pending',
        accepted: false,
        question: 'Which region?',
      });
      assert.deepEqual(host.read('alice', row.id).question, question);
      assert.deepEqual(await tool('pollAnswer'), { status: 'pending' });
      host.updateConversation('alice', row.id, 'rename', { title: 'Regions', previousTitle: 'sample' });
      const reply = () =>
        host.updateConversation('alice', row.id, 'answer', {
          questionId: question.id,
          answer: 'Central',
        });
      reply();
      assert.throws(reply);
      assert.deepEqual(await tool('pollAnswer'), {
        status: 'answered',
        question: 'Which region?',
        answer: 'Central',
      });
      assert.deepEqual(await tool('pollAnswer'), { status: 'none' });
      assert.equal(row.title, 'Regions');
      assert.equal(row.state, 'running');
      assert.equal(row.history.length, 1);
      assert.equal(row.history[0].clarifications?.[0].answer, 'Central');
      await tool('ask', '["One","Two"]', 'run', 'Which format?');
      assert.equal(host.read('alice', row.id).question?.text, 'Which format?');
      assert.notEqual(host.read('alice', row.id).question?.id, question.id);
      assert.throws(reply);
      assert.deepEqual(host.read('alice', row.id).question?.options, ['One', 'Two']);
      host.updateConversation('alice', row.id, 'answer', {
        questionId: row.question!.id,
        answer: 'One',
      });
      await tool('pollAnswer');

      // Repeated suggestions must not produce duplicate buttons or fail the run.
      await tool('ask', '["A","A"]');
      assert.deepEqual(host.read('alice', row.id).question?.options, ['A']);
      assert.equal(row.state, 'running');
    } finally {
      host.journal.close();
    }
  });

  const prompts = [
    { text: 'Which time zone?', options: ['Event', 'Local'] },
    { text: 'Start of the week?' },
    { text: 'Which test file?' },
  ];

  function groupFixture() {
    const host = conversationHost();
    Object.assign(row, {
      actor: 'agent',
      run: 'run',
      conversation: 'conversation',
      attempt: 'attempt',
      state: 'running',
    });
    const job = { row, repo: host.repository(row), abort: new AbortController(), side: false };
    host['jobs'].set('conversation', job);
    host['jobs'].set(row.id, job);
    host.journal.save(row);
    const tool = (action: string, content = '', path = '') =>
      host['executeWorkspace']({
        actor: 'agent',
        conversation: 'conversation',
        runId: 'run',
        args: { action, content, path, revision: '' },
      });
    return { host, tool, job };
  }

  it('allows a corrected report after a provider omits content without changing the active run', async () => {
    const { host, tool } = groupFixture();
    const job = host['jobs'].get('conversation')!;
    const activity = startActivity('attempt');
    row.history[0].activity = activity;
    const report = (runId: string) =>
      host['executeWorkspace']({
        actor: 'agent',
        conversation: 'conversation',
        runId,
        args: JSON.parse('{"action":"report","path":"","revision":""}'),
      });
    try {
      await assert.rejects(report('stale'), /Run mismatch/);
      assert.equal(activity.entries.length, 0);
      const feedback = await report('run');
      assert.partialDeepStrictEqual(feedback, { received: false, status: 'invalid' });
      assert.match(JSON.stringify(feedback), /Retry report.*content/);
      assert.equal(job.summary, undefined);
      assert.equal(activity.entries.at(-1)?.state, 'failed');
      assert.deepEqual(await tool('report', 'Corrected answer'), { received: true });
      assert.equal(job.summary, 'Corrected answer');
      assert.equal(activity.entries.at(-1)?.state, 'completed');
      assert.equal(row.state, 'running');
      assert.equal(row.history.length, 1);
    } finally {
      host.journal.close();
    }
  });

  it('keeps the previous summary when a later report is blank or too long', async () => {
    const { host, tool } = groupFixture();
    const job = host['jobs'].get('conversation')!;
    const answer = 'a'.repeat(4000);
    try {
      assert.deepEqual(await tool('report', answer), { received: true });
      for (const invalid of ['', ' \n\t', answer + 'x']) {
        assert.partialDeepStrictEqual(await tool('report', invalid), { received: false, status: 'invalid' });
        assert.equal(job.summary, answer);
      }
    } finally {
      host.journal.close();
    }
  });

  it('serializes concurrent workspace calls and settles a failed call independently', async () => {
    const { host, tool, job } = groupFixture();
    const order: string[] = [];
    job.repo.file = async (path) => {
      order.push('start ' + path);
      await new Promise<void>((resolve) => setImmediate(resolve));
      order.push('finish ' + path);
      if (path === 'denied') throw new CodeError(403, 'Access denied');
      return { path, content: path, revision: '1' };
    };
    try {
      const results = await Promise.all([
        tool('read', '', 'one'),
        assert.rejects(tool('read', '', 'denied'), /Access denied/),
        tool('read', '', 'two'),
      ]);
      assert.deepEqual(order, [
        'start one',
        'finish one',
        'start denied',
        'finish denied',
        'start two',
        'finish two',
      ]);
      assert.deepEqual(results[0], { path: 'one', content: 'one', revision: '1' });
      assert.deepEqual(results[2], { path: 'two', content: 'two', revision: '1' });
    } finally {
      host.journal.close();
    }
  });

  for (const change of ['abort', 'attempt', 'permissions', 'replacement'] as const) {
    it('rejects a waiting workspace call after ' + change, async () => {
      const { host, tool, job } = groupFixture();
      let release!: () => void;
      let entered!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const reading = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const reads: string[] = [];
      job.repo.file = async (path) => {
        reads.push(path);
        entered();
        await held;
        return { path, content: path, revision: '1' };
      };
      const active = tool('read', '', 'active');
      try {
        await reading;
        const waiting = tool('read', '', 'waiting');
        if (change === 'abort') {
          job.abort.abort();
          // A stopped job must not wait on a slow first tool to cancel the rest.
          await assert.rejects(waiting, { name: 'AbortError' });
        } else {
          if (change === 'attempt') job.row.attempt = 'next';
          if (change === 'permissions') Object.assign(job, { authority: 'expired' });
          if (change === 'replacement') host['jobs'].set('conversation', { ...job });
          release();
          await assert.rejects(
            waiting,
            change === 'permissions' ? /Account permissions changed/ : /Code run ended/,
          );
        }
        assert.deepEqual(reads, ['active']);
      } finally {
        release();
        await active;
        host.journal.close();
      }
    });
  }

  it('accepts one complete ordered group and ignores replays, partial replies and unknown IDs', async () => {
    const { host, tool, job } = groupFixture();
    try {
      const content = JSON.stringify(prompts);
      job.side = true;
      await assert.rejects(tool('askGroup', content), /Questions unavailable/);
      job.side = false;
      await tool('askGroup', content);
      const group = host.read('alice', row.id).question!;
      assert.equal(group.items?.length, 3);
      assert.partialDeepStrictEqual(await tool('askGroup', content), { accepted: true });
      assert.partialDeepStrictEqual(await tool('ask', 'Other?'), { accepted: false });
      assert.partialDeepStrictEqual(await tool('askGroup', JSON.stringify(prompts.slice(1))), {
        accepted: false,
      });
      const [first, second, third] = group.items!;
      const answers = [
        { id: first.id, answer: 'Event' },
        { id: second.id, skip: true },
        { id: third.id, answer: 'calendar.test.ts' },
      ];
      const submit = (body: object) =>
        host.updateConversation('alice', row.id, 'answer', { questionId: group.id, ...body });
      for (const invalid of [
        { answer: 'Only one' },
        { skip: true },
        { answers, answer: 'ambiguous' },
        { answers, questionId: 'old' },
        { answers: answers.slice(0, 2) },
        { answers: [answers[0], answers[0], answers[2]] },
        { answers: [...answers].reverse() },
        { answers: [{ id: first.id, answer: ' ' }, ...answers.slice(1)] },
        { answers: [{ ...answers[0], skip: true }, ...answers.slice(1)] },
      ])
        assert.throws(() => submit(invalid));
      assert.deepEqual(host.read('alice', row.id).question, group);
      assert.equal(row.history[0].clarifications, undefined);
      assert.deepEqual(await tool('pollAnswer'), { status: 'pending' });
      submit({ answers });
      assert.throws(() => submit({ answers }));
      assert.equal(host.read('alice', row.id).history[0].clarifications?.length, 3);
      assert.deepEqual(await tool('pollAnswer'), {
        status: 'answered',
        answers: [
          { question: prompts[0].text, answer: 'Event' },
          { question: prompts[1].text, skipped: true },
          { question: prompts[2].text, answer: 'calendar.test.ts' },
        ],
      });
      assert.deepEqual(await tool('pollAnswer'), { status: 'none' });
    } finally {
      host.journal.close();
    }
  });

  it('restores voice drafts, lets users correct them and requires an explicit group submission', async () => {
    const { host, tool } = groupFixture();
    try {
      await tool('askGroup', JSON.stringify(prompts));
      const read = () => host.read('alice', row.id);
      let call = new VoiceDelegation(host, 'alice', row.id);
      const say = (text: string, cursor = call.questionCursor()) =>
        call.handle(
          voiceCommand(text)!,
          'receipt',
          async () => {},
          async () => {},
          cursor,
        );
      assert.match(call.observe(read()), /Question 1 of 3/);
      const old = call.questionCursor();
      const second = await say('Code answer Local');
      assert.match(second, /Question 2 of 3/);
      assert.doesNotMatch(second, /Say Code answer/);
      assert.match(await say('Code repeat question'), /Say Code answer/);
      const current = call.questionCursor();
      assert.match(call.offerSubmission(current), /Nothing sent/);
      assert.match(call.offerDraft('Code answer Code next question', current, true), /No draft saved/);
      assert.match(call.offerDraft('Code answer London', old, true), /No draft saved/);
      assert.match(await say('Repeat question.'), /Question 2 of 3/);
      assert.equal(call.questionCursor(), current);
      for (const phrase of ['Skip question', 'Next question', 'Submit answers', 'Repeat question and skip']) {
        assert.equal(voiceCommand(phrase), undefined);
      }
      assert.match(await say('Code answer Local', old), /question changed/);
      assert.match(await say('Code submit answers'), /skip every/);
      assert.equal(read().question?.items?.[1].draft, undefined);
      call = new VoiceDelegation(host, 'alice', row.id);
      assert.match(call.observe(read()), /Question 2 of 3/);
      assert.match(await say('Code skip question'), /Question 3 of 3/);
      assert.match(await say('Code answer calendar.test.ts'), /submit answers/);
      assert.match(await say('Repeat the question?'), /No unanswered question selected/);

      call = new VoiceDelegation(host, 'alice', row.id);
      const review = call.observe(read());
      assert.match(review, /Voice drafts.*1\. Local/);
      assert.equal(await say('Code repeat question'), review);
      assert.equal(await say('Code skip question'), review);
      assert.equal(await say('Code answer Unexpected'), review);
      assert.equal(read().question?.items?.[0].draft, 'Local');

      assert.match(await say('Code question one'), /Question 1 of 3/);
      assert.match(await say('Code answer Event'), /1. Event/);
      assert.match(await say('Code review answers'), /2. Skipped/);
      assert.match(call.offerSubmission(call.questionCursor()), /confirm instruction/);
      assert.match(await say('Cancel instruction'), /discarded/);
      assert.deepEqual(await tool('pollAnswer'), { status: 'pending' });
      assert.equal(row.history[0].clarifications, undefined);
      assert.match(await say('Code submit answers.'), /Submitted all 3/);
      assert.equal(read().question, undefined);
      assert.deepEqual(
        read().history[0].clarifications?.map((reply) => reply.answer),
        ['Event', undefined, 'calendar.test.ts'],
      );
      assert.partialDeepStrictEqual(await tool('pollAnswer'), { status: 'answered' });
      assert.deepEqual(await tool('pollAnswer'), { status: 'none' });
      assert.equal(voiceCommand('Please code submit answers'), undefined);
      assert.equal(voiceCommand('Code submit answers then publish'), undefined);
    } finally {
      host.journal.close();
    }
  });

  it('offers a clipped answer only as a confirmed draft on the same unanswered group item', async () => {
    const { host, tool } = groupFixture();
    try {
      const read = () => host.read('alice', row.id);
      const call = new VoiceDelegation(host, 'alice', row.id);
      const offer = () => call.offerDraft('Answer: London.', call.questionCursor());
      const say = (text: string) =>
        call.handle(
          voiceCommand(text)!,
          'receipt',
          async () => {},
          async () => {},
        );

      assert.equal(call.suggestedDraft('Answer London'), undefined);
      await tool('askGroup', JSON.stringify(prompts.slice(0, 2)));
      call.observe(read());
      for (const text of ['Skip question', 'Submit answers', 'Task run checks', 'Answer London?', 'Yes'])
        assert.equal(call.suggestedDraft(text), undefined);
      assert.match(offer(), /question 1.*London.*confirm instruction/);
      assert.equal(read().question?.items?.[0].draft, undefined);
      await say('Cancel instruction');
      assert.match(await say('Confirm instruction'), /no current/i);
      offer();
      await say('Code next question');
      assert.match(await say('Confirm instruction'), /no current/i);
      assert.equal(read().question?.items?.[1].draft, undefined);

      await say('Code previous question');
      offer();
      assert.match(await say('Confirm instruction'), /Draft saved/);
      assert.equal(read().question?.items?.[0].draft, 'London.');
      assert.match(await say('Confirm instruction'), /no current/i);
      assert.deepEqual(await tool('pollAnswer'), { status: 'pending' });
      await say('Code previous question');
      assert.equal(call.suggestedDraft('Answer Paris'), undefined);
    } finally {
      host.journal.close();
    }
  });

  it('reads back a numbered choice and only saves the confirmed option on the same open question', async () => {
    const { host, tool } = groupFixture();
    try {
      await tool('askGroup', JSON.stringify(prompts.slice(0, 2)));
      const read = () => host.read('alice', row.id);
      const call = new VoiceDelegation(host, 'alice', row.id, undefined, true);
      const allowed = async () => {};
      const say = (text: string, cursor = call.questionCursor()) =>
        call.handle(voiceCommand(text)!, 'receipt', allowed, allowed, cursor);

      assert.match(call.observe(read()), /Code option/);
      const first = call.questionCursor();
      for (const phrase of ['option 1', 'Code option zero', 'Code option 6', 'Code option two and send']) {
        assert.equal(voiceCommand(phrase), undefined);
      }
      assert.match(await say('Code option three'), /No draft saved/);
      assert.match(await say('Code option two.'), /option 2 is “Local”/);
      assert.match(await say('Code option one'), /confirmation is pending/);
      assert.equal(read().question?.items?.[0].draft, undefined);
      assert.match(await say('Cancel instruction'), /discarded/);
      assert.match(await say('Code option 1'), /option 1 is “Event”/);
      await say('Code next question');
      assert.match(await say('Confirm instruction'), /no current/i);
      assert.match(await say('Code option one', first), /question changed/);
      assert.match(await say('Code option one'), /No draft saved/);

      await say('Code previous question');
      assert.match(await say('GAIA Code, option 2.'), /confirm instruction/);
      assert.equal(read().question?.items?.[0].draft, undefined);
      assert.match(await say('Confirm instruction'), /Draft saved/);
      assert.equal(read().question?.items?.[0].draft, 'Local');
      assert.match(await say('Confirm instruction'), /no current/i);
      assert.deepEqual(await tool('pollAnswer'), { status: 'pending' });
    } finally {
      host.journal.close();
    }
  });

  it('recovers a missing reply with one exact option and a separate confirmation', async () => {
    const { host, tool } = groupFixture();
    try {
      await tool('askGroup', JSON.stringify(prompts.slice(0, 2)));
      const read = () => host.read('alice', row.id);
      const call = new VoiceDelegation(host, 'alice', row.id, undefined, true);
      call.observe(read());
      const cursor = call.questionCursor();
      const say = (text: string) =>
        call.handle(
          voiceCommand(text)!,
          'receipt',
          async () => {},
          async () => {},
        );

      assert.equal(call.suggestedDraft('Local'), undefined);
      assert.equal(call.missingReply('Code task', cursor), undefined);
      assert.equal(call.missingReply('Code answer', cursor + 1), undefined);
      assert.match(call.missingReply('Code answer.', cursor)!, /option name/);
      for (const text of ['Local time', 'Local?', 'Approve', 'I choose Local', 'Skip']) {
        assert.equal(call.suggestedDraft(text), undefined);
      }
      assert.equal(call.suggestedDraft('local.'), 'Local');
      await say('Code next question');
      assert.equal(call.suggestedDraft('Local'), undefined);

      await say('Code previous question');
      call.missingReply('Code answer', call.questionCursor());
      assert.match(call.offerDraft('Local.', call.questionCursor()), /confirm instruction/);
      assert.equal(read().question?.items?.[0].draft, undefined);
      assert.match(await say('Confirm instruction'), /Draft saved/);
      assert.equal(read().question?.items?.[0].draft, 'Local');
      assert.match(await say('Confirm instruction'), /no current/i);
      assert.deepEqual(await tool('pollAnswer'), { status: 'pending' });
    } finally {
      host.journal.close();
    }
  });

  it('discards an Azure Live guess followed by a different spoken option during a pause', async () => {
    const { host, tool } = groupFixture();
    const read = () => host.read('alice', row.id);
    const allowed = async () => {};
    const bridge = new VoiceDelegation(
      host,
      'alice',
      row.id,
      undefined,
      needsCodeReadback('azure:gpt-live-1.1'),
    );
    const call = new VoiceCall('alice', 'device', row.id, () => {}, bridge, 'azure');
    const notices: string[] = [];
    call.attach({ write() {}, close() {}, notify: (text) => notices.push(text) });
    call.ready();

    async function hear(text: string) {
      call.transcript('user', text);
      await call.update(allowed, allowed, read);
    }

    try {
      const choices = [{ text: 'Which format?', options: ['Brief', 'Detailed'] }, prompts[1]];
      await tool('askGroup', JSON.stringify(choices));
      await call.update(allowed, allowed, read);
      await hear('Code answer detailed');
      assert.match(notices.at(-1)!, /confirm instruction/);
      assert.equal(read().question?.items?.[0].draft, undefined);

      await hear('Brief');
      assert.match(notices.at(-1)!, /two different choices/);
      await hear('Confirm instruction');
      assert.match(notices.at(-1)!, /No current instruction.*option name/);
      assert.equal(read().question?.items?.[0].draft, undefined);

      await hear('Brief');
      assert.match(notices.at(-1)!, /confirm instruction/);
      await hear('Confirm instruction.');
      assert.equal(read().question?.items?.[0].draft, 'Brief');
      assert.deepEqual(await tool('pollAnswer'), { status: 'pending' });
    } finally {
      call.dispose();
      host.journal.close();
    }
  });

  it('withdraws conflicting spoken options until a fresh confirmation', async () => {
    const { host, tool } = groupFixture();
    try {
      await tool('askGroup', JSON.stringify(prompts.slice(0, 2)));
      const read = () => host.read('alice', row.id);
      const call = new VoiceDelegation(host, 'alice', row.id, undefined, true);
      const allowed = async () => {};
      const say = (text: string) => call.handle(voiceCommand(text)!, 'receipt', allowed, allowed);

      assert.equal(call.choiceRecovery('Answer.'), undefined);
      call.observe(read());
      const cursor = call.questionCursor();
      assert.equal(call.choiceRecovery('Answer.'), 'prefix');
      assert.match(call.offerDraft('Answer.', cursor), /option name/);
      assert.equal(call.suggestedDraft('Event.'), 'Event');
      assert.match(await say('Code answer Event'), /confirm instruction/);
      assert.match(call.confirmationHint('Confirm.')!, /as one phrase/);
      assert.equal(call.confirmationHint('Confirm instruction.'), undefined);
      assert.equal(call.choiceRecovery('Event.'), undefined);
      assert.equal(call.choiceRecovery('Local.'), 'conflict');
      assert.match(call.offerDraft('Local.', cursor), /two different/);
      assert.equal(call.confirmationHint('Confirm.'), undefined);
      assert.match(await say('Confirm instruction'), /no current/i);
      assert.equal(read().question?.items?.[0].draft, undefined);

      assert.match(await say('Code answer Local'), /confirm instruction/);
      assert.match(await say('Confirm instruction'), /Draft saved/);
      assert.equal(read().question?.items?.[0].draft, 'Local');
      assert.match(await say('Confirm instruction'), /no current/i);
      assert.deepEqual(await tool('pollAnswer'), { status: 'pending' });
    } finally {
      host.journal.close();
    }
  });

  it('binds duplex confirmations to the exact question and drafts the caller heard', async () => {
    const { host, tool } = groupFixture();
    try {
      await tool('askGroup', JSON.stringify(prompts.slice(0, 2)));
      const read = () => host.read('alice', row.id);
      const call = new VoiceDelegation(host, 'alice', row.id, undefined, true);
      const say = (text: string) =>
        call.handle(
          voiceCommand(text)!,
          'receipt',
          async () => {},
          async () => {},
        );

      call.observe(read());
      assert.match(await say('Code answer Local'), /confirm instruction/);
      assert.match(await say('Code next question'), /Question 2 of 2/);
      assert.match(await say('Confirm instruction'), /Could not confirm/);
      assert.equal(read().question?.items?.[1].draft, undefined);
      await say('Code previous question');
      await say('Code answer Event');
      assert.match(await say('Confirm instruction'), /Draft saved/);
      await say('Code skip question');
      assert.match(await say('Code submit answers'), /confirm instruction/);
      const group = read().question!;
      host.draftSpokenAnswer('alice', row.id, group.id, group.items![0].id, 'Local');
      assert.match(await say('Confirm instruction'), /Could not confirm/);
      assert.deepEqual(await tool('pollAnswer'), { status: 'pending' });
      assert.match(call.observe(read()), /Local/);
      await say('Code submit answers');
      await say('Cancel instruction');
      assert.deepEqual(await tool('pollAnswer'), { status: 'pending' });
      await say('Code submit answers');
      assert.match(await say('Confirm instruction'), /Submitted all 2/);
      assert.equal(read().history[0].clarifications?.[0].answer, 'Local');
    } finally {
      host.journal.close();
    }
  });

  it('starts only one follow-up for a late group and none for an entirely skipped group', async () => {
    const host = conversationHost();
    const starts: string[] = [];
    host['perform'] = async (_job, prompt) => {
      starts.push(prompt ?? '');
    };
    try {
      for (const skip of [true, false]) {
        const group = workspaceGroup(prompts)!;
        const current = host.read('alice', row.id);
        current.question = group;
        host.journal.save(current);
        const body = {
          questionId: group.id,
          answers: group.items!.map(({ id }, i) =>
            skip || i !== 1 ? { id, skip: true } : { id, answer: 'Monday' },
          ),
        };
        host.updateConversation('alice', row.id, 'answer', body);
        assert.throws(() => host.updateConversation('alice', row.id, 'answer', body));
        assert.equal(starts.length, skip ? 0 : 1);
      }
      assert.match(starts[0], /Start of the week/);
      assert.match(starts[0], /Monday/);
      assert.doesNotMatch(host.read('alice', row.id).history.at(-1)!.prompt, /Start of the week/);
      const job = host['jobs'].get(row.id)!;
      assert.equal(job.reply, undefined);
      Object.assign(job.row, { actor: 'agent', run: 'run', conversation: 'conversation' });
      host['jobs'].set('conversation', job);
      const poll = () =>
        host['executeWorkspace']({
          actor: 'agent',
          conversation: 'conversation',
          runId: 'run',
          args: { action: 'pollAnswer', content: '', path: '', revision: '' },
        });
      assert.deepEqual(await poll(), {
        status: 'answered',
        answers: [
          { question: prompts[0].text, skipped: true },
          { question: prompts[1].text, answer: 'Monday' },
          { question: prompts[2].text, skipped: true },
        ],
      });
      assert.deepEqual(await poll(), { status: 'none' });
      assert.equal(starts.length, 1);
    } finally {
      host.journal.close();
    }
  });

  it('opens one follow-up for a late reply and keeps agent instructions out of the user transcript', () => {
    row.question = { id: 'one', text: 'Which day?', options: [] };
    const host = conversationHost();
    const starts: string[] = [];
    host['perform'] = async (_job, prompt) => {
      starts.push(prompt ?? '');
    };
    try {
      const answer = () =>
        host.updateConversation('alice', row.id, 'answer', {
          questionId: 'one',
          answer: 'Tuesday',
        });
      answer();
      assert.throws(answer);
      assert.equal(starts.length, 1);
      assert.match(starts[0], /Which day/);
      assert.match(starts[0], /Tuesday/);
      const task = host.read('alice', row.id);
      assert.equal(task.history.at(-1)?.prompt, 'Tuesday');
      assert.equal(task.question, undefined);
    } finally {
      host.journal.close();
    }
  });

  it('binds a separate check batch to authorized reviews and rejects partial replacement', () => {
    const state: Organization = { version: 0, items: [], projects: [] };
    row.state = 'review';
    row.review = { base: 'base', revision: 'r', files: [], checks: [], diff: '', truncated: false };
    const read = (id: string) => ({ ...row, id });
    const reviews = ['a', 'b', 'c'].map((sessionId) => ({ sessionId, revision: 'r', version: row.version }));
    const save = { action: 'saveCheckBatch', reviews, version: 0 };
    organize(state, save, read);
    const original = state.checkBatch!;
    assert.equal(new Set(original.map((item) => item.requestId)).size, 3);
    for (const invalid of [
      [reviews[0]],
      [...reviews, reviews[0]],
      [...reviews, { sessionId: 'd', revision: 'other', version: row.version }],
      Array(9).fill(reviews[0]),
    ]) {
      assert.throws(() => organize(state, { ...save, version: 1, reviews: invalid }, read));
    }
    assert.throws(() =>
      organize(state, { ...save, version: 1 }, (id) => (id === 'c' ? undefined : read(id))),
    );
    assert.equal(state.version, 1);
    assert.equal(state.checkBatch, original);
    organize(state, { action: 'forgetCheckBatch', version: 1 }, read);
    assert.equal(state.checkBatch, undefined);
  });

  it('saves two authorized reviews with independent receipts and rejects stale updates', () => {
    const state: Organization = { version: 0, projects: [], items: [] };
    const pair = { action: 'linkChecks', sessionIds: ['one', 'two'], version: 0 };
    row.state = 'review';
    row.review = { base: 'base', revision: 'saved', files: [], checks: [], diff: '', truncated: false };
    assert.throws(() => organize(state, { ...pair, sessionIds: ['one', 'one'] }, () => row));
    assert.throws(() => organize(state, pair, (id) => (id === 'one' ? row : undefined)));
    assert.equal(state.version, 0);
    organize(state, pair, (id) => ({ ...row, id }));
    const saved = state.linkedChecks!;
    assert.deepEqual(
      saved.map((e) => e.sessionId),
      pair.sessionIds,
    );
    assert.notEqual(saved[0].requestId, saved[1].requestId);
    assert.throws(() => organize(state, pair, () => row));
    organize(state, { action: 'unlinkChecks', version: state.version }, () => row);
    assert.equal(state.linkedChecks, undefined);
  });

  it('replays all unpublished task commits and keeps deliberate binary and rename decisions', async () => {
    const source = join(dir, 'source');
    mkdirSync(source);
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        [
          '-c',
          'core.autocrlf=false',
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'user.name=QA',
          '-c',
          'user.email=qa@localhost',
          '-c',
          'commit.gpgSign=false',
          ...args,
        ],
        { cwd: source },
      );
    git('init', '-b', 'main');
    // Each side renames a different file. The other side edits it under its original name.
    const upstreamRename = 'renamed upstream\n'.repeat(15);
    const taskRename = 'renamed by the task\n'.repeat(15);
    writeFileSync(join(source, 'upstream-old.txt'), upstreamRename + 'base\n');
    writeFileSync(join(source, 'task-old.txt'), taskRename + 'base\n');
    writeFileSync(join(source, 'before.txt'), 'unchanged\n');
    writeFileSync(join(source, 'value.bin'), 'initial\0data');
    git('add', '.');
    git('commit', '-qm', 'initial');
    const grant = { id: 'demo', name: 'demo', branch: 'main', source, users: ['alice'], test: 'true' };
    const repo = new Repository(
      { directory: dir, image: 'none', model: 'test', targets: [grant] },
      grant,
      row,
    );
    await repo.clone();
    const bare = (...args: string[]) => execFileSync('git', args, { cwd: repo.root });
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: repo.root,
      input: 'task\0bytes',
    })
      .toString()
      .trim();
    bare('update-index', '--add', '--cacheinfo', '100644,' + blob + ',value.bin');
    await repo.edit(
      'upstream-old.txt',
      upstreamRename + 'task\n',
      (await repo.file('upstream-old.txt')).revision,
    );
    await repo.edit('task-new.txt', taskRename + 'task\n', 'new');
    await repo.edit('task-old.txt', '', (await repo.file('task-old.txt')).revision, true);
    await repo.edit('task.txt', 'unchanged\n', 'new');
    await repo.edit('before.txt', '', (await repo.file('before.txt')).revision, true);
    row.state = 'review';
    row.review = await repo.review();
    await repo.commit('First');
    await repo.edit('second.txt', 'follow-up', 'new');
    row.review = await repo.review();
    await repo.commit('Second');
    git('mv', 'upstream-old.txt', 'upstream-new.txt');
    writeFileSync(join(source, 'upstream-new.txt'), upstreamRename + 'upstream\n');
    writeFileSync(join(source, 'task-old.txt'), taskRename + 'upstream\n');
    git('mv', 'before.txt', 'target.txt');
    writeFileSync(join(source, 'value.bin'), 'other\0data');
    git('add', '.');
    git('commit', '-qm', 'upstream');
    const preview = await repo.rebase();
    assert.equal(preview.commits, 2);
    assert.equal(preview.ready, false);
    assert.deepEqual(preview.conflicts.map((c) => c.kind).sort(), ['binary', 'rename', 'text', 'text']);
    const input = {
      ...preview,
      version: row.version,
      revision: row.review.revision,
      choices: preview.conflicts.map((c) => ({
        id: c.id,
        side: c.kind === 'binary' || c.paths.includes('upstream-new.txt') ? 'task' : 'target',
      })),
    };
    await assert.rejects(repo.rebase({ ...input, target: input.head }), /expired/);
    await assert.rejects(
      repo.rebase({ ...input, choices: [] }, async () => {}),
      /Resolve/,
    );
    assert.ok((await repo.rebase(input)).ready);
    assert.equal(await repo.tree(), input.revision);
    await repo.rebase(input, async () => {});
    assert.equal(row.base, preview.target);
    assert.equal((await repo.file('upstream-new.txt')).content, upstreamRename + 'task\n');
    assert.equal((await repo.file('task-new.txt')).content, taskRename + 'upstream\n');
    await assert.rejects(repo.file('upstream-old.txt'));
    await assert.rejects(repo.file('task-old.txt'));
    assert.equal((await repo.file('target.txt')).content, 'unchanged\n');
    await assert.rejects(repo.file('task.txt'));
    assert.equal(bare('show', row.commitSha + ':value.bin').toString(), 'task\0bytes');
    assert.equal((await repo.file('second.txt')).content, 'follow-up');
    const retained = bare('rev-parse', 'refs/gaia/pre-rebase/' + preview.head)
      .toString()
      .trim();
    assert.equal(retained, preview.head);

    row.review = await repo.review();
    await assert.rejects(repo.rebase(input), /expired/);
    const current = await repo.rebase();
    assert.equal(current.base, current.target);
    assert.equal(current.head, row.commitSha);
    assert.equal(current.commits, 2);
    assert.deepEqual(current.conflicts, []);
    assert.equal(current.ready, true);
  });

  it('binds extension and routine approvals to grants, image digests and prerequisites', () => {
    const grant = {
      id: 'demo',
      name: 'Demo',
      interactive: true,
      users: ['alice'],
      branch: 'main',
      test: 'node --test',
    };
    const extra = {
      id: 'browser',
      targetId: 'demo',
      name: 'Preview',
      image: 'browser@sha256:' + 'a'.repeat(64),
      command: 'node probe',
    };
    const first = { id: 'first', name: 'Verify', kind: 'checks' as const, targetId: 'demo' };
    const second = { ...first, id: 'second', requiresPassing: 'first' };
    const config = {
      directory: dir,
      image: 'test',
      model: 'test',
      targets: [grant],
      extensions: [extra],
      routines: [first, second],
    };
    const ext = () => approvedExtensions(config, 'alice', digest);
    const catalog = () => approvedRoutines(config, 'alice', ['test'], digest);
    const a = ext()[0].revision,
      b = catalog()[1].revision;
    const withBrowser = { ...config, extensions: [{ ...extra, sandbox: 'chromium' as const }] };
    const browser = approvedExtensions(withBrowser, 'alice', digest)[0];
    assert.equal(browser.sandbox, 'chromium');
    assert.notEqual(browser.revision, a);
    assert.equal(
      a,
      digest(JSON.stringify([extra.id, extra.targetId, extra.image, extra.name, extra.command, grant])),
    );
    const invalid = { ...config, extensions: [{ ...extra, sandbox: 'invalid' }] };
    // @ts-expect-error Operator configuration can contain an unsupported profile at runtime.
    assert.throws(() => approvedExtensions(invalid, 'alice', digest), /Invalid sandbox/);
    grant.branch = 'develop';
    assert.notEqual(ext()[0].revision, a);
    assert.notEqual(catalog()[1].revision, b);
    assert.deepEqual(approvedExtensions(config, 'bob', digest), []);
    grant.interactive = false;
    assert.deepEqual(ext(), []);
    grant.interactive = true;
    extra.image = 'browser:latest';
    assert.throws(ext);
    second.requiresPassing = 'second';
    assert.throws(catalog);
  });

  it('rejects missing or malformed replication settings before creating a local directory', async () => {
    const directory = join(dir, 'new-volume');
    const file = join(dir, 'code.json');
    for (const [settings, reason] of [
      [{ requireSynchronousReplica: 'yes' }, /Invalid Code configuration/],
      [{ requireSynchronousReplica: true }, /requires replicated Code storage/],
      [{ requireSynchronousReplica: true, replicateStorage: true }, /requires a coordinator/],
    ] as const) {
      writeFileSync(file, JSON.stringify({ enabled: true, directory, targets: [], ...settings }));
      await assert.rejects(
        CodeHost.open(file, async () => 'owner'),
        reason,
      );
      assert(!existsSync(directory));
    }
  });

  it('enforces production roles, authentication strength, device TTL and recent approvals', () => {
    assert.throws(() => accessPolicy(undefined, true));
    const input = { deploymentId: 'qa', roles: ['owner'], minimumAssurance: 'elevated' as const };
    assert.throws(() => accessPolicy({ ...input, roles: [] }, true));
    assert.throws(() => accessPolicy({ ...input, accessSeconds: 7200 }, true));
    assert.throws(() => accessPolicy({ ...input, pairingSeconds: -1 }, true));
    const policy = accessPolicy(input, true);
    assert.throws(() => checkPrincipal(policy, 'owner', 'baseline'), {
      status: 403,
      reason: 'stronger_authentication',
    });
    const passkey = accessPolicy({ ...input, minimumAssurance: 'phishing_resistant' }, true);
    assert.throws(() => checkPrincipal(passkey, 'owner', 'elevated'), {
      status: 403,
      reason: 'phishing_resistant',
    });
    assert.throws(() => checkPrincipal(policy, 'admin', 'baseline'), {
      status: 403,
      message: 'Role cannot access Code',
    });
    checkPrincipal(policy, 'owner', 'phishing_resistant');
    const web = accessPolicy({ ...input, clients: ['gaia-web'] }, true);
    assert.throws(() => accessPolicy({ ...input, clients: [] }, true));
    assert.throws(() => checkPrincipal(web, 'owner', 'phishing_resistant', 'other'));
    assert.throws(() => checkPrincipal(web, 'owner', 'phishing_resistant'));
    checkPrincipal(web, 'owner', 'elevated', 'gaia-web');
    assert.throws(() => checkRecentLogin(policy, undefined), { status: 403, reason: 'recent_login' });
    assert.throws(() => checkRecentLogin(policy, new Date(NaN)), { status: 403, reason: 'recent_login' });
    assert.throws(() => checkRecentLogin(policy, new Date(0), 900000));
    checkRecentLogin(policy, new Date(10), 900000);
    const j = new Journal(dir);
    try {
      const start = Date.now();
      const pair = j.issue('alice', 'pair', 'policy', 'login', 15, new Date(10));
      j.checkPair(pair.token);
      const binding = j.credential(pair.token, 'pair');
      assert.equal(binding.session, 'login');
      const device = j.issue(
        'alice',
        'access',
        binding.authority,
        binding.session,
        3600,
        binding.authenticatedAt,
      );
      assert.throws(() =>
        checkRecentLogin(policy, j.credential(device.token, 'access').authenticatedAt, 900010),
      );
      assert.throws(() => j.checkPair(pair.token));
      assert.ok(
        Date.parse(pair.expiresAt) - start >= 15000 && Date.parse(pair.expiresAt) <= Date.now() + 15000,
      );
    } finally {
      j.close();
    }
  });
  it('reuses unchanged pack blocks across epochs and rejects missing or substituted blocks', async () => {
    const journal = new Journal(dir);
    const key = randomBytes(32),
      context = Buffer.from('after');
    const chunks = new Map<string, Buffer>();
    const store = {
      put: async (id: string, seal: () => Promise<Buffer>) => {
        if (!chunks.has(id)) chunks.set(id, await seal());
      },
      get: async (id: string) => chunks.get(id)!,
    };
    try {
      mkdirSync(join(dir, 'test.git'));
      const bytes = randomBytes(5 * 1024 * 1024);
      writeFileSync(join(dir, 'test.git', 'test.pack'), bytes);
      await captureVolume(dir, journal.db, Buffer.from('before'), key, 'v', store);
      const first = chunks.size;
      assert.ok(first >= 4);
      journal.save(row);
      const current = await captureVolume(dir, journal.db, context, key, 'v', store);
      assert.equal(chunks.size, first + 1);
      const target = join(dir, 'restored');
      const [id, value] = [...chunks][1];
      const reload = () => restoreVolume(target, current, context, key, 'v', 'next', store);
      chunks.delete(id);
      await assert.rejects(reload());
      chunks.set(id, [...chunks.values()][1]);
      await assert.rejects(reload());
      assert.ok(!existsSync(target));
      chunks.set(id, value);
      await reload();
      assert.ok(readFileSync(join(target, 'test.git', 'test.pack')).equals(bytes));
    } finally {
      journal.close();
    }
  });
  it('restores a bounded v1 checkpoint before upgrading its format', async () => {
    const key = randomBytes(32),
      iv = randomBytes(12),
      context = Buffer.from('legacy');
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(context);
    const journal = new Journal(dir);
    journal.save(row);
    journal.close();
    const records = [['sessions.db', readFileSync(join(dir, 'sessions.db')).toString('base64')]];
    const data = Buffer.concat([
      iv,
      cipher.update(gzipSync(JSON.stringify(records))),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    const dest = join(dir, 'old');
    await restoreVolume(dest, data, context, key, 'v', 'e', {
      get: async () => assert.fail('unexpected chunk'),
      put: async () => assert.fail('unexpected write'),
    });
    const restored = new Journal(dest);
    try {
      const interrupted = restored.get('alice', row.id);
      assert.equal(interrupted.state, 'blocked');
      assert.equal(interrupted.version, row.version + 1);
      assert.equal(interrupted.title, row.title);
    } finally {
      restored.close();
    }
  });
  it('binds storage to a volume and generation and restores WAL changes, never adjacent files', async () => {
    const j = new Journal(dir);
    const key = randomBytes(32),
      context = Buffer.from('cluster-volume-epoch');
    try {
      row.state = 'review';
      j.save(row);
      writeFileSync(join(dir, 'private-config.json'), 'excluded');
      const chunks = new Map<string, Buffer>();
      const store = {
        put: async (id: string, create: () => Promise<Buffer>) => {
          chunks.set(id, await create());
        },
        get: async (id: string) => chunks.get(id)!,
      };
      const data = await captureVolume(dir, j.db, context, key, 'v', store);
      const dest = join(dir, 'recovered');
      await assert.rejects(restoreVolume(dest, data, Buffer.from('other'), key, 'v', 'e', store));
      await assert.rejects(restoreVolume(dest, data, context, randomBytes(32), 'v', 'e', store));
      const tampered = Buffer.from(data);
      tampered[15] ^= 1;
      await assert.rejects(restoreVolume(dest, tampered, context, key, 'v', 'e', store));
      const part = [...chunks.values()][0];
      part[15] ^= 1;
      await assert.rejects(restoreVolume(dest, data, context, key, 'v', 'e', store));
      part[15] ^= 1;
      await restoreVolume(dest, data, context, key, 'v', 'e', store);
      const restored = new Journal(dest);
      try {
        assert.deepEqual(restored.get('alice', row.id), row);
        assert.throws(() => restored.get('other', row.id));
        assert.equal((await import('node:fs')).existsSync(join(dest, 'private-config.json')), false);
      } finally {
        restored.close();
      }
    } finally {
      j.close();
    }
  });
  it('prepares only an editable chat draft and rechecks authorization', async () => {
    let enabled = true;
    const fn = codeDelegation({
      enabled: () => enabled,
      authority: async (owner) => {
        if (owner !== 'alice') throw Error('unauthorized');
        return 'granted';
      },
    }).functions[0];
    const input = { task: '  Run tests  ' };
    const context = {
      invocation: {
        functionName: 'prepare_code_task',
        providerToolCallId: 'one',
        toolInvocationId: 'server',
      },
    };
    const run = (owner: string, chat?: string, scope = {}) =>
      Promise.resolve().then(() => fn.handler(input, owner, chat, { userId: owner, ...context, ...scope }));
    const draft = await run('alice', 'chat');
    assert.equal(draft.task, 'Run tests');
    assert.equal(draft.status, 'draft');
    assert.equal((await run('alice', 'chat')).id, draft.id);
    assert.notEqual((await run('alice', 'other')).id, draft.id);
    assert.deepEqual(fn.resultDisplay!(draft), { id: draft.id, status: 'draft', task: 'Run tests' });
    assert.match(fn.voiceAnswer!(draft)!, /No work has started/);
    assert.equal(fn.voiceAnswer!({}), undefined);
    await assert.rejects(run('alice'));
    await assert.rejects(run('other', 'chat'));
    await assert.rejects(run('alice', 'chat', { workflowOperationId: 'workflow' }));
    await assert.rejects(run('alice', 'chat', { contextScope: { projectId: 'project' } }));
    enabled = false;
    await assert.rejects(run('alice', 'chat'));
  });
  it('limits watcher evidence to the authorized task and exact GitHub revision', async () => {
    let enabled = true;
    const sha = '1'.repeat(40);
    let reads = 0;
    const tool = codeObservation({
      enabled: () => enabled,
      authority: async (owner) => owner,
      read: (owner, id) => {
        assert.equal(owner, row.owner);
        assert.equal(id, row.id);
        return row;
      },
      ci: async () => {
        reads++;
        return { sha, state: 'passed' };
      },
    });
    const args = { sessionId: row.id, publishedSha: '' };
    const status = tool.functions[0].handler;
    const invoke = async (owner = 'alice', sha = '') => status({ ...args, publishedSha: sha }, owner);
    await assert.rejects(invoke('other'));
    await assert.rejects(async () =>
      status(args, 'alice', undefined, {
        userId: 'alice',
        contextScope: { version: 1, mode: 'project-only', projectId: 'p' },
      }),
    );
    assert.deepEqual(await invoke(), { version: 0, state: 'running', savedChecks: 'unknown' });
    row.github = true;
    row.pushed = sha;
    await assert.rejects(invoke('alice', '0'.repeat(40)));
    assert.equal(reads, 0);
    assert.deepEqual(await invoke('alice', sha), {
      version: 0,
      state: 'running',
      savedChecks: 'unknown',
      hostedChecks: 'passed',
    });
    enabled = false;
    await assert.rejects(invoke());
  });
  it('observes only the latest authorized routine revision and keeps older updates in creation order', async () => {
    const j = new Journal(dir);
    try {
      const definition = {
        id: 'verify',
        revision: 'v1',
        kind: 'checks' as const,
        name: 'Verify',
        targetId: 'demo',
        model: 'test',
        prompt: 'private',
      };
      const store = new RoutineStore(j.db);
      const approval = async () => 'authorized';
      const runner = new CodeAutomation(store, {
        catalog: (owner) => (owner === 'alice' ? [definition] : []),
        authority: approval,
        read: (owner, id) => j.get(owner, id),
        launch: async () => assert.fail('observation must be read only'),
        hash: digest,
      });
      const source = codeObservation({
        enabled: () => true,
        authority: approval,
        read: (u, id) => j.get(u, id),
        ci: async () => assert.fail('not a CI request'),
        routine: (owner, id, revision) => runner.observe(owner, id, revision),
      });
      const observe = source.functions.find((f) => f.schema.name === 'get_code_routine_status')!.handler;
      const args = { routineId: 'verify', revision: 'v1' };
      assert.deepEqual(await observe(args, 'alice'), {
        state: 'never',
        savedChecks: 'unknown',
        scheduled: false,
        needsAttention: false,
      });
      for (let i = 0; i < 7; i++) j.save({ ...row, id: 'run' + i, routine: definition, state: 'failed' });
      j.save({ ...row, id: 'newer', routine: { ...definition, revision: 'v2' } });
      j.save({ ...row, id: 'unrelated', owner: 'bob', routine: definition });
      j.save({ ...j.get('alice', 'run0'), state: 'blocked' });
      const runs = runner.list('alice').routines[0].recentRuns;
      assert.deepEqual(
        runs.map((r) => r.id),
        ['run6', 'run5', 'run4', 'run3', 'run2'],
      );
      assert.deepEqual(await observe(args, 'alice'), {
        state: 'failed',
        savedChecks: 'unknown',
        scheduled: false,
        needsAttention: true,
      });
      j.save({
        ...row,
        id: 'failed-check',
        routine: definition,
        state: 'review',
        review: {
          revision: 'saved',
          base: 'base',
          diff: 'private',
          files: [],
          truncated: false,
          checks: [{ name: 'test', status: 'failed', output: 'private' }],
        },
      });
      assert.deepEqual(await observe(args, 'alice'), {
        state: 'review',
        savedChecks: 'failed',
        scheduled: false,
        needsAttention: true,
      });
      await assert.rejects(async () => observe(args, 'bob'));
      await assert.rejects(async () => observe({ ...args, revision: 'v2' }, 'alice'));
      await assert.rejects(async () =>
        observe(args, 'alice', undefined, {
          userId: 'alice',
          contextScope: { version: 1, mode: 'project-only', projectId: 'p' },
        }),
      );
    } finally {
      j.close();
    }
  });
  it('keeps overlapping due times fair when one batch cannot verify authority', async () => {
    const j = new Journal(dir);
    try {
      const store = new RoutineStore(j.db);
      const owners = Array.from({ length: 21 }, (_, i) => 'test-' + i);
      const config = {
        directory: dir,
        image: 'pinned',
        model: 'test',
        targets: [{ id: 'demo', name: 'Demo', users: owners, branch: 'main', test: 'fixed' }],
        routines: [{ id: 'check', name: 'Verify', kind: 'checks' as const, targetId: 'demo' }],
      };
      let now = 1000000;
      const calls: string[] = [];
      const scheduler = new CodeAutomation(
        store,
        {
          catalog: (owner) => approvedRoutines(config, owner, ['test'], digest),
          hash: digest,
          authority: async (owner) => {
            if (now === 4600000 && owner !== owners.at(-1)) throw new Error('Transient directory outage');
            return 'v1';
          },
          launch: async (owner) => calls.push(owner),
        },
        () => now,
      );
      const [{ id, revision }] = scheduler.list(owners[0]).routines;
      for (const owner of owners) {
        await scheduler.schedule(owner, { id, revision, requestId: 'op', intervalMinutes: 60, limit: 1 });
      }
      now += 3600000;
      await scheduler.tick();
      assert.deepEqual(calls, []);
      await scheduler.tick();
      assert.deepEqual(calls, [owners.at(-1)]);
      assert.equal(store.get(owners[0], id)?.remaining, 1);
      assert.equal(store.get(owners.at(-1)!, id), undefined);
      now += 30000;
      await scheduler.tick();
      await scheduler.tick();
      assert.deepEqual(calls, [owners.at(-1), ...owners.slice(0, -1)]);
    } finally {
      j.close();
    }
  });
  it('consumes blocked schedule slots and dispatches only after the current prerequisite passes', async () => {
    const j = new Journal(dir);
    try {
      let now = 1000000;
      const first = { id: 'check', targetId: 'demo', kind: 'checks' as const, name: 'Verify' };
      const config = {
        directory: dir,
        image: 'pinned',
        model: 'test',
        targets: [{ id: 'demo', name: 'Demo', users: ['alice'], branch: 'main', test: 'fixed' }],
        routines: [first, { ...first, id: 'next', requiresPassing: 'check' }],
      };
      const store = new RoutineStore(j.db);
      const calls: string[] = [];
      const services = {
        catalog: (owner: string) => approvedRoutines(config, owner, ['test'], digest),
        hash: digest,
        authority: async () => 'approved',
        launch: async (_owner: string, _routine: unknown, id: string) => calls.push(id),
        read: (owner: string, id: string) => j.get(owner, id)!,
      };
      const scheduler = new CodeAutomation(store, services, () => now);
      const [upstream, downstream] = services.catalog('alice');
      const input = {
        id: downstream.id,
        revision: downstream.revision,
        requestId: 'op',
        limit: 3,
        intervalMinutes: 60,
      };
      assert.throws(() => scheduler.run('alice', input, true), /required checks/);
      await scheduler.schedule('alice', input);
      now += 3600000;
      await scheduler.tick();
      assert.equal(store.get('alice', 'next')?.remaining, 2);
      row.routine = { ...first, revision: upstream.revision };
      row.state = 'review';
      row.review = {
        base: 'base',
        revision: 'saved',
        diff: '',
        truncated: false,
        files: [],
        checks: [{ name: 'test', status: 'failed', output: 'failed' }],
      };
      j.save(row);
      now += 3600000;
      await scheduler.tick();
      assert.equal(calls.length, 0);
      assert.equal(store.get('alice', 'next')?.remaining, 1);
      row.review.checks[0].status = 'passed';
      row.version++;
      j.save(row);
      now += 3600000;
      const restarted = new CodeAutomation(store, services, () => now);
      await Promise.all([scheduler.tick(), restarted.tick()]);
      assert.equal(calls.length, 1);
      assert.equal(store.get('alice', 'next'), undefined);
    } finally {
      j.close();
    }
  });

  it('bounds schedules, scopes routine definitions and consumes each due slot at most once', async () => {
    const j = new Journal(dir);
    try {
      let now = 1000000,
        authority = 'v1';
      const config = {
        directory: dir,
        image: 'pinned',
        model: 'test',
        targets: [{ id: 'demo', name: 'Demo', users: ['alice'], branch: 'main', test: 'fixed' }],
        routines: [{ id: 'check', name: 'Verify', kind: 'checks' as const, targetId: 'demo' }],
      };
      const calls: string[] = [];
      const store = new RoutineStore(j.db);
      const services = {
        catalog: (owner: string) => approvedRoutines(config, owner, ['test'], digest),
        hash: digest,
        authority: async () => authority,
        launch: async (_user: string, _item: unknown, id: string) => calls.push(id),
      };
      const scheduler = new CodeAutomation(store, services, () => now);
      assert.deepEqual(scheduler.list('bob').routines, []);
      const [{ id, revision }] = scheduler.list('alice').routines;
      const input = { id, revision, requestId: 'op', intervalMinutes: 60, limit: 2 };
      await assert.rejects(scheduler.schedule('alice', { ...input, limit: 31 }));
      await assert.rejects(scheduler.schedule('alice', { ...input, intervalMinutes: 59 }));
      await assert.rejects(scheduler.schedule('bob', input));
      const [first] = (await scheduler.schedule('alice', input)).routines;
      assert.deepEqual((await scheduler.schedule('alice', input)).routines, [first]);
      await assert.rejects(scheduler.schedule('alice', { ...input, limit: 1 }));
      await scheduler.tick();
      assert.equal(calls.length, 0);
      now += 9 * 3600000;
      await Promise.all([
        scheduler.tick(),
        scheduler.tick(),
        new CodeAutomation(store, services, () => now).tick(),
      ]);
      assert.equal(calls.length, 1);
      assert.equal(store.get('alice', id)?.remaining, 1);
      now += 3600000;
      row.routine = { id, revision, name: 'Verify', kind: 'checks' };
      j.save(row);
      await scheduler.tick();
      assert.equal(calls.length, 1);
      assert.equal(store.get('alice', id), undefined);
      await scheduler.schedule('alice', { ...input, requestId: 'two' });
      now += 3600000;
      authority = 'v2';
      await scheduler.tick();
      assert.equal(calls.length, 1);
      assert.equal(store.get('alice', id), undefined);
      await scheduler.schedule('alice', { ...input, requestId: 'three' });
      await assert.rejects(
        scheduler.schedule('alice', { id, revision, cancel: first.schedule!.id, requestId: 'cancel' }),
      );
      await scheduler.schedule('alice', {
        id,
        revision,
        cancel: store.get('alice', id)!.id,
        requestId: 'cancel',
      });
      assert.equal(store.get('alice', id), undefined);
      config.targets[0].branch = 'other';
      assert.throws(() => scheduler.run('alice', input, true), /changed/);
    } finally {
      j.close();
    }
  });

  it('only reports passing CI for complete results on the exact published SHA', async () => {
    const sha = 'c'.repeat(40);
    Object.assign(row, {
      branch: 'gaia/sample',
      pushed: sha,
      commitSha: sha,
      commitRevision: 'tree',
      review: { revision: 'tree' },
    });
    const grant = {
      id: 'demo',
      name: 'Demo',
      users: ['alice'],
      test: 'fixed',
      branch: 'main',
      github: { repository: 'example/web', credential: 'GAIA_CODE_GITHUB_CI_PROOF' },
    };
    const prior = process.env.GAIA_CODE_GITHUB_CI_PROOF;
    process.env.GAIA_CODE_GITHUB_CI_PROOF = 'test-only';
    try {
      let head = sha,
        total = 1,
        state = 'success',
        result = 'success';
      const api: typeof fetch = async (url, init) => {
        assert.equal(init?.method, 'GET');
        if (String(url).includes('check-runs?'))
          return Response.json({
            total_count: total,
            check_runs: [{ head_sha: sha, status: 'completed', name: 'Test', conclusion: result }],
          });
        if (String(url).includes('status?'))
          return Response.json({ sha, statuses: [{ context: 'Lint', state }], total_count: 1 });
        return Response.json({ sha: head });
      };
      const provider = new GithubPublication(grant, row, api);
      assert.equal((await provider.ci()).state, 'passed');
      state = 'pending';
      assert.equal((await provider.ci()).state, 'pending');
      result = 'failure';
      assert.equal((await provider.ci()).state, 'failed');
      state = 'success';
      result = 'success';
      total = 101;
      assert.equal((await provider.ci()).state, 'unknown');
      head = 'd'.repeat(40);
      await assert.rejects(provider.ci(), /Remote changed/);
    } finally {
      if (prior === undefined) delete process.env.GAIA_CODE_GITHUB_CI_PROOF;
      else process.env.GAIA_CODE_GITHUB_CI_PROOF = prior;
    }
  });

  it('consumes pairing codes once, revokes sessions, and excludes chat bindings from paired views', () => {
    const j = new Journal(dir);
    assert.throws(() => new Journal(dir), /exclusive Code coordinator/);
    try {
      const stale = j.issue('alice', 'pair');
      const fresh = j.issue('alice', 'pair');
      assert.throws(() => j.resolve(stale.token, 'pair'));
      assert.equal(j.resolve(fresh.token, 'pair'), 'alice');
      assert.throws(() => j.resolve(fresh.token, 'pair'));
      const device = j.issue('alice', 'access', 'session-v2').token;
      assert.equal(j.credential(device, 'access').authority, 'session-v2');
      assert.equal(j.activeDevice(digest(device)).authority, 'session-v2');
      const [item] = j.devices('alice');
      assert.ok(item && item.id !== device && item.id !== digest(device));
      assert.deepEqual(j.devices('bob'), []);
      assert.throws(() => j.disconnect('bob', item.id));
      j.disconnect('alice', item.id);
      assert.throws(() => j.activeDevice(digest(device)));
      assert.throws(() => j.resolve(device, 'access'));
      const token = j.issue('alice', 'access').token;
      assert.throws(() => j.resolve(token, 'pair'));
      j.revoke(token);
      assert.throws(() => j.resolve(token, 'access'));
      assert.equal(project(row, true).origin, undefined);
      assert.equal(project(row, false, true).origin, 'private');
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
      const eligible = (t: Task) => t.id !== 'task-150';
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
  it('preserves replay receipts and blocks uncertain work on restart', () => {
    let j = new Journal(dir);
    j.save(row);
    j.reserve(row.owner, 'request', 'fingerprint', row.id);
    j.close();
    j = new Journal(dir);
    try {
      assert.throws(() => j.get('bob', row.id));
      assert.deepEqual(j.list('bob'), []);
      assert.equal(j.get('alice', row.id).state, 'blocked');
      assert.equal(j.events(row.id, 1).length, 1);
      assert.equal(j.prior('alice', 'request', 'fingerprint')?.id, row.id);
      assert.throws(() => j.prior('alice', 'request', 'other'));
      assert.equal(j.prior('bob', 'request', 'fingerprint'), undefined);
    } finally {
      j.close();
    }
  });
  it('recovers a pending publication as blocked and commits the receipt with its confirmation', () => {
    let j = new Journal(dir);
    row.state = 'review';
    row.commitSha = 'revision';
    j.save(row);
    const pending = { op: 'push', sha: 'revision', action: 'push' as const };
    assert.throws(() => j.beginPublication(row, pending));
    j.reserve(row.owner, 'push', 'hash', row.id);
    j.beginPublication(row, pending);
    assert.throws(() => j.beginPublication(row, pending));
    j.close();
    j = new Journal(dir);
    try {
      const interrupted = j.get(row.owner, row.id);
      assert.equal(interrupted.state, 'blocked');
      assert.deepEqual(interrupted.pendingPublication, pending);
      assert.equal(j.prior(row.owner, 'push', 'hash')?.result, undefined);
      interrupted.state = 'review';
      interrupted.pendingPublication = undefined;
      j.save(interrupted, ['push']);
      assert.deepEqual(j.prior(row.owner, 'push', 'hash')?.result, { version: interrupted.version });
    } finally {
      j.close();
    }
  });
  it('marks interrupted checkout work for inspection without replaying pending turns', () => {
    let j = new Journal(dir);
    row.base = 'a'.repeat(40);
    row.history = [{ prompt: 'Task' }];
    row.queuedPrompt = 'next';
    row.queuedModel = 'other';
    row.queuedReasoningEffort = 'medium';
    j.save(row);
    j.save({ ...row, id: 'hosted', github: true });
    j.save({ ...row, id: 'starting', base: undefined });
    j.close();
    j = new Journal(dir);
    try {
      const interrupted = j.get('alice', row.id);
      assert.equal(interrupted.interruptedBase, row.base);
      assert.equal(interrupted.state, 'blocked');
      assert.equal(interrupted.queuedPrompt, undefined);
      assert.equal(interrupted.queuedModel, undefined);
      assert.equal(interrupted.queuedReasoningEffort, undefined);
      assert.match(interrupted.history[0].summary!, /interrupted/);
      for (const id of ['hosted', 'starting']) assert.equal(j.get('alice', id).interruptedBase, undefined);
    } finally {
      j.close();
    }
  });
  it('recovers interrupted edits in two explicit steps without trusting old checks or replaying actions', async () => {
    const source = join(dir, 'source');
    const configPath = join(dir, 'settings.json');
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', ...args], {
        cwd: dir,
        windowsHide: true,
      });
    git('init', '-q', '-b', 'main', source);
    writeFileSync(join(source, 'example.md'), 'before');
    git('-C', source, 'add', 'example.md');
    git('-C', source, '-c', 'user.name=QA', '-c', 'user.email=test@example.test', 'commit', '-qm', 'initial');
    const grant = {
      id: 'demo',
      interactive: true,
      name: 'Example',
      source,
      users: ['alice'],
      test: 'true',
      branch: 'main',
    };
    const image = 'test@sha256:' + 'a'.repeat(64);
    writeFileSync(
      configPath,
      JSON.stringify({ directory: dir, image, model: row.model, enabled: true, targets: [grant] }),
    );
    row.policy = digest(JSON.stringify([row.model, image, grant]));
    const before = new CodeHost(configPath);
    try {
      const repo = before.repository(row);
      await repo.clone();
      const file = await repo.file('example.md');
      await repo.edit(file.path, 'after', file.revision);
      row.queuedPrompt = 'Do not run';
      before.journal.save(row);
    } finally {
      before.journal.close();
    }
    const after = new CodeHost(configPath);
    try {
      const interrupted = after.read('alice', row.id);
      const inspect = {
        requestId: 'inspect',
        action: 'snapshot',
        version: interrupted.version,
        revision: row.base,
      };
      const send = (body: typeof inspect, paired = true) =>
        after.mutate('alice', row.id, 'actions', body, paired);
      await assert.rejects(send(inspect, false), /paired client/);
      await assert.rejects(send({ ...inspect, revision: 'invalid' }), /Snapshot unavailable/);
      await send(inspect);
      await send(inspect);
      const snapshot = after.read('alice', row.id);
      assert.equal(snapshot.state, 'blocked');
      assert.equal(snapshot.queuedPrompt, undefined);
      assert.match(snapshot.review!.diff, /after/);
      assert.deepEqual(snapshot.review!.checks, []);
      const confirm = {
        requestId: 'confirm',
        version: snapshot.version,
        action: 'recover',
        revision: snapshot.review!.revision,
      };
      await assert.rejects(send({ ...confirm, version: interrupted.version }), /Session changed/);
      await send(confirm);
      const restored = after.read('alice', row.id);
      assert.equal(restored.state, 'review');
      assert.equal(restored.review?.revision, snapshot.review?.revision);
      assert.deepEqual(restored.review?.checks, []);
      await assert.rejects(
        send({ ...confirm, version: restored.version, action: 'commit', requestId: 'unverified' }),
        /Verify changes/,
      );
    } finally {
      after.journal.close();
    }
  });
  it('returns only recognized browser errors for authorized Local Agent debugger requests', async () => {
    const local = { handle: 'test', label: 'QA', deviceId: 'test', keyFile: join(dir, 'key'), revision: '1' };
    writeFileSync(local.keyFile, Buffer.alloc(32));
    let browserFailure = 'browser_capture_unavailable';
    let revokeOnReply = false;
    let authorized = true;
    const service = {
      async invoke() {
        if (revokeOnReply) authorized = false;
        return { accepted: false, browserFailure, message: 'Private screen text' };
      },
    } as unknown as ConstructorParameters<typeof LocalRepository>[2];
    const repository = new LocalRepository(row, local, service, () => {
      if (!authorized) throw new CodeError(403, 'Revoked');
    });
    const capture = () => repository.debug('qa', { action: 'capture' });
    await assert.rejects(capture(), {
      status: 503,
      reason: browserFailure,
      message: 'The browser view is unavailable. Refresh the view before continuing.',
    });
    await assert.rejects(repository.location(), { status: 409 });
    browserFailure = 'Private screen text';
    await assert.rejects(capture(), { status: 409, message: /^Local Agent declined/ });
    browserFailure = 'browser_input_unconfirmed';
    revokeOnReply = true;
    await assert.rejects(capture(), { status: 403, message: 'Revoked' });
  });

  it('shares only in-flight freshness checks and reauthorizes after agent responses', async () => {
    const path = join(dir, 'settings.json');
    const image = 'test@sha256:' + 'a'.repeat(64);
    const grant = {
      id: 'demo',
      name: 'Example',
      users: ['alice'],
      test: 'true',
      branch: 'main',
      local: { handle: 'test', label: 'QA', deviceId: 'test', keyFile: join(dir, 'key'), revision: '1' },
    };
    const settings = { directory: dir, image, model: row.model, enabled: true, targets: [grant] };
    writeFileSync(path, JSON.stringify(settings));
    row.policy = digest(JSON.stringify([row.model, image, grant]));
    row.state = 'review';
    row.review = { base: 'base', revision: 'saved', files: [], checks: [], diff: '', truncated: false };
    const host = new CodeHost(path);
    try {
      writeFileSync(path, JSON.stringify({ ...settings, targets: [grant, grant] }));
      assert.throws(() => host.grants('alice'), /Code disabled/);
      writeFileSync(path, JSON.stringify(settings));
      host.journal.save(row);
      let calls = 0;
      let answer = 'saved';
      const repo = new Repository(settings, grant, row);
      repo.tree = async () => {
        calls++;
        if (!answer) throw Error('disconnected');
        return answer;
      };
      host.repository = () => repo;
      const check = () => host.freshness('alice', row.id);
      const both = await Promise.all([check(), check()]);
      assert.equal(calls, 1);
      assert.ok(both.every((r) => r.current));
      answer = 'changed';
      assert.equal((await check()).current, false);
      answer = '';
      await assert.rejects(check(), /disconnected/);
      answer = 'saved';
      const pending = check();
      host.journal.save(row);
      await assert.rejects(pending, /Review changed/);
      const revoked = check();
      writeFileSync(path, JSON.stringify({ ...settings, targets: [] }));
      await assert.rejects(revoked, /Repository unavailable/);
      await assert.rejects(check(), /Repository unavailable/);
      assert.equal(calls, 5);
    } finally {
      host.journal.close();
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
  it('restricts each App token to one repository and the operation under review', async () => {
    const app = { appProfile: 'interactive', installationId: '101', repositoryId: '501' };
    const github = { repository: 'example/web', app };
    const grant = { id: 'demo', users: ['alice'], name: 'web', test: 'true', branch: 'main', github };
    const sha = 'e'.repeat(40);
    Object.assign(row, {
      branch: 'gaia/sample',
      base: 'base',
      commitRevision: 'tree',
      commitSha: sha,
      review: { revision: 'tree' },
    });
    const requests: unknown[] = [];
    let expires = 60000;
    const issuer = {
      async createToken(request: unknown) {
        requests.push(request);
        return {
          token: 'synthetic.+/~-' + requests.length + '==',
          expiresAt: new Date(Date.now() + expires),
        };
      },
    };
    let id = 501,
      writes = 0;
    const api: typeof fetch = async (url, init) => {
      const path = new URL(String(url)).pathname;
      assert.equal(init?.redirect, 'error');
      assert.equal(
        new Headers(init?.headers).get('Authorization'),
        'Bearer synthetic.+/~-' + requests.length + '==',
      );
      if (path === '/repos/example/web')
        return Response.json({ id, full_name: 'example/web', archived: false, disabled: false });
      if (path.endsWith('/pulls')) {
        if (init?.method === 'GET') return Response.json([]);
        writes++;
        return Response.json({
          number: 5,
          state: 'open',
          draft: true,
          title: 'Ready',
          head: { ref: row.branch, sha, repo: { full_name: github.repository } },
          base: { ref: 'main', sha: 'base', repo: { full_name: github.repository } },
        });
      }
      if (path.endsWith('/check-runs')) return Response.json({ total_count: 0, check_runs: [] });
      if (path.endsWith('/status')) return Response.json({ sha, statuses: [], total_count: 0 });
      return Response.json({ sha: path.endsWith('/main') ? 'base' : sha });
    };
    const publisher = new GithubPublication(grant, row, api, issuer);
    await publisher.push(async (_url, auth) => {
      assert.equal(auth, 'Basic ' + Buffer.from('x-access-token:synthetic.+/~-1==').toString('base64'));
      writes++;
    });
    row.pushed = sha;
    await publisher.ci();
    await publisher.draft('Ready');
    row.pendingPublication = { op: 'draft-operation', action: 'draft', sha, title: 'Ready' };
    await assert.rejects(publisher.reconcile(), /manual review/);
    assert.deepEqual(
      requests,
      [
        { contents: 'write' },
        { contents: 'read', checks: 'read', statuses: 'read' },
        { contents: 'read', pull_requests: 'write' },
        { contents: 'read', pull_requests: 'read' },
      ].map((permissions) => ({
        appProfile: 'interactive',
        installationId: '101',
        repositoryIds: ['501'],
        permissions,
      })),
    );
    const forbidden = async () => {
      writes++;
    };
    id = 999;
    await assert.rejects(publisher.push(forbidden, forbidden), /repository unavailable/);
    expires = -1;
    await assert.rejects(publisher.push(forbidden, forbidden), /access unavailable/);
    await assert.rejects(new GithubPublication(grant, row, api).push(forbidden), /App unavailable/);
    await assert.rejects(
      new GithubPublication(grant, row, api, {
        async createToken() {
          throw Error('private failure');
        },
      }).push(forbidden),
      /access unavailable/,
    );
    assert.equal(writes, 2);
    for (const invalid of [
      { ...github, credential: 'GAIA_CODE_GITHUB_TOKEN' },
      { ...github, app: { ...app, repositoryId: '0' } },
      { ...github, app: { ...app, installationId: '9999999999999999999' } },
      { ...github, app: { ...app, appProfile: '../other' } },
    ]) {
      assert.throws(
        () => new GithubPublication({ ...grant, github: invalid }, row, api, issuer),
        /Invalid GitHub/,
      );
    }
  });
  it('pins hosted approval to repository, branch and verified commit, with a separate draft decision', async () => {
    const grant = {
      users: ['alice'],
      id: 'demo',
      name: 'test',
      source: dir,
      branch: 'main',
      test: 'true',
      github: { repository: 'example/web', credential: 'GAIA_CODE_GITHUB_TEST_ONLY' },
    };
    const old = process.env.GAIA_CODE_GITHUB_TEST_ONLY;
    process.env.GAIA_CODE_GITHUB_TEST_ONLY = 'test-only';
    try {
      Object.assign(row, {
        branch: 'gaia/sample',
        base: 'base',
        commitRevision: 'tree',
        commitSha: 'revision',
        review: { revision: 'tree' },
      });
      const draft = {
        draft: true,
        number: 1,
        state: 'open',
        title: 'Review',
        head: { sha: 'revision', ref: row.branch, repo: { full_name: 'example/web' } },
        base: { sha: 'base', ref: 'main', repo: { full_name: 'example/web' } },
      };
      let posts = 0,
        sent = 0,
        head = 'revision';
      const api: typeof fetch = async (url, init) => {
        assert.ok(String(url).startsWith('https://api.github.com/repos/example/web/'));
        assert.equal(init?.redirect, 'error');
        if (String(url).includes('/pulls?')) return Response.json(posts ? [draft] : []);
        if (init?.method === 'POST') {
          posts++;
          assert.deepEqual(JSON.parse(String(init.body)), {
            draft: true,
            title: 'Review',
            base: 'main',
            head: 'gaia/sample',
          });
          throw Error('Lost response after creation');
        }
        return Response.json({ sha: String(url).endsWith('/main') ? 'base' : head });
      };
      assert.throws(() => new GithubPublication({ ...grant, users: ['bob'] }, row, api));
      assert.throws(
        () =>
          new GithubPublication(
            { ...grant, github: { ...grant.github, repository: '../example' } },
            row,
            api,
          ),
      );
      const provider = new GithubPublication(grant, row, api);
      await assert.rejects(provider.draft('Review'));
      const revoked = async () => {
        throw new Error('Access revoked');
      };
      await assert.rejects(
        provider.push(async () => {
          sent++;
        }, revoked),
        /Access revoked/,
      );
      assert.equal(sent, 0);
      await provider.push(async (url) => {
        sent++;
        assert.equal(url, 'https://github.com/example/web.git');
      });
      assert.equal(sent, 1);
      assert.equal(posts, 0);
      row.pushed = row.commitSha;
      head = 'moved';
      await assert.rejects(provider.draft('Review'));
      assert.equal(posts, 0);
      head = 'revision';
      await assert.rejects(provider.draft('Review', revoked), /Access revoked/);
      assert.equal(posts, 0);
      assert.equal(await provider.draft('Review'), 'https://github.com/example/web/pull/1');
      const written = posts;
      row.pendingPublication = { action: 'draft', title: 'Review', op: 'reconcile', sha: 'revision' };
      await provider.reconcile();
      assert.equal(row.pullRequest, 'https://github.com/example/web/pull/1');
      row.pullRequest = undefined;
      draft.head.repo.full_name = 'fork/web';
      await assert.rejects(provider.reconcile());
      assert.equal(posts, written);
      row.pendingPublication = undefined;
      await assert.rejects(provider.draft('Review'));
      draft.head.repo.full_name = 'example/web';
      row.pullRequest = await provider.draft('Review');
      assert.equal(row.pullRequest, 'https://github.com/example/web/pull/1');
      await assert.rejects(provider.draft('Review'));
      assert.equal(posts, 1);
    } finally {
      if (old === undefined) delete process.env.GAIA_CODE_GITHUB_TEST_ONLY;
      else process.env.GAIA_CODE_GITHUB_TEST_ONLY = old;
    }
  });
  it('restricts paths and credentials', () => {
    for (const path of ['../out', '.git/config', 'a/.env.local', '/file', 'C:\\file', 'x/id_rsa', 'key.pem'])
      assert.equal(allowedPath(path), false);
  });
  it('compares task and target, guarding unresolved, stale and binary resolutions', async () => {
    const source = join(dir, 'merge-source');
    execFileSync('git', ['init', '-q', '-b', 'main', source]);
    const path = 'three versions.txt';
    function publish(content: string) {
      writeFileSync(join(source, path), content);
      const git = (args: string[]) =>
        execFileSync(
          'git',
          [
            '-c',
            'core.autocrlf=false',
            '-c',
            'core.hooksPath=/dev/null',
            '-c',
            'user.name=QA',
            '-c',
            'user.email=code@localhost',
            '-c',
            'commit.gpgSign=false',
            ...args,
          ],
          { cwd: source },
        );
      git(['add', path]);
      git(['commit', '-qm', 'update']);
    }
    publish('base\n');
    const grant = { id: 'demo', name: 'sample', branch: 'main', source, users: ['alice'], test: 'true' };
    const repo = new Repository(
      { directory: dir, image: 'none', model: 'test', targets: [grant] },
      grant,
      row,
    );
    await repo.clone();
    await repo.edit(path, 'ours\n', (await repo.file(path)).revision);
    assert.equal((await repo.mergePreview(path)).conflicts, 0);
    publish('incoming\n');
    const preview = await repo.mergePreview(path);
    assert.equal(preview.conflicts, 1);
    assert.equal(preview.theirs, 'incoming\n');
    await assert.rejects(repo.validateResolution(preview.mergeRevision, preview.merged), /markers/);
    await repo.validateResolution(preview.mergeRevision, 'resolved\n');
    publish('binary\0');
    await assert.rejects(repo.validateResolution(preview.mergeRevision, 'resolved\n'), /target branch/);
    await assert.rejects(repo.mergePreview(path), /binary/);
    assert.equal((await repo.file(path)).revision, preview.revision);
  });
  it('reads literal preview paths and only accepts editable text from the managed index', async () => {
    const grant = { id: 'demo', name: 'sample', branch: 'main', users: ['alice'], test: 'true' };
    const repo = new Repository(
      { directory: dir, image: 'none', model: 'test', targets: [grant] },
      grant,
      row,
    );
    execFileSync('git', ['init', '--bare', '-q', repo.root]);
    const path = 'docs/[a] guide.md';
    const html = 'docs/例.html';
    await repo.edit('docs/a guide.md', 'other document', 'new');
    await repo.edit(path, '# Guide\r\n', 'new');
    await repo.edit(html, '<h1>Page</h1>', 'new');
    const [entry] = await repo.entries(path);
    assert.equal(entry.path, path);
    assert.equal((await repo.file(path)).content, '# Guide\r\n');
    assert.equal((await repo.file(html)).content, '<h1>Page</h1>');
    await assert.rejects(repo.file(path, AbortSignal.abort()), { name: 'AbortError' });
    await assert.rejects(repo.file('docs'), /File unavailable/);
    await assert.rejects(repo.file('docs/*.md'), /File unavailable/);
    await assert.rejects(repo.file('../guide.md'));
    await repo.edit(path, '# Updated', entry.hash);
    await assert.rejects(repo.edit(path, 'stale', entry.hash), /File changed/);
    assert.equal((await repo.file('docs/a guide.md')).content, 'other document');

    const git = (args: string[], input?: Buffer) =>
      execFileSync('git', args, { cwd: repo.root, input, windowsHide: true }).toString().trim();
    for (const data of [Buffer.from([0, 1]), Buffer.alloc(256 * 1024 + 1, 65)]) {
      const blob = git(['hash-object', '-w', '--stdin'], data);
      git(['update-index', '--add', '--cacheinfo', '100644', blob, 'asset.html']);
      await assert.rejects(repo.file('asset.html'), { status: 422 });
    }
  });

  it('stages just the selected region from the current tree and refuses stale or injected patches', async () => {
    const source = join(dir, 'hunks');
    execFileSync('git', ['init', '-q', '-b', 'main', source]);
    const name = 'two changes.txt';
    const lines = Array.from({ length: 24 }, (_, n) => 'line ' + n).join('\n') + '\n';
    writeFileSync(join(source, name), lines);
    execFileSync('git', ['add', name], { cwd: source });
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=QA',
        '-c',
        'user.email=code@localhost',
        '-c',
        'commit.gpgSign=false',
        'commit',
        '-qm',
        'base',
      ],
      { cwd: source },
    );
    const grant = { id: 'demo', name: 'sample', branch: 'main', source, users: ['alice'], test: 'true' };
    const repo = new Repository(
      { directory: dir, image: 'none', model: 'test', targets: [grant] },
      grant,
      row,
    );
    await repo.clone();
    const edit = lines.replace('line 1\n', 'first\n').replace('line 20\n', 'second\n');
    await repo.edit(name, edit, (await repo.file(name)).revision);
    row.review = await repo.review();
    const before = await repo.scoped('unstaged');
    const pick = [before.base, before.revision, before.diff.match(/^@@ -.*? @@/gm)![1]].join(':');
    await assert.rejects(repo.stage(name, false, pick + '\n+anything'));
    await repo.stage(name, false, pick);
    await assert.rejects(repo.stage(name, false, pick));
    const after = await repo.scoped('staged');
    assert.match(after.diff, /^\+second$/m);
    assert.doesNotMatch(after.diff, /^\+first$/m);
    await assert.rejects(repo.commit('not reviewed'), /Partial staging/);
    await repo.stage(
      name,
      true,
      [after.base, after.revision, after.diff.match(/^@@ -.*? @@/m)![0]].join(':'),
    );
    assert.equal((await repo.scoped('staged')).files.length, 0);
    assert.equal((await repo.file(name)).content, edit);
  });
  it('isolates edits, restores evidence, and only pushes the reviewed commit to an approved local bare destination', async () => {
    const source = join(dir, 'source'),
      publish = join(dir, 'remote.git');
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', ...args], {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
      }).trim();
    git(dir, 'init', '-q', '-b', 'main', source);
    git(dir, 'init', '-q', '--bare', publish);
    writeFileSync(join(source, 'readme.md'), 'hello\n');
    git(source, 'add', 'readme.md');
    git(source, '-c', 'user.name=QA', '-c', 'user.email=code@localhost', 'commit', '-qm', 'base');
    writeFileSync(join(source, 'readme.md'), 'uncommitted\n');
    const grant = {
      id: 'demo',
      name: 'sample',
      branch: 'main',
      source,
      publish,
      users: ['alice'],
      test: 'true',
    };
    const repo = new Repository(
      { directory: dir, image: 'none', model: 'test', targets: [grant] },
      grant,
      row,
    );
    await repo.clone();
    const base = await repo.tree();
    row.checkpoints.push(base);
    const file = await repo.file('readme.md');
    assert.equal(file.content, 'hello\n');
    await repo.edit(file.path, 'updated\n', file.revision);
    await assert.rejects(repo.edit(file.path, 'stale', file.revision));
    await repo.edit('docs/new.txt', 'added', 'new');
    row.review = await repo.review();
    assert.equal(row.review.files.length, 2);
    assert.equal((await repo.range(base, row.review.revision)).files.length, 2);
    assert.equal((await repo.range(row.review.revision, base)).files.length, 2);
    await assert.rejects(repo.range(base, base));
    await assert.rejects(repo.range(base, 'HEAD'));
    const preview = await repo.previewRestore(base);
    assert.equal(preview.files.length, 2);
    assert.equal(await repo.tree(), row.review.revision);
    await assert.rejects(repo.previewRestore('unavailable'));
    assert.equal((await repo.scoped('unstaged')).files.length, 2);
    await repo.stage('docs/new.txt', false);
    assert.equal((await repo.scoped('staged')).files[0].path, 'docs/new.txt');
    assert.equal((await repo.scoped('unstaged')).files[0].path, 'readme.md');
    await assert.rejects(repo.commit('refuse partial staging'), /Partial staging/);
    await repo.stage('docs/new.txt', true);
    assert.equal((await repo.scoped('staged')).files.length, 0);
    await assert.rejects(repo.scoped('last'));
    assert.equal(await repo.tree(), row.review.revision);
    await repo.verifyRetainedReview();
    await repo.commit('reviewed');
    assert.equal(row.commitRevision, row.review.revision);
    await repo.restore(base);
    await assert.rejects(repo.verifyRetainedReview());
    await assert.rejects(repo.push());
    assert.equal((await repo.review()).files.length, 0);
    row.checkpoints.push(row.review.revision);
    await repo.restore(row.review.revision);
    // A third party creates our target ref after review. Even a fast-forward must fail.
    const ref = 'refs/heads/' + row.branch;
    git(source, 'push', publish, 'HEAD:' + ref);
    const unexpected = git(publish, 'rev-parse', ref);
    await assert.rejects(repo.push());
    assert.equal(git(publish, 'rev-parse', ref), unexpected);
    assert.equal(row.pushed, undefined);
    git(publish, 'update-ref', '-d', ref, unexpected);
    await repo.push();
    assert.equal(git(publish, 'rev-parse', 'refs/heads/' + row.branch), row.commitSha);
    assert.equal(git(source, 'status', '--porcelain'), 'M readme.md');
    await repo.edit('docs/new.txt', '', (await repo.file('docs/new.txt')).revision, true);
    assert.equal((await repo.review()).files.length, 1);
  });
});
