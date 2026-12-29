import moment from 'moment-timezone';
import { day } from './Insight.js';
import { targetDay, localTime } from './Timing.js';

export type ZonePeriod = { since: number; zone: string };

export function recordingZone(periods: ZonePeriod[], observed: number) {
  return [...periods].reverse().find((entry) => entry.since <= observed)?.zone;
}

// Preserve the zone chosen when the owner made the statement. If history
// falls outside this bound, older local times cannot authorize an interruption.
export function trackZone(periods: ZonePeriod[], zone: string, now: number) {
  if (periods.at(-1)?.zone === zone) return periods;
  return [...periods.slice(-31), { since: now, zone }];
}

export function uniqueInstant(date: string, hour: number, minute: number, zone: string) {
  const rules = moment.tz.zone(zone);
  if (!rules) return;
  const wall = Date.parse(date) + (hour * 60 + minute) * 60_000;
  const offsets = new Set([rules.utcOffset(wall - day), rules.utcOffset(wall + day)]);
  const matches = [...offsets]
    .map((offset) => wall + offset * 60_000)
    .filter((utc) => utc - rules.utcOffset(utc) * 60_000 === wall);
  // Neither missing spring times nor either side of a repeated hour is unique.
  return matches.length === 1 ? matches[0] : undefined;
}

const timePattern = /\b(\d{1,2})(?::(\d{2})(?:\s*(am|pm))?|\s*(am|pm))\b/gi;
const otherZone =
  /\b(?:[a-z]{1,2}[sd]t|gmt|eastern|pacific|mountain|central|london|tokyo|new york|local) (?:time|zone)\b|\b(?:[ecmp][sd]?t|cet|cest|gmt|ist|bst|aest|jst|pacific|eastern)\b/i;
const explicitZone = /\b(?:[A-Z]{2,5}T|GMT|Z|[A-Za-z]+\/[A-Za-z_]+)\b|[+-]\d\d:?\d\d\b/;

function clockHour(h: number, period: string | undefined) {
  if (!period) return h;
  return (h % 12) + (period === 'pm' ? 12 : 0);
}

function clockParts(match: RegExpMatchArray) {
  const period = (match[3] ?? match[4])?.toLowerCase();
  const h = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  if (minute > 59 || h > 23 || (period && (h < 1 || h > 12))) return;
  const hour = clockHour(h, period);
  return { hour, minute };
}

function dayPart(text: string): [number, number] | undefined {
  if (/\bthis morning\b/i.test(text)) return [0, 11];
  if (/\bthis afternoon\b/i.test(text)) return [12, 18];
  if (/\b(?:tonight|this evening)\b/i.test(text)) return [17, 23];
}

function qualifiedClock(text: string, match: RegExpMatchArray) {
  const clock = clockParts(match);
  if (!clock) return;
  const range = dayPart(text);
  if (!range) return clock;
  // An explicit part of day can resolve "3:20 this afternoon" or "8:00
  // tonight". Never override a meridiem or a zero-padded 24-hour clock.
  const [first, last] = range;
  if (first >= 12 && /^(?:[1-9]|1[01]):\d\d$/.test(match[0])) {
    clock.hour += 12;
  }
  if (clock.hour >= first && clock.hour <= last) return clock;
}

function explicitClock(text: string, match: RegExpMatchArray) {
  const prefix = text.slice(0, match.index);
  const suffix = text.slice((match.index ?? 0) + match[0].length);
  const namedDeadline = /\bbefore the $/i.test(prefix) && /^ deadline\b/i.test(suffix);
  if (!namedDeadline && !/\b(?:at|by|no later than|(?:booked|scheduled|reserved|set) for)\s+$/i.test(prefix))
    return;
  if (/^:\d|^\s*(?:[+-]\d|to \d)/i.test(suffix)) return;
  return qualifiedClock(text, match);
}

const hours = 'one two three four five six seven eight nine ten eleven twelve'.split(' ');
const spokenClock =
  /\b(half|(?:a )?quarter) past (one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) (this|in the) (morning|afternoon|evening)\b/gi;

// Normalize only explicit clocks. Preserve the date, evidence, time zone and
// prefix so the usual ambiguity, offset and daylight-saving checks still run.
function normalizeClocks(quote: string) {
  const text = quote.replace(/\b([ap])\.m\./gi, '$1m');
  const normalized = text
    .replace(/\b(at|by) (?:noon|midday)\b/gi, '$1 12:00 PM')
    .replace(spokenClock, (match, fraction: string, word: string, when: string, part: string) => {
      const hour = hours.indexOf(word.toLowerCase()) + 1;
      const period = part.toLowerCase();
      if (
        (period === 'morning' && hour === 12) ||
        (period === 'afternoon' && hour > 6 && hour !== 12) ||
        (period === 'evening' && (hour < 5 || hour === 12))
      )
        return match;
      const minutes = fraction.toLowerCase() === 'half' ? '30' : '15';
      return hour + ':' + minutes + (period === 'morning' ? ' AM ' : ' PM ') + when + ' ' + part;
    });
  if (normalized !== text && /\b(?:midnight|noon|midday|(?:quarter|half) (?:past|to))\b/i.test(normalized))
    return;
  if (
    normalized !== text &&
    /\b(?:to|until|through|and) (?:[a-z]+ )?\d|\d (?:am|pm) (?:am|pm)\b/i.test(normalized)
  )
    return;
  return normalized;
}

export function deadline(quote: string, observed: number, originalZone: string | null) {
  const normalized = normalizeClocks(quote);
  if (!normalized) return;
  const times = Array.from(normalized.matchAll(timePattern));
  if (times.length > 1) return;
  const requestedUtc = /\bUTC\b/i.test(quote);
  if (/\bUTC\s*[+-]\s*\d/i.test(quote)) return;
  const zone = requestedUtc ? 'UTC' : originalZone;
  if (!zone) return;
  const date = targetDay(quote, observed, zone);
  if (!times.length) return { date, zone, instant: undefined };
  if (!date || otherZone.test(quote) || explicitZone.test(quote.replace(/\bUTC\b/gi, ''))) return;
  const clock = explicitClock(normalized, times[0]);
  if (!clock) return;
  const instant = uniqueInstant(date, clock.hour, clock.minute, zone);
  if (instant === undefined) return;
  return { date, zone, instant };
}

export function inWindow(date: string, now: number, zone: string) {
  const today = localTime(now, zone).date;
  const delta = (Date.parse(date) - Date.parse(today)) / day;
  return delta >= -3 && delta <= 1;
}
