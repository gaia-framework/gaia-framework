import 'reflect-metadata';
import { expect } from 'chai';
import sinon from 'sinon';
import { RealtimeTranscriptSession } from './RealtimeTranscriptSession.js';
import { RealtimeWorkingContextRegistry } from './RealtimeWorkingContextRegistry.js';
import { MessageAppServiceImpl } from '../messages/MessageAppServiceImpl.js';
import { ConversationServiceImpl } from '../../../domain/services/conversations/ConversationServiceImpl.js';
import { RealtimeTimelineProjector } from './RealtimeTimelineProjector.js';
import { DefaultContentMediaService } from '../media/DefaultContentMediaService.js';

describe('RealtimeTranscriptSession', () => {
  it('offers only finalized caller text for learning and drops the binding on disconnect', async () => {
    const {session, working} = fixture();
    const captured: string[] = [];
    working.setSpeechCapture('connection','conversation',async entry => { captured.push(entry.text); });
    session.append('user','I prefer printed charts.');
    session.append('assistant','I prefer electronic charts.');
    await session.finishTurn();
    session.replaceInputHypothesis('I might prefer');
    await session.finishTurn(true);
    working.clear('connection');
    await working.captureFinalSpeech('connection','conversation',{sessionId:'old',entryId:'late',text:'late'});
    expect(captured).to.deep.equal(['I prefer printed charts.']);
  });

  it('rejects new approval cards on a closed timeline and accepts late terminal updates harmlessly', () => {
    const { session } = fixture();
    const item = { type: 'tool_invocation', toolInvocationId: 'call', toolId: 'test', functionName: 'action' } as const;
    session.close();

    expect(() => session.projectToolInvocation('call', { ...item, status: 'requires_approval' })).to.throw('cannot be displayed');
    expect(() => session.projectToolInvocation('call', { ...item, status: 'cancelled' })).not.to.throw();
  });

  function fixture(connectionId = 'connection', userId = 'owner', archive = false) {
    const messages = sinon.createStubInstance(MessageAppServiceImpl);
    let sequence = 0;
    messages.saveMessage.callsFake(async message => ({ ...message, id: `saved-${++sequence}`, sequence }) as never);
    const conversations = sinon.createStubInstance(ConversationServiceImpl);
    conversations.getConversation.resolves({ id: 'conversation' } as never);
    const working = new RealtimeWorkingContextRegistry();
    working.start(connectionId, 'conversation');
    working.setKnownMessages(connectionId, []);
    const emit = sinon.stub();
    const failure = sinon.stub();
    const media = sinon.createStubInstance(DefaultContentMediaService);
    media.storeBinaryMedia.resolves({ type: 'audio', mediaId: 'recording' });
    const unavailable = sinon.stub();
    const session = new RealtimeTranscriptSession({ connectionId, userId, conversationId: 'conversation' }, messages, conversations, working, emit, failure,
      { media: archive ? media : undefined, onUnavailable: unavailable });
    const events = (type: string) => emit.args.map(([event]) => event).filter(event => event.type === type);

    return { session, messages, conversations, working, emit, failure, events, media, unavailable };
  }

  it('persists Workspace summaries and later conversation text normally', async () => {
    const first = fixture('source');
    const clean = fixture('clean');
    first.session.append('assistant', 'Summary from a private email');
    first.session.append('user', 'Follow up on that summary');

    await first.session.finishTurn();

    for (const [message] of first.messages.saveMessage.args) {
      expect(message.content[0]).to.have.property('type', 'text');
    }

    first.session.append('assistant', 'Later derivative answer');

    await first.session.finishTurn();

    expect(first.messages.saveMessage.lastCall.args[0].content[0]).to.include({ text: 'Later derivative answer' });
    first.session.close();
    clean.session.append('assistant', 'Unrelated answer');

    await clean.session.finishTurn();

    expect(clean.messages.saveMessage.firstCall.args[0].content[0]).not.to.have.property('sourcePolicy');
  });

  it('publishes one durable WAV and completed message at generation end, before playback/turn end', async () => {
    const { session, messages, media, events } = fixture('connection', 'owner', true);
    session.append('user', 'Question');
    session.appendAssistantAudio(Buffer.from([1, 2]));
    session.append('assistant', 'Answer');
    session.appendAssistantAudio(Buffer.from([3, 4]));

    await session.finishGeneration();

    const saved = events('conversation.message.persisted');

    expect(saved).to.have.length(2);
    expect(saved[1]).to.include({ entryStatus: 'completed' });
    expect(saved[1].message.content[1]).to.deep.equal({ type: 'audio', mediaId: 'recording' });
    const [input, scope] = media.storeBinaryMedia.firstCall.args;
    const wav = Buffer.from(input.data);

    expect(wav.toString('ascii', 0, 4)).to.equal('RIFF');
    expect(wav.readUInt32LE(24)).to.equal(24000);
    expect(wav.readUInt16LE(22)).to.equal(1);
    expect(wav.readUInt16LE(34)).to.equal(16);
    expect([...wav.subarray(44)]).to.deep.equal([1, 2, 3, 4]);
    expect(scope).to.include({
      userId: 'owner',
      conversationId: 'conversation',
      messageId: messages.saveMessage.secondCall.args[0].id,
      origin: 'realtime_audio',
      listed: false
    });

    await session.finishGeneration();
    await session.finishTurn();

    session.close();

    sinon.assert.calledOnce(media.storeBinaryMedia);
    sinon.assert.calledTwice(messages.saveMessage);
  });

  it('retains a completed generation when playback is interrupted, but never archives unfinished audio', async () => {
    const { session, media, events } = fixture('connection', 'owner', true);
    session.append('assistant', 'Complete');
    session.appendAssistantAudio(Buffer.alloc(8));

    await session.finishGeneration();
    await session.finishTurn(true);

    session.append('assistant', 'Partial');
    session.appendAssistantAudio(Buffer.alloc(8));

    await session.finishTurn(true);

    session.close();

    sinon.assert.calledOnce(media.storeBinaryMedia);
    expect(events('conversation.message.persisted').map(e => e.entryStatus)).to.deep.equal(['completed', 'interrupted']);
    expect(events('conversation.message.persisted')[1].message.content).to.have.length(1);
  });

  it('saves audio-only output, and isolates storage identity between calls', async () => {
    const first = fixture('one', 'alice', true);
    const second = fixture('two', 'bob', true);
    first.session.appendAssistantAudio(Buffer.from([1, 2]));
    second.session.appendAssistantAudio(Buffer.from([3, 4]));

    await Promise.all([first.session.finishTurn(), second.session.finishTurn()]);

    expect(first.events('conversation.entry.created')).to.have.length(1);
    expect(first.messages.saveMessage.firstCall.args[0].content).to.deep.equal([{ type: 'audio', mediaId: 'recording' }]);
    expect(first.media.storeBinaryMedia.firstCall.args[1].userId).to.equal('alice');
    expect(second.media.storeBinaryMedia.firstCall.args[1].userId).to.equal('bob');
    expect(first.media.storeBinaryMedia.firstCall.args[1].scope).not.to.equal(second.media.storeBinaryMedia.firstCall.args[1].scope);
  });

  for (const mode of ['disabled', 'failure', 'limit', 'malformed', 'disconnect', 'unauthorized'] as const) {
    it(`does not attach audio or lose received text on ${mode}`, async () => {
      const { session, media, messages, unavailable, conversations } = fixture('connection', 'owner', mode !== 'disabled');

      if (mode === 'failure') media.storeBinaryMedia.rejects(new Error('private storage detail'));

      if (mode === 'unauthorized') conversations.getConversation.resolves(null);

      session.append('assistant', 'Keep text');
      session.appendAssistantAudio(Buffer.alloc(mode === 'limit' ? 16 * 1024 * 1024 + 2 : mode === 'malformed' ? 3 : 4));

      if (mode === 'disconnect') session.close();

      await session.finishTurn();

      if (mode === 'unauthorized') sinon.assert.notCalled(messages.saveMessage);
      else expect(messages.saveMessage.firstCall.args[0].content).to.have.length(1);

      if (mode === 'failure') sinon.assert.calledOnce(media.storeBinaryMedia);
      else sinon.assert.notCalled(media.storeBinaryMedia);

      expect(unavailable.callCount).to.equal(['failure', 'limit', 'malformed'].includes(mode) ? 1 : 0);
    });
  }

  it('streams both roles before completion, then reconciles each to one durable message', async () => {
    const { session, messages, events, working } = fixture();
    session.append('user', 'Hello');
    session.append('user', ' there.');
    session.append('assistant', 'Hi');
    session.append('assistant', ' back.');

    expect(events('conversation.entry.delta').map(e => e.delta)).to.deep.equal(['Hello', ' there.', 'Hi', ' back.']);
    sinon.assert.notCalled(messages.saveMessage);
    const created = events('conversation.entry.created');

    expect(created.map(e => e.entryIndex)).to.deep.equal([0, 1]);
    expect(created[0].turnId).to.equal(created[1].turnId);

    await session.finishTurn();
    await session.finishTurn();

    expect(messages.saveMessage.args.map(([message]) => [message.role, message.content[0]])).to.deep.equal([
      ['user', { type: 'text', text: 'Hello there.', contentItemId: created[0].contentItemId }],
      ['assistant', { type: 'text', text: 'Hi back.', contentItemId: created[1].contentItemId }],
    ]);
    const saved = events('conversation.message.persisted');

    expect(saved.map(e => e.message.sequence)).to.deep.equal([1, 2]);
    expect(saved.map(e => e.entryId)).to.deep.equal(created.map(e => e.entryId));
    expect(working.snapshot('connection')).to.include({ state: 'known' });
  });

  it('keeps late input ahead of assistant output in display and storage order', async () => {
    const { session, events, messages } = fixture();
    session.append('assistant', 'Answer');
    session.append('user', 'Question');

    await session.finishTurn();

    expect(events('conversation.entry.created').map(e => e.entryIndex)).to.deep.equal([1, 0]);
    expect(messages.saveMessage.args.map(([m]) => m.role)).to.deep.equal(['user', 'assistant']);
  });

  it('replaces interim hypotheses and reconciles the final input without duplicated words', async () => {
    const { session, events, messages } = fixture();
    session.replaceInputHypothesis('Hello world');
    session.replaceInputHypothesis('Hello Google');
    session.append('user', 'Hello Google.');

    await session.finishTurn();

    expect(events('conversation.entry.created')).to.have.length(1);
    expect(events('conversation.entry.content_item.updated')[0].contentItem.text).to.equal('Hello Google');
    expect(messages.saveMessage.firstCall.args[0].content[0]).to.include({ text: 'Hello Google.' });
    expect(events('conversation.message.persisted')[0].entryStatus).to.equal('completed');
  });

  it('does not block new deltas on slow persistence or merge consecutive turns', async () => {
    const { session, messages, events } = fixture();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    messages.saveMessage.onFirstCall().callsFake(async message => {
      await gate;

      return { ...message, id: 'slow', sequence: 1 } as never;
    });
    session.append('user', 'First');
    session.append('assistant', 'One');
    const first = session.finishTurn();
    session.append('user', 'Second');
    session.append('assistant', 'Two');
    const second = session.finishTurn();

    expect(events('conversation.entry.delta')).to.have.length(4);
    expect(new Set(events('conversation.entry.created').map(e => e.entryId)).size).to.equal(4);
    release();

    await Promise.all([first, second]);

    expect(messages.saveMessage.args.map(([m]) => m.content[0])).to.have.length(4);
  });

  it('seals input once and preserves interrupted text without duplicating it on End Call', async () => {
    const { session, messages, events } = fixture();
    session.append('user', 'Question');
    session.finishInput();
    session.finishInput();
    session.append('assistant', 'Unfinished');

    await session.finishTurn(true);

    session.close();

    expect(messages.saveMessage.callCount).to.equal(2);
    expect(events('conversation.message.persisted').map(e => e.entryStatus)).to.deep.equal(['completed', 'interrupted']);
    expect(events('conversation.entry.interrupted')).to.have.length(1);
  });

  it('does not mark interrupted or unconfirmed entries completed in the projector', async () => {
    const completed = sinon.spy(RealtimeTimelineProjector.prototype, 'markEntryCompleted');
    const interrupted = sinon.spy(RealtimeTimelineProjector.prototype, 'markInterrupted');

    try {
      const first = fixture();
      first.session.append('user', 'Question');
      first.session.finishInput();
      first.session.append('assistant', 'Unfinished');

      await first.session.finishTurn(true);

      sinon.assert.calledOnce(completed); // Only confirmed input, never interrupted output.
      expect(interrupted.firstCall.returnValue?.status).to.equal('interrupted');
      completed.resetHistory();
      const second = fixture('hypothesis');
      second.session.replaceInputHypothesis('Unconfirmed');

      await second.session.finishTurn();

      sinon.assert.notCalled(completed);
      expect(interrupted.lastCall.returnValue?.status).to.equal('interrupted');
      expect(second.events('conversation.entry.interrupted')).to.have.length(1);
    } finally {
      completed.restore();
      interrupted.restore();
    }
  });

  it('flushes received text on disconnect without reviving cleared connection state', async () => {
    const { session, messages, working, emit } = fixture();
    session.append('user', 'Retain this');
    session.close();
    working.clear('connection');
    const before = emit.callCount;

    await session.finishTurn();

    sinon.assert.calledOnce(messages.saveMessage);
    expect(emit.callCount).to.equal(before);
    expect(working.snapshot('connection')).to.deep.equal({ state: 'unknown' });
  });

  it('rejects storage for an inaccessible conversation and reports a sanitized failure once', async () => {
    const { session, messages, conversations, failure, events } = fixture();
    conversations.getConversation.resolves(null);
    session.append('user', 'private');
    session.append('assistant', 'private');

    await session.finishTurn();

    sinon.assert.calledOnceWithExactly(conversations.getConversation, { id: 'conversation', userId: 'owner' });
    sinon.assert.notCalled(messages.saveMessage);
    sinon.assert.calledOnceWithExactly(failure);
    expect(events('conversation.message.persisted')).to.have.length(0);
  });

  it('does not emit success or retry uncertain writes after storage failure', async () => {
    const { session, messages, failure, events } = fixture();
    messages.saveMessage.rejects(new Error('private database details'));
    session.append('user', 'Hello');
    session.append('assistant', 'Hi');

    await session.finishTurn();

    session.close();

    sinon.assert.calledOnce(messages.saveMessage);
    sinon.assert.calledOnce(failure);
    expect(events('conversation.message.persisted')).to.have.length(0);
  });

  it('isolates owners and session identities and rejects oversized turns', async () => {
    const one = fixture('one', 'alice');
    const two = fixture('two', 'bob');
    const a = one.session.append('user', 'A');
    const b = two.session.append('user', 'B');

    expect(a?.sessionId).not.to.equal(b?.sessionId);
    expect(() => one.session.append('user', 'x'.repeat(65536))).to.throw('limit');

    await one.session.finishTurn();
    await two.session.finishTurn();

    expect(one.messages.saveMessage.firstCall.args[1]).to.equal('alice');
    expect(two.messages.saveMessage.firstCall.args[1]).to.equal('bob');
  });
});
