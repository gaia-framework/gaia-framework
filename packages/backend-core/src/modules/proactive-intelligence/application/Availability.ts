import type { Account, Sources } from './Ports.js';

// A focus timer never requires connected access. Calendar, device and call
// checks are opt-in and should delay interruptions, never hide inbox items.
export async function interruptionHold(sources: Sources, owner: Account, now: number, sessionId?: string) {
  const p = owner.settings;
  if (!p.enabled || p.paused || p.shadow) return;
  if (Date.parse(p.focusUntil ?? '') > now) return 'focus' as const;
  if (!p.respectAvailability) return;
  try {
    if (!sources.busy) return 'unknown' as const;
    if (await sources.busy(owner, now, sessionId)) return 'busy' as const;
  } catch {
    return 'unknown' as const;
  }
}
