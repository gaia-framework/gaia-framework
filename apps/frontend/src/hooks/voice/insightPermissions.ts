import type { UserEventsContextValue } from '../../contexts/UserEventsContext';

// A prompt and the reply have separate lifetimes. Stop either immediately when
// permission or source access changes, including edits made on another device.
export function onInsightRevocation(events: UserEventsContextValue | null, stop: () => void) {
  return events?.subscribe(({ type, payload }) => {
    if (type !== 'insight.changed' || !('reason' in payload)) return;
    if (payload.reason === 'preferences' || payload.reason === 'withdrawal') stop();
  });
}
