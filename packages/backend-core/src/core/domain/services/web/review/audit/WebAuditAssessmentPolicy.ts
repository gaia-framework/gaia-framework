import { createAIExecutionFailure } from '../../../../errors/AIExecutionFailure.js';
import { normalizePublicWebUrl } from '../../retrieval/WebCapturePolicy.js';
import { validateWebPublicationEvidence, type WebPublicationEvidenceDecision, type WebPublicationEvidenceSpan, type WebPublicationEvidenceWitness } from '../../evidence/WebPublicationEvidencePolicy.js';
import { validateWebRequestEvidenceRequirements, type WebRequestEvidenceRequirement } from '../../evidence/WebRequestEvidencePolicy.js';
import { webAuditRevisionContext } from './WebAuditRevisionContextPolicy.js';

export interface WebAuditRequestSpan {
  readonly id: string;
  readonly text: string;
  readonly active: boolean;
}

export interface WebAuditAssessmentSpans {
  readonly draftSpans: readonly { readonly id: string; readonly text: string }[];
  readonly evidenceSpans: readonly WebPublicationEvidenceSpan[];
  readonly requestEvidenceRequirements?: readonly WebRequestEvidenceRequirement[];
}

export type WebAuditClaimSupport = 'supported' | 'broader_than_evidence' | 'contradicted' | 'not_shown';
export type WebAuditRequestStatus = 'addressed' | 'constraint_satisfied' | 'limited' | 'unresolved' | 'superseded';
export interface WebAuditLegacyClaimBasis {
  readonly asserted: string;
  readonly shown: string;
}
export interface WebAuditBoundClaimBasis {
  readonly assertedSpanId: string;
  readonly shownQuote: string;
  readonly note: string;
}
export interface WebAuditReferencedClaimBasis {
  readonly assertedSpanId: string;
  readonly note: string;
}
export type WebAuditClaimBasis = WebAuditLegacyClaimBasis | WebAuditBoundClaimBasis | WebAuditReferencedClaimBasis;
export interface WebAuditClaimAssessment {
  readonly draftSpanId: string;
  readonly evidenceSpanId: string | null;
  readonly support: WebAuditClaimSupport;
  readonly publication: WebPublicationEvidenceWitness | null;
  readonly basis: WebAuditClaimBasis;
}
export interface WebAuditRequestAssessment {
  readonly requestSpanId: string;
  readonly status: WebAuditRequestStatus;
  readonly draftSpanIds: readonly string[];
  readonly basis: string;
}
export interface WebAuditAssessment {
  readonly claims: readonly WebAuditClaimAssessment[];
  readonly requests: readonly WebAuditRequestAssessment[];
}
export type WebAuditAssessmentDecision = 'accepted' | 'needsRevision' | 'publication_unverified';
type SelectedWitnesses = ReadonlyMap<string, string | null>;

const sentences = new Intl.Segmenter('und', { granularity: 'sentence' });
// Private diagnostic resource bound; the prompt's shorter brevity target is not an authority check.
const maximumBasisLength = 1024;

/** Preserve exact projected request slices; sentence boundaries do not determine their semantic objectives. */
export function webAuditRequestSpans(userRequests: readonly string[], latestUserRequest: string): readonly WebAuditRequestSpan[] {
  const last = userRequests.at(-1);
  const duplicate = last !== undefined && Boolean(last.trim())
    && (last === latestUserRequest || latestUserRequest.startsWith(last));
  const context = duplicate ? userRequests.slice(0, -1) : userRequests;
  const spans: WebAuditRequestSpan[] = [];

  for (const request of context) appendRequestSpans(spans, request, false);

  if (latestUserRequest.trim()) appendRequestSpans(spans, latestUserRequest, true);

  return spans;
}

function appendRequestSpans(spans: WebAuditRequestSpan[], text: string, active: boolean): void {
  for (const segment of sentences.segment(text)) {
    if (!segment.segment.trim()) continue;

    if (spans.length >= 200) fail();

    spans.push({ id: `r${spans.length + 1}`, text: segment.segment, active });
  }
}

