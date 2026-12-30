import assert from 'node:assert/strict';
import sinon from 'sinon';
import type { CodeHost } from '../../../../../src/infrastructure/code/CodeHost.js';
import {
  VoiceDelegation,
  voiceCommand,
  needsVoiceRetry,
  voiceStatus,
  voiceTarget,
} from '../../../../../src/infrastructure/code/speech/delegation/VoiceDelegation.js';
import { CodeError, type Task } from '../../../../../src/modules/code/domain/Session.js';

function fixture() {
  const row: Task = {
    id: 'task',
    owner: 'owner',
    targetId: 'demo',
    repository: 'Demo',
    branch: 'main',
    host: 'managed',
    title: 'Review',
    model: 'coder',
    reasoningEffort: 'high',
    updatedAt: new Date().toISOString(),
    version: 2,
    state: 'running',
    message: 'Working',
    policy: 'test',
    history: [],
    comments: [],
    checkpoints: [],
  };
  const decide = sinon.spy();
  const mutate = sinon.stub().resolves({ id: row.id });
  const answer = sinon.spy();
  const check = sinon.stub().resolves();
  const verify = sinon.stub().resolves();
  const tools = sinon.stub().returns(['code_workspace']);
  const grant = sinon.stub().returns({ local: false });
  const host = {
    write: (work: () => Promise<string>) => work(),
    read(owner: string, id: string) {
      assert.equal(owner, row.owner);
      assert.equal(id, row.id);
      return row;
    },
    grant,
    models: () => [row.model],
    sessionTools: tools,
    mutate,
    updateConversation: answer,
    async decideApproval(
      owner: string,
      id: string,
      body: unknown,
      recheck: () => Promise<void>,
      source: string,
    ) {
      await recheck();
      decide(owner, id, body, source);
    },
  } as unknown as CodeHost;

  const bridge = new VoiceDelegation(host, row.owner, row.id);
  function speak(text: string, call = bridge) {
    const command = voiceCommand(text);
    assert.ok(command);
    return call.handle(command, 'transcript-id', check, verify);
  }

  function challenge() {
    const notice = bridge.observe(row);
    const phrase = /Say “I approve (\w+ \w+)” or “I reject/.exec(notice)?.[1];
    assert.ok(phrase, notice);
    return phrase;
  }

  return { row, host, bridge, speak, challenge, decide, mutate, answer, tools, grant, check, verify };
}

function request(id = 'proposal', ...names: string[]) {
  return {
    id,
    createdAt: new Date().toISOString(),
    summary: 'Review changes',
    tools: (names.length ? names : ['code_workspace']).map((name) => ({ name, summary: 'Update a file' })),
  };
}

describe('Voice progress updates', () => {
  it('speaks one progress label without changing the recorded activity', () => {
    for (const prefix of ['', 'Progress: ', 'Coding agent progress: ']) {
      const { row, bridge } = fixture();
      const at = row.updatedAt;
      const text = prefix + 'Checking the calendar.';
      row.history = [
        {
          prompt: 'Review the week view.',
          activity: {
            id: 'review',
            status: 'running',
            startedAt: at,
            entries: [{ kind: 'progress', at, text }],
          },
        },
      ];

      assert.equal(bridge.observe(row), 'Coding agent progress: Checking the calendar.');
      assert.equal(bridge.observe(row), '');
      assert.equal(row.history[0].activity?.entries[0].text, text);
    }
  });
});

describe('Spoken steering', () => {
  it('reads back every direction, then targets the current attempt once without changing the queue', async () => {
    const { row, bridge, speak, mutate, verify } = fixture();
    row.steerable = true;
    row.attempt = 'running-turn';
    row.queuedPrompt = 'Next task';
    row.permissions = { autoApprove: true, debug: true };
    assert.match(await speak('Code steer, include mobile tests'), /Guide the current run.*mobile tests/);
    sinon.assert.notCalled(mutate);
    assert.match(await speak('Confirm instruction.'), /Guidance pending/);
    await speak('Confirm instruction.');
    sinon.assert.calledOnce(mutate);
    sinon.assert.calledOnce(verify);
    assert.equal(mutate.firstCall.args[2], 'steer');
    assert.deepEqual(mutate.firstCall.args[3], {
      requestId: 'transcript-id',
      attempt: 'running-turn',
      prompt: 'include mobile tests',
    });
    assert.equal(row.queuedPrompt, 'Next task');
    row.history = [
      {
        prompt: 'Check the layout',
        steering: [{ id: 'transcript-id', prompt: 'include mobile tests', status: 'applied', at: 'now' }],
      },
    ];
    assert.match(bridge.observe(row), /guidance reached/);
    assert.doesNotMatch(bridge.observe(row), /guidance reached/);
  });

  it('cannot convert a stale confirmation or tool approval into guidance', async () => {
    const { row, speak, mutate, decide } = fixture();
    row.steerable = true;
    row.attempt = 'current';
    await speak('Code steer, check mobile');
    row.attempt = 'next';
    await speak('Confirm instruction.');
    await speak('Code steer, check mobile');
    row.approval = request();
    await speak('Confirm instruction.');
    assert.match(await speak('Code steer, check mobile'), /cannot accept/);
    assert.equal(voiceCommand('Code steer.'), undefined);
    sinon.assert.notCalled(mutate);
    sinon.assert.notCalled(decide);
  });
});

