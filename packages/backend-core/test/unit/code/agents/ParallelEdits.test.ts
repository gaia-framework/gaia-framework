import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { visibleAgentMessages } from '../../../../src/infrastructure/code/agents/AgentThread.js';
import { ParallelEdits } from '../../../../src/infrastructure/code/agents/ParallelEdits.js';
import { SharedEdits } from '../../../../src/infrastructure/code/agents/SharedEdits.js';
import { startActivity } from '../../../../src/modules/code/domain/Activity.js';
import type { Task } from '../../../../src/modules/code/domain/Session.js';
import { Repository } from '../../../../src/modules/code/infrastructure/repository/Repository.js';

const validate = async () => {};
const write = (path: string, content: string, revision = 'new') =>
  ({ action: 'write', path, revision, content });

describe('Code agent workspaces', function () {
  this.timeout(30_000);
  let directory: string;
  let repo: Repository;
  let edits: ParallelEdits;
  let row: Task;

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'gaia-agent-work-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: directory, windowsHide: true });
    git('init', '--quiet', '-b', 'main');
    writeFileSync(join(directory, 'card.txt'), 'original\n');
    git('add', 'card.txt');
    git('-c', 'user.email=test@example.test', '-c', 'user.name=Test', 'commit', '-qm', 'Initial');

    const activity = startActivity('attempt');
    activity.agents = ['one', 'two'].map(id => ({
      id, name: id, model: 'model', task: 'Update the text', status: 'running', updatedAt: activity.startedAt,
    }));
    row = {
      id: 'task', owner: 'owner', version: 0, state: 'running', updatedAt: '', branch: 'main', targetId: 'demo',
      title: 'Update', repository: 'test', host: 'managed', model: 'test', origin: 'private', policy: 'v1',
      message: 'running', comments: [], checkpoints: [], history: [{ prompt: 'Work', activity }],
    };
    const target = { id: 'demo', users: ['owner'], branch: 'main', source: directory, name: 'demo', test: '' };
    repo = new Repository({ directory, targets: [target], image: 'test', model: 'test' }, target, row);
    await repo.clone();
    edits = new ParallelEdits(row, repo, () => {});
  });

  afterEach(async () => {
    await edits?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('uses separate linked worktrees and leaves the lead untouched until review', async () => {
    const base = await repo.tree();
    await Promise.all([
      edits.draft('one', write('one.md', 'First\n')),
      edits.draft('two', write('two.md', 'Second\n')),
    ]);
    const worktrees = () => execFileSync('git', ['worktree', 'list', '--porcelain'],
      { cwd: repo.root, windowsHide: true }).toString().match(/^worktree /gm)?.length;
    assert.equal(worktrees(), 3);
    assert.equal(await repo.tree(), base);

    const first = (await edits.review('one')).changes[0];
    assert.match(first.diff, /\+First/);
    assert.equal(first.additions, 1);
    await assert.rejects(edits.apply('two.md', first.applyRevision!, validate));
    await assert.rejects(edits.apply('one.md', first.applyRevision!, async () => { throw Error('revoked'); }));
    assert.equal(edits.hasApplied('one.md'), false);
    assert.equal(await repo.tree(), base);
    await edits.apply('one.md', first.applyRevision!, validate);
    assert.equal(edits.hasApplied('one.md'), true);
    assert.equal(edits.hasApplied('two.md'), false);
    await assert.rejects(edits.apply('one.md', first.applyRevision!, validate));
    assert.equal((await repo.file('one.md')).content, 'First\n');
    await edits.close();
    assert.equal(worktrees(), 1);
    await assert.rejects(repo.file('two.md'));
    assert.deepEqual(row.history[0].activity?.agents?.map(agent => agent.integration), ['applied', 'discarded']);
  });

  it('prevents two proposals from overwriting one another, even on the same path', async () => {
    const { revision, content } = await repo.file('card.txt');
    await edits.share('card.txt', revision, content);
    await Promise.all(['one', 'two'].map(id => edits.draft(id, write('card.txt', id, revision))));
    const [one, two] = await Promise.all([edits.review('one'), edits.review('two')]);
    await edits.apply('card.txt', one.changes[0].applyRevision!, validate);
    const second = await edits.apply('card.txt', two.changes[0].applyRevision!, validate);
    assert.ok(second.conflict);
    assert.equal((await repo.file('card.txt')).content, 'one');
    assert.equal(row.history[0].activity?.agents?.[1].integration, 'conflict');
  });

  it('rejects stale reviews, unshared reads and edits outside the approved scope', async () => {
    await assert.rejects(edits.draft('one', { ...write('card.txt', ''), action: 'read' }));
    await assert.rejects(edits.draft('one', write('card.txt', 'blind', (await repo.file('card.txt')).revision)));
    await assert.rejects(edits.draft('one', write('../other', 'outside')));
    await assert.rejects(edits.draft('one', write('.env', 'excluded')));
    await edits.draft('one', write('new.txt', 'older'));
    const first = (await edits.review('one')).changes[0];
    const read = await edits.draft('one', { ...write('new.txt', ''), action: 'read' });
    await edits.draft('one', write('new.txt', 'newer', read.revision));
    await assert.rejects(edits.apply('new.txt', first.applyRevision!, validate));
    await assert.rejects(repo.file('new.txt'));
    const next = (await edits.review('one')).changes[0];
    assert.notEqual(first.applyRevision, next.applyRevision);
  });

  it('lets shared workers see applied changes and protects concurrent writes to one file', async () => {
    const paths: string[] = [];
    const shared = new SharedEdits(row, repo, () => {}, {}, async () => true, path => paths.push(path));
    const original = await repo.file('card.txt');
    shared.share(original.path, original.revision, original.content);
    const changes = await Promise.all(['one', 'two'].map(id =>
      shared.draft(id, write('card.txt', id, original.revision))));
    assert.equal('scope' in changes[0] && changes[0].scope, 'shared');
    assert.equal('conflict' in changes[1] && changes[1].conflict, true);
    assert.deepEqual(paths, ['card.txt']);
    const current = await shared.draft('two', { ...write('card.txt', ''), action: 'read' });
    assert.equal('content' in current && current.content, 'one');
    assert.equal((await repo.file('card.txt')).content, 'one');
    assert.deepEqual(row.history[0].activity?.agents?.map(a => a.integration), ['applied', 'conflict']);
    assert.equal((await shared.review('one')).changes[0].applyRevision, undefined);
    await shared.close();
    await assert.rejects(shared.draft('one', write('closed.txt', 'late')));
  });

  it('preserves the lead approval gate on shared files and binds decisions to the reviewed bytes', async () => {
    const shared = new SharedEdits(row, repo, () => {}, {}, async () => false, () => assert.fail());
    await assert.rejects(shared.draft('two', { ...write('card.txt', ''), action: 'read' }));
    await assert.rejects(shared.draft('one', write('../escape', 'unsafe')));
    const base = await repo.tree();
    const proposal = await shared.draft('one', write('pending.txt', 'draft'));
    assert.equal('scope' in proposal && proposal.scope, 'proposal');
    const old = (await shared.review('one')).changes[0].applyRevision!;
    assert.ok('revision' in proposal && proposal.revision);
    await shared.draft('one', write('pending.txt', 'revised', proposal.revision));
    const change = (await shared.review('one')).changes[0];
    assert.notEqual(change.applyRevision, old);
    assert.match(change.diff, /\+revised/);
    await assert.rejects(shared.apply('pending.txt', old, validate));
    await assert.rejects(shared.apply('pending.txt', change.applyRevision!, async () => { throw Error('revoked'); }));
    assert.equal(await repo.tree(), base);
    await shared.apply('pending.txt', change.applyRevision!, validate);
    await assert.rejects(shared.apply('pending.txt', change.applyRevision!, validate));
    assert.equal((await repo.file('pending.txt')).content, 'revised');
    await shared.draft('two', write('unused.txt', 'discard me'));
    await shared.close();
    assert.deepEqual(row.history[0].activity?.agents?.map(a => a.integration), ['applied', 'discarded']);
    await assert.rejects(repo.file('unused.txt'));
  });

  it('keeps internal messages and raw tool data out of the worker conversation', () => {
    const now = new Date();
    assert.deepEqual(visibleAgentMessages({ role: 'system', content: [{ type: 'text', text: 'hidden' }] }, now), []);
    const messages = visibleAgentMessages({
      role: 'assistant',
      content: [
        { type: 'intermediate_text', text: 'Reading the file.' },
        {
          type: 'tool_invocation', toolId: 'draft', toolInvocationId: 'tool', functionName: 'code_agent_draft',
          status: 'completed', displayArguments: { value: {
            action: 'write', path: 'src/index.ts', content: 'sensitive',
          } },
        },
        { type: 'text', text: 'Ready.' },
      ],
    }, now);
    assert.deepEqual(messages.map(m => m.role), ['assistant', 'tool', 'assistant']);
    assert.equal(messages[1].text, 'Edit src/index.ts · completed');
    assert(!JSON.stringify(messages).includes('sensitive'));
  });
});
