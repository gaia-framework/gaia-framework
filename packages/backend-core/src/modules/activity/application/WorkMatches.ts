export interface WorkQuery {
  query?: string;
  includeCompleted?: boolean;
  reference?: string;
}

export interface Candidate {
  type: string;
  id: string;
  title: string;
  summary: string;
  status: string;
  revision: number;
  updatedAt?: string;
  needsDecision: boolean;
  done?: number;
  total?: number;
  conversationId?: string;
  sameCall?: boolean;
}

interface Ranked {
  item: Candidate;
  strength: number;
  recent: boolean;
}

const words = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
// Compare qualified targets as units. An unqualified repository or package
// can match one of its releases, but an explicit number must match exactly.
function identifiers(text: string) {
  const values = new Set<string>();
  for (const part of text.normalize('NFKC').toLowerCase().match(/[\w./#@+-]+/g) ?? []) {
    const token = part.endsWith('.') ? part.slice(0, -1) : part;
    if (!/[#/@]/.test(token) && !/^v?\d+\.\d+\./.test(token)) continue;
    values.add(token);
    const split = Math.max(token.indexOf('#'), token.lastIndexOf('@'));
    if (split > 0) {
      values.add(token.slice(0, split));
      values.add(token.slice(token[split] === '#' ? split : split + 1));
    }
  }
  return values;
}

const workId = /^(?:[\w-]+:)?[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const finished = new Set(['completed', 'cancelled', 'stopped', 'expired', 'failed']);

function display({ conversationId: _chat, sameCall: _call, ...work }: Candidate) {
  return { ...work, title: work.title.slice(0, 200), summary: work.summary.slice(0, 300) };
}

function rank(left: Ranked, right: Ranked) {
  return (
    right.strength - left.strength ||
    Number(right.recent) - Number(left.recent) ||
    Number(right.item.needsDecision) - Number(left.item.needsDecision) ||
    (right.item.updatedAt ?? '').localeCompare(left.item.updatedAt ?? '') ||
    left.item.id.localeCompare(right.item.id)
  );
}

// Keep only a bounded set of candidates. Neither recency nor outstanding
// decisions break a tie between plausible targets, even for read-only use.
export class WorkMatches {
  private readonly requestedId?: string;
  private readonly identifiers: string[];
  private readonly terms: string[];
  private readonly titleWords: string[];
  private readonly exactTitle?: string;
  private readonly top: Ranked[] = [];
  private count = 0;

  constructor(
    private readonly conversationId: string,
    private readonly query: WorkQuery,
    private readonly key: string | undefined,
    private readonly since: Date,
  ) {
    // Some speech models return a quoted title filter instead of plain text.
    this.exactTitle = /^title:\s*"([^"]+)"$/iu.exec(query.query?.trim() ?? '')?.[1];
    const text = query.query?.trim() ?? '';
    if (workId.test(text)) this.requestedId = text.toLowerCase();
    this.identifiers = [...identifiers(text)];
    this.titleWords = words(this.exactTitle ?? text);
    // Only discard a leading article. In “Release A”, the A identifies the release.
    this.terms = this.titleWords.slice(['a', 'an', 'the', 'my'].includes(this.titleWords[0]) ? 1 : 0);
  }

  private similarity(text: string) {
    const tokens = words(text);
    const pool = new Set(tokens);
    if (!this.terms.every((t) => pool.has(t))) return 0;
    if (!this.identifiers.length) return 1;
    const present = identifiers(text);
    return this.identifiers.every((id) => present.has(id)) ? 1 : 0;
  }

  // Spoken proper names may gain or lose a space. Only accept the complete
  // title, never a substring, a number or an altered repository identifier.
  private sameSpokenTitle(title: string) {
    const requested = this.exactTitle ?? this.query.query?.trim() ?? '';
    if (!/^[\p{L}\s]+$/u.test(requested) || !/^[\p{L}\s]+$/u.test(title)) return false;
    const full = words(title).join('');
    if (this.titleWords.join(' ') === words(title).join(' ')) return true;
    if (full.length < 7) return false;
    if (this.titleWords.join('') === full) return true;
    // A trailing status request qualifies only a full title. A literal
    // title ending in "status" still ties and requires clarification.
    return (
      !this.exactTitle &&
      this.titleWords.at(-1) === 'status' &&
      this.titleWords.slice(0, -1).join('') === full
    );
  }

  private evidence(item: Candidate, aliases: string[]) {
    if (!this.query.query) return 1;
    if (this.exactTitle) {
      return this.exactTitle.toLowerCase() === item.title.toLowerCase() || this.sameSpokenTitle(item.title)
        ? 3
        : 0;
    }
    if (
      this.query.query.trim().toLowerCase() === item.title.toLowerCase() ||
      this.sameSpokenTitle(item.title)
    )
      return 3;
    if (!this.terms.length) return 0;
    const direct = this.similarity(item.title);
    if (direct) return direct + 1;
    // Models often qualify a spoken name with its source, e.g. “Atlas assignment”.
    // Keep that discriminator, so it cannot silently match an unrelated workflow.
    const kind = item.type + ' ' + item.status + ' ';
    if (this.similarity(kind + item.title)) return 2;
    if (aliases.some((a) => this.similarity(kind + a))) return 2;
    return this.similarity(kind + item.summary) ? 1 : 0;
  }

  private strength(item: Candidate, aliases: string[]) {
    const key = item.type + ':' + item.id;
    if (this.key) return this.key === key ? 10 : 0;
    if (this.requestedId)
      return this.requestedId === key.toLowerCase() || this.requestedId === item.id.toLowerCase() ? 10 : 0;
    if (this.query.query === key || this.query.query === item.id) return 10;
    const evidence = this.evidence(item, aliases);
    if (!evidence) return 0;
    // An explicit target takes precedence over the current call. Context alone
    // cannot disambiguate two assignments with the same requested name.
    if (this.query.query) return evidence;
    if (item.sameCall) return 8;
    if (item.conversationId === this.conversationId) return 4 + evidence;
    return evidence;
  }

  consider(item: Candidate, aliases: string[] = []) {
    const recent = !finished.has(item.status) || item.needsDecision;
    if (
      !recent &&
      !this.key &&
      (!this.query.includeCompleted || (item.updatedAt && Date.parse(item.updatedAt) < this.since.getTime()))
    )
      return;
    const strength = this.strength(item, aliases);
    if (!strength) return;
    this.count++;
    this.top.push({ item, strength, recent });
    this.top.sort(rank);
    if (this.top.length > 3) this.top.pop();
  }

  answer(incomplete = false) {
    const [first, second] = this.top;
    // A missing source can hide a competing name. Do not expose a target
    // identifier until the caller has supplied one or all sources are visible.
    if (incomplete && (first?.strength !== 10 || second?.strength === 10))
      return {
        resolution: 'incomplete',
        guidance:
          'Some sources could not be checked. Retry or ask the owner for an exact work ID. Do not act on a name.',
        candidates: this.top.map(({ item }) => ({ type: item.type, title: item.title.slice(0, 200) })),
      };
    if (!first) return { resolution: this.key ? 'unavailable' : 'none' };
    if (second?.strength === first.strength)
      return {
        resolution: 'ambiguous',
        total: this.count,
        candidates: this.top.map(({ item }) => display(item)),
      };
    return { resolution: 'matched', work: display(first.item) };
  }
}
