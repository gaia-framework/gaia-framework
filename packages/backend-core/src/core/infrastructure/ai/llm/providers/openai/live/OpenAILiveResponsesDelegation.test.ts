import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { OpenAILiveResponsesDelegation } from './OpenAILiveResponsesDelegation.js';

function fixture(useVoiceTask = false, receiptOwned = false, model = 'test') {
  const handoffs: Array<[string, number]> = [];
  const pending: boolean[] = [];
  const sent: unknown[] = [];
  let executed = 0;
  let failures = 0;
  let finish = (_receipt: string) => { };
  const bridge = new OpenAILiveResponsesDelegation({
    model, instructions: '', functions: [{ name: 'edit', description: 'Edit the cart' }],
    voiceTaskFunctions: receiptOwned ? ['edit'] : [],
    resolveCall: (_call, _signal, requestVoiceTask) => {
      if (useVoiceTask) {
        requestVoiceTask();
        requestVoiceTask();
      }
      executed++;
      return new Promise(resolve => { finish = resolve; });
    }
  }, command => sent.push(command), () => { failures++; }, (id, offset) => {
    handoffs.push([id, offset]);
  }, active => pending.push(active));

  function round(id: string, name = 'edit', status = 'completed') {
    const feed = (event: object) => bridge.handle({ type: 'response.event', delegation_id: id, event });
    feed({ type: 'response.created', response: { id } });
    const item = { type: 'function_call', name, call_id: id, arguments: '{}' };
    feed({ type: 'response.output_item.done', item });
    feed({ type: 'response.output_item.done', item });
    const terminal = { type: 'response.' + status, response: { id, status } };
    feed(terminal);
    feed(terminal);
  }

  function start(id: string) {
    bridge.handle({ type: 'session.delegation.created', delegation: { id }, offset_ms: 420 });
  }

  return { bridge, handoffs, pending, sent, start, round, executed: () => executed, failures: () => failures, finish: () => finish('receipt') };
}

