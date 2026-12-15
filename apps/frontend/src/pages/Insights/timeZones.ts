export const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function zoneKey(zone: string) {
  if (!zone || (zone !== 'UTC' && zone !== 'GMT' && !zone.includes('/'))) return;
  try {
    const canonical = new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone;
    // Intl corrects casing silently. The account API requires exact zone names,
    // including on older records. Preserve legitimate aliases such as US/Eastern.
    if (zone !== canonical && zone.toLowerCase() === canonical.toLowerCase()) return;
    if (zone.includes('/') && !/^[A-Z]/.test(zone)) return;
    return canonical;
  } catch {
    return;
  }
}

export function timeInZone(at: number, zone: string) {
  return new Date(at).toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: zone,
    timeZoneName: 'short',
  });
}

// The HTML editor has no time-zone information. Format in the account zone,
// then require an exact round trip through one and only one possible offset.
export function wallTime(at: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const value = (name: string) => parts.find((part) => part.type === name)?.value;
  return (
    value('year') + '-' + value('month') + '-' + value('day') + 'T' + value('hour') + ':' + value('minute')
  );
}

export function targetInstant(value: string, zone: string) {
  const wall = Date.parse(value + 'Z');
  if (!Number.isFinite(wall) || !zoneKey(zone)) return;
  const day = 86_400_000;
  const offsets = new Set([wall - day, wall, wall + day].map((t) => Date.parse(wallTime(t, zone) + 'Z') - t));
  const matches = [...offsets].map((offset) => wall - offset).filter((t) => wallTime(t, zone) === value);
  if (matches.length === 1) return matches[0];
}
