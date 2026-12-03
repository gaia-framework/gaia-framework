import { z } from 'zod';
import { knowledgeDocumentPaths } from './KnowledgeDocuments.openapi.js';
import type { HttpApiContract } from '../../../../../../../shared/http/openapi/HttpApiContract.js';
import {
  errorResponses,
  jsonBody,
  jsonResponse,
  writeSecurity,
  readSecurity,
  pathParameter,
  queryParameter,
} from '../../../../../../../shared/http/openapi/contractHelpers.js';
import { CreateEmbeddingRequestSchema } from '../../../requests/embeddings/CreateEmbeddingRequestSchema.js';
import { FindSimilarEmbeddingsRequestSchema } from '../../../requests/embeddings/FindSimilarEmbeddingsRequestSchema.js';
import { DateTimeSchema } from '../../../openapi/coreSchemas.js';
import { KnowledgeImportIdSchema, KnowledgeImportQuerySchema } from '../../../requests/embeddings/KnowledgeImportRequestSchemas.js';

const KnowledgeImportSchema = z.object({
  id: z.uuid(),
  sourceName: z.string().nullable(),
  chunkCount: z.number().int().positive(),
  createdAt: DateTimeSchema,
}).meta({ id: 'KnowledgeImport' });

export const EmbeddingSchema = z
  .object({
    id: z.string(),
    text: z.string(),
    chunkIndex: z.number().int().optional(),
    chunkGroupId: z.string().optional(),
    embedding: z.array(z.number()),
    createdAt: DateTimeSchema,
    updatedAt: DateTimeSchema,
    userId: z.string().optional(),
    model: z.string().optional(),
    dimension: z.number().optional(),
    embeddingSpaceKey: z.string().optional(),
    projectionGenerationId: z.string().optional(),
  })
  .meta({ id: 'CoreEmbedding' });
export const SimilarEmbeddingSchema = z.object({
  text: z.string(),
  score: z.number(),
  embedding: z.array(z.number()),
  chunkIndex: z.number().int().optional(),
  chunkGroupId: z.string().optional(),
});
const errors = errorResponses(400, 401, 403, 408, 429, 500, 503, 504);

export const embeddingsContract: HttpApiContract = {
  router: 'EmbeddingsRouter',
  tags: [{ name: 'Embeddings', description: 'Owner-scoped vector storage and similarity search.' }],
  components: { schemas: { CoreEmbedding: EmbeddingSchema } },
  paths: {
    ...knowledgeDocumentPaths,
    '/imports': {
      get: {
        operationId: 'listKnowledgeImports',
        summary: 'List the signed-in user’s knowledge imports',
        description: 'Lists canonical text groups without document text or vectors. Older imports have a null sourceName. The original file is not retained.',
        tags: ['Embeddings'],
        security: readSecurity,
        parameters: [
          queryParameter('offset', KnowledgeImportQuerySchema.shape.offset),
          queryParameter('limit', KnowledgeImportQuerySchema.shape.limit),
        ],
        responses: {
          200: jsonResponse(z.object({ items: z.array(KnowledgeImportSchema), hasMore: z.boolean() }), 'Knowledge imports', {
            items: [{ id: 'a0000000-0000-4000-8000-000000000001', sourceName: 'Manual.txt', chunkCount: 2, createdAt: '2026-11-14T12:00:00.000Z' }],
            hasMore: false,
          }),
          ...errorResponses(400, 401, 403, 500),
        },
      },
    },
    '/imports/{id}': {
      delete: {
        operationId: 'deleteKnowledgeImport',
        summary: 'Delete an owned knowledge import and all its vector projections',
        description: 'Other users’ imports and absent imports both return 404. Existing chat messages are not changed. For backend document imports, cancels processing and schedules original-file cleanup as well.',
        tags: ['Embeddings'],
        security: writeSecurity,
        parameters: [pathParameter('id', KnowledgeImportIdSchema.shape.id)],
        responses: {
          204: { description: 'Import deleted; no response body.' },
          ...errorResponses(400, 401, 403, 404, 500),
        },
      },
    },
    '/': {
      post: {
        operationId: 'createEmbeddings',
        summary: 'Embed and persist text chunks',
        tags: ['Embeddings'],
        security: writeSecurity,
        requestBody: jsonBody(CreateEmbeddingRequestSchema, {
          text: 'Example document',
          profile: 'configured-profile',
        }),
        responses: {
          201: jsonResponse(z.object({ embeddings: z.array(EmbeddingSchema) }), 'Persisted embedding chunks', {
            embeddings: [
              {
                id: 'embedding-1',
                text: 'Example document',
                embedding: [0.1, 0.2],
                createdAt: '2026-10-23T12:00:00.000Z',
                updatedAt: '2026-10-23T12:00:00.000Z',
              },
            ],
          }),
          ...errors,
        },
      },
    },
    '/search': {
      post: {
        operationId: 'searchEmbeddings',
        summary: 'Find similar owned embedding chunks',
        tags: ['Embeddings'],
        security: writeSecurity,
        requestBody: jsonBody(FindSimilarEmbeddingsRequestSchema, { query: 'Example', k: 5 }),
        responses: {
          200: jsonResponse(z.array(SimilarEmbeddingSchema), 'Similarity results', [
            { text: 'Example document', score: 0.9, embedding: [0.1, 0.2] },
          ]),
          ...errors,
        },
      },
    },
  },
};
