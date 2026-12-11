import { z } from 'zod';
import { identityVoiceRoutes } from '../../../../../domain/models/identity/AdaptiveIdentity.js';
import type { HttpApiContract } from '../../../../../../shared/http/openapi/HttpApiContract.js';
import {
  errorResponses,
  jsonBody,
  jsonResponse,
  pathParameter,
  queryParameter,
  readSecurity,
  writeSecurity,
} from '../../../../../../shared/http/openapi/contractHelpers.js';
import {
  destination,
  identitySettings,
  journalDetail,
  journalImpact,
  profileChanges,
  journalEdit,
  journalEntry,
  journalPage,
  journalQuery,
  modeChange,
} from './IdentitySchemas.js';

const exampleEntry = {
  id: 'e31d42de-8cb9-470f-bef7-8e4e919d6780',
  kind: 'lesson',
  content: 'A longer pause gave the owner time to finish speaking.',
  projectId: null,
  conversationId: '2fc38da2-d7fc-4d91-8b62-b6c6e677ecf0',
  messageId: 'c463bcbe-203c-40c8-a90b-8b5727ef9e6c',
  evidence: 'The longer pause gave me time to finish.',
  occurredAt: '2026-12-09T17:30:00.000Z',
  recordedAt: '2026-12-09T17:31:00.000Z',
  revision: 1,
  pinned: false,
  retired: false,
  author: 'identity',
};

