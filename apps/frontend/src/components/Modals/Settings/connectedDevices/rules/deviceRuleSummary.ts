import type { ConnectedDevice, ConnectedDeviceEventRule, ConnectedDeviceEventRuleCondition, ConnectedDeviceEventRuleEffect } from '@gaia-framework/browser-sdk';

const deviceName = (device?: ConnectedDevice, fallback = 'the triggering device') =>
  device?.label || device?.deviceName || device?.id || fallback;

const effectSummary = (effect: ConnectedDeviceEventRuleEffect, devices: ConnectedDevice[], triggeringDevice?: ConnectedDevice) => {
  let description: string;
  switch (effect.type) {
    case 'notify': description = 'notify you'; break;
    case 'post_message': description = 'post a message'; break;
    case 'run_ai': description = 'run GAIA'; break;
    default: {
      const targetId = effect.target?.kind === 'device' ? effect.target.deviceId : undefined;
      const target = targetId ? devices.find(device => device.id === targetId) : triggeringDevice;
      const targetName = deviceName(target, targetId || 'the triggering device');
      if (effect.type === 'invoke_device_action') {
        const action = target?.actionDescriptors?.find(descriptor => descriptor.action === effect.action);
        description = `${action?.label || effect.action} on ${targetName}`;
      } else {
        const operations = { start_stream: 'start streaming', start_recording: 'start recording', analyze_stream: 'analyze the camera' };
        description = `${operations[effect.operation]} on ${targetName}`;
      }
    }
  }

  if (effect.delaySeconds) description += ` after ${effect.delaySeconds}s`;
  if (effect.enabled === false) description += ' (disabled)';
  return description;
};

export function deviceRuleSummary(rule: ConnectedDeviceEventRule, devices: ConnectedDevice[]) {
  const device = devices.find(candidate => candidate.id === rule.deviceId);
  const event = device?.eventDescriptors?.find(descriptor => descriptor.event === rule.eventType);
  const source = rule.deviceId ? deviceName(device, rule.deviceId) : 'any device';
  const effects = rule.effects.map(effect => effectSummary(effect, devices, device)).join('; ') || 'no effects configured';

  return `When ${event?.label || rule.eventType} on ${source} → ${effects}`;
}

export function deviceRuleConditionSummary(condition?: ConnectedDeviceEventRuleCondition | null): string {
  if (!condition) return 'Every matching event';
  if (condition.operator === 'time_window') {
    return `Between ${condition.start} and ${condition.end} (${condition.timezone || 'UTC'})`;
  }

  const comparison = { payload_equals: 'equals', number_greater_than: 'is greater than', number_less_than: 'is less than' };
  return `${condition.path} ${comparison[condition.operator]} ${JSON.stringify(condition.value)}`;
}
