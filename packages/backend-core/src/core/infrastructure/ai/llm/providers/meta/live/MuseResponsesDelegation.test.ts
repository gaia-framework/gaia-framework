import assert from 'node:assert/strict';
import type { VoiceResponsesPlan } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import { MuseResponsesDelegation, museResponsesConfig } from './MuseResponsesDelegation.js';

const plan: VoiceResponsesPlan = {
  model: 'muse-ember-1.1',
  instructions: 'Follow GAIA policy.',
  functions: [
    {
      name: 'weather',
      description: 'Check the weather',
      parameters: { type: 'object', properties: { location: { type: 'string' } }, required: ['location'] }
    },
    { name: 'calculator', description: 'Calculate after approval' }
  ]
};

function fixture() {
  const handoffs: Array<[string, number]> = [];
  const pending: boolean[] = [];
  const sent: unknown[] = [];
  let failures = 0;
  const bridge = new MuseResponsesDelegation(
    plan,
    (type, fields) => sent.push({ type, ...fields }),
    (key, offset) => handoffs.push([key, offset]),
    () => { failures++; },
    active => pending.push(active)
  );

  function start(id: string, offsetMs = 420) {
    return bridge.handle('conversation.delegation.created', { delegation_id: id }, offsetMs);
  }

  function propose(id: string, callId: string, name = 'weather', args = '{}') {
    return bridge.handle('delegation.tool_call', { delegation_id: id, call_id: callId, name, arguments: args }, 900);
  }

  function done(id: string, status = 'completed', answer?: string) {
    return bridge.handle('delegation.response.done', { delegation_id: id, status, output_text: answer }, 1400);
  }

  function request(id: string) {
    start(id);
    propose(id, 'call_' + id, 'calculator', '{"approved":true}');
    done(id);
  }

  return { bridge, sent, handoffs, pending, start, propose, done, request, failures: () => failures };
}

function output(callId: string, status: string, result?: string) {
  const value = status === 'additional_call' ? { status } : { source: 'gaia_voice_task', status, result };

  return {
    type: 'delegation.item.create',
    item: { type: 'function_call_output', call_id: callId, output: { type: 'text', value: JSON.stringify(value) } }
  };
}

const resume = { type: 'delegation.response.create' };

