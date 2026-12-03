import { createAIExecutionFailure } from '../../../errors/AIExecutionFailure.js';
import type { WebAuditRequestSpan } from '../review/audit/WebAuditAssessmentPolicy.js';
import { parseWebReviewJson } from '../review/WebGroundingReviewPolicy.js';

export const WEB_REQUEST_EVIDENCE_ROLES = Object.freeze(['article_publication', 'research_navigation', 'source_attribution', 'other'] as const);

export type WebRequestEvidenceRole = typeof WEB_REQUEST_EVIDENCE_ROLES[number];
export interface WebRequestEvidenceRequirement extends WebAuditRequestSpan {
  readonly role: WebRequestEvidenceRole;
}

/** Fallible advisory interpretations stay bound to exact requests; publication obligations retain precedence. */
export function parseWebRequestEvidenceDecision(text: string, requestSpans: readonly WebAuditRequestSpan[],
  pinnedRequirements: readonly WebRequestEvidenceRequirement[] = []) {
  const value = record(parseWebReviewJson(text));

  if (!value) fail();

  const inventory = requestInventory(requestSpans);
  const roles = requestRoles(value.requestEvidence, inventory);

  if (!Array.isArray(pinnedRequirements)) fail();

  const pinned = pinnedRequirements.length ? validateWebRequestEvidenceRequirements(pinnedRequirements, requestSpans) : [];
  const previous = new Map(pinned.map(requirement => [requirement.id, requirement.role]));
  const requirements = Object.freeze(requestSpans.map(span => Object.freeze({ ...span,
    role: mergedRole(previous.get(span.id), roles[span.id]) })));
  const { requestEvidence: _requestEvidence, ...decision } = value;

  return { text: JSON.stringify(decision), requirements };
}

/** Validate the immutable role list against the exact server request inventory, not model-provided request prose. */
export function validateWebRequestEvidenceRequirements(value: readonly WebRequestEvidenceRequirement[],
  requestSpans: readonly WebAuditRequestSpan[]): readonly WebRequestEvidenceRequirement[] {
  const inventory = requestInventory(requestSpans);

  if (!Array.isArray(value) || value.length !== inventory.size) fail();

  const seen = new Set<string>();

  for (const item of value) {
    const requirement = record(item);

    if (!requirement || !exactKeys(requirement, ['id', 'text', 'active', 'role']) || !isWebRequestEvidenceRole(requirement.role)) fail();

    assertRequirementIdentity(requirement, inventory, seen);
  }

  return value;
}

function assertRequirementIdentity(requirement: Record<string, unknown>, inventory: ReadonlyMap<string, WebAuditRequestSpan>, seen: Set<string>): void {
  if (typeof requirement.id !== 'string' || seen.has(requirement.id)) fail();

  const original = inventory.get(requirement.id);

  if (!original || requirement.text !== original.text || requirement.active !== original.active) fail();

  seen.add(requirement.id);
}

function requestInventory(spans: readonly WebAuditRequestSpan[]): Map<string, WebAuditRequestSpan> {
  if (!Array.isArray(spans) || spans.length > 200) fail();

  const inventory = new Map<string, WebAuditRequestSpan>();

  for (const span of spans) {
    if (!span || !boundedId(span.id) || typeof span.text !== 'string' || !span.text.trim()
      || typeof span.active !== 'boolean' || inventory.has(span.id)) fail();

    inventory.set(span.id, span);
  }

  return inventory;
}

function requestRoles(value: unknown, inventory: ReadonlyMap<string, WebAuditRequestSpan>): Record<string, WebRequestEvidenceRole> {
  const roles = record(value);

  if (!roles || Object.keys(roles).length !== inventory.size) fail();

  for (const [id, role] of Object.entries(roles)) {
    if (!inventory.has(id) || !isWebRequestEvidenceRole(role)) fail();
  }

  return roles as Record<string, WebRequestEvidenceRole>;
}

function mergedRole(previous: WebRequestEvidenceRole | undefined, current: WebRequestEvidenceRole): WebRequestEvidenceRole {
  if (current === 'article_publication') return current;

  return previous && previous !== 'other' ? previous : current;
}

/** Syntax classification alone grants neither request completion nor source-content authority. */
export function isWebRequestEvidenceRole(value: unknown): value is WebRequestEvidenceRole {
  return typeof value === 'string' && (WEB_REQUEST_EVIDENCE_ROLES as readonly string[]).includes(value);
}

function boundedId(value: unknown): value is string {
  return typeof value === 'string' && Boolean(value.trim()) && value.length <= 200;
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
