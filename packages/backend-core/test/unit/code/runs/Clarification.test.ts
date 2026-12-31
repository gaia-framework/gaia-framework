import { finishActivity, startActivity } from '../../../../src/modules/code/domain/Activity.js';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { workspaceGroup } from '../../../../src/infrastructure/code/workspace/WorkspaceQuestion.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('Managed Code session — Clarification', function () {
  this.timeout(30000);

  let session: ReturnType<typeof managedSession>;
  let row: typeof session.row;
  let conversationHost: typeof session.conversationHost;
  let groupFixture: typeof session.groupFixture;

  beforeEach(() => {
    session = managedSession();
    ({ row, conversationHost, groupFixture } = session);
  });

  afterEach(() => rmSync(session.dir, { recursive: true, force: true }));

  const prompts = [
    { text: 'Which time zone?', options: ['Event', 'Local'] },
    { text: 'Start of the week?' },
    { text: 'Which test file?' },
  ];

  it('accepts only the current question once and skip does not launch a turn', () => {
    row.question = { id: 'one', text: 'Format?', options: ['Long', 'Short'] };
    const host = conversationHost();
    try {
      const activity = startActivity('completed-attempt');
      finishActivity(activity, 'completed');
      row.history[0].activity = activity;
      host.journal.save(row);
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
      const saved = task.history[0].activity!;
      assert.equal(saved.finishedAt, activity.finishedAt);
      assert.equal(saved.status, 'completed');
      assert.equal(saved.entries.length, 1);
      assert.equal(saved.entries[0].id, 'clarification:0');
      assert.equal(saved.entries[0].text, 'Question skipped');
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
      await tool('progress', '', 'run', 'Reading the regional calendar.');
      const entries = host.read('alice', row.id).history[0].activity!.entries;
      assert.deepEqual(entries.map((entry) => entry.kind), ['progress', 'clarification', 'progress']);
      assert.equal(entries[1].id, 'clarification:0');
      assert.equal(entries[1].text, 'Question answered');
      assert.ok(entries[0].at <= entries[1].at && entries[1].at <= entries[2].at);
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
      assert.equal(host.read('alice', row.id).history[0].activity!.entries.at(-1)?.id, 'clarification:1');

      // Repeated suggestions must not produce duplicate buttons or fail the run.
      await tool('ask', '["A","A"]');
      assert.deepEqual(host.read('alice', row.id).question?.options, ['A']);
      assert.equal(row.state, 'running');
    } finally {
      host.journal.close();
    }
  });

  it('accepts one complete ordered group and ignores replays, partial replies and unknown IDs', async () => {
    const { host, tool, job } = groupFixture();
    row.history[0].activity = startActivity('attempt');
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
      const entries = host.read('alice', row.id).history[0].activity!.entries;
      assert.deepEqual(entries.map((entry) => entry.id), ['clarification:0', 'clarification:1', 'clarification:2']);
      assert.equal(new Set(entries.map((entry) => entry.at)).size, 1);
      assert.equal(entries[1].text, 'Question skipped');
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
});