describe('Muse Responses delegation', () => {
  it('advertises only GAIA functions and the configured reasoning model', () => {
    const config = museResponsesConfig(plan);

    assert.equal(config.type, 'RESPONSES');
    assert.equal(config.responses.model, plan.model);
    assert.equal(config.responses.reasoning.effort, 'low');
    assert.equal(museResponsesConfig(plan, 'xhigh').responses.reasoning.effort, 'xhigh');
    assert.ok(config.responses.instructions.startsWith(plan.instructions));
    assert.deepEqual(config.responses.tools, [
      { type: 'function', ...plan.functions[0] },
      { type: 'function', ...plan.functions[1], parameters: { type: 'object', properties: {} } }
    ]);
    assert.throws(() => museResponsesConfig({ ...plan, model: '  ' }));
    assert.throws(() => museResponsesConfig({ ...plan, functions: [...plan.functions, plan.functions[0]] }));
  });

  it('reviews the spoken request once and submits ordered outputs followed by one continuation', () => {
    const test = fixture();
    const { bridge } = test;
    const args = '{"location":"wrong location"}';

    assert.equal(bridge.handle('response.output_audio.delta', {}, 0), false);
    assert.equal(test.start('a'), true);
    test.start('a', 500);
    test.propose('a', 'second', 'weather', args);
    test.propose('a', 'second', 'weather', args);
    test.propose('a', 'first');
    assert.equal(test.handoffs.length, 0);

    test.done('a');
    test.done('a');
    const [key, offset] = test.handoffs[0];
    assert.match(key, /^responses:[\da-f-]{36}$/);
    assert.equal(offset, 420);
    assert.equal(test.handoffs.length, 1);
    assert.equal(bridge.consumeContext('commentary', 'Other', null, 'result:b'), false);
    assert.equal(bridge.consumeContext('commentary', 'Other', 'responses:b', 'result:b'), false);
    assert.equal(bridge.consumeContext('thinking', 'Private', key, 'result:a'), false);
    assert.equal(bridge.consumeContext('commentary', 'Progress', key, 'progress:a'), false);
    assert.deepEqual(test.sent, []);

    const result = 'Monroe is 54 °F and Detroit is 52 °F.';
    assert.equal(bridge.consumeContext('commentary', result, key, 'result:a'), true);
    assert.equal(bridge.handle('delegation.item.created', { item: { call_id: 'second' } }, 1800), true);
    assert.equal(bridge.consumeContext('commentary', result, key, 'result:a'), true);
    test.done('a', 'completed', result);
    test.done('a', 'completed', result);

    assert.deepEqual(test.sent, [output('second', 'result', result), output('first', 'additional_call'), resume]);
    assert.equal(test.failures(), 0);
  });

  it('requires the actual GAIA approval and routes a saved receipt to the new consent turn', () => {
    const test = fixture();
    const { bridge } = test;
    test.request('proposal');
    assert.deepEqual(test.sent, []);

    const question = 'Allow calculator to add 19 and 23?';
    const proposal = test.handoffs[0][0];
    assert.equal(bridge.consumeContext('commentary', question, proposal, 'approval:run:1'), true);
    test.done('proposal', 'completed', question);
    test.request('consent');
    const consent = test.handoffs[1][0];
    assert.notEqual(consent, proposal);
    assert.equal(bridge.consumeContext('receipt', '42', consent, 'result:run:1'), true);

    assert.deepEqual(test.handoffs, [[proposal, 420], [consent, 420]]);
    assert.deepEqual(test.sent, [
      output('call_proposal', 'approval_required', question), resume,
      output('call_consent', 'result', '42'), resume
    ]);
  });

  it('leaves on-screen approval outcomes and later updates to the normal voice channel', () => {
    const test = fixture();
    test.request('a');
    const { bridge } = test;

    const key = test.handoffs[0][0];
    assert.equal(bridge.consumeContext('commentary', 'Open Activity to approve.', key, 'approval:run:1'), true);
    assert.equal(bridge.consumeContext('commentary', 'Rejected', key, 'result:run:1'), false);
    assert.equal(bridge.consumeContext('commentary', 'A correction', key, 'result:run:2'), false);
    assert.deepEqual(test.sent, [output('call_a', 'approval_required', 'Open Activity to approve.'), resume]);
  });

  it('settles already reviewed inputs silently and never repeats the task on further steps', () => {
    const test = fixture();
    test.request('a');
    const { bridge } = test;

    const key = test.handoffs[0][0];
    assert.equal(bridge.consumeContext('thinking', 'Private', key, 'task-consumed:run'), true);
    test.propose('a', 'repeat');
    test.done('a');
    assert.equal(bridge.consumeContext('thinking', 'Private', key, 'task-consumed:run'), true);
    assert.deepEqual(test.handoffs, [[key, 420]]);
    assert.deepEqual(test.sent, [output('call_a', 'already_handled'), resume, output('repeat', 'already_handled'), resume]);
  });

  it('keeps clarifications and decisions bound to their own handoff even when results arrive out of order', () => {
    const test = fixture();
    test.request('a');
    test.request('b');

    const [[first], [second]] = test.handoffs;
    test.bridge.consumeContext('commentary', 'Rejected', second, 'decision:b');
    test.bridge.consumeContext('commentary', 'Which city?', first, 'intake-clarification:a');
    assert.deepEqual(test.sent, [
      output('call_b', 'decision', 'Rejected'), resume,
      output('call_a', 'clarification', 'Which city?'), resume
    ]);
  });

  for (const status of ['superseded', 'cancelled', 'failed']) {
    it('releases pending and proposed calls on ' + status + ' without discarding a durable result', () => {
      const test = fixture();
      test.start('early');
      test.propose('early', 'unconfirmed');
      test.done('early', status);
      test.done('early');
      test.request('late');
      test.done('late', status);
      test.request('next');

      const [[late], [next]] = test.handoffs;
      assert.equal(test.bridge.consumeContext('commentary', 'Old', late, 'result:late'), false);
      test.bridge.consumeContext('commentary', 'Current', next, 'result:next');
      assert.equal(test.handoffs.length, 2);
      assert.deepEqual(test.sent, [output('call_next', 'result', 'Current'), resume]);
      assert.equal(test.failures(), 0);
    });
  }

  it('does not echo a spoken text response or emit anything after close', () => {
    const test = fixture();
    test.start('speech');
    test.done('speech', 'completed', 'Hello!');
    assert.equal(test.handoffs.length, 0);

    test.request('pending');
    const key = test.handoffs[0][0];
    test.bridge.close();
    test.bridge.consumeContext('receipt', 'Late', key, 'result:run');
    test.request('ignored');
    assert.deepEqual(test.handoffs, [[key, 420]]);
    assert.deepEqual(test.sent, []);
    assert.equal(test.failures(), 0);
  });

  it('signals hosted reasoning only on transitions, including overlapping turns and close', () => {
    const test = fixture();
    test.start('a');
    test.start('a');
    test.start('b');
    test.done('a', 'superseded');
    assert.deepEqual(test.pending, [true]);
    test.propose('b', 'weather');
    test.done('b');
    test.done('b');
    assert.deepEqual(test.pending, [true, false]);
    test.start('c');
    test.bridge.close();
    test.bridge.close();
    assert.deepEqual(test.pending, [true, false, true, false]);
  });

  it('does not expose external identifiers or accept a previous session’s result after reconnect', () => {
    const before = fixture();
    before.request('provider-private-id');
    const previous = before.handoffs[0][0];
    before.bridge.close();

    const after = fixture();
    after.request('provider-private-id');
    const current = after.handoffs[0][0];
    assert.notEqual(current, previous);
    assert.equal(current.includes('provider-private-id'), false);
    assert.equal(after.bridge.consumeContext('commentary', 'Old', previous, 'result:run'), false);
    assert.equal(after.bridge.consumeContext('commentary', 'New', current, 'result:run'), true);
    assert.deepEqual(after.sent, [output('call_provider-private-id', 'result', 'New'), resume]);
  });

  it('does not continue if the socket closes while submitting a batch', () => {
    const sent: string[] = [];
    const bridge = new MuseResponsesDelegation(
      plan,
      type => {
        sent.push(type);
        bridge.close();
      },
      key => { bridge.consumeContext('commentary', 'Done', key, 'result:run'); },
      () => assert.fail('Unexpected failure')
    );

    bridge.handle('conversation.delegation.created', { delegation_id: 'a' }, 0);
    for (const callId of ['one', 'two'])
      bridge.handle('delegation.tool_call', { delegation_id: 'a', call_id: callId, name: 'weather', arguments: '{}' }, 20);
    bridge.handle('delegation.response.done', { delegation_id: 'a', status: 'completed' }, 50);
    assert.deepEqual(sent, ['delegation.item.create']);
  });

  it('fails closed on unbound, conflicting, unadvertised, or malformed calls', () => {
    for (const invalid of [
      (test: ReturnType<typeof fixture>) => test.propose('unknown', 'b'),
      (test: ReturnType<typeof fixture>) => test.propose('a', 'a', 'calculator'),
      (test: ReturnType<typeof fixture>) => test.propose('b', 'a'),
      (test: ReturnType<typeof fixture>) => test.propose('a', 'b', 'not_allowed'),
      (test: ReturnType<typeof fixture>) => test.propose('a', 'b', 'weather', '{'),
      (test: ReturnType<typeof fixture>) => test.propose('a', 'b', 'weather', '[]')
    ]) {
      const test = fixture();
      test.start('a');
      test.start('b');
      test.propose('a', 'a');
      invalid(test);
      test.done('a');
      assert.equal(test.failures(), 1);
      assert.deepEqual(test.handoffs, []);
      assert.deepEqual(test.sent, []);
    }
  });
});
