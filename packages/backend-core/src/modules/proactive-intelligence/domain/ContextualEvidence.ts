import { day, iso, type Candidate, type Evidence, type Category } from './Insight.js';
import type { Statement } from './MemoryRules.js';

// Require an exact resource reference for related experience. Do not join by
// title, person or topic similarity, even if the texts look interchangeable.
function refersTo(record: Statement, resource: string) {
  const [type, id] = resource.split(':');
  if (!['watcher', 'task'].includes(type) || !id || id.length < 8) return false;
  const terms = record.quote.toLowerCase().split(/[^a-z0-9_-]+/);
  return terms.includes(type) && terms.includes(id.toLowerCase());
}

function proof(s: Statement, label: string): Evidence {
  return {
    source: 'learned',
    excerpt: s.quote,
    label,
    observedAt: iso(s.observed),
    conversationId: s.conversationId,
    messageId: s.messageId,
  };
}
const topics: Partial<Record<Category, RegExp>> = {
  failure: /\b(?:failed tasks?|task failures?|failed watchers?)\b/i,
  meeting: /\b(?:meeting preparation|meeting briefs?)\b/i,
  dependency: /\b(?:pull requests?|repository dependencies)\b/i,
  commitment: /\b(?:open commitments?|deadlines?)\b/i,
  follow_up: /\b(?:mail follow-ups?|email replies)\b/i,
};
function preference(records: Statement[], item: Candidate) {
  const topic = topics[item.kind];
  if (!topic) return;
  return records.find(
    (s) =>
      s.basis === 'preference' &&
      /^I (?:prefer|prioritize|want to prioritize) /i.test(s.quote) &&
      !/\b(?:not|never|except|unless|if|less|fewer|avoid|instead|after|stop|disable)\b/i.test(s.quote) &&
      topic.test(s.quote),
  );
}
// Offer a suggestion alongside the event. Never change the calendar claim,
// grant more access or generate a second alert for the same occurrence.
function briefSuggestion(item: Candidate, preference: Statement) {
  if (item.kind !== 'meeting' || item.classification !== 'verified' || item.projectId || item.assistantId)
    return false;
  const verified = Date.parse(item.verifiedAt);
  const until = Date.parse(item.expiresAt) - verified;
  return (
    item.evidence[0]?.source.startsWith('calendar:') &&
    until > 0 &&
    until <= day &&
    preference.observed <= verified &&
    /^I (?:prefer|prioritize|want to prioritize) (?:short )?meeting briefs[.!]?$/i.test(
      preference.quote.trim(),
    )
  );
}

export function contextualize(
  records: Statement[],
  item: Candidate,
  personalize: boolean,
  suggest = false,
): Candidate {
  const extra: Evidence[] = [];
  const priority = personalize ? preference(records, item) : undefined;
  if (priority) extra.push(proof(priority, 'Stated priority'));
  if (item.kind === 'failure' || item.kind === 'trend') {
    const previous = records.filter(
      (s) => s.observed < Date.parse(item.evidence[0].observedAt) && refersTo(s, item.key),
    );
    const episode = previous.find(
      (s) => s.basis === 'episode' && /\b(?:failed|failure|error)\b/iu.test(s.quote),
    );
    if (episode) extra.push(proof(episode, 'Prior incident with this resource'));
    const procedure = previous.find(
      (s) =>
        s.basis === 'procedure' &&
        s.check &&
        (!s.checkSource || s.checkSource.observed < Date.parse(item.evidence[0].observedAt)),
    );
    if (procedure)
      extra.push(proof(procedure, 'Previously verified procedure'), {
        ...proof({ ...procedure, ...procedure.checkSource }, 'Previous success check'),
        excerpt: procedure.check!,
      });
  }
  if (!extra.length) return item;
  const why =
    suggest && priority && briefSuggestion(item, priority)
      ? item.why + ' You prefer meeting briefs. Consider drafting the goal and one question to ask.'
      : item.why;
  return { ...item, why, evidence: [...item.evidence, ...extra] };
}
