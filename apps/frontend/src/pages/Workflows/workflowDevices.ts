import type { ConnectedDevice } from '@gaia-framework/browser-sdk';

export function trustedWorkflowDevice(device: ConnectedDevice) {
  return device.trusted && !device.revokedAt && device.status !== 'revoked';
}

export function workflowDeviceEvents(device?: ConnectedDevice) {
  const names = device?.supportedEvents ?? [];
  const descriptors = device?.eventDescriptors ?? [];
  return [...new Set([...names, ...descriptors.map((item) => item.event)])].sort((a, b) => a.localeCompare(b));
}
