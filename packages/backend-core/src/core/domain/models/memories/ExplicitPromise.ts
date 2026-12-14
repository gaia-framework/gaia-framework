import {
  commitmentSubject,
  validateClaims,
  type MemoryClaim,
  type MemoryEvidence,
} from './ConsolidatedMemory.js';

// Recover only an unambiguous first-person promise when extraction omitted it.
// Never infer intent from a question, a quoted example, a conditional or a correction.
const direct =
  /^(I (?:will |promise to )(?:deliver|rehearse|finish|prepare|review|send|submit|call|arrange|check|publish|file|book|schedule) [\p{L}\p{N} -]{3,96} (?:tomorrow|today)[.!]?)(?:\s+that is (?:a|the|my) (?:firm )?commitment\s*[.!]?)?(?:\s+(?:Please )?just acknowledge (?:this|that)(?: in one sentence)?[.!]?)?$/iu;
const uncertain =
  /\b(?:if|unless|except|assuming|whether|or|possibly|maybe|attempt|probably|never|not|instead|hypothetical|said|says|example|quote|cancel|cancelled|actually|hope|might|could|would|should|but|today .*tomorrow|tomorrow .*today)\b/iu;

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
  if (!quote || uncertain.test(quote)) return;
  return {
    text,
    quote,
    support: [{ role: 'context' as const, messageId: prior.messageId, quote: prior.text }],
  };
}

export function includeExplicitPromise(e: MemoryEvidence, claims: MemoryClaim[]): MemoryClaim[] {
  if (claims.length >= 12 || claims.some((c) => c.kind === 'prospective')) return claims;
  const { quote, text, support } = continuation(e) ?? {
    text: e.text,
    quote: direct.exec(e.text.trim())?.[1],
    support: undefined,
  };
  if (!quote || uncertain.test(quote)) return claims;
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
