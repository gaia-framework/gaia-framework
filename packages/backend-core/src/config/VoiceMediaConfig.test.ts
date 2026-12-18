import assert from 'node:assert/strict';
import { VoiceMediaConfig } from './VoiceMediaConfig.js';

describe('Conversational delegation configuration', () => {
  it('bounds the first-tool decision independently of execution and approval time', () => {
    assert.equal(VoiceMediaConfig.parse({}).singleDecisionTimeoutMs, 8_000);
    assert.equal(VoiceMediaConfig.parse({ singleDecisionTimeoutMs: '2500' }).singleDecisionTimeoutMs, 2_500);

    for (const value of [null, '', 0, 499, 500.5, 8_001, 'invalid', [1_000]]) {
      assert.equal(VoiceMediaConfig.safeParse({ singleDecisionTimeoutMs: value }).success, false);
      assert.equal(VoiceMediaConfig.safeParse({ singleDecisionTimeoutOverrides: { 'azure/model': value } }).success, false);
    }
  });

  it('accepts only exact qualified model names for first-tool timeout overrides', () => {
    assert.deepEqual(VoiceMediaConfig.parse({}).singleDecisionTimeoutOverrides, {});
    const singleDecisionTimeoutOverrides = { 'openai/gpt-6.2-sol': '500', 'azure/team-model': 8_000 };
    assert.deepEqual(VoiceMediaConfig.parse({ singleDecisionTimeoutOverrides }).singleDecisionTimeoutOverrides,
      { 'openai/gpt-6.2-sol': 500, 'azure/team-model': 8_000 });

    for (const model of ['', 'model', '/model', 'azure/', 'azure/has spaces', 'azure/*', '*/model'])
      assert.equal(VoiceMediaConfig.safeParse({ singleDecisionTimeoutOverrides: { [model]: 2_500 } }).success, false);
  });

  it('keeps speculative tool planning in shadow mode opt-in', () => {
    assert.equal(VoiceMediaConfig.parse({}).speculativeToolPlanningShadow, false);
    assert.equal(VoiceMediaConfig.parse({ speculativeToolPlanningShadow: true }).speculativeToolPlanningShadow, true);
    assert.equal(VoiceMediaConfig.safeParse({ speculativeToolPlanningShadow: 'yes' }).success, false);
  });

  it('defaults companion direction to Luna and accepts qualified model overrides independently of voice', () => {
    assert.equal(VoiceMediaConfig.parse({}).companionModel, 'openai/gpt-6-luna');
    assert.equal(VoiceMediaConfig.parse({ companionModel: 'azure/custom' }).companionModel, 'azure/custom');
    for (const companionModel of ['', 'luna', 'openai/', 'openai/has spaces'])
      assert.equal(VoiceMediaConfig.safeParse({ companionModel }).success, false);
  });

  it('defaults to client delegation and accepts an explicit hosted model', () => {
    assert.equal(VoiceMediaConfig.parse({}).delegationMode, 'client');
    assert.equal(VoiceMediaConfig.parse({ delegationMode: 'responses', responsesModel: 'example' }).responsesModel, 'example');
    assert.equal(VoiceMediaConfig.safeParse({ delegationMode: 'auto' }).success, false);
    assert.equal(VoiceMediaConfig.safeParse({ responsesModel: ' ' }).success, false);
  });

  it('enables standby only for a configured whole-second timeout between 5 and 60', () => {
    assert.equal(VoiceMediaConfig.parse({}).standbyTimeoutSeconds, undefined);
    assert.equal(VoiceMediaConfig.parse({ standbyTimeoutSeconds: '' }).standbyTimeoutSeconds, undefined);

    for (const timeout of [5, '30', 60])
      assert.equal(VoiceMediaConfig.parse({ standbyTimeoutSeconds: timeout }).standbyTimeoutSeconds, Number(timeout));

    for (const timeout of [4, 60.5, 61, 'off', null, [15]])
      assert.equal(VoiceMediaConfig.safeParse({ standbyTimeoutSeconds: timeout }).success, false);
  });

  it('validates optional qualified backend model names', () => {
    assert.equal(VoiceMediaConfig.parse({}).backendModels, undefined);

    const backendModels = { intent: 'azure/gpt-5.6-luna', run: 'azure/gpt-6-astra' };

    assert.deepEqual(VoiceMediaConfig.parse({ backendModels }).backendModels, backendModels);

    for (const intent of ['', 'gpt-5.6-luna', 'azure/'])
      assert.equal(VoiceMediaConfig.safeParse({ backendModels: { intent } }).success, false);
  });

  it('requires an explicit model for an optional intent reasoning effort', () => {
    for (const effort of ['none', 'low', 'max']) {
      const backendModels = { intent: 'azure/gpt-6-luna', intentReasoningEffort: effort };
      assert.deepEqual(VoiceMediaConfig.parse({ backendModels }).backendModels, backendModels);
    }
    assert.equal(VoiceMediaConfig.safeParse({ backendModels: { intentReasoningEffort: 'none' } }).success, false);
    assert.equal(VoiceMediaConfig.safeParse({ backendModels: { intent: 'azure/gpt-6-luna', intentReasoningEffort: 'fast' } }).success, false);
  });

  it('requires an explicit model for optional Run reasoning without changing defaults', () => {
    for (const effort of ['none', 'low', 'max']) {
      const backendModels = { run: 'azure/gpt-6-sol', runReasoningEffort: effort };
      assert.deepEqual(VoiceMediaConfig.parse({ backendModels }).backendModels, backendModels);
    }
    assert.equal(VoiceMediaConfig.safeParse({ backendModels: { runReasoningEffort: 'none' } }).success, false);
    assert.equal(VoiceMediaConfig.safeParse({ backendModels: { run: 'azure/gpt-6-sol', runReasoningEffort: 'fast' } }).success, false);
  });

  it('keeps the scoped prompt opt-in without requiring rollout switches', () => {
    assert.equal(VoiceMediaConfig.parse({}).scopedIntentReview, false);
    assert.equal(VoiceMediaConfig.safeParse({ scopedIntentReview: true }).success, true);
  });

  it('rejects retired settings instead of silently selecting old behavior', () => {
    for (const name of ['taskCoordinationV2', 'requestContextV1', 'requestIntakeV1', 'delegationLedIntake']) {
      assert.equal(VoiceMediaConfig.safeParse({ [name]: true }).success, false);
      assert.equal(VoiceMediaConfig.safeParse({ [name]: false }).success, false);
    }
  });
});

