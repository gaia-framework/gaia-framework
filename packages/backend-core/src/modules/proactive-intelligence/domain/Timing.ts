import { day, type Preferences } from './Insight.js';

export function localTime(now: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const value = (type: string) => parts.find((p) => p.type === type)?.value;
  return {
    date: [value('year'), value('month'), value('day')].join('-'),
    time: value('hour') + ':' + value('minute'),
  };
}
export function quiet(p: Preferences, now: number) {
  const { time } = localTime(now, p.timeZone);
  const start = p.quietStart,
    end = p.quietEnd;
  if (start === end) return false;
  return start < end ? time >= start && time < end : time >= start || time < end;
}

const months = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
export function isMonth(value: string) {
  return months.includes(value.toLowerCase());
}
const sameDay = /^(?:today|tonight|this (?:morning|afternoon|evening))$/;
const dayBeforeMonth = new RegExp(
  String.raw`\b(\d{1,2}(?:st|nd|rd|th)?) (` + months.join('|') + String.raw`),? (\d{4})\b`,
  'gi',
);
const dateWords = new RegExp(
  String.raw`\b(?:\d{4}-\d\d-\d\d|(?:the )?day after tomorrow|tomorrow|today|tonight|this (?:morning|afternoon|evening)|(?:` +
    months.join('|') +
    String.raw`) \d{1,2}(?:st|nd|rd|th)?,? \d{4})\b`,
  'gi',
);

function asCalendarDate(value: string) {
  const [month, number, year] = value
    .replace(',', '')
    .replace(/(\d)(?:st|nd|rd|th)\b/i, '$1')
    .split(' ');
  if (!year) return value;
  return [year, String(months.indexOf(month) + 1).padStart(2, '0'), number.padStart(2, '0')].join('-');
}

// Only accept a numeric date if day-first and month-first cannot disagree.
// Leave ambiguous tokens intact so even a second valid day can't hide one.
const numericDate = /(?<![/:.\d-])\b(\d{2})\/(\d{2})\/(\d{4})\b(?![/:]|[.-]\d)/g;
function calendarTokens(text: string) {
  const normalized = text.replace(numericDate, (original, month: string, date: string, year: string) => {
    if (Number(date) <= 12 && date !== month) return original;
    return [year, month, date].join('-');
  });
  if (/\d\s*\/\s*\d/.test(normalized)) return;
  return normalized.replace(dayBeforeMonth, '$2 $1 $3').match(dateWords);
}

// A day without a precise hour is suitable for a briefing, never a timed alarm.
export function targetDay(quote: string, observedAt: number, zone: string): string | undefined {
  const matches = calendarTokens(quote);
  if (
    matches?.length !== 1 ||
    /\b(?:maybe|if|unless|possibly|might|perhaps|could|would|said|suggested)\b/i.test(quote)
  )
    return;
  const token = matches[0].toLowerCase();
  if (sameDay.test(token)) return localTime(observedAt, zone).date;
  if (token.endsWith('tomorrow')) {
    const origin = localTime(observedAt, zone).date;
    return new Date(Date.parse(origin) + (token === 'tomorrow' ? day : 2 * day)).toISOString().slice(0, 10);
  }
  const when = asCalendarDate(token);
  const time = Date.parse(when);
  if (Number.isFinite(time) && new Date(time).toISOString().startsWith(when)) return when;
}

export function isBriefingSlot(p: Preferences, now: number) {
  if (!p.briefingTime) return false;
  const current = localTime(now, p.timeZone).time;
  const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(-2));
  const lag = minutes(current) - minutes(p.briefingTime);
  return lag >= 0 && lag < 15;
}
