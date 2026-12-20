export const previousCapabilities = new Set([
  'gmail.read', 'gmail.send', 'drive.read', 'outlook.read', 'outlook.send',
  'onedrive.read', 'calendar.read', 'calendar.write',
]);

/** Older editors submit a full list but can only edit the original permissions. */
export function preserveDeskPermissions<T extends string>(requested: T[], enabled: T[] = [], version?: 2): T[] {
  if (version === 2) return requested;

  return [
    ...requested.filter(permission => previousCapabilities.has(permission)),
    ...enabled.filter(permission => !previousCapabilities.has(permission)),
  ];
}
