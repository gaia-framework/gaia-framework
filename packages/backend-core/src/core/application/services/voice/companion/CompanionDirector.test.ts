import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import {
  deliveries, faces, gestures, moods, styles, type Direction, type DirectionRequest,
} from '../../../../domain/models/voice/CompanionDirection.js';
import type { CompanionModel, CompanionQuestion } from '../../../../domain/ports/speech/CompanionModel.js';
import { CompanionDirector } from './CompanionDirector.js';

describe('AI direction for voice calls', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());
  const turn: DirectionRequest = { lines: [{ speaker: 'user', text: '¡Qué alivio!' }] };
  const cue = { gesture: 'release', face: 'Relieved', mood: 'relieved', delivery: 'light', style: 'keep' };
  const signal = new AbortController().signal;

  function fixture() {
    const choose = sandbox.stub<Parameters<CompanionModel['choose']>, Promise<unknown>>().resolves({ ...cue, sequence: 'single' });
    const director = new CompanionDirector({ choose });
    return { choose, decide: (request = turn) => director.decide(request, signal, 'owner') };
  }

  function values(questions: CompanionQuestion[], name: CompanionQuestion['name']) {
    return questions.find(question => question.name === name)!.choices.map(item => item.value);
  }

  it('keeps an invited high five after a celebration while respecting a quiet delivery', async () => {
    const { choose, decide } = fixture();
    const previous = { gesture: 'cheer', face: 'Proud', delivery: 'emphatic', mood: 'bright', style: 'lively' } as const;
    const invitation = { ...previous, gesture: 'highFive' };
    choose.resolves({ ...invitation, sequence: 'single' });
    assert.deepEqual(await decide({ ...turn, previous }), { ...invitation, delivery: 'natural' });
    choose.resolves({ sequence: 'single', ...invitation, delivery: 'still' });
    assert.equal((await decide({ ...turn, previous }))?.gesture, 'rest');
  });

  it('makes a single decision with bounded dialogue, recent poses and the full catalog', async () => {
    const { choose, decide } = fixture();
    const recent = { gesture: 'leanIn', face: 'Engaged', extra: 'omit' } as const;
    const result = await decide({
      lines: [
        { speaker: 'user', text: 'outside the window' },
        { speaker: 'assistant', text: 'a'.repeat(481) },
        { speaker: 'user', text: 'Me preocupaba.' },
        ...turn.lines, { speaker: 'assistant', text: '¡Sí!' },
      ],
      recent: Array(5).fill(recent),
    });

    assert.deepEqual(result, { ...cue, style: 'balanced' });
    sinon.assert.calledOnce(choose);
    const [input, questions, owner] = choose.firstCall.args;
    assert.equal(owner, 'owner');
    assert.deepEqual(JSON.parse(input), {
      dialogue: [
        { speaker: 'assistant', text: 'a'.repeat(480) },
        { speaker: 'user', text: 'Me preocupaba.' },
        ...turn.lines, { speaker: 'assistant', text: '¡Sí!' },
      ],
      respondTo: 2, style: 'balanced', recent: Array(4).fill({ gesture: 'leanIn', face: 'Engaged' }),
    });
    assert.deepEqual(values(questions, 'gesture'), Object.keys(gestures));
    assert.deepEqual(values(questions, 'face'), Object.keys(faces));
    assert.deepEqual(values(questions, 'delivery'), Object.keys(deliveries));
    assert.deepEqual(values(questions, 'mood'), ['hold', ...Object.keys(moods)]);
    assert.deepEqual(values(questions, 'style'), ['keep', ...Object.keys(styles)]);
  });

  it('can deliver every catalog selection in a compatible context without a transcript trigger', async () => {
    const { choose, decide } = fixture();
    const directed = async (values: Record<string, string>) => {
      choose.resolves({ ...cue, gesture: 'nod', mood: 'steady', face: 'Soft', delivery: 'natural', sequence: 'single', ...values });
      return decide({ lines: [{ speaker: 'user', text: '…' }] });
    };
    for (const gesture of Object.keys(gestures)) {
      assert.equal((await directed({ gesture }))?.gesture, gesture);
    }
    for (const face of Object.keys(faces)) {
      assert.equal((await directed({ face }))?.face, face);
    }
    for (const mood of Object.keys(moods)) {
      assert.equal((await directed({ mood }))?.mood, mood);
    }
  });

  it('holds a mood across turns, lets a spoken style change win, and starts a new call independently', async () => {
    const { choose, decide } = fixture();
    const previous: Direction = { gesture: 'rest', face: 'Soft', mood: 'compassionate', style: 'calm' };
    choose.resolves({ sequence: 'single', ...cue, gesture: 'leanIn', face: 'Sympathetic', mood: 'hold' });
    assert.deepEqual(await decide({ ...turn, previous }), {
      gesture: 'leanIn', face: 'Sympathetic', mood: 'compassionate', style: 'calm', delivery: 'light',
    });
    choose.resolves({ sequence: 'single', gesture: 'highFive', face: 'Proud', mood: 'bright', delivery: 'natural', style: 'lively' });
    const changed = await decide({ ...turn, previous });
    assert.equal(changed?.style, 'lively');
    assert.equal(changed?.gesture, 'highFive');
    choose.resolves({ sequence: 'single', ...cue, mood: 'hold' });
    assert.deepEqual(await decide(), { ...cue, mood: 'steady', style: 'balanced' });
  });

  it('marks recent expressions and gestures without narrowing the catalog or leaking across calls', async () => {
    const { choose, decide } = fixture();
    const previous: Direction = { gesture: 'jump', face: 'Spark', mood: 'bright' };
    choose.resolves({ sequence: 'single', ...previous, delivery: 'natural', style: 'keep' });
    assert.equal((await decide({ ...turn, previous }))?.gesture, 'jump');
    const [, options] = choose.firstCall.args;
    for (const name of ['gesture', 'face'] as const) {
      const field = options.find(q => q.name === name)!;
      assert.deepEqual(values(options, name), Object.keys(name === 'gesture' ? gestures : faces));
      assert.match(field.choices.find(c => c.value === previous[name])!.description, /Recently used/);
      assert(!field.instructions.includes(turn.lines[0].text));
    }
    await decide();
    assert(!JSON.stringify(choose.secondCall.args[1]).includes('Recently used'));
  });

  it('keeps light gestures and preserves expression on consecutive peaks without prescribing a scene', async () => {
    const { choose, decide } = fixture();
    for (const gesture of Object.keys(gestures)) {
      choose.resolves({ ...cue, gesture, mood: 'warm', sequence: 'single' });
      assert.equal((await decide())?.gesture, gesture);
    }
    choose.resolves({ sequence: 'single', ...cue, gesture: 'doubleTake', face: 'Excited', mood: 'bright', delivery: 'emphatic' });
    const previous: Direction = { gesture: 'jump', face: 'Proud', mood: 'bright', delivery: 'emphatic' };
    assert.deepEqual(await decide({ ...turn, previous, style: 'lively' }), {
      gesture: 'doubleTake', face: 'Excited', mood: 'bright', style: 'lively', delivery: 'natural',
    });
  });

  it('reports only validated labels and bounded outcomes, even on malformed answers or provider failure', async () => {
    const { choose } = fixture();
    const debug = sandbox.stub();
    const director = new CompanionDirector({ choose }, undefined, { debug });
    const call = () => director.decide(turn, signal, 'private-user');
    choose.resolves({ ...cue, gesture: 'comfort', delivery: 'still', sequence: 'single' });
    await call();
    sinon.assert.calledWithMatch(debug, 'Companion direction', { outcome: 'directed', selectedGesture: 'comfort', gesture: 'rest' });
    choose.resolves({ ...cue, gesture: 'private-value', sequence: 'single' });
    await call();
    assert.equal(debug.lastCall.args[1].outcome, 'invalid');
    choose.rejects(new Error('private-error'));
    await call();
    assert.equal(debug.lastCall.args[1].outcome, 'provider_error');
    const logs = JSON.stringify(debug.args);
    assert(!logs.includes('private-') && !logs.includes(turn.lines[0].text));
    debug.throws();
    choose.resolves({ ...cue, sequence: 'single' });
    assert.equal((await call())?.gesture, 'release');
  });

  it('plays a cautious double take lightly without overriding calm, stillness or other sensitive moods', async () => {
    const { choose, decide } = fixture();
    const look = { ...cue, gesture: 'doubleTake', mood: 'cautious', face: 'Surprised', sequence: 'single' };
    for (const delivery of ['light', 'natural', 'emphatic']) {
      choose.resolves({ ...look, delivery });
      for (const style of ['balanced', 'lively'] as const) {
        const result = await decide({ ...turn, style });
        assert.equal(result?.gesture, 'doubleTake');
        assert.equal(result?.delivery, 'light');
        assert.equal(result?.face, 'Surprised');
      }
      assert.equal((await decide({ ...turn, style: 'calm' }))?.gesture, 'rest');
    }
    for (const change of [{ delivery: 'still' }, { mood: 'tender' }, { mood: 'solemn' }, { gesture: 'jump' }]) {
      choose.resolves({ ...look, ...change });
      assert.equal((await decide())?.gesture, 'rest');
    }
  });

  it('prevents clashing expressions on delicate turns and preserves explicit requests for stillness', async () => {
    const { choose, decide } = fixture();
    choose.resolves({ sequence: 'single', ...cue, gesture: 'dance', face: 'Excited', mood: 'solemn', delivery: 'emphatic' });
    assert.deepEqual(await decide(), {
      gesture: 'rest', face: 'Soft', mood: 'solemn', delivery: 'still', style: 'balanced',
    });
    choose.resolves({ sequence: 'single', ...cue, gesture: 'comfort', face: 'Sympathetic', delivery: 'still' });
    assert.equal((await decide({ ...turn, style: 'lively' }))?.gesture, 'rest');
    choose.resolves({ sequence: 'single', ...cue, gesture: 'farewell', mood: 'serene', face: 'Drowsy' });
    assert.equal((await decide({ ...turn, style: 'calm' }))?.gesture, 'farewell');
  });

  it('rejects malformed or refused answers without guessing reactions from words', async () => {
    const { choose, decide } = fixture();
    const request: DirectionRequest = { lines: [{ speaker: 'user', text: 'I won! High five!' }] };
    for (const value of [undefined, {}, { ...cue, extra: 'ignore' }, { ...cue, style: 'unknown' },
      { ...cue, face: '__proto__' }, { ...cue, gesture: 'constructor' }, { ...cue, delivery: undefined }]) {
      choose.resolves(value);
      assert.equal(await decide(request), undefined);
    }
    choose.rejects(new Error('unavailable'));
    assert.equal(await decide(request), undefined);
  });

  it('selects multiple timed beats in one request, preserving the chosen peak and a quiet alternative', async () => {
    const { choose, decide } = fixture();
    choose.resolves({ ...cue, sequence: 'breakthrough', gesture: 'cheer', face: 'Proud', mood: 'proud', delivery: 'natural' });
    const reply = await decide();
    assert.equal(reply?.gesture, 'cheer');
    assert.deepEqual(reply?.sequence?.map(step => [step.phase, step.face]),
      [['lead', 'Concerned'], ['bridge', 'Realization'], ['settle', 'Proud']]);
    sinon.assert.calledOnce(choose);
    const soft = await decide({ ...turn, style: 'calm' });
    assert.equal(soft?.gesture, 'rest');
    assert(soft?.sequence?.every(step => step.gesture === 'rest' && step.phase !== 'bridge'));
    choose.resolves({ ...cue, sequence: 'recognition', gesture: 'quietCelebration', face: 'Proud', mood: 'bright', delivery: 'natural' });
    assert.deepEqual((await decide())?.sequence?.map(step => step.face), ['Hesitant', 'Admiration', 'Proud']);
    choose.resolves({ ...cue, sequence: 'recognition', mood: 'tender' });
    assert.equal((await decide())?.sequence, undefined);
    choose.resolves({ ...cue, sequence: 'sharedJoke', mood: 'solemn' });
    assert.equal((await decide())?.sequence, undefined);
    choose.resolves({ ...cue, sequence: 'discovery', delivery: 'still' });
    assert.equal((await decide())?.sequence, undefined);
    choose.resolves({ ...cue, sequence: 'fake' });
    assert.equal(await decide(), undefined);
  });

  it('isolates activity direction and never uses it to change the user preference or indicate approval', async () => {
    const { choose, decide } = fixture();
    choose.resolves({ gesture: 'pause', face: 'Attentive', mood: 'patient', delivery: 'natural' });
    const reply = await decide({ activity: 'approval', lines: [], style: 'lively' });
    assert.equal(reply?.style, 'lively');
    const [input, questions] = choose.firstCall.args;
    assert.deepEqual(JSON.parse(input), { activity: 'approval', style: 'lively' });
    assert(!values(questions, 'gesture').includes('approve'));
    assert(!values(questions, 'gesture').includes('cheer'));
    assert(!questions.some(q => q.name === 'style'));
    choose.resolves({ gesture: 'approve', face: 'Attentive', mood: 'patient', delivery: 'natural' });
    assert.equal(await decide({ activity: 'approval', lines: [] }), undefined);
  });

  it('revalidates scoped personality across calls only with consent, skipping activities and lookup errors', async () => {
    const { choose } = fixture();
    const profile = { traits: ['Patient explanations'], preferences: ['Gentle encouragement'] };
    const read = sandbox.stub().resolves(profile);
    const director = new CompanionDirector({ choose }, { read });
    await director.decide(turn, signal, 'owner', 'first');
    sinon.assert.notCalled(read);
    const optedIn = { ...turn, personalize: true };
    await director.decide(optedIn, signal, 'owner', 'first');
    await director.decide(optedIn, signal, 'owner', 'second');
    assert.deepEqual(read.args, [['owner', 'first', undefined], ['owner', 'second', undefined]]);
    for (const call of choose.getCalls().slice(1))
      assert.deepEqual(JSON.parse(call.args[0]).personality, profile);
    read.rejects(new Error('revoked'));
    assert.equal((await director.decide(optedIn, signal, 'owner', 'second'))?.mood, 'relieved');
    assert(!choose.lastCall.args[0].includes('personality'));
    await director.decide({ activity: 'working', lines: [], personalize: true }, signal, 'owner', 'second');
    assert.equal(read.callCount, 3);
  });

  it('skips calls without a caller turn and cancels even if the provider ignores the deadline', async () => {
    const controller = new AbortController();
    const timeout = sandbox.stub(AbortSignal, 'timeout').returns(controller.signal);
    const choose = sandbox.stub<Parameters<CompanionModel['choose']>, Promise<unknown>>().returns(new Promise(() => {}));
    const director = new CompanionDirector({ choose });
    await director.decide({ lines: [{ speaker: 'assistant', text: 'Hi' }] }, signal, 'owner');
    await director.decide(turn, AbortSignal.abort(), 'owner');
    sinon.assert.notCalled(choose);
    const pending = director.decide(turn, signal, 'owner');
    sinon.assert.calledOnce(choose);
    sinon.assert.calledWith(timeout, 2400);
    controller.abort();
    assert.equal(await pending, undefined);
    assert(choose.firstCall.args[3].aborted);
  });
});
