import type {
  ConnectedDevice,
  ConnectedDeviceEvent,
  ConnectedDeviceEventRule,
} from '@gaia-framework/browser-sdk';

export type DeviceRuleEventTypeOption = {
  value: string;
  label: string;
  deviceIds: Set<string>;
};

export const buildDeviceRuleEventTypeOptions = (
  devices: ConnectedDevice[],
  deviceEvents: Record<string, ConnectedDeviceEvent[]>,
  rules: ConnectedDeviceEventRule[],
): DeviceRuleEventTypeOption[] => {
  const options = new Map<string, DeviceRuleEventTypeOption>();

  const addOption = (eventType?: string | null, label?: string | null, deviceId?: string | null) => {
    const value = eventType?.trim();
    if (!value) {
      return;
    }

    const existing = options.get(value) ?? {
      value,
      label: value,
      deviceIds: new Set<string>(),
    };

    const trimmedLabel = label?.trim();
    if (trimmedLabel && existing.label === existing.value) {
      existing.label = `${trimmedLabel} (${value})`;
    }

    if (deviceId) {
      existing.deviceIds.add(deviceId);
    }

    options.set(value, existing);
  };

  for (const device of devices) {
    for (const descriptor of [...(device.eventDescriptors ?? []), ...(device.latestConnection?.eventDescriptors ?? [])]) {
      addOption(descriptor.event, descriptor.label, device.id);
    }

    for (const eventType of [...(device.supportedEvents ?? []), ...(device.latestConnection?.supportedEvents ?? [])]) {
      addOption(eventType, null, device.id);
    }

    for (const event of deviceEvents[device.id] ?? []) {
      addOption(event.eventType, null, device.id);
    }
  }

  for (const rule of rules) {
    addOption(rule.eventType, null, rule.deviceId);
  }

  return [...options.values()].sort((a, b) => a.label.localeCompare(b.label));
};
