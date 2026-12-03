import assert from 'node:assert/strict';
import { archivedToolReportHistory, autonomousContextProfile } from '../../../acceptance/runs/AutonomousContextProfiles.ts';

describe('Autonomous context qualification profiles', () => {
  it('preserves the default OpenAI stress context, larger continuation, and three-compaction requirement', () => {
    const profile = autonomousContextProfile('openai', 'auto');
    assert.equal(profile.name, 'small-stress');
    assert.deepEqual(profile.context, { mode: 'auto', contextWindowTokens: 18_432, triggerRatio: 0.65, targetRatio: 0.45 });
    assert.deepEqual(profile.continuationContext, { ...profile.context, contextWindowTokens: 32_768 });
    assert.equal(profile.operatorWindowTokens, 32_768);
    assert.equal(profile.minimumCodingCompactions, 3);
  });

  it('preserves the Azure stress profile and explicit disabled compaction mode', () => {
    const profile = autonomousContextProfile('azure', 'disabled');
    assert.deepEqual(profile.context, { mode: 'disabled', contextWindowTokens: 131_072, triggerRatio: 0.5, targetRatio: 0.35 });
    assert.deepEqual(profile.context, profile.continuationContext);
    assert.equal(profile.minimumCodingCompactions, 0);
  });

  it('uses the verified OpenAI model window with normal ratios for both initial and attached Runs', () => {
    const profile = autonomousContextProfile('openai', 'auto', 'model-window');
    assert.deepEqual(profile.context, { mode: 'auto', contextWindowTokens: 1_050_000, triggerRatio: 0.75, targetRatio: 0.5 });
    assert.deepEqual(profile.context, profile.continuationContext);
    assert.equal(profile.operatorWindowTokens, 1_050_000);
    assert.equal(profile.reservedOutputTokens, 4096);
    assert.equal(Math.floor((profile.operatorWindowTokens - profile.reservedOutputTokens) * profile.context.triggerRatio!), 784_428);
    assert.equal(profile.minimumCodingCompactions, 0);
    assert.equal(profile.countingMethod, 'provider-input-tokens');
  });

  it('keeps the Azure input ceiling and estimated byte counting explicit', () => {
    const profile = autonomousContextProfile('azure', 'auto', 'model-window');
    assert.equal(profile.operatorWindowTokens - profile.reservedOutputTokens, 922_000);
    assert.equal(profile.context.triggerRatio, 0.75);
    assert.equal(profile.context.targetRatio, 0.5);
    assert.equal(profile.countingMethod, 'full-envelope-byte-estimate');
  });

  it('rejects unrecognized profiles before backend or provider startup', () => {
    assert.throws(() => autonomousContextProfile('openai', 'auto', 'typo'), /Select small-stress, portable-small-stress, portable-history-stress or model-window/);
  });

  for (const provider of ['google', 'anthropic'] as const) {
    it(`admits projected ${provider} historical tool activity before continuation compaction without changing the initial task`, () => {
      const profile = autonomousContextProfile(provider, 'auto', 'portable-history-stress');
      assert.deepEqual(profile.context, autonomousContextProfile(provider, 'auto').context);
      assert.deepEqual(profile.continuationContext,
        { mode: 'auto', contextWindowTokens: 65_536, triggerRatio: 0.55, targetRatio: 0.53 });
      const usable = profile.operatorWindowTokens - profile.reservedOutputTokens;
      assert.equal(usable, 61_440);
      assert(43_783 < usable, 'The measured full-history cancellation request must fit before compaction');
      assert(34_462 > usable * profile.continuationContext.triggerRatio!, 'The measured later coding history must trigger compaction');
      assert.equal(Math.floor(usable * profile.continuationContext.targetRatio!) - 28_397, 4166,
        'The preserved recent suffix requires room for a summary within the target');
      assert.equal(profile.targetCodingCompactions, 3);
      assert.equal(autonomousContextProfile(provider, 'disabled', 'portable-history-stress').continuationContext.mode, 'disabled');
      assert.throws(() => autonomousContextProfile('openai', 'auto', 'portable-history-stress'));
    });

    it(`keeps the ${provider} portable stress window distinct from the model window and reports a compaction goal`, () => {
      const profile = autonomousContextProfile(provider, 'auto');
      assert.equal(profile.name, 'portable-small-stress');
      assert.deepEqual(profile.context, { mode: 'auto', contextWindowTokens: 32_768, triggerRatio: 0.78, targetRatio: 0.60 });
      assert.deepEqual(profile.continuationContext, profile.context);
      assert.equal(profile.minimumCodingCompactions, 0);
      assert.equal(profile.targetCodingCompactions, 3);
      assert.equal(profile.countingMethod, 'provider-input-tokens');
      assert.equal(autonomousContextProfile(provider, 'disabled').targetCodingCompactions, 0);
      assert.equal(autonomousContextProfile(provider, 'auto', 'model-window').operatorWindowTokens,
        provider === 'google' ? 1_048_576 : 1_000_000);
      assert.throws(() => autonomousContextProfile(provider, 'auto', 'small-stress'));
    });
  }

  it('generates bounded deterministic assistant reports without changing task instructions', () => {
    const first = archivedToolReportHistory(3, 2);
    assert.deepEqual(first, archivedToolReportHistory(3, 2));
    assert.equal(first.length, 3);
    assert(first.every(page => page.role === 'assistant' && page.content.startsWith('Archived diagnostic page 2-')));
    assert.notDeepEqual(first, archivedToolReportHistory(3, 3));
    assert.deepEqual(archivedToolReportHistory(0), []);
    assert.throws(() => archivedToolReportHistory(2001));
    assert.throws(() => archivedToolReportHistory(-1));
    assert.throws(() => archivedToolReportHistory(1.5));
    assert.throws(() => archivedToolReportHistory(1, -1));
  });
});
