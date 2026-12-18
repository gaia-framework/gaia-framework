import { MoveProjectResourceSchema } from '../../../requests/projects/ProjectRequestSchemas.js';
import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../../shared/http/openapi/HttpApiContract.js';
import {
  DatabaseTimestampSchema,
  errorResponses,
  jsonBody,
  jsonResponse,
  pathParameter,
  queryParameter,
  readSecurity,
  writeSecurity,
} from '../../../../../../../shared/http/openapi/contractHelpers.js';
import { ListMemoriesRequestSchema } from '../../../requests/memories/UpdateMemoryRequestSchema.js';
import { CreateMemoryHttpRequestSchema, UpdateMemoryHttpRequestSchema, MemoryQueryHttpSchema } from './MemoryHttpSchemas.js';
import { MessageResponseSchema, validationResponse } from '../../../openapi/coreSchemas.js';

export const MemorySchema = z
  .object({
    id: z.string(),
    content: z.string(),
    userId: z.string(),
    projectId: z.uuid().nullable().optional(),
    sourceConversationId: z.string().nullable().optional(),
    createdAt: DatabaseTimestampSchema.nullish(),
    updatedAt: DatabaseTimestampSchema.nullish(),
  })
  .meta({ id: 'CoreMemory' });
export const MemoryPageSchema = z.object({
  memories: z.array(MemorySchema),
  total: z.number().int().nonnegative(),
  nextCursor: z.string().optional(),
});
const example = {
  id: 'memory-1',
  content: 'Prefer TypeScript examples.',
  userId: 'user-1',
  createdAt: '2026-10-23T12:00:00.000Z',
};
const errors = errorResponses(401, 403, 404, 429, 500);

const learning = z.object({ enabled: z.boolean(), available: z.boolean() });
const kinds = z.enum(['episodic','semantic','procedural','prospective','user_model']);
const learnedRecord = z.object({ id: z.uuid(), kind: kinds, state: z.enum(['reported','verified','open','completed','cancelled','stated','observed','uncertain']),
  quote: z.string(), verification: z.string(), conversationId: z.string(), messageId: z.uuid(), projectId: z.string().nullable(), observedAt: z.number(), recordedAt:z.number().optional(), temporalReference:z.string().optional(), actions:z.array(z.object({kind:z.enum(['reminder','watcher','workflow_draft']),resourceId:z.uuid(),status:z.enum(['requested','created']),deliveryStatus:z.string().optional(),deliveryReceipt:z.object({id:z.string(),status:z.string(),at:z.string()}).optional(),executionReceipt:z.object({id:z.string(),status:z.string(),at:z.string()}).optional()})),
  support:z.array(z.object({messageId:z.uuid(),conversationId:z.string(),observedAt:z.number().optional(),role:z.enum(['step','failure','success_check','context','outcome','corroboration']),quote:z.string()})),
  basis:z.enum(["owner_statement","owner_correction"]), pinned:z.boolean(), previousId: z.uuid().nullable(), supersededAt: z.number().nullable() });