/** Exhaustive private verdicts expose omissions; model judgments remain fallible, not proof of entailment or completion. */
export function validateWebAuditAssessment(value: unknown, spans: WebAuditAssessmentSpans,
  requestSpans: readonly WebAuditRequestSpan[]): WebAuditAssessmentDecision {
  return inspectWebAuditAssessment(value, spans, requestSpans).decision;
}

/** Revision details are derived from immutable server text only after every row and witness is validated. */
export function inspectWebAuditAssessment(value: unknown, spans: WebAuditAssessmentSpans,
  requestSpans: readonly WebAuditRequestSpan[]) {
  const { envelope, assessment } = validatedAssessmentEnvelope(value);
  const drafts = inventory(spans.draftSpans);
  const evidence = inventory(spans.evidenceSpans);
  const requests = inventory(requestSpans);
  const selected = selectedBlocks(envelope.blocks, drafts, evidence);
  const { claims, comparisonNeedsRevision, unverifiedPublication, publicationClaims } = claimAssessments(assessment.claims, drafts, evidence, spans, selected);
  const covered = requestAssessments(assessment.requests, requests, drafts, selected, requestSpans);
  // Validate every selected witness even when another known gap already requires revision.
  const selectionNeedsRevision = selectedClaimsNeedRevision(selected, claims);
  let needsRevision = incompleteClaimCoverage(selected, claims, drafts) || covered.statuses.length < requests.size
    || covered.missingWitnesses || selectionNeedsRevision || comparisonNeedsRevision;

  if (covered.statuses.includes('unresolved')) needsRevision = true;

  const limited = covered.statuses.includes('limited');

  if (envelope.kind === 'final' ? limited : requests.size > 0 && !limited) needsRevision = true;

  const publicationRequestGaps = unverifiedPublicationRequestIds(spans.requestEvidenceRequirements, requestSpans, covered.rows, publicationClaims);

  return { decision: assessmentDisposition(needsRevision, unverifiedPublication || publicationRequestGaps.size > 0),
    completeInventory: completeAuditInventory(claims.size, drafts.size, covered.rows.length, requests.size),
    revisionContext: webAuditRevisionContext({ claims: [...claims.values()], requests: covered.rows }, spans, requestSpans, selected, publicationRequestGaps) };
}

function completeAuditInventory(claims: number, drafts: number, rows: number, requests: number): boolean {
  return claims === drafts && rows === requests;
}

function unverifiedPublicationRequestIds(requirements: readonly WebRequestEvidenceRequirement[] | undefined,
  requestSpans: readonly WebAuditRequestSpan[], rows: readonly WebAuditRequestAssessment[], publicationClaims: ReadonlySet<string>): ReadonlySet<string> {
  if (requirements === undefined) return new Set();

  const validated = validateWebRequestEvidenceRequirements(requirements, requestSpans);
  const required = new Set(validated.filter(requirement => requirement.role === 'article_publication').map(requirement => requirement.id));

  return new Set(rows.filter(row => required.has(row.requestSpanId) && publicationRequestUnmet(row, publicationClaims))
    .map(row => row.requestSpanId));
}

function publicationRequestUnmet(request: WebAuditRequestAssessment, publicationClaims: ReadonlySet<string>): boolean {
  if (request.status === 'constraint_satisfied') return true;

  if (request.status !== 'addressed') return false;

  return !request.draftSpanIds.some(id => publicationClaims.has(id));
}

function assessmentDisposition(needsRevision: boolean, unverifiedPublication: boolean): WebAuditAssessmentDecision {
  if (unverifiedPublication) return 'publication_unverified';

  return needsRevision ? 'needsRevision' : 'accepted';
}

function incompleteClaimCoverage(selected: SelectedWitnesses, claims: ReadonlyMap<string, WebAuditClaimAssessment>, drafts: ReadonlySet<string>): boolean {
  return selected.size === 0 || claims.size < drafts.size;
}

function validatedAssessmentEnvelope(value: unknown) {
  const envelope = record(value);

  if (!envelope || !validEnvelope(envelope)) fail();

  const assessment = record(envelope.assessment);

  if (!assessment || !exactKeys(assessment, ['claims', 'requests'])) fail();

  return { envelope, assessment };
}