describe('OpenAI Live Responses delegation', () => {
  it('asks the hosted planner to propose clear requests and leaves approval to GAIA only for voice-owned tools', () => {
    const { responses } = fixture(false, true).bridge.config();

    assert.match(responses.instructions ?? '', /propose the matching function immediately/);
    assert.match(responses.instructions ?? '', /GAIA will ask for any required approval before execution/);
    assert.match(responses.instructions ?? '', /clarify first/);
    assert.equal(fixture().bridge.config().responses.instructions, '');
  });

  it('does not dispatch a spoken permission question as a tool proposal', () => {
    const { bridge, handoffs, executed, failures } = fixture(false, true);
    const feed = (event: object) => bridge.handle({ type: 'response.event', delegation_id: 'order', event });

    bridge.handle({ type: 'session.delegation.created', delegation: { id: 'order' }, offset_ms: 420 });
    feed({ type: 'response.created', response: { id: 'reply' } });
    feed({
      type: 'response.output_item.done',
      item: { type: 'message', content: [{ type: 'output_text', text: 'May I edit the cart?' }] }
    });
    feed({ type: 'response.completed', response: { id: 'reply', status: 'completed' } });

    assert.deepEqual(handoffs, []);
    assert.equal(executed(), 0);
    assert.equal(failures(), 0);
  });

  it('preserves custom approval instructions for a mixed function catalog', () => {
    const bridge = new OpenAILiveResponsesDelegation({
      model: 'test',
      instructions: 'Ask before calling the external service.',
      functions: [{ name: 'edit', description: 'Edit' }, { name: 'external', description: 'External' }],
      voiceTaskFunctions: ['edit'],
      resolveCall: async () => 'result'
    }, () => assert.fail(), () => assert.fail(), () => assert.fail());

    const instructions = bridge.config().responses.instructions ?? '';
    assert.match(instructions, /Ask before calling the external service/);
    assert.match(instructions, /handled_by_gaia/);
    assert.doesNotMatch(instructions, /GAIA will ask/);
  });

  it('defers correction review only while a follow-up is being planned', async () => {
    const test = fixture(false, true);
    test.start('first');
    test.round('first');
    test.bridge.observeCommentary('responses:first', 'Saved', 'result:first');
    await setImmediate();
    assert.deepEqual(test.pending, []);

    test.start('next');
    test.start('next');
    assert.deepEqual(test.pending, [true]);
    test.round('next');
    assert.deepEqual(test.handoffs, [['responses:first', 420], ['responses:next', 420]]);
    assert.deepEqual(test.pending, [true, false]);
    test.start('next');
    test.bridge.close();
    assert.deepEqual(test.pending, [true, false]);
  });

  it('resumes correction review after overlapping decisions, including a text-only answer', () => {
    const test = fixture(false, true);
    test.start('first');
    test.round('first');
    for (const status of ['cancelled', 'failed', 'incomplete', 'completed']) test.start(status);
    for (const status of ['cancelled', 'failed', 'incomplete']) test.round(status, 'edit', status);
    assert.deepEqual(test.pending, [true]);

    const feed = (event: object) => test.bridge.handle({ type: 'response.event', delegation_id: 'completed', event });
    feed({ type: 'response.created', response: { id: 'text' } });
    feed({ type: 'response.output_item.done', item: { type: 'message' } });
    feed({ type: 'response.completed', response: { id: 'text', status: 'completed' } });
    assert.deepEqual(test.pending, [true, false]);
    assert.deepEqual(test.handoffs, [['responses:first', 420]]);
    assert.equal(test.failures(), 0);

    test.start('interrupted');
    test.bridge.close();
    test.start('late');
    assert.deepEqual(test.pending, [true, false, true, false]);
  });

  it('includes caller audio only when explicitly enabled with the qualified audio model', () => {
    const { bridge } = fixture(false, false, 'gpt-6.3-astra');
    assert.ok(!('include_input_audio' in bridge.config().responses));
    assert.ok(!('include_input_audio' in fixture().bridge.config(true).responses));
    assert.equal(Reflect.get(bridge.config(true).responses, 'include_input_audio'), true);
  });

  it('uses the correlated GAIA result for receipt-owned actions and ignores proposed arguments', async () => {
    const test = fixture(false, true);
    test.bridge.handle({ type: 'session.delegation.created', delegation: { id: 'order' }, offset_ms: 420 });
    test.round('order');
    assert.deepEqual(test.handoffs, [['responses:order', 420]]);
    assert.equal(test.executed(), 0);
    test.bridge.observeCommentary(null, 'Unrelated status', 'result:other');
    test.bridge.observeCommentary('responses:previous', 'Old receipt', 'result:older');
    test.bridge.observeCommentary('responses:order', 'Progress', 'progress:order');
    await setImmediate();
    assert.deepEqual(test.sent, []);

    test.bridge.observeCommentary('responses:order', 'Six tacos, one without cheese.', 'result:order:1');
    await setImmediate();
    const commands = test.sent as Array<{ type: string; item?: { call_id: string; output: string } }>;
    assert.equal(commands.length, 2);
    assert.equal(commands[0].item?.call_id, 'order');
    assert.deepEqual(JSON.parse(commands[0].item!.output), { source: 'gaia_voice_task', status: 'handled_by_gaia', result: 'Six tacos, one without cheese.' });
    assert.equal(commands[1].type, 'response.create');

    test.bridge.observeCommentary(null, 'Seven tacos, one without cheese.', 'result:correction:1');
    test.bridge.observeCommentary(null, 'Seven tacos, one without cheese.', 'result:correction:1');
    assert.equal(commands.length, 3);
    assert.deepEqual(test.sent[2], {type: 'response.item.create', event_id: 'gaia-responses-context-2',
      item: { type: 'message', role: 'assistant', content: JSON.stringify({ source: 'gaia_voice_task', result: 'Seven tacos, one without cheese.' }) }});

  });

  it('waits for the hosted round to finish before handing off a receipt-owned action', () => {
    for (const status of ['completed', 'cancelled', 'failed', 'incomplete']) {
      const test = fixture(false, true);
      const feed = (event: object) => test.bridge.handle({ type: 'response.event', delegation_id: 'order', event });
      test.bridge.handle({ type: 'session.delegation.created', delegation: { id: 'order' }, offset_ms: 420 });
      feed({ type: 'response.created', response: { id: 'round' } });
      feed({ type: 'response.function_call_arguments.done', arguments: '{}', call_id: 'edit-1' });
      feed({ type: 'response.output_item.done', item: { type: 'function_call', name: 'edit', call_id: 'edit-1', arguments: '{}' } });
      assert.deepEqual(test.handoffs, []);

      const terminal = { type: 'response.' + status, response: { id: 'round', status } };
      feed(terminal);
      feed(terminal);
      assert.deepEqual(test.handoffs, status === 'completed' ? [['responses:order', 420]] : []);
      assert.equal(test.executed(), 0);
      test.bridge.close();
    }
  });

  it('keeps an outstanding approval eligible for a hosted continuation', async () => {
    const test = fixture(false, true);
    test.bridge.handle({ type: 'session.delegation.created', delegation: { id: 'checkout' }, offset_ms: 400 });
    test.round('checkout');
    test.bridge.observeCommentary('responses:checkout', 'Confirm checkout?', 'approval:checkout:1');
    await setImmediate();
    assert.deepEqual(test.sent.map(event => (event as { type: string }).type), ['response.item.create', 'response.create']);
    const output = test.sent[0] as { item: { output: string } };
    assert.deepEqual(JSON.parse(output.item.output), { source: 'gaia_voice_task', result: 'Confirm checkout?' });
    assert.equal(test.executed(), 0);
    test.bridge.close();
  });

  it('releases a reviewed handoff before the next request and ignores late settlements', async () => {
    const test = fixture(false, true);
    const start = (id: string) => {
      test.bridge.handle({ type: 'session.delegation.created', delegation: { id }, offset_ms: 500 });
      test.round(id);
    };

    start('first');
    assert.equal(test.bridge.consumeReviewedCall('responses:first', 'progress:first'), false);
    assert.equal(test.bridge.consumeReviewedCall(null, 'task-consumed:first'), false);
    test.bridge.consumeReviewedCall('responses:other', 'task-consumed:other');
    await setImmediate();
    assert.deepEqual(test.sent, []);

    test.bridge.consumeReviewedCall('responses:first', 'task-consumed:first');
    await setImmediate();
    start('next');
    test.bridge.consumeReviewedCall('responses:first', 'task-consumed:first');
    await setImmediate();
    assert.equal(test.sent.length, 2);

    test.bridge.observeCommentary('responses:next', 'Verified receipt', 'result:next');
    await setImmediate();
    const commands = test.sent as Array<{ type: string; item?: { call_id: string; output: string } }>;
    assert.deepEqual(commands.map(command => command.item?.call_id ?? command.type),
      ['first', 'response.create', 'next', 'response.create']);
    assert.equal(JSON.parse(commands[0].item!.output).status, 'handled_by_gaia');
    assert.equal(JSON.parse(commands[2].item!.output).result, 'Verified receipt');
    assert.equal(test.executed(), 0);
    assert.equal(test.failures(), 0);
    test.bridge.close();
  });

  it('settles only the matching hosted call when GAIA asks an intake question', async () => {
    const test = fixture(false, true);
    test.bridge.handle({ type: 'session.delegation.created', delegation: { id: 'order' }, offset_ms: 500 });
    test.round('order');

    test.bridge.observeCommentary(null, 'Unrelated question', 'intake-clarification:unbound');
    test.bridge.observeCommentary('responses:other', 'Wrong handoff', 'intake-clarification:other');
    await setImmediate();
    assert.deepEqual(test.sent, []);

    const question = 'Which item should I change?';
    test.bridge.observeCommentary('responses:order', question, 'intake-clarification:order');
    await setImmediate();
    test.bridge.observeCommentary('responses:order', question, 'intake-clarification:order');
    test.bridge.observeCommentary('responses:order', 'Late question', 'intake-clarification:late');

    const [output, resume] = test.sent as Array<{ type: string; item?: { call_id: string; output: string } }>;
    assert.equal(test.sent.length, 2);
    assert.equal(output.item?.call_id, 'order');
    assert.deepEqual(JSON.parse(output.item!.output), {
      source: 'gaia_voice_task', status: 'handled_by_gaia', result: question
    });
    assert.equal(resume.type, 'response.create');
    assert.equal(test.executed(), 0);
    assert.equal(test.failures(), 0);
    test.bridge.close();
  });

  it('settles a declined approval on its own hosted call without a second announcement', async () => {
    const test = fixture(false, true);
    test.bridge.handle({ type: 'session.delegation.created', delegation: { id: 'consent' }, offset_ms: 700 });
    test.round('consent');
    test.bridge.observeCommentary(null, 'Declined', 'decision:other');
    assert.deepEqual(test.sent, []);

    test.bridge.observeCommentary('responses:consent', 'Your rejection was recorded.', 'decision:current');
    await setImmediate();

    const [output, resume] = test.sent as Array<{ type: string; item?: { call_id: string; output: string } }>;
    assert.equal(output.item?.call_id, 'consent');
    assert.equal(JSON.parse(output.item!.output).status, 'handled_by_gaia');
    assert.equal(resume.type, 'response.create');
    test.bridge.close();
  });

  it('discards an interrupted receipt without resuming the hosted round', async () => {
    const test = fixture(false, true);
    test.bridge.handle({ type: 'session.delegation.created', delegation: { id: 'first' }, offset_ms: 100 });
    test.round('first');
    test.bridge.close();
    test.bridge.observeCommentary('responses:first', 'Late receipt', 'result:first:1');
    await setImmediate();
    assert.deepEqual(test.sent, []);
    assert.equal(test.executed(), 0);
  });

  it('binds a guarded call to one native voice handoff with its original offset', async () => {
    const test = fixture(true);
    test.bridge.handle({ type: 'session.delegation.created', delegation: { id: 'turn' }, offset_ms: 720 });
    test.round('turn');
    assert.deepEqual(test.handoffs, [['gaia-hosted:turn', 720]]);
    test.finish();
    await setImmediate();
    assert.equal(test.failures(), 0);
  });

  it('rejects a voice handoff without a matching hosted delegation', async () => {
    const test = fixture(true);
    test.round('unbound');
    await setImmediate();
    assert.deepEqual(test.handoffs, []);
    assert.equal(test.failures(), 1);
  });

  it('executes a completed proposal once and resumes with its exact call ID', async () => {
    const test = fixture();
    test.round('one');
    assert.equal(test.executed(), 1);
    assert.deepEqual(test.sent, []);
    test.finish();
    await setImmediate();
    assert.deepEqual(test.sent, [
      { type: 'response.item.create', event_id: 'gaia-responses-output-1', item: { type: 'function_call_output', call_id: 'one', output: 'receipt' } },
      { type: 'response.create', event_id: 'gaia-responses-resume-1' }
    ]);
  });

  it('fails a rejected continuation and refuses uncorrelated tool calls', async () => {
    const rejected = fixture();
    rejected.bridge.handle({ type: 'error', error: { code: 'invalid_request', client_event_id: 'gaia-responses-resume-1' } });
    assert.equal(rejected.failures(), 1);

    const unknown = fixture();
    unknown.bridge.handle({ type: 'response.event', event: { type: 'response.completed', response: { id: 'unbound' } } });
    assert.equal(unknown.failures(), 0);
    unknown.bridge.handle({ type: 'response.event', event: {
      type: 'response.output_item.done', item: { type: 'function_call' }
    } });
    assert.equal(unknown.failures(), 1);
    assert.equal(unknown.executed(), 0);
  });

  it('discards cancelled rounds and rejects tools outside the selected catalog', async () => {
    const test = fixture();
    test.round('one', 'edit', 'cancelled');
    test.round('two', 'unavailable');
    await setImmediate();
    assert.equal(test.executed(), 0);
    assert.equal(test.failures(), 1);
  });

  it('does not forward a late receipt or start a second execution on overlap', async () => {
    const test = fixture();
    test.round('one');
    test.round('two');
    await setImmediate();
    test.finish();
    await setImmediate();
    assert.equal(test.executed(), 1);
    assert.equal(test.failures(), 1);
    assert.deepEqual(test.sent, []);
  });
});