export const memoriesContract: HttpApiContract = {
  router: 'MemoriesRouter',
  tags: [{ name: 'Memories', description: 'Owner-scoped long-term memories.' }],
  components: { schemas: { CoreMemory: MemorySchema } },
  paths: {
    '/{memoryId}/revisions': { parameters:[pathParameter('memoryId')], get:{
      operationId:'listMemoryRevisions',summary:'Review recent saved versions',tags:['Memories'],security:readSecurity,
      responses:{200:jsonResponse(z.object({revisions:z.array(z.object({sequence:z.number(),content:z.string(),recordedAt:z.string()}))}),'Newest revisions first',{revisions:[]}),...errorResponses(400),...errors},
    } },
    '/chat-default': {
      get: { operationId: 'getFreshChatDefault', summary: 'Read default for new chats', tags: ['Memories'], security: readSecurity,
        responses: { 200: jsonResponse(z.object({ fresh: z.boolean(), workUpdatesSupported: z.literal(true).optional() }), 'Default for new chats', { fresh: false, workUpdatesSupported: true }), ...errors } },
      put: { operationId: 'setFreshChatDefault', summary: 'Choose whether future chats start Fresh', tags: ['Memories'], security: writeSecurity,
        requestBody: jsonBody(z.object({ fresh: z.boolean() }).strict(), { fresh: true }),
        responses: { 200: jsonResponse(z.object({ fresh: z.boolean() }), 'Default for new chats', { fresh: true }), ...errorResponses(400), ...errors } },
    },
    '/learning': {
      get: { operationId: 'getMemoryLearningPreference', summary: 'Read background learning preference', tags: ['Memories'], security: readSecurity,
        responses: { 200: jsonResponse(learning, 'Learning preference', { enabled: false, available: true }), ...errors } },
      put: { operationId: 'setMemoryLearningPreference', summary: 'Enable or pause learning from future owner messages', tags: ['Memories'], security: writeSecurity,
        requestBody: jsonBody(z.object({ enabled: z.boolean() }).strict(), { enabled: true }),
        responses: { 200: jsonResponse(learning, 'Learning preference', { enabled: true, available: true }), ...errorResponses(400,409), ...errors } },
    },
    '/organize': { post:{operationId:'organizeMemories',summary:'Prioritize pending learning in one destination',tags:['Memories'],security:writeSecurity,
      requestBody:jsonBody(z.object({projectId:z.uuid().nullable()}).strict(),{projectId:null}),
      responses:{202:jsonResponse(z.object({queued:z.number()}),'Eligible source turns queued',{queued:2}),...errorResponses(400,409),...errors} } },
    '/learned': {
      get: { operationId: 'listLearnedMemories', summary: 'Page through matching source-backed observations, newest first', tags: ['Memories'], security: readSecurity,
        parameters: [queryParameter('kind', kinds.optional()), queryParameter('query', z.string().max(256).optional()),queryParameter('limit',z.number().int().min(1).max(100).optional()),queryParameter('cursor',z.string().max(90).optional())],
        responses: { 200: jsonResponse(z.object({ memories: z.array(learnedRecord),nextCursor:z.string().optional() }), 'Learned memories', { memories: [] }), ...errorResponses(400), ...errors } },
    },
    '/learned/{memoryId}': {
      parameters: [pathParameter('memoryId')],
      patch: { operationId:'manageLearnedMemory',summary:'Correct or pin a current learned record',tags:['Memories'],security:writeSecurity,
        requestBody:jsonBody(z.object({content:z.string().trim().min(1).max(1200).optional(),pinned:z.boolean().optional(),state:z.enum(['open','completed','cancelled']).optional()}).strict(),{pinned:true}),
        responses:{200:jsonResponse(z.object({id:z.uuid()}),'Current revision',{id:'61d915ed-af76-48bf-b34d-f5df388adc00'}),...errorResponses(400),...errors} },
      delete: { operationId: 'forgetLearnedMemory', summary: 'Forget one observation and prevent replay from its source turn', tags: ['Memories'], security: writeSecurity,
        responses: { 204: { description: 'Forgotten' }, ...errorResponses(400,404), ...errors } },
    },
    '/': {
      get: {
        operationId: 'listMemories',
        summary: 'List or search memories',
        description:
          'Without query, limit, cursor or projectId, returns the legacy memories envelope. Supplying any of these parameters selects pagination and adds total and optional nextCursor. Omitted projectId manages all owned memories, including Project-only resources; personal selects unassigned memories. An absent or foreign project returns 404. Cursors bind to the selected project and search; incompatible cursors return 400. Owner management does not grant AI retrieval access.',
        tags: ['Memories'],
        security: readSecurity,
        parameters: [
          queryParameter('query', MemoryQueryHttpSchema),
          queryParameter('limit', z.number().int().min(1).max(100)),
          queryParameter('cursor', ListMemoriesRequestSchema.shape.cursor),
          queryParameter('projectId', z.union([z.uuid(), z.literal('personal')]).optional()),
        ],
        responses: {
          200: jsonResponse(
            z.union([MemoryPageSchema, z.object({ memories: z.array(MemorySchema) })]),
            'Legacy list or paginated search',
            { memories: [example], total: 1 },
          ),
          400: validationResponse,
          ...errors,
        },
      },
      post: {
        operationId: 'createMemory',
        summary: 'Create a memory',
        description: 'Omitted projectId creates personal memory. A project UUID must belong to the caller; absent or foreign projects return 404.',
        tags: ['Memories'],
        security: writeSecurity,
        requestBody: jsonBody(CreateMemoryHttpRequestSchema, { memory: 'Prefer TypeScript examples.' }),
        responses: {
          200: jsonResponse(MessageResponseSchema, 'Memory saved', { message: 'Memory created' }),
          400: validationResponse,
          ...errors,
        },
      },
      delete: {
        operationId: 'clearMemories',
        summary: 'Clear owned memories, optionally within one project',
        description: 'Omitted projectId retains the account-wide owner clear. personal clears only unassigned memories; a project UUID clears only that owned project. An absent or foreign project returns 404.',
        parameters: [queryParameter('projectId', z.union([z.uuid(), z.literal('personal')]).optional())],
        tags: ['Memories'],
        security: writeSecurity,
        responses: {
          200: jsonResponse(z.object({ deletedCount: z.number().int().nonnegative() }), 'Number of memories removed', {
            deletedCount: 2,
          }),
          ...errorResponses(400),
          ...errors,
        },
      },
    },
    '/{memoryId}/project': {
      parameters: [pathParameter('memoryId')],
      put: {
        operationId: 'moveMemoryToProject',
        summary: 'Move an owned memory without copying its content',
        description: 'Null selects personal memory. A foreign or absent memory/project returns 404; identical content already in the destination returns 409. Existing transcript copies are not changed.',
        tags: ['Memories'],
        security: writeSecurity,
        requestBody: jsonBody(MoveProjectResourceSchema, { projectId: null }),
        responses: { 204: { description: 'Memory moved' }, ...errorResponses(400, 401, 403, 404, 409, 500) },
      },
    },
    '/{memoryId}': {
      parameters: [pathParameter('memoryId')],
      patch: {
        operationId: 'updateMemory',
        summary: 'Replace a memory’s content',
        tags: ['Memories'],
        security: writeSecurity,
        requestBody: jsonBody(UpdateMemoryHttpRequestSchema, { memory: 'Prefer concise TypeScript examples.' }),
        responses: {
          200: jsonResponse(z.object({ memory: MemorySchema }), 'Updated memory', {
            memory: {
              ...example,
              content: 'Prefer concise TypeScript examples.',
              updatedAt: '2026-10-23T12:05:00.000Z',
            },
          }),
          ...errorResponses(404, 409),
          400: validationResponse,
          ...errors,
        },
      },
      delete: {
        operationId: 'deleteMemory',
        summary: 'Delete an owned memory',
        tags: ['Memories'],
        security: writeSecurity,
        responses: {
          200: jsonResponse(MessageResponseSchema, 'Deletion confirmed', { message: 'Memory deleted' }),
          ...errorResponses(400, 404),
          ...errors,
        },
      },
    },
  },
};
