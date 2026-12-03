import { describe, expect, it } from 'vitest';
import type { ConnectedDevice, ConnectedDeviceEventRule } from '@gaia-framework/browser-sdk';
import { deviceRuleConditionSummary, deviceRuleSummary } from './deviceRuleSummary';

describe('device rule summaries', () => {
  it('uses the triggering device labels, preserves delays and identifies disabled effects', () => {
    const devices = [{ id: 'pi', label: 'Workshop Pi',
      eventDescriptors: [{ event: 'motion', label: 'Motion detected' }],
      actionDescriptors: [{ action: 'light.on', label: 'Turn on light' }],
    }] as ConnectedDevice[];
    const rule = { deviceId: 'pi', eventType: 'motion', effects: [
      { type: 'invoke_device_action', action: 'light.on', target: { kind: 'event_device' }, delaySeconds: 3 },
      { type: 'notify', enabled: false },
    ] } as ConnectedDeviceEventRule;

    expect(deviceRuleSummary(rule, devices)).toBe('When Motion detected on Workshop Pi → Turn on light on Workshop Pi after 3s; notify you (disabled)');
    expect(deviceRuleConditionSummary({ operator: 'time_window', start: '09:00', end: '17:00' })).toBe('Between 09:00 and 17:00 (UTC)');
    expect(deviceRuleConditionSummary({ operator: 'payload_equals', path: 'motion', value: true })).toBe('motion equals true');
  });
});
