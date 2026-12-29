// Deliberately narrow grammar. Keep order and all identifying words. A similar
// topic, a proposed change or an unqualified "move it" cannot close a promise.
const explicitDay = String.raw`(?:today|the day after tomorrow|tomorrow|\d{4}-\d{2}-\d{2})`;
const time = String.raw`(?: (?:at|by) (?:[01]\d|2[0-3]):[0-5]\d| (?:at|by) (?:[1-9]|1[0-2])(?::[0-5]\d)? ?[ap]m)?`;
const dateTail = new RegExp(' (?:on |by |to |for )?(' + explicitDay + ')' + time + '[.!]?$', 'i');
const unsafe =
  /\b(?:not|if|unless|or|and|but|maybe|partially|only|think|perhaps|might|tentative|reminder|notification|except|example|instead|never|possibly|from|until|no|next|last)\b/i;
const gerund = new Map([
  ['sending', 'send'],
  ['submitting', 'submit'],
  ['calling', 'call'],
  ['renewing', 'renew'],
  ['reviewing', 'review'],
  ['checking', 'check'],
  ['filing', 'file'],
  ['paying', 'pay'],
]);

function key(subject: string) {
  const clean = subject
    .toLowerCase()
    .replace(/^(?:the|my|an?) /, '')
    .replace(/^[a-z]+ing\b/, (word) => gerund.get(word) ?? word);
  if (unsafe.test(clean) || !/^[\p{L}\p{N}-]+(?: [\p{L}\p{N}-]+){1,11}$/u.test(clean)) return;
  return clean;
}

export function scheduleChange(text: string) {
  const trimmed = text.trim();
  if (trimmed.length > 320) return;
  const match = /^I (?:have )?(moved|rescheduled|cancelled|canceled) (.+)$/i.exec(trimmed);
  if (!match) return;
  if (match[1].toLowerCase().startsWith('cancel')) {
    const subject = key(match[2].replace(/[.!]$/, ''));
    return subject ? { subject, state: 'cancelled' as const } : undefined;
  }
  const date = dateTail.exec(match[2]);
  if (!date || !/^ (?:to|for) /i.test(date[0])) return;
  if (
    /^\d/.test(date[1]) &&
    (!Number.isFinite(Date.parse(date[1])) || !new Date(date[1]).toISOString().startsWith(date[1]))
  )
    return;
  const subject = key(match[2].slice(0, date.index));
  if (subject) return { subject, state: 'open' as const };
}

export function scheduledSubject(text: string) {
  const moved = scheduleChange(text);
  if (moved) return moved.state === 'open' ? moved.subject : undefined;
  const statement = text.trim().replace(dateTail, '').replace(/[.!]$/, '');
  const match = /^I(?: will| have| must| need to| am going to|['’]ll| promised to) (.+)$/i.exec(statement);
  if (match) return key(match[1]);
}
