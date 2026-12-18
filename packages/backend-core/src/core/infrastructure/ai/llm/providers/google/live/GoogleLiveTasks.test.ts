import assert from 'node:assert/strict';
import sinon from 'sinon';
import type { ClientEvent } from '@google/genai-live-types';
import { GoogleLiveTasks, type Delivery } from './GoogleLiveTasks.js';

describe('Google Live task feedback', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function setup(duplex = true) {
    const clock = sandbox.useFakeTimers();
    const sent: { event: ClientEvent; delivery?: Delivery }[] = [];
    const ids: string[] = [];
    const tasks = new GoogleLiveTasks(duplex, (event, delivery) => sent.push({ event, delivery }), event => {
      if (event.type === 'delegation') ids.push(event.id);
    });

    function invoke(id: string, name = 'gaia_task') {
      tasks.invoke({ event_type: 'function_call', call_id: id, name }, 123);
    }

    return { tasks, invoke, sent, ids, clock };
  }

  for (const duplex of [true, false]) {
    it(`holds an unreviewed calculator request after a weather follow-up (duplex ${duplex})`, () => {
      const { tasks, invoke, sent, ids, clock } = setup(duplex);
      invoke('combined');
      tasks.context('thinking', 'Weather finished', ids[0], 'task-status:partial:weather');
      clock.tick(4_000);
      assert.equal(tasks.holdsOutput, true);
      assert.equal(sent.length, 0);

      tasks.context('commentary', 'Approve?', ids[0], 'approval:calculator');
      assert.equal(tasks.holdsOutput, false);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].delivery, 'approval:calculator');
      assert.equal(clock.countTimers(), 0);
    });

    it(`returns delayed weather failures and approval questions to their own calls (duplex ${duplex})`, () => {
      const { tasks, invoke, sent, ids, clock } = setup(duplex);
      invoke('weather');
      invoke('calculator');
      clock.tick(10_658);
      tasks.context('commentary', 'Confirm this calculation?', ids[1], 'approval:calculator');
      clock.tick(4_078);
      tasks.context('thinking', 'Internal task list', null, 'task-status:result:weather');
      tasks.context('commentary', 'No live weather access', ids[0], 'result:weather');

      const answers = sent.filter(item => item.event.event_type === 'function_result');
      assert.deepEqual(answers.map(item => item.delivery), ['approval:calculator', 'result:weather']);
      assert.deepEqual(answers.map(item => item.event.event_type === 'function_result' && item.event.call_id),
        ['calculator', 'weather']);
      assert.match(JSON.stringify(answers[1]), /No live weather access/);
      assert.doesNotMatch(JSON.stringify(answers), /Internal task list/);
      assert.equal(clock.countTimers(), 0);
    });
  }

  it('keeps the Live 1 function open until the actual result, even on long jobs', () => {
    const { invoke, clock, tasks, sent, ids } = setup(false);
    invoke('slow');
    clock.tick(5_999);
    assert.equal(sent.length, 0);
    clock.tick(174_001);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].delivery, undefined);
    assert(sent[0].event.event_type === 'input');
    assert.equal(sent[0].event.mode, 'silent');
    assert.match(JSON.stringify(sent[0].event), /pending/);
    assert.equal(tasks.holdsOutput, true);
    tasks.context('commentary', 'Complete', ids[0], 'result:task');
    assert.equal(tasks.holdsOutput, false);
    assert.equal(sent[1].delivery, 'result:task');
    assert(sent[1].event.event_type === 'function_result');
    assert.equal(sent[1].event.call_id, 'slow');
    assert.match(JSON.stringify(sent[1]), /Complete/);
  });

  it('never sends Live 1 a pending notice after a quick answer or hang-up', () => {
    const { invoke, clock, tasks, sent, ids } = setup(false);
    invoke('fast');
    tasks.context('commentary', 'Ready', ids[0], 'result:fast');
    clock.tick(7_000);
    invoke('other');
    tasks.close();
    clock.tick(7_000);
    assert.equal(sent.length, 1);
    assert.equal(clock.countTimers(), 0);
  });

  it('keeps the Duplex check open when a tentative review precedes an approval', () => {
    const { tasks, invoke, sent, ids, clock } = setup();
    tasks.context('commentary', 'Please clarify.', null, 'intake-failed:earlier');
    invoke('calculator');
    tasks.context('commentary', 'Approve?', ids[0], 'approval:calc');
    invoke('wait', 'gaia_task_status');
    clock.tick(12_000);
    assert.equal(sent.length, 1);

    tasks.context('commentary', '391', ids[0], 'result:calc');
    assert.deepEqual(sent[1].delivery, ['intake-failed:earlier', 'result:calc']);
    assert.match(JSON.stringify(sent[1].event), /391/);
    assert.equal(clock.countTimers(), 0);
    assert.equal(ids.length, 1);
  });

  it('renews a held check when another task or an interim update arrives before approval', () => {
    const { tasks, invoke, sent, ids, clock } = setup();
    invoke('weather');
    clock.tick(18_000);
    invoke('calculator');
    tasks.context('commentary', 'Approve?', ids[1], 'approval:calc');
    invoke('wait', 'gaia_task_status');
    tasks.context('commentary', 'Cloudy', ids[0], 'result:weather');
    const update = sent[2].event;
    assert(update.event_type === 'function_result');
    assert.ok(update.result && typeof update.result === 'object' && 'content' in update.result
      && 'check_again' in update.result && 'next' in update.result);
    assert.equal(update.result.content, 'Cloudy');
    assert.equal(update.result.check_again, true);
    assert.match(String(update.result.next), /gaia_task_status/);
    invoke('renew', 'gaia_task_status');
    tasks.context('commentary', 'Still reviewing', null, 'interim:review');
    clock.tick(15_000);
    assert.match(JSON.stringify(sent[3].event), /Still reviewing.*check_again.*gaia_task_status/);

    invoke('decision', 'gaia_task_status');
    tasks.context('commentary', '391', ids[1], 'result:calc');
    assert.deepEqual(sent[4].delivery, ['result:calc']);
    assert.doesNotMatch(JSON.stringify(sent[4].event), /check_again/);
    assert.equal(clock.countTimers(), 0);
  });

  it('limits Duplex filler and retires consumed status requests after handoff', () => {
    const { invoke, clock, tasks, sent, ids } = setup();
    invoke('slow');
    assert.equal(tasks.holdsOutput, true);
    clock.tick(5_000);
    assert.equal(tasks.holdsOutput, true);
    clock.tick(13_000);
    tasks.context('thinking', 'Internal', ids[0], 'task-consumed:slow');
    invoke('check', 'gaia_task_status');
    assert.match(JSON.stringify(sent[1]), /"pending":0/);
    assert.equal(tasks.holdsOutput, false);
    assert.equal(clock.countTimers(), 0);
  });

  it('does not silence the next caller turn or release filler when another task finishes', () => {
    const { invoke, clock, tasks, ids } = setup();
    invoke('one');
    clock.tick(18_100);
    assert.equal(tasks.holdsOutput, true);
    tasks.callerStarted();
    assert.equal(tasks.holdsOutput, false);
    invoke('two');
    clock.tick(4_000);
    tasks.context('commentary', 'First response', ids[0], 'result:one');
    assert.equal(tasks.holdsOutput, true);
    tasks.context('commentary', 'Second response', ids[1], 'result:two');
    assert.equal(tasks.holdsOutput, false);
  });

  it('retires the pending status waiter once a new consent call carries the answer', () => {
    const { invoke, tasks, ids, sent, clock } = setup();
    invoke('calculator');
    tasks.context('commentary', 'Ask once', ids[0], 'approval:task');
    invoke('status', 'gaia_task_status');
    invoke('consent');
    tasks.context('commentary', '391', ids[1], 'result:task');
    assert.equal(clock.countTimers(), 0);
    assert.equal(sent.length, 3);
    assert.match(JSON.stringify(sent[1]), /391/);
    assert.doesNotMatch(JSON.stringify(sent[2]), /391/);
  });

  it('hands off slow work to one read-only status check without losing the outcome or repeating work', () => {
    const { tasks, invoke, sent, ids, clock } = setup();
    invoke('slow');
    clock.tick(18_000);
    assert.match(JSON.stringify(sent[0]), /awaiting_update/);
    assert.equal(sent[0].delivery, undefined);
    invoke('status', 'gaia_task_status');
    clock.tick(8_000);
    assert.equal(sent.length, 1);
    tasks.context('commentary', 'The saved answer', ids[0], 'result:slow');
    assert.deepEqual(sent[1].delivery, ['result:slow']);
    assert.match(JSON.stringify(sent[1]), /The saved answer/);
    invoke('again', 'gaia_task_status');
    assert.doesNotMatch(JSON.stringify(sent[2]), /The saved answer/);
    assert.equal(ids.length, 1);
    assert.equal(clock.countTimers(), 0);
  });

  it('preserves exact public values and never marks an unrelated approval as resolved', () => {
    const { tasks, invoke, ids, sent } = setup();
    invoke('calculator');
    tasks.context('commentary', 'Approve?', ids[0], 'approval:calc');
    invoke('weather');
    tasks.context('commentary', 'Private report', ids[1], 'result:weather', {
      task: 'weather', speech: 'Rain, 33.82 degrees Fahrenheit.',
    });
    const answer = sent[1].event;
    assert(answer.event_type === 'function_result');
    assert.match(JSON.stringify(answer.result), /33\.82 degrees Fahrenheit.*each digit/);
    assert.doesNotMatch(JSON.stringify(answer.result), /Private report|decision is final/);
    tasks.close();
  });

  it('delivers an on-screen decision through a waiting Duplex status request only once', () => {
    const { tasks, invoke, ids, sent, clock } = setup();
    invoke('calc');
    tasks.context('commentary', 'Ask for approval', ids[0], 'approval:calc:1:request');
    assert.match(JSON.stringify(sent[0]), /approval_required/);
    invoke('wait', 'gaia_task_status');
    clock.tick(8_000);
    assert.equal(sent.length, 1);
    tasks.context('commentary', '391', ids[0], 'result:calc:1');
    assert.deepEqual(sent[1].delivery, ['result:calc:1']);
    assert.match(JSON.stringify(sent[1]), /391/);
    invoke('again', 'gaia_task_status');
    assert.doesNotMatch(JSON.stringify(sent[2]), /391|approval_required/);
    assert.equal(ids.length, 1);
    assert.equal(clock.countTimers(), 0);
  });

  it('allows the question to start before the check and stays quiet after asking', () => {
    const { tasks, invoke, clock, ids } = setup();
    invoke('calculator');
    tasks.context('commentary', 'Approve?', ids[0], 'approval:calc');
    assert.equal(tasks.holdsOutput, false);
    tasks.assistantCaption('Checking.', true);
    assert.equal(tasks.holdsOutput, false);
    tasks.assistantCaption('Do you approve');
    invoke('check', 'gaia_task_status');
    assert.equal(tasks.holdsOutput, false);
    tasks.assistantCaption(' this calculation?');
    assert.equal(tasks.holdsOutput, true);

    clock.tick(15_000);
    invoke('renew', 'gaia_task_status');
    assert.equal(tasks.holdsOutput, true);
    tasks.context('commentary', 'Denied', ids[0], 'result:calc');
    assert.equal(tasks.holdsOutput, false);
    assert.equal(ids.length, 1);
  });

  it('bounds the approval question even when Gemini starts a check very late', () => {
    const { tasks, invoke, clock, ids, sent } = setup();
    invoke('calculator');
    tasks.context('commentary', 'Approve?', ids[0], 'approval:calc');
    clock.tick(15_000);
    assert.equal(tasks.holdsOutput, true);
    invoke('late-check', 'gaia_task_status');
    assert.equal(tasks.holdsOutput, true);
    tasks.context('commentary', 'Declined', ids[0], 'result:calc');
    assert.equal(tasks.holdsOutput, false);
    assert.deepEqual(sent[1].delivery, ['result:calc']);
    assert.equal(clock.countTimers(), 0);
  });

  it('gives a new question its own window even if an existing check expires immediately', () => {
    const { tasks, invoke, clock, ids } = setup();
    invoke('calculator');
    invoke('early', 'gaia_task_status');
    clock.tick(14_998);
    tasks.context('commentary', 'Approve?', ids[0], 'approval:calc');
    clock.tick(2);
    assert.equal(tasks.holdsOutput, false);
    tasks.assistantCaption('Approve?');
    invoke('next', 'gaia_task_status');
    assert.equal(tasks.holdsOutput, true);
    tasks.close();
  });

  it('reopens a check consumed by a late approval and keeps silent during queued advisories', () => {
    const { tasks, invoke, clock, ids, sent } = setup();
    invoke('calculator');
    clock.tick(18_000);
    invoke('initial', 'gaia_task_status');
    tasks.context('commentary', 'Review the action in Activity.', ids[0], 'approval:calc');
    assert.match(JSON.stringify(sent[1].event), /Read content aloud now.*gaia_task_status in parallel/);
    assert.equal(tasks.holdsOutput, false);
    tasks.assistantCaption('Review the action in Activity.', true);
    invoke('renew', 'gaia_task_status');
    assert.equal(tasks.holdsOutput, true);
    tasks.context('commentary', 'Advisory', null, 'intake-failed:other');
    assert.equal(tasks.holdsOutput, true);
    assert.equal(sent.length, 2);

    tasks.context('commentary', 'Denied', ids[0], 'result:calc');
    assert.equal(tasks.holdsOutput, false);
    assert.deepEqual(sent[2].delivery, ['intake-failed:other', 'result:calc']);
    assert.equal(clock.countTimers(), 0);
  });

  it('stays muted when a late question arrives between status checks until it reaches Gemini', () => {
    const { tasks, invoke, clock, ids, sent } = setup();
    invoke('calculator');
    clock.tick(18_000);
    tasks.context('commentary', 'Approve?', ids[0], 'approval:calc');
    assert.equal(tasks.holdsOutput, true);
    invoke('first', 'gaia_task_status');
    assert.deepEqual(sent[1].delivery, ['approval:calc']);
    assert.equal(tasks.holdsOutput, false);
    tasks.assistantCaption('Approve?');
    invoke('renew', 'gaia_task_status');
    assert.equal(tasks.holdsOutput, true);
    tasks.context('commentary', '391', ids[0], 'result:calc');
    assert.equal(tasks.holdsOutput, false);
    assert.deepEqual(sent[2].delivery, ['result:calc']);
    assert.equal(clock.countTimers(), 0);
  });

  it('allows caller interruptions and other verified answers during Duplex approval', () => {
    const { tasks, invoke, ids } = setup();
    invoke('weather');
    invoke('calculator');
    tasks.context('commentary', 'Approve?', ids[1], 'approval:calc');
    invoke('check', 'gaia_task_status');
    tasks.assistantCaption('Approve？');
    assert.equal(tasks.holdsOutput, true);
    tasks.context('commentary', 'Cloudy', ids[0], 'result:wx');
    assert.equal(tasks.holdsOutput, false);

    tasks.context('commentary', 'Approve?', null, 'approval:another');
    tasks.assistantCaption('Approve?');
    assert.equal(tasks.holdsOutput, true);
    tasks.callerStarted();
    assert.equal(tasks.holdsOutput, true);
    tasks.close();
  });

  it('can deliver a decision after 22 seconds without waiting for the model to request a second check', () => {
    const { tasks, invoke, ids, sent, clock } = setup();
    invoke('calculator');
    tasks.context('commentary', 'Approve?', ids[0], 'approval:calc');
    invoke('wait', 'gaia_task_status');
    tasks.assistantCaption('Approve?', true);
    clock.tick(22_000);
    assert.equal(sent.length, 1);
    assert.equal(tasks.holdsOutput, true);

    tasks.context('commentary', 'Denied', ids[0], 'result:calc');
    assert.deepEqual(sent[1].delivery, ['result:calc']);
    assert.equal(tasks.holdsOutput, false);
    assert.equal(clock.countTimers(), 0);
  });

  it('renews silent status checks until a late UI decision reaches the native voice', () => {
    const { tasks, invoke, ids, sent, clock } = setup();
    invoke('calculator');
    tasks.context('commentary', 'private approval details', ids[0], 'approval:calc:1', {
      task: 'private-task-id', speech: 'Do you approve multiplying 17 and 23?',
    });
    assert.match(JSON.stringify(sent[0]), /Do you approve multiplying 17 and 23/);
    const approval = sent[0].event;
    assert(approval.event_type === 'function_result');
    assert.deepEqual(approval.result, {
      status: 'approval_required',
      kind: 'commentary',
      content: 'Do you approve multiplying 17 and 23?',
      next: 'Read content aloud now, word for word. Call gaia_task_status in parallel. Then listen silently.',
    });

    for (let index = 1; index <= 3; index++) {
      invoke('check' + index, 'gaia_task_status');
      clock.tick(44_999);
      assert.equal(sent.length, index);
      clock.tick(1);
      const event = sent[index].event;
      assert(event.event_type === 'function_result');
      assert.equal(event.call_id, 'check' + index);
      assert.match(JSON.stringify(event.result), /awaiting_update.*gaia_task_status/);
      assert.equal(sent[index].delivery, undefined);
    }

    invoke('final', 'gaia_task_status');
    tasks.context('commentary', 'private result details', ids[0], 'result:calc:1', {
      task: 'private-task-id', speech: 'The result is 391.',
    });
    const reply = sent.at(-1)!;
    assert(reply.event.event_type === 'function_result');
    assert.equal(reply.event.call_id, 'final');
    assert.equal(reply.event.name, 'gaia_task_status');
    assert.match(JSON.stringify(reply.event.result), /finished/);
    assert.match(JSON.stringify(reply.event.result), /The result is 391/);
    assert.doesNotMatch(JSON.stringify(sent), /private|GAIA speaks/);
    assert.deepEqual(reply.delivery, ['result:calc:1']);
    assert.equal(clock.countTimers(), 0);
    assert.equal(ids.length, 1);
  });

  it('keeps a parallel check from suppressing an unspoken question or repeating a spoken question', () => {
    const { tasks, invoke, sent, ids, clock } = setup();
    tasks.context('commentary', 'Repeat that.', null, 'intake-failed:continuation:old');
    invoke('calculator');
    tasks.context('commentary', 'Private details', ids[0], 'approval:calc', {
      task: 'calc', speech: 'Do you approve multiplying 19 by 23?'
    });
    invoke('waiting', 'gaia_task_status');
    invoke('duplicate', 'gaia_task_status');
    assert.match(JSON.stringify(sent[1].event), /already_waiting/);
    assert.doesNotMatch(JSON.stringify(sent[1]), /Do you approve|Private|Repeat that|check_again/);
    assert.equal(sent[1].delivery, undefined);
    tasks.assistantCaption('Do you approve multiplying 19 by 23?', true);
    invoke('later', 'gaia_task_status');
    assert.doesNotMatch(JSON.stringify(sent[2]), /Do you approve|check_again/);
    assert.equal(tasks.holdsOutput, true);
    tasks.context('commentary', 'Denied', ids[0], 'result:calc');
    assert.deepEqual(sent[3].delivery, ['result:calc']);
    assert.match(JSON.stringify(sent[3].event), /decision is final/);
    assert.equal(ids.length, 1);
    assert.equal(clock.countTimers(), 0);
  });

  it('keeps a duplicate status check from spawning another renewal or repeating the result', () => {
    const { tasks, invoke, sent, ids, clock } = setup();
    invoke('weather');
    clock.tick(18_000);
    invoke('first', 'gaia_task_status');
    invoke('second', 'gaia_task_status');
    assert.match(JSON.stringify(sent[1]), /no_update/);
    assert.equal(clock.countTimers(), 1);
    tasks.context('commentary', 'Clear skies', ids[0], 'result:wx');
    assert.equal(clock.countTimers(), 0);
    const event = sent[2].event;
    assert(event.event_type === 'function_result');
    assert.equal(event.call_id, 'first');
    assert.deepEqual(sent[2].delivery, ['result:wx']);
    assert.equal(ids.length, 1);
  });

  it('returns the approval question immediately without requesting two background checks', () => {
    const { tasks, invoke, sent, ids, clock } = setup();
    invoke('calculator');
    invoke('early', 'gaia_task_status');
    tasks.context('commentary', 'Approve?', ids[0], 'approval:calc');

    assert.equal(sent.length, 1);
    assert(sent[0].event.event_type === 'function_result');
    assert.deepEqual(sent[0].event.result, { status: 'approval_required', kind: 'commentary', content: 'Approve?' });
    assert.equal(clock.countTimers(), 1);

    tasks.context('commentary', 'Denied', ids[0], 'result:calc');
    assert.deepEqual(sent[1].delivery, ['result:calc']);
    assert.equal(clock.countTimers(), 0);
    assert.equal(ids.length, 1);
  });

  it('keeps queued answers separate from another task timing out', () => {
    const { tasks, invoke, sent, clock } = setup();
    invoke('long');
    tasks.context('commentary', 'First answer', null, 'result:one');
    tasks.context('commentary', 'Second answer', null, 'result:two');
    clock.tick(18_000);
    assert.match(JSON.stringify(sent[0]), /awaiting_update/);
    assert.doesNotMatch(JSON.stringify(sent[0]), /answer/);
    invoke('check', 'gaia_task_status');
    assert.deepEqual(sent[1].delivery, ['result:one', 'result:two']);
    assert.doesNotMatch(JSON.stringify(sent[1]), /no_update/);
  });

  it('delivers the public result when GAIA recognizes a spoken follow-up as a status check', () => {
    const { tasks, invoke, ids, sent, clock } = setup();
    tasks.context('commentary', 'No weather access', null, 'result:weather:1');
    invoke('followup');
    tasks.context('thinking', 'Private task details', ids[0], 'task-status:followup');
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].delivery, ['result:weather:1']);
    assert.match(JSON.stringify(sent[0]), /No weather access/);
    assert.doesNotMatch(JSON.stringify(sent[0]), /Private task details/);
    assert.equal(clock.countTimers(), 0);
  });

  for (const early of [true, false]) {
    it(`completes the late consent call once whether the result arrived first or not (early ${early})`, () => {
      const { tasks, invoke, ids, sent, clock } = setup();
      invoke('calc');
      tasks.context('commentary', 'Ask the user', ids[0], 'approval:calc:1:req');
      const finish = () => tasks.context('commentary', '391', ids[0], 'result:calc:1');
      if (early) finish();
      invoke('yes');
      tasks.context('thinking', 'Internal', ids[1], 'task-consumed:yes');
      if (!early) finish();
      clock.tick(30_000);

      assert.equal(sent.length, 2);
      assert.deepEqual(sent[1].delivery, ['result:calc:1']);
      const event = sent[1].event;
      assert(event.event_type === 'function_result');
      assert.equal(event.call_id, 'yes');
      assert.equal(event.name, 'gaia_task');
      assert.match(JSON.stringify(event.result), /391/);
      assert.doesNotMatch(JSON.stringify(event.result), /Internal|awaiting_update/);
    });
  }

  it('suppresses stale commentary until a queued UI result is delivered or the caller speaks', () => {
    const { tasks, invoke, sent, ids } = setup();
    invoke('calculator');
    tasks.context('commentary', 'Do you approve?', ids[0], 'approval:calc:1');
    assert.equal(tasks.holdsOutput, false);
    tasks.context('commentary', 'Declined', ids[0], 'result:calc:1');
    assert.equal(tasks.holdsOutput, true);
    assert.equal(sent.length, 1);

    invoke('late-status', 'gaia_task_status');
    assert.equal(tasks.holdsOutput, false);
    assert.match(JSON.stringify(sent[1]), /Declined/);
    assert.doesNotMatch(JSON.stringify(sent[1]), /approve/);

    tasks.context('commentary', 'Another answer', null, 'result:other');
    assert.equal(tasks.holdsOutput, true);
    tasks.callerStarted();
    assert.equal(tasks.holdsOutput, false);
    invoke('follow-up', 'gaia_task_status');
    assert.match(JSON.stringify(sent[2]), /Another answer/);
    assert.equal(ids.length, 1);
  });

  it('requires the complete answer and a transcript stop before holding repeats', () => {
    const { tasks, invoke, ids } = setup();
    invoke('weather');
    tasks.context('commentary', 'It is -3.5 degrees. Bring a coat.', ids[0], 'result:wx');
    tasks.assistantCaption('It is -3.5 degrees.', true);
    assert.equal(tasks.holdsOutput, false);
    tasks.assistantCaption('Bring a coat.');
    assert.equal(tasks.holdsOutput, false);
    tasks.assistantCaption('', true);
    assert.equal(tasks.holdsOutput, true);
    invoke('status', 'gaia_task_status');
    assert.equal(tasks.holdsOutput, true);
    tasks.context('commentary', '391', null, 'result:calc');
    invoke('next', 'gaia_task_status');
    assert.equal(tasks.holdsOutput, false);
    tasks.assistantCaption('The result is 1391.', true);
    assert.equal(tasks.holdsOutput, false);
    tasks.assistantCaption('The result is 391.', true);
    assert.equal(tasks.holdsOutput, true);
    tasks.callerStarted();
    assert.equal(tasks.holdsOutput, false);
  });

  it('ignores trailing punctuation in captions while preserving the decimal point', () => {
    const { tasks, invoke, ids } = setup();
    invoke('weather');
    tasks.context('commentary', 'It is 3.5 degrees.', ids[0], 'result:wx');

    tasks.assistantCaption('It is 35 degrees!', true);
    assert.equal(tasks.holdsOutput, false);
    tasks.assistantCaption('It is 3.5 degrees！？', true);
    assert.equal(tasks.holdsOutput, true);
  });

  it('removes a queued question when Activity resolves it before the next status request', () => {
    const { tasks, invoke, sent } = setup();
    tasks.context('commentary', 'Ask for approval', null, 'approval:calc:1:request');
    tasks.context('commentary', 'Rejected', null, 'result:calc:1');
    invoke('check', 'gaia_task_status');
    assert.deepEqual(sent[0].delivery, ['result:calc:1']);
    assert.doesNotMatch(JSON.stringify(sent[0]), /approval_required/);
  });

  it('drops timers on close, including a pending status check', () => {
    const { tasks, invoke, sent, clock } = setup();
    invoke('slow');
    clock.tick(18_000);
    invoke('new');
    invoke('status', 'gaia_task_status');
    tasks.close();
    assert.equal(clock.countTimers(), 0);
    clock.tick(60_000);
    assert.equal(sent.length, 1);
  });

  it('only sends the public confirmation when a tool commits an exact receipt', () => {
    const { tasks, invoke, ids, sent } = setup();
    invoke('receipt');
    tasks.context('receipt', JSON.stringify({ resourceId: 'private-key', revision: 2, confirmation: 'Saved two items.' }),
      ids[0], 'result:receipt');
    assert.match(JSON.stringify(sent), /Saved two items/);
    assert.doesNotMatch(JSON.stringify(sent), /private-key/);
  });

  it('supersedes a tentative Live 1 repeat prompt when the caller changes tasks during readback', () => {
    const { tasks, invoke, sent, clock, ids } = setup(false);
    tasks.context('commentary', 'Please repeat.', null, 'intake-failed:continuation:earlier');
    clock.tick(600);
    invoke('calculator');
    tasks.context('commentary', 'Approve?', ids[0], 'approval:calc');
    clock.tick(3_000);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].delivery, 'approval:calc');
  });

  it('ignores a stale continuation from an answered function during a fresh Live 1 request', () => {
    const { tasks, invoke, sent, clock, ids } = setup(false);
    invoke('weather');
    tasks.context('commentary', 'Clear.', ids[0], 'result:weather');

    invoke('calculator');
    tasks.context('commentary', 'Please repeat.', ids[0], 'intake-failed:continuation:weather');
    clock.tick(3_000);
    assert.equal(sent.length, 1);
    assert.equal(tasks.holdsOutput, true);

    tasks.context('commentary', 'Approve?', ids[1], 'approval:calc');
    assert.deepEqual(sent.map(item => item.delivery), ['result:weather', 'approval:calc']);
  });

  it('answers an open Live 1 function when its own continuation needs clarification', () => {
    const { tasks, invoke, sent, ids } = setup(false);
    invoke('weather');
    tasks.context('commentary', 'Please repeat.', ids[0], 'intake-failed:continuation:weather');
    assert.equal(sent[0].delivery, 'intake-failed:continuation:weather');
    assert.equal(tasks.holdsOutput, false);
  });

  it('speaks an unresolved clarification while keeping pauses immediate and clearing timers on close', () => {
    const { tasks, sent, clock } = setup(false);
    tasks.context('commentary', 'Please repeat.', null, 'intake-failed:continuation:earlier');
    clock.tick(2_000);
    assert.equal(sent[0].delivery, 'intake-failed:continuation:earlier');
    tasks.context('commentary', 'The task is paused.', null, 'intake-failed:paused');
    assert.equal(sent[1].delivery, 'intake-failed:paused');
    tasks.context('commentary', 'Please repeat.', null, 'intake-failed:continuation:other');
    tasks.close();
    assert.equal(clock.countTimers(), 0);
  });

  it('never tells Live 1 to read approval directions verbatim after an unrelated or completed call', () => {
    const { tasks, sent } = setup(false);
    tasks.context('commentary', 'Open Activity to review', null, 'approval:task');
    assert.match(JSON.stringify(sent), /approval_required/);
    assert.doesNotMatch(JSON.stringify(sent), /aloud exactly once/);
  });
});