function selectedClaimsNeedRevision(selected: SelectedWitnesses, claims: Map<string, WebAuditClaimAssessment>): boolean {
  let needsRevision = false;

  for (const [id, evidenceSpanId] of selected) {
    const claim = claims.get(id);

    if (claim?.support !== 'supported') needsRevision = true;
    else if (claim.evidenceSpanId !== evidenceSpanId) fail();

    if (evidenceSpanId === null) needsRevision = true;
  }

  return needsRevision;
}

function validEnvelope(value: Record<string, unknown>): boolean {
  if (value.kind === 'final') return exactKeys(value, ['kind', 'blocks', 'assessment']);

  if (value.kind !== 'limitation' || !exactKeys(value, ['kind', 'blocks', 'stop', 'assessment'])) return false;

  const stop = record(value.stop);

  return Boolean(stop && exactKeys(stop, ['reason', 'detail'])
    && typeof stop.reason === 'string' && ['scope_or_limit', 'no_useful_path'].includes(stop.reason) && boundedText(stop.detail, 400));
}

function inventory(spans: readonly { readonly id: string }[]): Set<string> {
  if (spans.length > 200) fail();

  const ids = new Set(spans.map(span => span.id));

  if (ids.size !== spans.length || [...ids].some(id => !boundedText(id, 200))) fail();

  return ids;
}

function selectedBlocks(value: unknown, drafts: Set<string>, evidence: Set<string>): SelectedWitnesses {
  if (!Array.isArray(value) || value.length > drafts.size) fail();

  const selected = new Map<string, string | null>();

  for (const item of value) {
    const block = record(item);

    if (!block || !exactKeys(block, ['draftSpanId', 'evidenceSpanId'])
      || !knownId(block.draftSpanId, drafts) || !(block.evidenceSpanId === null || knownId(block.evidenceSpanId, evidence))
      || selected.has(block.draftSpanId)) fail();

    selected.set(block.draftSpanId, block.evidenceSpanId);
  }

  return selected;
}

function claimAssessments(value: unknown, drafts: Set<string>, evidence: Set<string>, spans: WebAuditAssessmentSpans,
  selected: SelectedWitnesses) {
  if (!Array.isArray(value) || value.length > drafts.size) fail();

  const claims = new Map<string, WebAuditClaimAssessment>();
  let comparisonNeedsRevision = false;
  let unverifiedPublication = false;
  const publicationClaims = new Set<string>();

  for (const item of value) {
    const result = validatedClaimAssessment(item, drafts, evidence, spans, claims, selected);
    const { claim } = result;

    if (result.comparisonNeedsRevision) comparisonNeedsRevision = true;

    const publication = validateWebPublicationEvidence(claim.publication, claim.evidenceSpanId, spans.evidenceSpans);

    if (publication !== 'accepted' && selected.has(claim.draftSpanId)) unverifiedPublication = true;

    if (retainedPublicationClaim(claim, selected, publication)) publicationClaims.add(claim.draftSpanId);

    claims.set(claim.draftSpanId, claim);
  }

  return { claims, comparisonNeedsRevision, unverifiedPublication, publicationClaims };
}

function retainedPublicationClaim(claim: WebAuditClaimAssessment, selected: SelectedWitnesses, publication: WebPublicationEvidenceDecision): boolean {
  return claim.publication !== null && claim.support === 'supported' && claim.evidenceSpanId !== null
    && selected.get(claim.draftSpanId) === claim.evidenceSpanId && publication === 'accepted';
}

function validatedClaimAssessment(value: unknown, drafts: Set<string>, evidence: Set<string>, spans: WebAuditAssessmentSpans,
  seen: ReadonlyMap<string, WebAuditClaimAssessment>, selected: SelectedWitnesses) {
  const claim = record(value);

  if (!claim || !exactKeys(claim, ['draftSpanId', 'evidenceSpanId', 'support', 'publication', 'basis'])
    || !knownId(claim.draftSpanId, drafts) || seen.has(claim.draftSpanId) || !claimSupport(claim.support)) fail();

  if (selected.get(claim.draftSpanId) === null) return missingSelectedWitnessClaim(claim, spans);

  if (discardedNegativeWithoutWitness(claim, selected)) {
    return { claim: claim as unknown as WebAuditClaimAssessment, comparisonNeedsRevision: false };
  }

  if (!validClaimEvidence(claim, evidence)) fail();

  const witnessed = validateClaimBasis(claim.basis, claim, spans);

  return { claim: claim as unknown as WebAuditClaimAssessment, comparisonNeedsRevision: !witnessed };
}

