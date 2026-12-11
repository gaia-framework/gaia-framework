import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../shared/http/openapi/HttpApiContract.js';
import {
  errorResponses,
  jsonBody,
  jsonResponse,
  pathParameter,
  readSecurity,
  writeSecurity,
} from '../../../../../../shared/http/openapi/contractHelpers.js';
import {
  CreateProjectSchema,
  UpdateProjectSchema,
  MoveProjectConversationSchema,
  ProjectIdSchema,
} from '../../requests/projects/ProjectRequestSchemas.js';

export const ProjectSchema = z
  .object({
    id: ProjectIdSchema,
    userId: z.string(),
    memoryMode: z.enum(['default', 'project-only']).optional(),
    name: z.string(),
    defaultAssistantId: z.uuid().optional(),
    pinned: z.boolean(),
    instructions: z.string(),
    revision: z.number().int().positive(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'CoreProject' });

const example = {
  id: '44444444-4444-4444-8444-444444444444',
  userId: 'user-1',
  name: 'Aurora',
  pinned: false,
  instructions: 'Use metric units.',
  memoryMode: 'default' as const,
  revision: 1,
  createdAt: '2026-11-15T12:00:00.000Z',
  updatedAt: '2026-11-15T12:00:00.000Z',
};
const errors = errorResponses(400, 401, 403, 404, 409, 429, 500);
const tags = ['Projects'];

export const projectsContract: HttpApiContract = {
  router: 'ProjectsRouter',
  tags: [
    {
      name: 'Projects',
      description:
        'Private chat organization and inherited instructions. Create-only memory modes control retrieval; project-only excludes account-wide memory, Knowledge and graph tools.',
    },
  ],
  components: { schemas: { CoreProject: ProjectSchema } },
  paths: {
    '/': {
      get: {
        operationId: 'listProjects',
        summary: 'List owned projects',
        description: 'Pinned projects appear first. Each group is ordered alphabetically by name, with project ID as a stable tie-breaker.',
        tags,
        security: readSecurity,
        responses: {
          200: jsonResponse(z.array(ProjectSchema), 'Owned projects', [
            example,
          ]),
          ...errors,
        },
      },
      post: {
        operationId: 'createProject',
        summary: 'Create a private project',
        description:
          'An optional defaultAssistantId selects an owned Assistant for new chats. An unavailable Assistant returns 404. memoryMode is chosen at creation and defaults to default. project-only restricts GAIA-managed memory, recall and Knowledge in both directions; it does not erase transcripts or restrict external connected services.',
        tags,
        security: writeSecurity,
        requestBody: jsonBody(CreateProjectSchema, {
          name: 'Aurora',
          instructions: 'Use metric units.',
        }),
        responses: {
          201: jsonResponse(ProjectSchema, 'Created project', example),
          ...errors,
        },
      },
    },
    '/{id}': {
      parameters: [pathParameter('id', ProjectIdSchema)],
      get: {
        operationId: 'getProject',
        summary: 'Get an owned project',
        tags,
        security: readSecurity,
        responses: {
          200: jsonResponse(ProjectSchema, 'Owned project', example),
          ...errors,
        },
      },
      patch: {
        operationId: 'updateProject',
        summary: 'Update project settings',
        tags,
        security: writeSecurity,
        description:
          'Requires the current revision and at least one changed field. Set defaultAssistantId to an owned Assistant ID or null to clear it. An unavailable Assistant returns 404. Set pinned to true to pin or false to unpin. Set memoryMode to project-only to isolate an existing project. A project-only boundary cannot be relaxed to default. Conflicting edits return 409. Instructions apply to subsequent Runs; existing Runs keep their snapshot.',
        requestBody: jsonBody(UpdateProjectSchema, {
          expectedRevision: 1,
          defaultAssistantId: '55555555-5555-4555-8555-555555555555',
          name: 'Aurora planning',
        }),
        responses: {
          200: jsonResponse(ProjectSchema, 'Updated project', {
            ...example,
            defaultAssistantId: '55555555-5555-4555-8555-555555555555',
            name: 'Aurora planning',
            revision: 2,
          }),
          ...errors,
        },
      },
      delete: {
        operationId: 'deleteProject',
        summary: 'Delete an empty project or detach idle Default-project chats',
        tags,
        security: writeSecurity,
        description:
          'Project-only projects must contain no conversations, memories or Knowledge. Default projects must contain no memories or Knowledge; their idle conversations are detached and retained. Returns 409 until content is explicitly moved/deleted, or while a conversation has nonterminal Runs, active voice/realtime context or retained workers. Deletion never silently promotes restricted content.',
        responses: {
          204: { description: 'Project deleted; conversations retained' },
          ...errors,
        },
      },
    },
    '/conversations/{id}': {
      parameters: [pathParameter('id', ProjectIdSchema)],
      put: {
        operationId: 'moveProjectConversation',
        summary:
          'Move an owned private chat to a project or remove its assignment',
        tags,
        security: writeSecurity,
        description:
          'The destination must be owned by the caller. Shared, bot and internal conversations are not supported. Nonterminal Runs, active voice/realtime context and retained workers prevent reassignment with 409. Conversation history, instructions and activity order are retained. Future retrieval follows the new scope, but existing transcripts remain; separately associated memories and Knowledge do not move with the conversation.',
        requestBody: jsonBody(MoveProjectConversationSchema, {
          projectId: example.id,
        }),
        responses: {
          204: { description: 'Conversation assignment saved' },
          ...errors,
        },
      },
    },
  },
};