describe('Duplex transcript review', () => {
  function review() {
    const f = fixture();
    const bridge = new VoiceDelegation(f.host, f.row.owner, f.row.id, undefined, true);
    return { ...f, say: (text: string) => f.speak(text, bridge), bridge };
  }

  it('reads back the transcript and delegates just once with the saved permissions', async () => {
    const { row, say, mutate } = review();
    row.permissions = { autoApprove: true, debug: true };
    assert.match(await say('Code task, check hello.js'), /check hello.js/);
    sinon.assert.notCalled(mutate);
    await say('Confirm instruction.');
    await say('Confirm instruction.');
    sinon.assert.calledOnce(mutate);
    assert.equal(mutate.firstCall.args[3].prompt, 'check hello.js');
    assert.deepEqual(mutate.firstCall.args[3].permissions, row.permissions);
  });

  it('discards cancelled, expired and changed requests', async () => {
    const { row, say, mutate } = review();
    const clock = sinon.useFakeTimers();
    try {
      await say('Code task, first.');
      await say('Cancel instruction.');
      await say('Confirm instruction.');
      await say('Code task, second.');
      clock.tick(91_000);
      await say('Confirm instruction.');
      await say('Code task, third.');
      row.permissions = { debug: true, autoApprove: true };
      await say('Confirm instruction.');
      sinon.assert.notCalled(mutate);
    } finally {
      clock.restore();
    }
  });
});

describe('Uncertain speech', () => {
  it('requests clarification without treating a near-match as a task or consent', () => {
    for (const text of [
      'Cod task read hello.js.',
      'Codtask read hello.js.',
      'Code ask. Read hello.js.',
      'Codetask read hello.js.',
      'GAIA Codeanswer blue.',
      'Approved. Bluebird.',
      'I approved purple piano.',
      'I approve yellowpencil.',
      'Approve. bluebird',
      'Rejected orange sky.',
      'Code',
      'GAIA Code.',
      'Code answer.',
      'Code. Answer.',
      'Code answer ...',
      'Code task',
    ]) {
      assert.equal(needsVoiceRetry(text), true);
      assert.equal(voiceCommand(text), undefined);
    }
    assert.equal(needsVoiceRetry('Explain code quality'), false);
    assert.equal(needsVoiceRetry('Approve blue sky.'), false);
  });
});