function missingSelectedWitnessClaim(claim: Record<string, unknown>, spans: WebAuditAssessmentSpans) {
  if ((claim.support !== 'supported' && claim.support !== 'not_shown') || claim.evidenceSpanId !== null) fail();

  validateClaimBasis(claim.basis, claim, spans);

  return { claim: claim as unknown as WebAuditClaimAssessment, comparisonNeedsRevision: true };
}

/** Dropping an unselected assertion needs no negative proof; it never creates a replacement witness. */
function discardedNegativeWithoutWitness(claim: Record<string, unknown>, selected: SelectedWitnesses): boolean {
  if (claim.evidenceSpanId !== null || typeof claim.draftSpanId !== 'string' || selected.has(claim.draftSpanId)) return false;

  if (claim.support !== 'broader_than_evidence' && claim.support !== 'contradicted') return false;

  return validDiscardedNegativeBasis(claim.basis, claim);
}

function validDiscardedNegativeBasis(value: unknown, claim: Record<string, unknown>): boolean {
  const basis = record(value);

  if (!basis) return false;

  if (exactKeys(basis, ['assertedSpanId', 'note'])) return validReferencedBasis(basis, claim);

  return exactKeys(basis, ['assertedSpanId', 'shownQuote', 'note']) && validBoundBasisFields(basis, claim) && basis.shownQuote === '';
}

function validClaimEvidence(claim: Record<string, unknown>, evidence: Set<string>): boolean {
  return knownId(claim.evidenceSpanId, evidence) || (claim.support === 'not_shown' && claim.evidenceSpanId === null);
}

function requestAssessments(value: unknown, requests: Set<string>, drafts: Set<string>, selected: SelectedWitnesses,
  requestSpans: readonly WebAuditRequestSpan[]) {
  if (!Array.isArray(value) || value.length > requests.size) fail();

  const seen = new Set<string>();
  const statuses: WebAuditRequestStatus[] = [];
  const rows: WebAuditRequestAssessment[] = [];
  let missingWitnesses = false;

  for (const item of value) {
    const { request, requestSpanId, status } = validatedRequestAssessment(item, requests, seen, drafts);

    if (!validateRequestWitnesses(request, selected, requestSpans)) missingWitnesses = true;

    seen.add(requestSpanId);
    statuses.push(status);
    rows.push(request);
  }

  return { statuses, missingWitnesses, rows };
}

function validatedRequestAssessment(value: unknown, requests: Set<string>, seen: Set<string>, drafts: Set<string>) {
  const request = record(value);

  if (!request || !exactKeys(request, ['requestSpanId', 'status', 'draftSpanIds', 'basis'])
    || !knownId(request.requestSpanId, requests) || seen.has(request.requestSpanId)
    || !requestStatus(request.status) || !boundedText(request.basis, maximumBasisLength)) fail();

  if (!validRequestWitnessIds(request.draftSpanIds, drafts)) fail();

  return { request: { requestSpanId: request.requestSpanId, status: request.status, draftSpanIds: request.draftSpanIds, basis: request.basis },
    requestSpanId: request.requestSpanId, status: request.status };
}

function validateRequestWitnesses(request: WebAuditRequestAssessment, selected: SelectedWitnesses,
  requestSpans: readonly WebAuditRequestSpan[]): boolean {
  const ids = request.draftSpanIds;

  if (['unresolved', 'superseded'].includes(String(request.status)) && ids.length) fail();

  if (request.status === 'superseded' && requestSpans.find(span => span.id === request.requestSpanId)?.active) fail();
  // A known witness discarded by the claim audit exposes an incomplete answer; it grants no authority to publish.
  if (ids.some(id => !selected.has(id))) return false;

  return !['addressed', 'limited'].includes(String(request.status)) || ids.length > 0;
}

function validRequestWitnessIds(value: unknown, drafts: Set<string>): value is string[] {
  return Array.isArray(value) && value.length <= drafts.size && new Set(value).size === value.length
    && value.every(id => knownId(id, drafts));
}

