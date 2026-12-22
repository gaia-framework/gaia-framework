import { AppError } from '../../../../shared/types/errorTypes.js';

export const previousCapabilities = new Set([
  'gmail.read', 'gmail.send', 'drive.read', 'outlook.read', 'outlook.send',
  'onedrive.read', 'calendar.read', 'calendar.write',
]);

/** Older editors submit a full list but can only edit the original permissions. */
export function preserveDeskPermissions<T extends string>(requested: T[], enabled: T[] = [], version?: 2): T[] {
  if (version === 2) return requested;
  // Older clients may echo existing grants. Reject attempts to add a Desk grant
  // without full-list semantics before replacing any of the legacy permissions.
  if (requested.some(permission => !previousCapabilities.has(permission) && !enabled.includes(permission)))
    throw new AppError(400, 'Supply capabilityVersion 2 and the complete list of permissions to enable Desk access.');

  return [
    ...requested.filter(permission => previousCapabilities.has(permission)),
    ...enabled.filter(permission => !previousCapabilities.has(permission)),
  ];
}