describe('Explicit LiveKit voice connection validation', () => {
  const connection = {
    deployment: 'cloud',
    apiUrl: 'https://voice.example.invalid',
    websocketUrl: 'wss://voice.example.invalid',
    apiKey: 'voice-key',
    apiSecret: 'voice-secret'
  };

  it('accepts a TLS Cloud connection', () => {
    const configured = VoiceMediaConfig.parse({ livekit: { connectionSource: 'explicit', connection } });

    assert.deepEqual(configured.livekit.connection, connection);
  });

  it('retains HTTP/WebSocket support for self-hosted connections', () => {
    const local = {
      ...connection,
      deployment: 'self_hosted',
      apiUrl: 'http://127.0.0.1:7880',
      websocketUrl: 'ws://127.0.0.1:7880'
    };
    const configured = VoiceMediaConfig.parse({ livekit: { connectionSource: 'explicit', connection: local } });

    assert.deepEqual(configured.livekit.connection, local);
  });

  for (const [field, value] of [
    ['apiUrl', 'http://voice.example.invalid'],
    ['websocketUrl', 'ws://voice.example.invalid'],
    ['apiUrl', 'ftp://voice.example.invalid'],
    ['websocketUrl', 'wss://user:password@voice.example.invalid'],
    ['apiSecret', '']
  ] as const) {
    it(`rejects invalid explicit ${field}: ${value}`, () => {
      const result = VoiceMediaConfig.safeParse({
        livekit: { connectionSource: 'explicit', connection: { ...connection, [field]: value } }
      });

      assert.equal(result.success, false);
    });
  }
});
