import type { LLMResponseOptions } from '../../../ports/ai/llm/LLMProvider.js';
import { createAIExecutionFailure } from '../../../errors/AIExecutionFailure.js';
import { parseWebReviewJson } from './WebGroundingReviewPolicy.js';
import { isWebRequestEvidenceRole, WEB_REQUEST_EVIDENCE_ROLES } from '../evidence/WebRequestEvidencePolicy.js';

type Schema = Readonly<Record<string, unknown>>;
export interface WebReviewOutputInventory {
  readonly draftSpanIds: readonly string[];
  readonly requestSpanIds: readonly string[];
  readonly evidenceSpanIds: readonly string[];
}
const text: Schema = { type: 'string' };
const enumeration = (...values: string[]): Schema => ({ type: 'string', enum: values });
const array = (items: Schema): Schema => ({ type: 'array', items });
const object = (properties: Record<string, Schema>): Schema => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
});
const variant = (kind: string, properties: Record<string, Schema>): Schema => object({ kind: enumeration(kind), ...properties });
const plans: Schema = { anyOf: [
  variant('search', { basedOnInvocationId: text, query: text }),
  variant('find', { sourceRef: text, text }),
  variant('open', { sourceRef: text, startLine: { type: ['integer', 'null'] }, lineCount: { type: ['integer', 'null'] } }),
  variant('follow_link', { sourceRef: text, linkId: text }),
] };
const continuation = variant('continue', { plan: plans });
const citations = array(object({ sourceRef: text }));
const request = object({
  status: { ...enumeration('addressed', 'constraint_satisfied', 'limited', 'unresolved', 'superseded'),
    description: 'An unmet article_publication objective is limited only with retained explicit limitation prose, otherwise unresolved. Reporting a publication gap does not verify it or make that objective addressed or constraint_satisfied.' },
  draftSpanIds: array(text), basis: text,
});
const stop = object({ reason: enumeration('scope_or_limit', 'no_useful_path'), detail: text });

/** A common supported JSON Schema subset controls syntax only; domain policies still validate every value and witness. */
export function webReviewOutputSchema(inventory?: WebReviewOutputInventory,
  requestSpanIds?: readonly string[]): NonNullable<LLMResponseOptions['outputSchema']> {
  if (inventory) validateInventory(inventory);

  const decisions = inventory ? [
    object({ kind: enumeration('answer'), assessment: object({
        claims: keyedSchema(inventory.draftSpanIds, 'claim'), requests: keyedSchema(inventory.requestSpanIds, 'request'),
      }), stop: { anyOf: [stop, { type: 'null' }] } }),
    continuation,
  ] : synthesisDecisions(requestSpanIds);
  const definitions = reviewDefinitions(inventory, requestSpanIds);
  // OpenAI requires an object at the root, with the union nested beneath it.
  return { name: inventory ? 'web_answer_audit' : 'web_answer_review', schema: {
      ...object({ decision: { anyOf: decisions } }), ...(definitions ? { $defs: definitions } : {}),
    } };
}

function reviewDefinitions(inventory?: WebReviewOutputInventory, requestSpanIds?: readonly string[]): Record<string, Schema> | undefined {
  if (inventory) return auditDefinitions(inventory.evidenceSpanIds);

  if (requestSpanIds === undefined) return undefined;

  return { requestEvidenceRole: { ...enumeration(...WEB_REQUEST_EVIDENCE_ROLES),
      description: 'Classify the original request obligation, not whether evidence was found. Original article-publication verification is article_publication even for a limitation. Pure navigation is research_navigation; ordinary citation is source_attribution; otherwise other.' } };
}

/** Share the bounded ID vocabulary once; source/state coupling remains strict runtime validation. */
function auditDefinitions(evidenceSpanIds: readonly string[]): Record<string, Schema> {
  const evidenceRef: Schema = { $ref: '#/$defs/evidenceSpanId' };
  const nullableEvidence: Schema = evidenceSpanIds.length ? { anyOf: [evidenceRef, { type: 'null' }] } : { type: 'null' };
  const publication: Schema = evidenceSpanIds.length
    ? { anyOf: [object({ role: enumeration('original_publication'), evidenceSpanId: evidenceRef, value: text }), { type: 'null' }] }
    : { type: 'null' };
  const claim = object({ keep: { type: 'boolean' }, evidenceSpanId: nullableEvidence,
    support: enumeration('supported', 'broader_than_evidence', 'contradicted', 'not_shown'), publication, basis: object({ note: text }) });

  return { claim, request, ...(evidenceSpanIds.length ? { evidenceSpanId: enumeration(...evidenceSpanIds) } : {}) };
}

function synthesisDecisions(requestSpanIds?: readonly string[]): Schema[] {
  if (requestSpanIds !== undefined) validateInventoryIds(requestSpanIds);

  const requirements: Record<string, Schema> = requestSpanIds === undefined ? {} : {
    requestEvidence: keyedSchema(requestSpanIds, 'requestEvidenceRole'),
  };

  return [variant('final', { ...requirements, answer: text, citations }),
  variant('limitation', { ...requirements, answer: text, citations }),
  requestSpanIds === undefined ? continuation : variant('continue', { ...requirements, plan: plans })];
}

