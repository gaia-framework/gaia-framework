import { recordingZone } from '../domain/CommitmentDate.js';
import { answeredDay, clockOnly, isDayQuestion, mayClarify } from '../domain/DateClarification.js';
import type { Scope } from '../domain/Insight.js';
import { type Statement, undatedClock } from '../domain/MemoryRules.js';
import type { Account } from './Ports.js';

type Reply = {
  nextCaption?: string;
  statementId: string;
  conversationId: string;
  statement: string;
  question: string;
  answerId: string;
  answer: string;
  observedAt: number;
};

function isOriginal(s: Statement, reply: Reply) {
  if (s.conversationId !== reply.conversationId || s.messageId !== reply.statementId) return false;
  const original = undatedClock(reply.statement);
  return !!original && original.toLowerCase() === undatedClock(s.quote)?.toLowerCase();
}

// Voice providers sometimes finalize a filler separately, or index a short
// acknowledgement before the caller's final caption. Never use it as evidence.
function prompted(reply: Reply) {
  if (!reply.nextCaption) return isDayQuestion(reply.question);
  if (isDayQuestion(reply.question + ' ' + reply.nextCaption)) return true;
  if (!isDayQuestion(reply.question)) return false;
  const caption = reply.nextCaption.trim().replace(/[.!]$/, '');
  if (
    /^(?:okay|ok|sure|got it|understood|thanks(?: for clarifying)?|okay, thanks for clarifying)$/i.test(
      caption,
    )
  )
    return true;
  const echo = /^(?:(?:okay|ok|sure|got it)[.,!]? )?(today|tomorrow)(?: then| ((?:at|by) .+))?$/i.exec(
    caption,
  );
  if (!echo || echo[1].toLowerCase() !== reply.answer.trim().replace(/[.!]$/, '').toLowerCase()) return false;
  if (!echo[2]) return true;
  const clock = clockOnly(echo[2]);
  return (
    !!clock &&
    !!clockOnly(reply.statement)
      ?.toLowerCase()
      .endsWith(' ' + clock.toLowerCase())
  );
}

function resolveDay(owner: Account, s: Statement, reply: Reply, now: number) {
  if (!isOriginal(s, reply) || !prompted(reply)) return;
  const elapsed = reply.observedAt - s.observed;
  if (!(elapsed >= 0 && elapsed <= 10 * 60000 && reply.observedAt <= now)) return;
  const suppliedZone = /\bUTC\b/i.test(s.quote);
  const zone = suppliedZone ? 'UTC' : recordingZone(owner.zoneHistory ?? [], reply.observedAt);
  if (!zone || (!suppliedZone && zone !== s.originalZone)) return;
  const date = answeredDay(reply.answer, reply.observedAt, zone);
  if (!date) return;
  return { messageId: reply.answerId, quote: reply.answer, observed: reply.observedAt, date };
}

export async function clarifyCommitments(
  owner: Account,
  scope: Scope,
  records: Statement[],
  now: number,
  read: (ids: string[]) => Promise<Reply[]>,
) {
  const start = owner.grantedAt?.clarifyDates;
  if (start === undefined || !mayClarify(owner.settings, scope)) return;
  const outstanding = new Map<string, Statement>();
  for (const s of records) {
    if (s.basis !== 'prospective' || !s.messageId || !s.conversationId || s.precedingSpeech) continue;
    if (s.observed < start || !undatedClock(s.quote)) continue;
    outstanding.set(s.messageId, s);
  }
  // The adjacent-turn repository accepts at most 300 IDs per snapshot. The
  // outstanding commitments index can span many such pages. Resolve only after
  // all reads succeed so a later page error cannot publish partial evidence.
  const ids = [...outstanding.keys()];
  const replies: Reply[] = [];
  const batch = 300;
  for (let offset = 0; offset < ids.length; offset += batch) {
    replies.push(...(await read(ids.slice(offset, offset + batch))));
  }
  for (const reply of replies) {
    const record = outstanding.get(reply.statementId);
    if (record) record.dayAnswer = resolveDay(owner, record, reply, now);
  }
}
