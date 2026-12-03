import { MoveProjectResourceSchema } from '../../../requests/projects/ProjectRequestSchemas.js';
import { z } from 'zod';
import type { ZodOpenApiResponseObject } from 'zod-openapi';
import type { HttpApiContract } from '../../../../../../../shared/http/openapi/HttpApiContract.js';
import {
  errorResponses,
  jsonResponse,
  jsonBody,
  pathParameter,
  queryParameter,
  readSecurity,
  writeSecurity,
} from '../../../../../../../shared/http/openapi/contractHelpers.js';
import {
  KnowledgeImportIdSchema,
} from '../../../requests/embeddings/KnowledgeImportRequestSchemas.js';
import { KnowledgeDocumentQuerySchema, KnowledgeDocumentUploadSchema } from '../../../requests/embeddings/KnowledgeDocumentRequestSchemas.js';

const summary = z
  .object({
    id: z.uuid(),
    projectId: z.uuid().nullable().optional(),
    sourceName: z.string().nullable(),
    status: z.enum(['uploading', 'queued', 'extracting', 'indexing', 'ready', 'failed', 'deleting']),
    errorCode: z.string().nullable().describe(
      'Processing failure code, or null. document_ocr_required indicates local PDF extraction needs OCR; document_incomplete_extraction indicates the provider omitted, duplicated or misordered PDF pages. Incomplete extraction is not indexed; the original remains downloadable.',
    ),
    originalAvailable: z.boolean(),
    provider: z.enum(['local', 'azure']).nullable(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'KnowledgeDocumentSummary' });
const accepted = {
  202: jsonResponse(z.object({ id: z.uuid() }), 'Accepted durable document operation', {
    id: 'a0000000-0000-4000-8000-000000000001',
  }),
};
const id = pathParameter('id', KnowledgeImportIdSchema.shape.id);
const download: ZodOpenApiResponseObject = {
  description:
    'Verified original bytes. Original files are unavailable for legacy text-only imports. Content-Disposition is attachment; Cache-Control is private, no-store.',
  headers: {
    'Content-Disposition': { schema: { type: 'string' } },
    'Content-Length': { schema: { type: 'string' } },
    'Cache-Control': { schema: { type: 'string' } },
    'X-Content-Type-Options': { schema: { type: 'string', enum: ['nosniff'] } },
  },
  content: {
    'application/pdf': {
      schema: z.string().meta({ format: 'binary' }),
      example: '%PDF-1.7\n...original PDF bytes...',
    },
    'text/plain': { schema: z.string(), example: 'Aurora project reference notes.' },
    'text/markdown': { schema: z.string(), example: '# Aurora\nProject reference notes.' },
  },
};

export const knowledgeDocumentPaths: HttpApiContract['paths'] = {
  '/documents/{id}/project': {
    parameters: [pathParameter('id', KnowledgeImportIdSchema.shape.id)],
    put: {
      operationId: 'moveKnowledgeDocument',
      summary: 'Move a document or legacy reference to an owned project',
      tags: ['Embeddings'],
      security: writeSecurity,
      description: 'Updates original and chunk associations atomically without re-embedding. Processing documents cannot move. Null selects personal Knowledge.',
      requestBody: jsonBody(MoveProjectResourceSchema, { projectId: null }),
      responses: { 204: { description: 'Document moved' }, ...errorResponses(400, 401, 403, 404, 409, 500) },
    },
  },
  '/documents': {
    post: {
      operationId: 'uploadKnowledgeDocument',
      summary: 'Upload an original for durable backend extraction and indexing',
      description:
        'Accepts one nonempty PDF, UTF-8 Markdown or text file up to 20 MiB with a filename up to 255 characters. Optional requestId deduplicates retries of the same upload and project. Optional projectId associates the original and indexed chunks with an owned project. Local/Azure selection comes from server configuration. Requires the embedding worker to be enabled; 202 means accepted, not indexed. Cookie writes require CSRF.',
      tags: ['Embeddings'],
      security: writeSecurity,
      requestBody: {
        required: true,
        content: {
          'multipart/form-data': {
            schema: KnowledgeDocumentUploadSchema.extend({
              file: z.string().meta({
                format: 'binary',
                description: 'PDF, Markdown or plain text original, maximum 20 MiB.',
              }),
            }),
            example: {
              file: 'Aurora project reference notes.',
              requestId: 'a0000000-0000-4000-8000-000000000001',
            },
          },
        },
      },
      responses: { ...accepted, ...errorResponses(400, 401, 403, 404, 409, 413, 415, 500, 503) },
    },
    get: {
      operationId: 'listKnowledgeDocuments',
      summary: 'List documents and legacy text references for the authenticated owner',
      description:
        'Omit projectId to manage all owned documents, including Project-only resources. Use an owned project UUID or personal for unassigned resources. An absent or foreign project returns 404. This owner-management operation does not grant AI retrieval access.',
      tags: ['Embeddings'],
      security: readSecurity,
      parameters: [
        queryParameter('projectId', z.union([z.uuid(), z.literal('personal')]).optional()),
        queryParameter('offset', KnowledgeDocumentQuerySchema.shape.offset),
        queryParameter('limit', KnowledgeDocumentQuerySchema.shape.limit),
      ],
      responses: {
        200: jsonResponse(
          z.object({ items: z.array(summary), hasMore: z.boolean() }),
          'Documents including durable processing state',
          {
            items: [
              {
                id: 'a0000000-0000-4000-8000-000000000001',
                sourceName: 'Manual.pdf',
                status: 'queued',
                errorCode: null,
                originalAvailable: true,
                provider: 'local',
                createdAt: '2026-11-15T01:00:00.000Z',
              },
            ],
            hasMore: false,
          },
        ),
        ...errorResponses(400, 401, 403, 404, 500),
      },
    },
  },
  '/documents/{id}': {
    delete: {
      operationId: 'deleteKnowledgeDocument',
      summary: 'Remove searchable content and schedule original-file cleanup',
      description:
        'Cancels queued/in-flight publication and removes canonical text and all projections transactionally. Object cleanup is retried by the worker. Legacy text imports can also be deleted. Cross-owner and absent IDs return 404.',
      tags: ['Embeddings'],
      security: writeSecurity,
      parameters: [id],
      responses: {
        204: { description: 'Search content removed; original cleanup scheduled. No body.' },
        ...errorResponses(400, 401, 403, 404, 500),
      },
    },
  },
  '/documents/{id}/retry': {
    post: {
      operationId: 'retryKnowledgeDocument',
      summary: 'Explicitly retry a failed document',
      description:
        'Reuses persisted extraction when available. Otherwise this may start a new paid Azure analysis. Other states return 409. Cross-owner IDs return 404.',
      tags: ['Embeddings'],
      security: writeSecurity,
      parameters: [id],
      responses: { ...accepted, ...errorResponses(400, 401, 403, 404, 409, 500, 503) },
    },
  },
  '/documents/{id}/content': {
    get: {
      operationId: 'downloadKnowledgeDocument',
      summary: 'Download an owned original document',
      description:
        'Ownership lookup and the bounded original read stop waiting on disconnect or after ten minutes. Timeout returns 503 with document_download_failed. Successful bytes are verified before delivery; interrupted reads do not change the saved document.',
      tags: ['Embeddings'],
      security: readSecurity,
      parameters: [id],
      responses: { 200: download, ...errorResponses(400, 401, 403, 404, 500, 503) },
    },
    head: {
      operationId: 'headKnowledgeDocument',
      summary: 'Get owned original document headers',
      description:
        'Uses the same verified, bounded read as GET, without a response body. Timeout returns 503; disconnect cancels the caller\'s wait without changing the saved document.',
      tags: ['Embeddings'],
      security: readSecurity,
      parameters: [id],
      responses: {
        200: { description: 'Original headers without a body.', headers: download.headers },
        ...errorResponses(400, 401, 403, 404, 500, 503),
      },
    },
  },
};
