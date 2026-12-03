import { z } from 'zod';
import type { WebSearchInput, WebSearchRequest } from '../../../models/web/WebCapture.js';

const domain = z.string().trim().toLowerCase().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const parsed = new Date(`${value}T00:00:00Z`);

  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
});
const fields = {
  query: z.string().trim().min(1).max(400),
  topic: z.enum(['general', 'news']),
  searchDepth: z.enum(['basic', 'advanced']),
  maxResults: z.number().int().min(1).max(10),
  includeDomains: z.array(domain).max(10).optional(),
  excludeDomains: z.array(domain).max(10).optional(),
  startDate: date.optional(),
  endDate: date.optional(),
  language: z.string().trim().toLowerCase().min(2).max(50).regex(/^[a-z]+(?:[- ][a-z]+)*$/).optional(),
  filterByLanguage: z.boolean().optional(),
  filterByPublishedDate: z.boolean().optional(),
};
const canonical = z.object(fields).strict().superRefine(searchConditions);
const independent = z.object({ ...fields, topic: fields.topic.default('general'),
  searchDepth: fields.searchDepth.default('basic'), maxResults: fields.maxResults.default(5) }).strict().superRefine(searchConditions);
const refinement = z.object({ query: fields.query, basedOnInvocationId: z.string().min(1).max(200) }).strict();
const input = z.union([refinement, independent]);

function searchConditions(value: WebSearchRequest, context: z.RefinementCtx): void {
  if (value.startDate && value.endDate && value.startDate >= value.endDate) {
    context.addIssue({ code: 'custom', message: 'endDate must be later than startDate; use the following date for a one-day search' });
  }

  if (value.filterByLanguage && !value.language) {
    context.addIssue({ code: 'custom', message: 'filterByLanguage requires language' });
  }

  if (value.filterByPublishedDate && !value.startDate && !value.endDate) {
    context.addIssue({ code: 'custom', message: 'filterByPublishedDate requires a date window' });
  }
}

/** Defaults apply only to independent searches, never to an explicit parent-bound refinement. */
export function parseWebSearchInput(value: unknown): WebSearchInput {
  return input.parse(value);
}

/** A stored effective request must already contain all required settings; legacy omissions are not filled. */
export function readCanonicalWebSearchRequest(value: unknown): WebSearchRequest | undefined {
  const parsed = canonical.safeParse(value);

  return parsed.success ? parsed.data : undefined;
}
