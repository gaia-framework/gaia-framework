export type WorkUpdates = 'inherit' | 'on_request';

// Preserve calls through older adapters when the owner edited neither setting.
export function chatPreferences(fresh?: boolean, updates?: WorkUpdates): [boolean?, WorkUpdates?] {
  if (updates !== undefined) return [fresh, updates];
  return fresh === undefined ? [] : [fresh];
}
