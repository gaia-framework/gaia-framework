import { requireCode } from './Session.js';

export type DevicePolicy = { enabled: boolean; idleDays: number; allowUntilRemoved: boolean };
export const devicePlatforms = ['macos', 'ios', 'ipados', 'android', 'windows', 'web'] as const;

export function devicePolicy(input?: Partial<DevicePolicy>): DevicePolicy {
  requireCode(input === undefined || (!!input && typeof input === 'object' && !Array.isArray(input)), 'Invalid trusted device policy', 503);
  const { enabled = false, idleDays = 90, allowUntilRemoved = false } = input ?? {};
  requireCode(
    typeof enabled === 'boolean' && typeof allowUntilRemoved === 'boolean' &&
      Number.isSafeInteger(idleDays) && idleDays >= 1 && idleDays <= 3650,
    'Invalid trusted device policy', 503,
  );
  return { enabled, idleDays, allowUntilRemoved: enabled && allowUntilRemoved };
}

export function deviceId(value: unknown) {
  requireCode(typeof value === 'string' && /^[0-9a-f]{64}$/.test(value));
  return value;
}

export function enrollment(input: Record<string, unknown>) {
  const { label, platform, publicKey } = input;
  requireCode(typeof label === 'string' && label.length <= 60 && label.trim() &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(label));
  requireCode(typeof platform === 'string' && (devicePlatforms as readonly string[]).includes(platform));
  requireCode(typeof publicKey === 'string' && /^[\w-]{87}$/.test(publicKey));
  return { label: label.trim(), platform, publicKey };
}
