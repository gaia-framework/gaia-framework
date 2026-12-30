import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { voiceCommand, VoiceDelegation } from '../../../../../src/infrastructure/code/speech/delegation/VoiceDelegation.js';
import { VoiceCall } from '../../../../../src/infrastructure/code/speech/VoiceCall.js';
import { needsCodeReadback } from '../../../../../src/infrastructure/code/speech/CodeSpeech.js';
import { managedSession } from '../../fixtures/ManagedSession.js';

describe('Managed Code session — Spoken Questions', function () {
  this.timeout(30000);

  let session: ReturnType<typeof managedSession>;
  let row: typeof session.row;
  let groupFixture: typeof session.groupFixture;

  beforeEach(() => {
    session = managedSession();
    ({ row, groupFixture } = session);
  });

  afterEach(() => rmSync(session.dir, { recursive: true, force: true }));

  const prompts = [
    { text: 'Which time zone?', options: ['Event', 'Local'] },
    { text: 'Start of the week?' },
    { text: 'Which test file?' },
  ];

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
});
