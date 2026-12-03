import { describe, expect, it } from 'vitest';
import type { ConnectedDevice, ConnectedDeviceEventRuleEffect } from '@gaia-framework/browser-sdk';
import { defaultEffectForm, effectToForm, recommendedCooldownForEffects, serializeRuleEffect, validateCameraRuleEffect } from './deviceRuleForm';

const cameraDevice = {
  id: 'camera', status: 'online', realtimeMediaSources: [{
    sourceId: 'pi-camera-realtime', publisherModes: ['whip'], kinds: ['video'],
    profiles: [{ id: '720p15', kind: 'video', codec: 'h264', width: 1280, height: 720, framesPerSecond: 15 }],
  }],
} as ConnectedDevice;
const cameraEffect = (operation: 'start_stream' | 'start_recording' | 'analyze_stream'): ConnectedDeviceEventRuleEffect => ({
  id: 'camera-effect', type: 'realtime_media', enabled: true, required: false, delaySeconds: 4, label: 'Camera acceptance',
  target: { kind: 'device', deviceId: 'camera' }, operation, sourceId: 'pi-camera-realtime', profileId: '720p15', maximumSeconds: 60,
  ...(operation === 'analyze_stream' ? { prompt: 'Describe this view', frameCount: 3, retainEvidence: true } : {}),
});

describe('device rule round trips', () => {
  it.each(['start_stream', 'start_recording', 'analyze_stream'] as const)('preserves camera %s and its stable effect ID', operation => {
    const input = cameraEffect(operation);
    const output = JSON.parse(JSON.stringify(serializeRuleEffect(effectToForm(input))));
    expect(output).toEqual(input);
  });

  it('retains custom structured action payloads without advertised parameter metadata', () => {
    const payload = { channel: 3, nested: { safe: true }, sequence: [2, 4] };
    const form = effectToForm({ type: 'invoke_device_action', action: 'custom', target: { kind: 'event_device' }, payload });
    expect(serializeRuleEffect(form)).toMatchObject({ type: 'invoke_device_action', payload });
    expect(serializeRuleEffect({ ...form, action: 'different' })).not.toHaveProperty('payload');
  });

  it.each(['post_message', 'run_ai'] as const)('does not turn notifications back on for %s', type => {
    const input: ConnectedDeviceEventRuleEffect = type === 'post_message'
      ? { type, notify: false, includeEventMedia: true }
      : { type, instructions: 'Summarize', notifyOnCompletion: false, includeEventMedia: true };
    const result = serializeRuleEffect(effectToForm(input));
    expect(result).toMatchObject(input);
  });

  it.each(['notify', 'post_message', 'run_ai'] as const)('preserves origin-conversation delivery for an existing %s effect', type => {
    const input: ConnectedDeviceEventRuleEffect = type === 'run_ai'
      ? { id: 'origin-effect', type, delivery: 'origin_conversation', instructions: 'Summarize the event.' }
      : { id: 'origin-effect', type, delivery: 'origin_conversation', message: 'Event received.' };
    expect(serializeRuleEffect(effectToForm(input))).toMatchObject(input);
  });

  it('respects an explicitly rebuilt empty payload instead of resurrecting original properties', () => {
    const form = effectToForm({ type: 'invoke_device_action', action: 'custom', payload: { optional: 'old' } });
    expect(serializeRuleEffect(form, {})).toMatchObject({ payload: {} });
  });

  it('preserves unfamiliar properties but refuses to rewrite an unsupported effect type', () => {
    const input = { type: 'notify' as const, message: 'hello', futureSetting: { enabled: true } };
    expect(serializeRuleEffect(effectToForm(input))).toMatchObject(input);
    const unsupported = { type: 'future_effect' } as unknown as ConnectedDeviceEventRuleEffect;
    expect(() => serializeRuleEffect(effectToForm(unsupported))).toThrow('unsupported effect');
  });

  it('does not carry camera fields across an intentional effect type change', () => {
    const form = effectToForm(cameraEffect('start_stream'));
    const result = serializeRuleEffect({ ...defaultEffectForm('notify'), id: form.id });
    expect(result).not.toHaveProperty('profileId');
    expect(result.id).toBe(form.id);
  });
});

describe('camera rule validation', () => {
  it('uses the existing bounded defaults and camera cooldown', () => {
    expect(defaultEffectForm('realtime_media')).toMatchObject({ maximumSeconds: '300', frameCount: '1', retainEvidence: false });
    expect(recommendedCooldownForEffects([{ type: 'realtime_media' }, { type: 'invoke_device_action' }])).toBe(300);
  });

  it('accepts advertised profiles on a specific or event device, including an offline device', () => {
    const form = effectToForm(cameraEffect('analyze_stream'));
    expect(validateCameraRuleEffect([cameraDevice], '', form)).toBeUndefined();
    expect(validateCameraRuleEffect([{ ...cameraDevice, status: 'offline' }], 'camera', { ...form, targetKind: 'event_device' })).toBeUndefined();
  });

  it.each(['29', '1801', 'NaN', '30.5', ''])('rejects invalid duration %s', maximumSeconds => {
    expect(validateCameraRuleEffect([cameraDevice], '', { ...effectToForm(cameraEffect('start_recording')), maximumSeconds })).toContain('duration');
  });

  it.each(['0', '6', '1.2', 'NaN'])('rejects invalid analysis frame count %s', frameCount => {
    expect(validateCameraRuleEffect([cameraDevice], '', { ...effectToForm(cameraEffect('analyze_stream')), frameCount })).toContain('frames');
  });

  it('rejects unadvertised, revoked and cross-device profiles without emitting a request', () => {
    const form = effectToForm(cameraEffect('start_stream'));
    expect(validateCameraRuleEffect([cameraDevice], '', { ...form, profileId: '4k' })).toContain('advertised');
    expect(validateCameraRuleEffect([cameraDevice], '', { ...form, targetDeviceId: 'someone-else' })).toContain('advertised');
    expect(validateCameraRuleEffect([{ ...cameraDevice, status: 'revoked' }], '', form)).toContain('advertised');
  });

  it('never combines a profile from one advertised source with another source ID', () => {
    const sources = cameraDevice.realtimeMediaSources!;
    const device = { ...cameraDevice, realtimeMediaSources: [
      ...sources,
      { ...sources[0], sourceId: 'second-source', profiles: [{ ...sources[0].profiles[0], id: '1080p30' }] },
    ] };
    const form = effectToForm(cameraEffect('start_stream'));
    expect(validateCameraRuleEffect([device], '', { ...form, profileId: '1080p30' })).toContain('advertised');
    expect(validateCameraRuleEffect([device], '', { ...form, sourceId: 'second-source', profileId: '1080p30' })).toBeUndefined();
  });

  it('rejects non-WHIP sources and missing explicit targets', () => {
    const form = effectToForm(cameraEffect('start_stream'));
    const device = { ...cameraDevice, realtimeMediaSources: cameraDevice.realtimeMediaSources!.map(source => ({ ...source, publisherModes: [] })) };
    expect(validateCameraRuleEffect([device], '', form)).toContain('advertised');
    expect(validateCameraRuleEffect([cameraDevice], '', { ...form, targetDeviceId: '' })).toContain('target camera device');
  });

  it.each(['', ' ', 'x'.repeat(8001)])('requires a bounded analysis prompt', prompt => {
    expect(validateCameraRuleEffect([cameraDevice], '', { ...effectToForm(cameraEffect('analyze_stream')), prompt })).toContain('prompt');
  });
});
