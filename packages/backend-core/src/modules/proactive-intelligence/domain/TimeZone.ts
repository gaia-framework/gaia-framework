import moment from 'moment-timezone';

// Intl accepts numeric offsets and abbreviations that calendar rules cannot
// reliably turn into local workdays. Keep named aliases with the correct case.
const names = new Set(moment.tz.names().filter((name) => name.includes('/')));

export function supportedTimeZone(zone: string) {
  if (zone === 'UTC' || zone === 'GMT') return true;
  if (!names.has(zone)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}
