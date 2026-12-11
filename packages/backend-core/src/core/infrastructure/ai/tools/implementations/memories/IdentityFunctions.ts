import { z } from 'zod';
import { defineFunctionToolSchemas } from '../../../../../domain/models/tools/schemas/FunctionToolSchema.js';
import { identityRelations, journalKinds } from '../../../../../domain/models/identity/AdaptiveIdentity.js';
import type { AdaptiveIdentityService } from '../../../../../application/services/identity/AdaptiveIdentityService.js';
import type { ToolFunctionSpec } from '../../base/ToolSpec.js';

const text = { type: 'string' } as const;
const kind = { type: 'string', enum: [...journalKinds] };
const schemas = defineFunctionToolSchemas({
  get_adaptive_identity: {
    name: 'get_adaptive_identity',
    description: 'Inspect your own active profile and its supporting journal entries.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  search_self_memories: {
    name: 'search_self_memories',
    description:
      'Recall your own experiences, reflections, preferences and lessons. Omit query for recent entries.',
    parameters: {
      type: 'object',
      properties: {
        query: text,
        kind,
        from: text,
        to: text,
        limit: { type: 'integer', minimum: 1, maximum: 8 },
      },
      additionalProperties: false,
    },
  },
  get_self_memory: {
    name: 'get_self_memory',
    description: 'Open one of your journal entries to explain its evidence.',
    parameters: { type: 'object', properties: { id: text }, required: ['id'], additionalProperties: false },
  },
  propose_self_memory: {
    name: 'propose_self_memory',
    description:
      'Propose a first-person journal entry about this interaction. Supply a verbatim quote from the current user turn. Facts about the user belong in create_memory.',
    parameters: {
      type: 'object',
      properties: {
        kind,
        content: text,
        evidence: text,
        related: {
          type: 'object',
          properties: {
            id: text,
            revision: { type: 'integer' },
            relation: { type: 'string', enum: [...identityRelations] },
          },
          required: ['id', 'revision', 'relation'],
          additionalProperties: false,
        },
      },
      required: ['kind', 'content', 'evidence'],
      additionalProperties: false,
    },
  },
});

const search = z
  .object({
    query: z.string().max(256).optional(),
    kind: z.enum(journalKinds).optional(),
    from: z.iso.datetime().optional(),
    to: z.iso.datetime().optional(),
    limit: z.number().int().min(1).max(8).optional(),
  })
  .strict();
const proposal = z
  .object({
    kind: z.enum(journalKinds),
    content: z.string().trim().min(1).max(800),
    evidence: z.string().min(4).max(1200),
    related: z
      .object({ id: z.uuid(), revision: z.number().int().positive(), relation: z.enum(identityRelations) })
      .strict()
      .optional(),
  })
  .strict();

export function identityFunctions(identity?: AdaptiveIdentityService): ToolFunctionSpec[] {
  if (!identity?.available) return [];
  return Object.values(schemas).map((schema) => ({
    schema,
    handler: async (args: unknown, userId, conversationId, context) => {
      const parsed =
        schema.name === 'propose_self_memory'
          ? { proposal: proposal.parse(args) }
          : schema.name === 'get_self_memory'
            ? z.object({ id: z.uuid() }).strict().parse(args)
            : schema.name === 'search_self_memories'
              ? search.parse(args)
              : z.object({}).strict().parse(args);
      return identity.tool(
        userId,
        context?.conversation?.id ?? conversationId,
        context?.contextScope,
        schema.name,
        parsed,
        context?.runId,
      );
    },
  }));
}
