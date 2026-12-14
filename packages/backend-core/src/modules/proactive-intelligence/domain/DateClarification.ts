import type { Preferences, Scope } from './Insight.js';
import { deadline } from './CommitmentDate.js';
import { isMonth, targetDay } from './Timing.js';

export const chatQuestion =
  'This turn states a personal commitment with a time but no day. Reply with just the question “Which day do you mean?” Do not infer a date or call a tool. Do not claim anything was saved or scheduled.';

export const voiceQuestion =
  'During this call only, when the caller clearly states a new personal commitment with a specific clock time but no day, respond by asking just “Which day do you mean?” in English. Ask once and wait. Never assume today. Do not ask about quotations, conditions, tentative plans, other people or previous turns. If the caller replies with just a day, say only “Got it.” Never claim anything was saved or scheduled. This is not a tool request.';

export function mayClarify(p: Preferences, scope: Scope) {
  return !!(
    p.enabled &&
    !p.shadow &&
    !p.paused &&
    p.clarifyDates &&
    p.sources.includes('learned') &&
    p.categories.includes('commitment') &&
    (!scope.projectId || p.sources.includes('project:' + scope.projectId)) &&
    (!scope.assistantId || p.sources.includes('assistant:' + scope.assistantId))
  );
}

const spoken = [
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
];
const spokenHour = /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) (?=[ap]m\b)/gi;
const period = /(?<![a-z])([ap])\.?\s*m\.?(?=\s|[.!?,]|$)/gi;
const schedule =
  /\b(?:at|by|scheduled for|booked for|reserved for) (\d{1,2}(?::\d{2})? *(?:am|pm)|(?:[01]\d|2[0-3]):[0-5]\d)(?: UTC)?[.!]?$/i;
const otherTime =
  /\b(?:today|tomorrow|tonight|yesterday|day|week|month|year|every|each|next|this|later|last|after|before|when|morning|afternoon|evening|daily|weekly|monthly|annually|weekend|weekdays?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|noon|midnight|usually|regularly|frequently|fortnight|quarter|night)s?\b/i;

const uncertainAction =
  /\b(?:skip|miss|avoid|pretend|once|lucky|fail|unlikely|forget|doubt|hope|unable|try|rarely|sometimes|seldom|nightly|biweekly|yearly|hourly|normally|again|repeat|recurring|wish|decline|refuse|stop|almost|prevent|postpone|delay|cancel|might|nearly|plan on)\b/i;
const priorSchedule =
  /\b(?:on|until|from|per|sometime|around|about|whenever|between|except|and|also|utc|noon|midnight|easter|christmas|thanksgiving|weekend|holiday|first|last|second|third|fourth|fifth)\b/i;
const otherPerson =
  /\b(?:tell|say|explain|mention|announce|write|report|inform|describe|remind|notify)\b.*\b(?:is|was|will|starts?|begins?|ends?|leaves?|due|has|his|her|their)\b/i;
const anotherClock = /\b(?:at|by) (?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/i;

export function clockOnly(input: string) {
  if (!input || input.length > 420) return;
  const text = input
    .trim()
    .replace(/^(?:yes|ok(?:ay)?|sure)![ ]+/i, '')
    .replace(/, as agreed[.!]?$/i, '')
    .replace(/^I have a (doctor|dentist)['’]s appointment\b/i, 'I have a $1 appointment')
    .replace(/\b(Dr|Mr|Mrs|Ms|Prof)\. (?=\p{L})/giu, '$1 ')
    .replace(/\s+/g, ' ')
    .replace(period, '$1m')
    .replace(spokenHour, (word) => String(spoken.indexOf(word.trim().toLowerCase()) + 1) + ' ');
  const clock = schedule.exec(text);
  if (!clock || otherTime.test(text)) return;
  // Do not turn a date, range, periodic commitment or second sentence into a missing day.
  const subject = text.slice(0, clock.index);
  if (/[\d:/?!;"“”]|\.\s|\b(?:no|none|neither|nobody)\b/i.test(subject)) return;
  if ([uncertainAction, priorSchedule, otherPerson, anotherClock].some((pattern) => pattern.test(subject)))
    return;
  const pledge = text.replace(/[.!]$/, '');
  // A fixed reference date is used strictly for clock validation, never as a due date.
  if (deadline(pledge + ' today', 0, 'UTC')?.instant === undefined) return;
  return pledge;
}

export function isDayQuestion(text: string) {
  const question = text
    .trim()
    .replace(/^(?:mm[- ]hmm|uh[- ]huh)[.,!]?\s+/i, '')
    .replace(/^(?:okay|ok|sure|got it)[.,!]?\s+/i, '');
  return /^(?:which|what) day (?:do you mean|is that|did you mean)[?.!]?$/i.test(question);
}

// The reply supplies the day, relative to when it was spoken or typed.
// Keep the original quotation and the reply separate for display and revocation.
export function answeredDay(answer: string, observed: number, zone: string) {
  const text = answer
    .trim()
    .replace(/^(?:i mean |on |it['’]s )/i, '')
    .replace(/[.!]$/, '');
  if (!/^(?:today|tomorrow|\d{4}-\d\d-\d\d)$/i.test(text)) {
    const month = text.match(/\b[a-z]+\b/i)?.[0];
    if (!month || !isMonth(month)) return;
    if (!/^(?:[a-z]+ \d{1,2}(?:st|nd|rd|th)?,? \d{4}|\d{1,2}(?:st|nd|rd|th)? [a-z]+,? \d{4})$/i.test(text))
      return;
  }
  return targetDay(text, observed, zone);
}