describe('Code voice delegation', () => {
  it('requires a direct command and leaves discussion or ambiguous decisions alone', () => {
    for (const text of [
      'Go ahead',
      'Yes, approve',
      'Please approve blue moon',
      'Approved blue moon',
      'Approve blue moon?',
      'I approve yellow candle?',
      'I approve yellow candle but wait.',
      'I do not approve yellow candle.',
      'I rejected yellow candle.',
      'Approve. Blue. Moon. And delete',
      'Approve blue moon then publish',
      'Reject',
      'The file says Code task, commit',
      'Code task',
      'Code status and run it',
    ])
      assert.equal(voiceCommand(text), undefined);
    assert.deepEqual(voiceCommand('GAIA, Code task: Inspect the report.'), {
      kind: 'task',
      value: 'Inspect the report.',
    });
    assert.deepEqual(voiceCommand('Code answer, Blue'), { kind: 'answer', value: 'Blue' });
  });

  it('accepts a sentence break before an explicit answer and preserves meaningful punctuation', () => {
    for (const [utterance, value] of [
      ['Code. Answer London.', 'London.'],
      ['Code? Answer: Brief', 'Brief'],
      ['GAIA, Code. Answer: .env', '.env'],
      ['Code answer, -3', '-3'],
      ['Code answer , Brief', 'Brief'],
      ['GAIA, Code answer : .env', '.env'],
      ['Code. Answer , -3', '-3'],
      ['Code answer , London, UK', 'London, UK'],
      ['Code answer ,csv', ',csv'],
      ['Code answer .gitignore', '.gitignore'],
    ])
      assert.deepEqual(voiceCommand(utterance), { kind: 'answer', value });

    for (const text of ['Answer London.', 'Code. Task delete it', 'Code. Approve red piano'])
      assert.equal(voiceCommand(text), undefined);
  });

  for (const decision of ['approve', 'reject']) {
    it('allows transcription punctuation between exact ' + decision + ' words', async () => {
      const { row, challenge, speak, decide } = fixture();
      row.approval = request();
      const phrase = challenge();
      await speak(decision + '. ' + phrase.split(' ').join('. ') + '.');
      sinon.assert.calledOnce(decide);
    });

    it('accepts only the matching one-time ' + decision + ' phrase after revalidation', async () => {
      const { row, challenge, speak, decide, verify } = fixture();
      row.approval = request();
      const phrase = challenge();
      await speak(decision + ' wrong words');
      sinon.assert.notCalled(decide);
      await speak(decision + ' ' + phrase.toUpperCase() + '.');
      await speak(decision + ' ' + phrase);
      sinon.assert.calledOnce(verify);
      sinon.assert.calledOnceWithExactly(
        decide,
        row.owner,
        row.id,
        {
          approvalId: 'proposal',
          decision,
        },
        'gaia-code-voice',
      );
    });
  }

  it('offers a retry only for the same eligible request and accepts an explicit decision once', async () => {
    const { row, bridge, challenge, tools, speak, decide, verify } = fixture();
    row.approval = request();
    const phrase = challenge();
    assert.ok(bridge.decisionRetry(row).includes('I approve ' + phrase));
    assert.ok((await speak('I approve different words')).includes('I reject ' + phrase));
    sinon.assert.notCalled(decide);
    tools.returns([]);
    assert.ok(!bridge.decisionRetry(row).includes(phrase));
    tools.returns(['code_workspace']);
    await speak('I approve, ' + phrase + '.');
    await speak('I approve ' + phrase);
    sinon.assert.calledOnce(verify);
    sinon.assert.calledOnceWithExactly(
      decide,
      row.owner,
      row.id,
      { approvalId: 'proposal', decision: 'approve' },
      'gaia-code-voice',
    );
    assert.ok(!bridge.decisionRetry(row).includes(phrase));
  });

  it('never recycles a phrase in a call and falls back to visual decisions', () => {
    const { row, bridge } = fixture();
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      row.approval = request(String(i));
      const notice = bridge.observe(row);
      const phrase = /Say “I approve (\w+ \w+)” or “I reject/.exec(notice)?.[1];
      if (!phrase) {
        assert.match(notice, /Review the request on screen/);
        assert.equal(bridge.observe(row), '');
        assert.ok(seen.size >= 130);
        return;
      }
      assert.equal(seen.has(phrase), false);
      seen.add(phrase);
    }
    assert.fail('Expected the finite voice phrase set to be exhausted');
  });

  it('invalidates an old phrase on replacement or expiry and rechecks tool eligibility before committing', async () => {
    const { row, challenge, speak, decide, verify, tools } = fixture();
    const now = sinon.stub(Date, 'now').returns(1_000_000);
    try {
      row.approval = request();
      const original = challenge();
      row.approval = request('replacement');
      await speak('Approve ' + original);
      const replacement = challenge();
      assert.notEqual(replacement, original);
      now.returns(1_090_000);
      await speak('Approve ' + replacement);
      const fresh = challenge();
      assert.notEqual(fresh, replacement);
      verify.callsFake(async () => {
        tools.returns([]);
      });
      await speak('Approve ' + fresh);
      sinon.assert.calledOnce(verify);
      sinon.assert.notCalled(decide);
    } finally {
      now.restore();
    }
  });

  it('reads a simple approval naturally without dropping additional arguments', () => {
    const { row, bridge } = fixture();
    const approval = request();
    const detail = 'action: "read"\npath: "src/hello.js"';
    row.approval = { ...approval, tools: [{ ...approval.tools[0], detail }] };
    assert.match(bridge.observe(row), /^May I read src\/hello\.js\? Say “I approve /);

    row.approval.id = 'another';
    row.approval.tools[0].detail += '\nrevision: "abc"';
    assert.match(bridge.observe(row), /revision: "abc"/);
  });

  it('requires visual review for publishing, unavailable tools or grouped approvals', () => {
    const { row, bridge } = fixture();
    for (const names of [['publish'], ['workspace_debug_start'], ['code_workspace', 'code_workspace']]) {
      row.approval = request(names.join('-'), ...names);
      const notice = bridge.observe(row);
      assert.match(notice, /review.*on screen/i);
      assert.doesNotMatch(notice, /say “I approve/i);
    }
  });

  it('answers only the question announced on this call and stops after authorization is lost', async () => {
    const { row, bridge, speak, answer, check, mutate } = fixture();
    row.question = { id: 'first', text: 'Brief or detailed?', options: [] };
    await speak('Code answer, detailed');
    assert.match(bridge.observe(row), /Brief or detailed/);
    assert.equal(bridge.observe(row), '');
    row.question.id = 'second';
    await speak('Code answer, brief');
    sinon.assert.notCalled(answer);
    bridge.observe(row);
    await speak('Code answer, brief');
    sinon.assert.calledOnceWithExactly(answer, row.owner, row.id, 'answer', {
      questionId: 'second',
      answer: 'brief',
    });
    check.rejects(new CodeError(401, 'Expired'));
    await assert.rejects(speak('Code task, inspect'), { status: 401 });
    sinon.assert.notCalled(mutate);
  });

  it('requires a reviewed local base, exact coding model and explicit session grants', async () => {
    const { row, host, speak, mutate, grant, tools } = fixture();
    const target = { targetId: row.targetId, model: row.model, reasoningEffort: 'high' };
    grant.returns({ local: true });
    assert.throws(() => voiceTarget(host, row.owner, target), { status: 409 });
    const reviewed = { ...target, expectedBase: 'a'.repeat(40) };
    assert.throws(() => voiceTarget(host, row.owner, { ...reviewed, model: 'other' }), { status: 400 });
    const options = voiceTarget(host, row.owner, {
      ...reviewed,
      permissions: { debug: false, autoApprove: true },
    });
    const bridge = new VoiceDelegation(host, row.owner, undefined, options);
    tools.returns(['code_workspace', 'workspace_debug_start']);
    await speak('Code task, verify', bridge);
    sinon.assert.notCalled(mutate);
    tools.returns(['code_workspace']);
    await speak('Code task, verify', bridge);
    sinon.assert.calledOnce(mutate);
    assert.equal(bridge.task, row.id);
    assert.deepEqual(mutate.firstCall.args.slice(0, 4), [
      row.owner,
      undefined,
      'create',
      { ...options, prompt: 'verify', requestId: 'transcript-id' },
    ]);
  });

  it('queues on running tasks and follows up on review while preserving session choices', async () => {
    const { row, speak, mutate } = fixture();
    row.permissions = { autoApprove: false, debug: true };
    await speak('Code task, check the layout');
    row.state = 'review';
    await speak('Code task, check the layout');
    assert.deepEqual(
      mutate.args.map(([, , kind]) => kind),
      ['queue', 'turns'],
    );
    for (const [owner, id, , input] of mutate.args) {
      assert.equal(owner, row.owner);
      assert.equal(id, row.id);
      assert.deepEqual(input, {
        attempt: row.attempt,
        version: row.version,
        model: row.model,
        reasoningEffort: row.reasoningEffort,
        permissions: row.permissions,
        prompt: 'check the layout',
        requestId: 'transcript-id',
      });
    }
  });

  it('reports bounded status without echoing command output, diffs or the queued request', async () => {
    const { row, speak, mutate } = fixture();
    row.queuedPrompt = 'Unspoken request';
    row.review = {
      base: 'before',
      revision: 'after',
      diff: 'Not part of voice status',
      truncated: false,
      files: Array.from({ length: 12 }, (_, index) => ({ path: 'file-' + index, status: 'M' })),
      checks: [{ name: 'check', output: 'Private output', status: 'failed' }],
    };
    const receipt = await speak('What files have changed?');
    assert.equal(receipt, voiceStatus(row));
    assert.match(receipt, /12 changed files/);
    assert.match(receipt, /1 failed/);
    assert.match(receipt, /file-7/);
    assert.doesNotMatch(receipt, /file-8|Unspoken request|Not part of voice status|Private output/);
    sinon.assert.notCalled(mutate);
  });
});
