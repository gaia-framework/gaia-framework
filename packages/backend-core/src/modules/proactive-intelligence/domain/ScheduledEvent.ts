// A reference to an event is insufficient. Require the owner as participant,
// a confirmed schedule or obligation, and a date in the same sentence.
const eventNames = new Set([
  'appointment',
  'checkup',
  'screening',
  'fitting',
  'check-up',
  'interview',
  'meeting',
  'call',
  'review',
  'consultation',
  'lesson',
  'class',
  'exam',
  'test',
  'shift',
  'session',
  'presentation',
  'rehearsal',
  'training',
  'reservation',
  'booking',
  'flight',
  'train',
  'bus',
  'ferry',
  'departure',
  'check-in',
  'deadline',
]);
const timeStart = /^(?:at|by|on|today|tomorrow|tonight|this|later|before)\b/i;
const deliverable =
  /\b(?:assignment|report|invoice|payment|rent|fee|application|submission|renewal|project|proposal|paper|essay|presentation|contract|budget|tax|bill|return|homework)$/;
const possession = /^(?:i have|i['’]ve got) (?:an?|my|the) /i;
const scheduled =
  /^(?:is (?:scheduled|booked|set|planned)(?: for)?|is|starts|begins|leaves|departs|boards|falls) /i;
const directTime = /^(?:\d{1,2}(?::\d\d| ?[ap]m)|at\b|by\b|on\b|today\b|tomorrow\b|tonight\b|this\b|later\b)/i;

// A reservation can belong to somebody else. Require the owner to explicitly
// identify themself as the participant when booking an unspecified event.
function selfBooking(text: string) {
  const reservation =
    /^(?:i(?:['’]ve| have)? (?:booked|reserved)|i(?:['’]ve got| have)) (?:an? |the )?(?:[\p{L}-]+ ){1,5}for myself (.+)$/u.exec(
      text,
    );
  if (reservation && /\b(?:booked|reserved)\b/.test(text)) return directTime.test(reservation[1]);
  return /^i(?:['’]ve| have)? (?:booked|reserved) myself (?:an? |the )?(?:[\p{L}-]+ ){1,7}(?:today|tonight|tomorrow|this (?:morning|afternoon|evening))\b/u.test(
    text,
  );
}

const firstPerson = [
  /^i(?:['’]m| am) seeing (?:my|the) (?:[\p{L}-]+ ){0,2}(?:doctor|dentist|physician|therapist|optometrist|specialist|counselor|consultant|advisor|lawyer|accountant) (?:at|on|today|tomorrow|this|tonight)\b/iu,
  /^i(?:['’]m| am) (?:booked (?:for|in)|scheduled (?:for|to)|on call|on duty|due (?:at|in)|presenting|attending|flying|leaving) /i,
  /^i (?:start|begin|finish|end) (?:my |the )?(?:shift|work|class|training) /i,
  /^i owe (?:\p{L}+ ){1,4}(?:reply|response|answer|payment|report|update|call)\b/iu,
];
const indirectSubject =
  /\b(?:has|have|had|needs?|wants?|says?|said|told|thinks?|whose|who|that|so|was|were|will|can|may|must|for|with|about|to|from|and)\b/i;

function eventSubject(words: string[]) {
  if (!words.length || words.length > 5 || !eventNames.has(words.at(-1)!)) return false;
  return words.every((word) => /^[\p{L}-]+$/u.test(word) && !indirectSubject.test(word));
}

// Keep the original statement for evidence. Only normalize a named personal
// event, never a possessive like "my sister's appointment".
export function normalizeSchedule(phrase: string) {
  const contracted = /^(my ([\p{L}-]+(?: [\p{L}-]+){0,4}))['’]s (.+)$/iu.exec(phrase);
  if (contracted && eventSubject(contracted[2].toLowerCase().split(' '))) {
    return contracted[1] + ' is ' + contracted[3];
  }
  const timed =
    /^my (\d{1,2}(?::\d\d)?\s*[ap]m|\d{1,2}:\d\d) ([\p{L}-]+(?: [\p{L}-]+){0,4}) (today|tomorrow|tonight|this (?:morning|afternoon|evening))( is with (?:[\p{L}-]+ ){0,4}[\p{L}-]+)?[.!]?$/iu.exec(
      phrase,
    );
  if (!timed || !eventSubject(timed[2].toLowerCase().split(' '))) return phrase;
  return 'My ' + timed[2] + ' is at ' + timed[1] + ' ' + timed[3] + (timed[4] ?? '');
}

function heldBooking(text: string) {
  const words = text.replace(possession, '').split(' ');
  // Reject event-related objects like "an appointment confirmation email".
  const boundary = words.findIndex((word) => timeStart.test(word) || word === 'with' || word === 'for');
  if (boundary < 0 || !eventSubject(words.slice(0, boundary))) return false;
  // "An appointment for my son" does not establish attendance.
  if (words[boundary] === 'for') return timeStart.test(words[boundary + 1] ?? '');
  return !/\b(?:who|whose|needs?|wants?|has|will|can|is|about)\b/.test(words.slice(boundary).join(' '));
}

function ownedSchedule(text: string) {
  const direct = text.slice(3);
  const split = direct.search(/ (?:is|starts|begins|leaves|departs|boards|falls) /);
  if (split < 0) return false;
  const subject = direct.slice(0, split);
  const predicate = direct.slice(split + 1);
  if (/\bfor (?:my|your|his|her|our|their|another|someone) \b/.test(predicate)) return false;
  if (indirectSubject.test(subject.replace(/ with [\p{L}-]+(?: [\p{L}-]+){0,3}$/u, ''))) return false;
  if (/^is due /.test(predicate)) {
    return (
      deliverable.test(subject) &&
      /^[\p{L}-]+(?: [\p{L}-]+){0,3}$/u.test(subject) &&
      timeStart.test(predicate.slice('is due '.length))
    );
  }
  const event = subject.split(' with ')[0];
  return (
    eventSubject(event.split(' ')) &&
    scheduled.test(predicate) &&
    directTime.test(predicate.replace(scheduled, ''))
  );
}

export function scheduledEvent(clause: string) {
  const text = clause.toLowerCase();
  if (
    /\b(?:free|available|unsure|used to|every|typically|sometimes|rarely|always|usually|normally|possibly|perhaps|tentative|unscheduled|unavailable|canceling|cancelling|changed|released|postponing|rescheduling|no|was|had|missed|meant to)\b/.test(
      text,
    )
  )
    return false;
  if (selfBooking(text)) return true;
  if (firstPerson.some((pattern) => pattern.test(text))) return true;
  if (possession.test(text)) return heldBooking(text);
  return text.startsWith('my ') && ownedSchedule(text);
}
