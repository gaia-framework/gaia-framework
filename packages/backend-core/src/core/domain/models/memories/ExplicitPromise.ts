import {
  commitmentSubject,
  validateClaims,
  type MemoryClaim,
  type MemoryEvidence,
} from './ConsolidatedMemory.js';

// Recover only an unambiguous first-person promise when extraction omitted it.
// Never infer intent from a question, a quoted example, a conditional or a correction.
const direct =
  /^(I (?:will |promise to )(?:deliver|rehearse|finish|prepare|review|send|submit|call|arrange|check|publish|file|book|schedule) [\p{L}\p{N} -]{3,96} (?:tomorrow|today)[.!]?)(?:\s+that is (?:a|the|my) (?:firm )?commitment(?:\s*[.!])?)?(?:\s+(?:Please )?just acknowledge (?:this|that)(?: in one sentence)?[.!]?)?$/iu;
const uncertainLanguage =
  /\b(?:if|unless|except|assuming|whether|or|possibly|maybe|attempt|probably|never|not|instead|hypothetical|said|says|example|quote|cancel|cancelled|actually|hope|might|could|would|should|but)\b/iu;

function uncertain(quote: string) {
  return uncertainLanguage.test(quote) || (/\btoday\b/iu.test(quote) && /\btomorrow\b/iu.test(quote));
}

// A provider may finalize a caller mid-sentence. Continue only a visibly
// unfinished clause. Preserve both message IDs for revocation and evidence.
function continuation(e: MemoryEvidence) {
  if (!e.precedingCallerId) return;
  const prior = e.sources.find((source) => source.messageId === e.precedingCallerId);
  if (!prior || prior.conversationId !== e.conversationId || prior.observedAt === undefined) return;
  const gap = e.observedAt - prior.observedAt;
  if (gap < 0 || gap > 5000 || !/\b(?:a|an|the|our|my)$/iu.test(prior.text)) return;
  const text = prior.text + ' ' + e.text;
  const quote = direct.exec(text)?.[1];
  if (!quote || uncertain(quote)) return;
  return {
    text,
    quote,
    support: [{ role: 'context' as const, messageId: prior.messageId, quote: prior.text }],
  };
}

// A separate, newly granted conversation can repeat a clock-only promise.
// Keep only the current owner's exact statement. The Insights service separately
// verifies the day question and answer before deriving any deadline.
const clockStatement =
  /^i(?: will|['’]ll) (?:deliver|rehearse|finish|prepare|review|send|submit|call|arrange|check|publish|file|book|schedule) [\p{L} -]{3,96} (?:at|by) [a-z0-9:. ]{2,24}[.!]?$/iu;
const subject = (text: string) => commitmentSubject(text.replace(/ (?:at|by) [a-z0-9:. ]{2,24}[.!]?$/iu, ''));

export async function recoverClockPromise(
  e: MemoryEvidence,
  claims: MemoryClaim[],
  eligibleSince?: (e: MemoryEvidence) => Promise<number | undefined>,
): Promise<MemoryClaim[]> {
  if (!eligibleSince || claims.length || e.precedingCallerId || e.text.length > 180) return claims;
  const quote = e.text.trim();
  if (!clockStatement.test(quote) || uncertain(quote)) return claims;
  if (
    /\b(?:password|credentials?|secrets?|tokens?|diagnosis|medication|medical|bank|pin|passcode|credit card|private key)\b/iu.test(
      quote,
    )
  )
    return claims;
  const key = subject(quote);
  if (!key) return claims;
  const since = await eligibleSince(e);
  if (since === undefined || !(e.observedAt >= since)) return claims;
  const repeated = e.prior.filter((c) => c.kind === 'prospective' && subject(c.quote) === key);
  if (
    repeated.some(
      (c) =>
        c.observedAt >= since ||
        c.conversationId === e.conversationId ||
        c.pinned ||
        c.state !== 'open' ||
        c.basis !== 'owner_statement',
    )
  )
    return claims;

  return validateClaims(
    e.text,
    {
      items: [{ kind: 'prospective', state: 'open', quote, verification: '', previousId: null }],
    },
    e.sources,
  );
}

export function includeExplicitPromise(e: MemoryEvidence, claims: MemoryClaim[]): MemoryClaim[] {
  if (claims.length >= 12 || claims.some((c) => c.kind === 'prospective')) return claims;
  const { quote, text, support } = continuation(e) ?? {
    text: e.text,
    quote: direct.exec(e.text.trim())?.[1],
    support: undefined,
  };
  if (!quote || uncertain(quote)) return claims;
  const key = commitmentSubject(quote);
  if (!key || e.prior.some((c) => c.kind === 'prospective' && commitmentSubject(c.quote) === key))
    return claims;
  const accepted = validateClaims(
    text,
    {
      items: [
        {
          kind: 'prospective',
          state: 'open',
          quote,
          verification: '',
          previousId: null,
          ...(support && { support }),
        },
      ],
    },
    e.sources,
  );
  return [...accepted, ...claims];
}