export function identityContract(named: boolean): HttpApiContract {
  const subject = named ? 'AssistantIdentity' : 'GaiaIdentity';
  const description = named ? 'named Assistant' : 'account GAIA';
  const errors = errorResponses(400, 401, 403, 404, 409, 500);
  const tags = ['Adaptive Identity'];
  const read = { tags, security: readSecurity };
  const write = { tags, security: writeSecurity };
  const settings = {
    mode: 'off',
    revision: 0,
    available: true,
    learningAvailable: false,
    voiceRoutes: identityVoiceRoutes,
    conversationLearningEnabled: false,
    historyEnabled: true,
    reflectionConfigured: true,
    worker: { status: 'running', lastSeenAt: '2026-12-10T10:00:00.000Z', oldestPendingAgeMs: null },
    shadow: false,
  };
  const impact = jsonResponse(journalImpact, 'Current scope of the proposed deletion', {
    entries: 1,
    affectedTendenciesTruncated: false,
    affectedTendencies: [],
    derivedEntries: 0,
    sharedLessons: 0,
  });
  const page = jsonResponse(journalPage, 'Authorized entries', { entries: [] });
  const identifiers = named ? [pathParameter('assistantId', z.string().min(1))] : [];
  return {
    router: named ? 'NamedIdentityRouter' : 'IdentityRouter',
    tags: [
      {
        name: 'Adaptive Identity',
        description: 'Private identity settings, sourced reflections and learned behavior.',
      },
    ],
    paths: {
      '/': {
        parameters: identifiers,
        get: {
          ...read,
          operationId: 'get' + subject,
          summary: 'Read settings for the ' + description,
          responses: { 200: jsonResponse(identitySettings, 'Effective settings', settings), ...errors },
        },
        put: {
          ...write,
          operationId: 'set' + subject,
          summary: 'Update the identity mode',
          requestBody: jsonBody(modeChange, { mode: 'learn', revision: 0 }),
          responses: { 200: jsonResponse(identitySettings, 'Updated settings', settings), ...errors },
        },
      },
      '/profile': {
        parameters: identifiers,
        get: {
          ...read,
          operationId: 'get' + subject + 'Profile',
          summary: 'Read the identity tendencies supported in a destination',
          parameters: [queryParameter('projectId', z.uuid().optional())],
          responses: { 200: page, ...errors },
        },
      },
      '/changes': {
        parameters: identifiers,
        get: {
          ...read,
          operationId: 'list' + subject + 'Changes',
          summary: 'Review changes to supported tendencies',
          parameters: [
            queryParameter('projectId', z.uuid().optional()),
            queryParameter('cursor', z.string().max(80).optional()),
          ],
          responses: {
            200: jsonResponse(profileChanges, 'Changes and supporting entries', { entries: [] }),
            ...errors,
          },
        },
      },
      '/journal/impact': {
        parameters: identifiers,
        get: {
          ...read,
          operationId: 'preview' + subject + 'Reset',
          summary: 'Preview a journal reset',
          responses: { 200: impact, ...errors },
        },
      },
      '/journal/{id}/impact': {
        parameters: [...identifiers, pathParameter('id', z.uuid())],
        get: {
          ...read,
          operationId: 'preview' + subject + 'Forget',
          summary: 'Preview forgetting this entry',
          responses: { 200: impact, ...errors },
        },
      },
      ...(named && {
        '/journal/{id}/share': {
          parameters: [...identifiers, pathParameter('id', z.uuid())],
          post: {
            ...write,
            operationId: 'share' + subject + 'Lesson',
            summary: 'Share a named Assistant lesson with the owner’s GAIA',
            requestBody: jsonBody(modeChange.pick({ revision: true }), { revision: 1 }),
            responses: {
              200: jsonResponse(journalEntry, 'Attributed lesson in the original destination', {
                ...exampleEntry,
                author: 'shared',
              }),
              ...errors,
            },
          },
        },
      }),
      '/journal': {
        parameters: identifiers,
        get: {
          ...read,
          operationId: 'list' + subject + 'Journal',
          summary: 'Page through retained journal entries',
          parameters: [
            queryParameter('cursor', journalQuery.shape.cursor),
            queryParameter('query', journalQuery.shape.query),
            queryParameter('projectId', journalQuery.shape.projectId),
            queryParameter('kind', journalQuery.shape.kind),
            queryParameter('author', journalQuery.shape.author),
            queryParameter('from', journalQuery.shape.from),
            queryParameter('to', journalQuery.shape.to),
            queryParameter('status', journalQuery.shape.status),
            queryParameter('limit', z.number().int().min(1).max(100).optional()),
          ],
          responses: { 200: page, ...errors },
        },
        delete: {
          ...write,
          operationId: 'reset' + subject + 'Journal',
          summary: 'Clear the identity journal',
          responses: { 204: { description: 'Journal cleared' }, ...errors },
        },
      },
      '/journal/{id}/revisions': {
        parameters: [...identifiers, pathParameter('id', z.uuid())],
        get: {
          ...read,
          operationId: 'review' + subject + 'Revisions',
          summary: 'Inspect journal entry revisions',
          responses: { 200: page, ...errors },
        },
      },
      '/journal/{id}': {
        parameters: [...identifiers, pathParameter('id', z.uuid())],
        get: {
          ...read,
          operationId: 'get' + subject + 'Entry',
          summary: 'Inspect the source, related entries and recorded actions',
          responses: {
            200: jsonResponse(journalDetail, 'Entry and its authorized evidence', {
              entry: exampleEntry,
              related: [],
              actions: [],
            }),
            ...errors,
          },
        },
        patch: {
          ...write,
          operationId: 'edit' + subject + 'Entry',
          summary: 'Correct, pin or retire an entry',
          requestBody: jsonBody(journalEdit, { revision: 1, pinned: true }),
          responses: { 200: jsonResponse(journalEntry, 'Updated entry', exampleEntry), ...errors },
        },
        delete: {
          ...write,
          operationId: 'forget' + subject + 'Entry',
          summary: 'Forget an entry and its history',
          parameters: [queryParameter('revision', z.number().int().positive(), 'Expected journal revision', true)],
          responses: { 204: { description: 'Entry forgotten' }, ...errors },
        },
      },
      '/reflect': {
        parameters: identifiers,
        post: {
          ...write,
          operationId: 'reflect' + subject,
          summary: 'Prioritize pending reflection',
          requestBody: jsonBody(destination, { projectId: null }),
          responses: {
            202: jsonResponse(z.object({ queued: z.number().int() }), 'Eligible queued events', {
              queued: 0,
            }),
            ...errors,
          },
        },
      },
    },
  };
}