export const WEB_REVIEW_SCHEMA_INSTRUCTIONS = 'Provider-constrained output is enabled. Wrap the documented decision in exactly '
  + '{"decision": DECISION}. For an open plan, supply startLine and lineCount as null when unspecified. '
  + 'When the synthesis schema requires requestEvidence, classify every original requestSpanId exactly once before formulating the final, limitation or continue decision content. Classify the obligation even when its evidence is missing; other never means unverified or already satisfied. '
  + 'Each value is article_publication, research_navigation, source_attribution or other, classifying the request without inner prose. '
  + 'Navigation and attribution roles are advisory interpretations, never evidence or automatic request completion. '
  + 'In the native audit use kind answer with stop null to declare final intent, or the documented stop object to declare limitation intent. '
  + 'For a native audit, assessment.claims and assessment.requests are objects keyed by every supplied draftSpanId and requestSpanId exactly once. '
  + 'Even when no draft can be retained, return the full keyed assessment with negative claims and unresolved requests; never return a bare revise decision. '
  + 'Claim rows contain keep, evidenceSpanId, support, publication and basis {note}; request rows contain status, draftSpanIds and basis. '
  + 'For an original-publication assertion, publication is {role:"original_publication",evidenceSpanId:"actual article date span",value:"short literal source date"}; otherwise use null. '
  + 'Compare the complete immutable draft span identified by its key with the selected actual evidence span. The private note briefly compares their full scope; it is not proof of support. '
  + 'Do not copy a private excerpt, add inner identity fields or emit a blocks array. User-visible quotations still require exact shown wording. '
  + 'Set keep true only for a supported span to retain; retained spans are rendered in the original server draft order. '
  + 'All other decision shapes and evidence rules remain unchanged. The schema does not establish factual support.';

/** Remove only the declared transport wrapper and nullable optional paging fields. Never repair or infer decision content. */
export function unwrapWebReviewOutput(text: string, constrained: boolean, inventory?: WebReviewOutputInventory,
  requestSpanIds?: readonly string[]): string {
  if (!constrained) return text;

  const envelope = record(parseWebReviewJson(text));

  if (!envelope || Object.keys(envelope).length !== 1 || !Object.hasOwn(envelope, 'decision')) fail();

  const decision = record(envelope.decision);

  if (!decision) fail();

  if (inventory) validateInventory(inventory);
  else if (requestSpanIds !== undefined) validateSynthesisRequestEvidence(decision, requestSpanIds);

  const normalized = normalizeReviewDecision(decision, inventory);

  if (normalized.kind === 'final' && normalized.stop === null) delete normalized.stop;

  return JSON.stringify(normalized);
}

function normalizeReviewDecision(decision: Record<string, unknown>, inventory?: WebReviewOutputInventory): Record<string, unknown> {
  if (!inventory) return normalizeOpenPaging(decision);

  if (decision.kind === 'answer') return decodeAudit(decision, inventory);

  if (decision.kind !== 'continue') fail();

  return normalizeOpenPaging(decision);
}

function keyedSchema(ids: readonly string[], definition: string): Schema {
  return object(Object.fromEntries(ids.map(id => [id, { $ref: `#/$defs/${definition}` }])));
}

function validateInventory(inventory: WebReviewOutputInventory): void {
  for (const ids of [inventory.draftSpanIds, inventory.requestSpanIds, inventory.evidenceSpanIds]) validateInventoryIds(ids);
}

function validateInventoryIds(ids: readonly string[]): void {
  if (!Array.isArray(ids) || ids.length > 200 || new Set(ids).size !== ids.length
    || ids.some(id => typeof id !== 'string' || !id.trim() || id.length > 200)) fail();
}

function validateSynthesisRequestEvidence(decision: Record<string, unknown>, ids: readonly string[]): void {
  validateInventoryIds(ids);

  const roles = exactRecord(decision.requestEvidence, ids);

  if (Object.values(roles).some(role => !isWebRequestEvidenceRole(role))) fail();
}

function exactRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  const result = record(value);

  if (!result || Object.keys(result).length !== keys.length || !keys.every(key => Object.hasOwn(result, key))) fail();

  return result;
}

function decodeAudit(decision: Record<string, unknown>, inventory: WebReviewOutputInventory): Record<string, unknown> {
  exactRecord(decision, ['kind', 'assessment', 'stop']);

  const assessment = exactRecord(decision.assessment, ['claims', 'requests']);
  const claims = exactRecord(assessment.claims, inventory.draftSpanIds);
  const requests = exactRecord(assessment.requests, inventory.requestSpanIds);
  const rows = inventory.draftSpanIds.map(id => decodeClaim(id, claims[id]));

  return { kind: decision.stop === null ? 'final' : 'limitation', stop: decision.stop, assessment: {
      claims: rows.map(row => row.claim),
      requests: inventory.requestSpanIds.map(id => ({ requestSpanId: id, ...exactRecord(requests[id], ['status', 'draftSpanIds', 'basis']) })),
    }, blocks: rows.filter(row => row.keep).map(row => ({ draftSpanId: row.claim.draftSpanId, evidenceSpanId: row.claim.evidenceSpanId })) };
}

function decodeClaim(id: string, value: unknown) {
  const row = exactRecord(value, ['keep', 'evidenceSpanId', 'support', 'publication', 'basis']);

  if (typeof row.keep !== 'boolean') fail();

  const basis = exactRecord(row.basis, ['note']);

  return { keep: row.keep, claim: { draftSpanId: id, evidenceSpanId: row.evidenceSpanId, support: row.support, publication: row.publication,
      basis: { assertedSpanId: id, note: basis.note } } };
}

function normalizeOpenPaging(decision: Record<string, unknown>): Record<string, unknown> {
  const plan = record(decision.plan);

  if (decision.kind !== 'continue' || plan?.kind !== 'open') return decision;

  const normalized = { ...plan };

  for (const key of ['startLine', 'lineCount']) if (normalized[key] === null) delete normalized[key];

  return { ...decision, plan: normalized };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function fail(): never {
  throw createAIExecutionFailure('web_citation_unverified');
}
