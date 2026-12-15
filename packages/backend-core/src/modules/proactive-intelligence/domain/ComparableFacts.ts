import { day } from './Insight.js';
import type { Statement } from './MemoryRules.js';

// Free text, ranges and qualified dates don't establish mutually exclusive values.
// Only compare a single present-tense setting or an exact amount in the same unit.
const hosts = new Map([
  ['azure', 'azure'],
  ['microsoft azure', 'azure'],
  ['aws', 'aws'],
  ['amazon web services', 'aws'],
  ['google cloud', 'gcp'],
  ['google cloud platform', 'gcp'],
  ['gcp', 'gcp'],
  ['local', 'local'],
  ['localhost', 'local'],
]);
const hostSetting = /^(?:preferred|default|primary) (?:host|cloud|cloud provider|hosting provider)$/;
const quantity =
  /^(?:(?:daily|weekly|monthly|annual|yearly|hourly|default|maximum|minimum|storage|request|spending|memory|running|water|download|upload) ){0,3}(?:budget|limit|quota|allocation|capacity|target|goal|weight|height|distance|length|width|size|duration|timeout|speed|temperature|rate|amount|price|cost|count)$/;
const units = [
  'kg kilogram kilograms',
  'g gram grams',
  'lb lbs pound pounds',
  'km kilometer kilometers kilometre kilometres',
  'm meter meters metre metres',
  'cm centimeter centimeters centimetre centimetres',
  'mi mile miles',
  'ms millisecond milliseconds',
  's sec secs second seconds',
  'min mins minute minutes',
  'h hr hrs hour hours',
  'day days',
  'week weeks',
  'month months',
  'year years',
  '% percent',
  'step steps',
  'request requests',
  'usd',
  'eur €',
  'gbp £',
  'dollar dollars $',
  '°c',
  '°f',
];
const aliases = new Map<string, string>();
for (const group of units) {
  const names = group.split(' ');
  for (const name of names) aliases.set(name, names[0]);
}

interface Value {
  unit: string;
  value: number | string;
}

function amount(raw: string): Value | undefined {
  const match = /^(usd|eur|gbp|[$€£])? *(-?\d{1,14}(?:\.\d{1,8})?) *([a-z°%$€£]*)$/i.exec(raw);
  if (!match || (match[1] && match[3])) return;
  const symbol = match[1] || match[3];
  // Preserve case for bits vs bytes. No conversion across scales, currencies or measurement systems.
  if (!symbol || /^(?:[KMGT]i?)?B$/.test(symbol)) return { unit: symbol, value: Number(match[2]) };
  const unit = aliases.get(symbol.toLowerCase());
  if (unit) return { unit, value: Number(match[2]) };
}

function claim(record: Statement) {
  const text = record.quote.trim().replace(/\s+/g, ' ').replace(/[.]$/, '');
  const match =
    /^(?:(actually|correction|update|instead|now|previously)[,: -]+)?my ([a-z ]{2,40}) is (.+)$/i.exec(text);
  if (!match) return;
  const subject = match[2].toLowerCase();
  if (match[1] || match[3].length > 48) return { subject, amount: undefined };
  if (quantity.test(subject)) return { subject, amount: amount(match[3]) };
  if (!hostSetting.test(subject)) return;
  const host = hosts.get(match[3].toLowerCase());
  return { subject, amount: host ? { unit: 'host', value: host } : undefined };
}

function independent(a: Statement, b: Statement) {
  if (!a.id || !b.id || a.id === b.id) return false;
  if (a.messageId && a.messageId === b.messageId) return false;
  return !a.conversationId || a.conversationId !== b.conversationId || Boolean(a.messageId && b.messageId);
}

export function conflictingFacts(records: Statement[], now: number) {
  const recent = records
    .filter(
      (r) => (r.basis === 'fact' || r.basis === 'saved') && r.observed > now - 7 * day && r.observed <= now,
    )
    .sort((a, b) => b.observed - a.observed || a.id.localeCompare(b.id));
  const seen = new Map<string, { record: Statement; amount: Value }>();
  const closed = new Set<string>();
  const pairs: { subject: string; first: Statement; second: Statement }[] = [];
  for (const record of recent) {
    const current = claim(record);
    if (!current || closed.has(current.subject)) continue;
    const { subject, amount } = current;
    const previous = seen.get(subject);
    // A newer correction or change of units must not resurrect an older conflict.
    if (!amount || (previous && previous.amount.unit !== amount.unit)) closed.add(subject);
    else if (!previous) seen.set(subject, { record, amount });
    else if (previous.amount.value !== amount.value && independent(previous.record, record)) {
      pairs.push({ subject, first: previous.record, second: record });
      closed.add(subject);
    }
  }
  return pairs;
}
