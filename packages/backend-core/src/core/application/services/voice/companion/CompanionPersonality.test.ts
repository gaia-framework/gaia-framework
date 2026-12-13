import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { AdaptiveIdentityService } from '../../identity/AdaptiveIdentityService.js';
import { CompanionDirector } from './CompanionDirector.js';
import { VoiceCompanionService } from './VoiceCompanionService.js';
import { CompanionDecisions } from './CompanionDecisions.js';
import { CompanionPersonality } from './CompanionPersonality.js';

describe('Voice companion personality scope', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());
  const scope = { version: 1, mode: 'project-only', projectId: 'p' } as const;
  function fixture() {
    const resolve = sandbox.stub().resolves(scope);
    const explicitPreferences = sandbox.stub().resolves([{ content: 'Use gentle encouragement.', id: 'hidden' }]);
    const list = sandbox.stub().resolves([
      { quote: 'Prefer brief answers.', state: 'stated', supersededAt: null },
      { quote: 'Old', state: 'stated', supersededAt: 123 },
      { quote: 'An inference', state: 'observed' },
    ]);
    const companionTraits = sandbox.stub().resolves(['Thoughtful', 'A'.repeat(181), '', 'Thoughtful', 'Playful', 'Extra']);
    const getOptionalBoolean = sandbox.stub().returns(true);
    const service = new CompanionPersonality({ resolve }, { explicitPreferences, list }, { companionTraits }, { getOptionalBoolean });
    return { resolve, explicitPreferences, list, companionTraits, getOptionalBoolean, read: () => service.read('owner', 'room') };
  }

  it('uses only scoped preferences and profile traits, with no IDs, evidence or stored reaction history', async () => {
    const f = fixture();
    assert.deepEqual(await f.read(), {
      preferences: ['Use gentle encouragement.', 'Prefer brief answers.'], traits: ['Thoughtful', 'Playful'],
    });
    sinon.assert.calledOnceWithExactly(f.resolve, 'owner', 'room');
    sinon.assert.calledOnceWithExactly(f.explicitPreferences, 'owner', scope);
    sinon.assert.calledOnceWithExactly(f.list, 'owner', scope, 'user_model');
    sinon.assert.calledOnceWithExactly(f.companionTraits, 'owner', 'room', scope);
  });

  it('excludes fresh chats before lookup and honors disabled memory and identity', async () => {
    const f = fixture();
    f.resolve.resolves({ ...scope, fresh: true });
    assert.equal(await f.read(), undefined);
    sinon.assert.notCalled(f.companionTraits);
    f.resolve.resolves(scope);
    f.getOptionalBoolean.returns(false);
    f.companionTraits.resolves([]);
    assert.equal(await f.read(), undefined);
    sinon.assert.notCalled(f.explicitPreferences);
    sinon.assert.notCalled(f.list);
  });

  it('uses the active participant across calls and drops traits on revocation or a project mismatch', async () => {
    type Dependencies = ConstructorParameters<typeof AdaptiveIdentityService>;
    const owner = { userId: 'caller', assistantId: 'assistant' };
    const participant = sandbox.stub().resolves(owner);
    const policy = sandbox.stub().resolves({ mode: 'use', revision: 2, conversationLearning: false });
    const trait = { projectId: 'p', kind: 'preference', content: 'Soft gestures', evidence: 'private' };
    const profile = sandbox.stub().resolves([
      trait, { ...trait, retired: true, content: 'Old' }, { ...trait, kind: 'experience', content: 'Journal' },
    ]);
    const scopes = { resolve: sandbox.stub().resolves(scope), forProject: sandbox.stub() };
    const getOptionalBoolean = sandbox.stub().returns(true);
    const shadow = getOptionalBoolean.withArgs('adaptiveIdentity.shadow').returns(false);
    const isEnabled = sandbox.stub().resolves(true);
    const identity = new AdaptiveIdentityService(
      { participant, policy, profile } as unknown as Dependencies[0],
      { getOptionalBoolean, getOptionalString: sandbox.stub() } as unknown as Dependencies[1],
      scopes, undefined, { isEnabled } as unknown as Dependencies[4],
    );
    const memory = { explicitPreferences: sandbox.stub().resolves([]), list: sandbox.stub().resolves([]) };
    const personality = new CompanionPersonality(scopes, memory, identity, { getOptionalBoolean });
    const choose = sandbox.stub().resolves({
      gesture: 'rest', face: 'Attentive', mood: 'steady', style: 'keep', delivery: 'still', sequence: 'single',
    });
    const director = new CompanionDirector({ choose }, personality);
    const find = sandbox.stub().callsFake(async (sessionId: string) => ({
      sessionId, userId: 'caller', conversationId: 'room-' + sessionId, status: 'active', leaseExpiresAt: Date.now() + 5000,
    }));
    const service = new VoiceCompanionService({ find }, new CompanionDecisions(director));
    const now = sandbox.stub(Date, 'now').returns(10_000);
    let time = 10_000;
    async function call(id: string) {
      now.returns(time += 1_000);
      await service.decide(id, 'caller', { personalize: true, lines: [{ speaker: 'user', text: 'Hi' }] },
        new AbortController().signal);
      return JSON.parse(choose.lastCall.args[0]).personality;
    }
    const expected = { traits: ['Soft gestures'], preferences: [] };
    assert.deepEqual(await call('first'), expected);
    assert.deepEqual(await call('second'), expected);
    assert.deepEqual(participant.args, [['caller', 'room-first'], ['caller', 'room-second']]);
    sinon.assert.alwaysCalledWithExactly(profile, owner, scope);
    shadow.returns(true);
    assert.equal(await call('shadow'), undefined);
    shadow.returns(false);
    isEnabled.resolves(false);
    assert.equal(await call('history-off'), undefined);
    isEnabled.resolves(true);
    policy.resolves({ mode: 'off' });
    assert.equal(await call('disabled'), undefined);
    sinon.assert.calledTwice(profile);
    policy.resolves({ mode: 'use' });
    profile.resolves([{ ...trait, projectId: 'other' }]);
    assert.equal(await call('blocked'), undefined);
    sinon.assert.calledThrice(profile);
  });
});