function validateClaimBasis(value: unknown, claim: Record<string, unknown>, spans: WebAuditAssessmentSpans): boolean {
  const comparison = record(value);

  if (!comparison) fail();

  if (exactKeys(comparison, ['asserted', 'shown'])) {
    if (!validLegacyBasis(comparison)) fail();

    return true;
  }

  if (exactKeys(comparison, ['assertedSpanId', 'note'])) {
    if (!validReferencedBasis(comparison, claim)) fail();

    return true;
  }

  if (!exactKeys(comparison, ['assertedSpanId', 'shownQuote', 'note']) || !validBoundBasis(comparison, claim)) fail();

  return witnessedComparison(comparison, claim, spans);
}

/** The server binds the full claim and evidence handles; the private note remains a fallible comparison. */
function validReferencedBasis(comparison: Record<string, unknown>, claim: Record<string, unknown>): comparison is Record<string, unknown> & WebAuditReferencedClaimBasis {
  return comparison.assertedSpanId === claim.draftSpanId && boundedText(comparison.note, maximumBasisLength);
}

function validLegacyBasis(comparison: Record<string, unknown>): boolean {
  return boundedText(comparison.asserted, maximumBasisLength) && boundedText(comparison.shown, maximumBasisLength)
    && comparison.asserted.length + comparison.shown.length <= maximumBasisLength;
}

/** Exact quotation binds the comparison to supplied text; it does not establish the model's semantic verdict. */
function validBoundBasis(comparison: Record<string, unknown>, claim: Record<string, unknown>): comparison is Record<string, unknown> & WebAuditBoundClaimBasis {
  if (!validBoundBasisFields(comparison, claim)) return false;

  if (claim.evidenceSpanId === null) return claim.support === 'not_shown' && !comparison.shownQuote.trim();

  return Boolean(comparison.shownQuote.trim());
}

function validBoundBasisFields(comparison: Record<string, unknown>, claim: Record<string, unknown>): comparison is Record<string, unknown> & WebAuditBoundClaimBasis {
  return comparison.assertedSpanId === claim.draftSpanId && boundedText(comparison.note, maximumBasisLength)
    && typeof comparison.shownQuote === 'string' && comparison.shownQuote.length + comparison.note.length <= maximumBasisLength;
}

function witnessedComparison(comparison: WebAuditBoundClaimBasis, claim: Record<string, unknown>, spans: WebAuditAssessmentSpans): boolean {
  if (claim.evidenceSpanId === null) return true;

  const evidence = spans.evidenceSpans.find(span => span.id === claim.evidenceSpanId);

  if (evidence?.text.includes(comparison.shownQuote)) return true;

  return canonicalFooterComparison(comparison, claim, spans, evidence?.url);
}

/** Canonical server citation footers describe recorded source identity, never page facts. */
function canonicalFooterComparison(comparison: WebAuditBoundClaimBasis, claim: Record<string, unknown>, spans: WebAuditAssessmentSpans,
  sourceUrl: string | undefined): boolean {
  if (typeof sourceUrl !== 'string' || comparison.shownQuote !== sourceUrl) return false;

  const draft = spans.draftSpans.find(span => span.id === claim.draftSpanId);

  try {
    const url = normalizePublicWebUrl(sourceUrl);

    return url === sourceUrl && draft?.text.trim() === `[${new URL(url).hostname}](<${url}>)`;
  } catch { return false; }
}

function claimSupport(value: unknown): value is WebAuditClaimSupport {
  return typeof value === 'string' && ['supported', 'broader_than_evidence', 'contradicted', 'not_shown'].includes(value);
}

function requestStatus(value: unknown): value is WebAuditRequestStatus {
  return typeof value === 'string' && ['addressed', 'constraint_satisfied', 'limited', 'unresolved', 'superseded'].includes(value);
}

function knownId(value: unknown, ids: Set<string>): value is string {
  return typeof value === 'string' && ids.has(value);
}

function boundedText(value: unknown, max: number): value is string {
  return typeof value === 'string' && Boolean(value.trim()) && value.length <= max;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function fail(): never {
  throw createAIExecutionFailure('web_citation_unverified');
}
