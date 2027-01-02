import { createDocument } from 'zod-openapi';
import { taskPaths } from './taskPaths.js';
import { accessPaths } from './accessPaths.js';
import { workspacePaths } from './workspacePaths.js';
import { speechPaths } from './speechPaths.js';
import { taskSchemas } from './taskSchemas.js';
import { workspaceSchemas } from './workspaceSchemas.js';

export function createCodeTasksHttpDocument(version: string): ReturnType<typeof createDocument> {
  return createDocument({
    openapi: '3.1.1',
    info: {
      title: 'GAIA Code task API',
      license: { name: 'MIT', identifier: 'MIT' },
      description:
        'Optional backend router on the active Code owner. Human session requests follow GAIA authentication and CSRF requirements. Use scoped pairing for editor and shell. Check the task actions and repository permissions before publishing. Manage GitHub access in Assistant.',
      version,
    },
    servers: [{ url: '/api/v1/code' }],
    security: [{ Human: [] }, { Paired: [] }],
    paths: { ...accessPaths, ...taskPaths, ...workspacePaths, ...speechPaths },
    components: {
      responses: {
        CodeRequestRejected: {
          description:
            'The request is invalid, the grant is unavailable, or the checkout changed. Refresh the authorized state before retrying.',
          content: {
            'application/json': { schema: { type: 'object', properties: { error: { type: 'string' } } } },
          },
        },
      },
      securitySchemes: {
        Paired: { type: 'http', scheme: 'bearer', description: 'Code-only token returned by exchangePair' },
        Human: {
          type: 'http',
          scheme: 'bearer',
          description: 'Standard GAIA human session. Service credentials are refused.',
        },
      },
      schemas: {
        GithubImportChoice: {
          type: 'object', required: ['repository', 'repositoryId', 'branch', 'private'],
          properties: { repository: { type: 'string' }, repositoryId: { type: 'string' },
            branch: { type: 'string' }, private: { type: 'boolean' } },
        },
        GithubAccessLevel: { type: 'string', enum: ['read', 'contribute', 'maintain'] },
        GithubPreferences: {
          type: 'object', required: ['version', 'level', 'repositories'],
          examples: [{
            version: '3e1a934808cb286a35c1bc7e7ca80439ac0f4285c26ded2667f972f6a6135680',
            level: 'read',
            repositories: { 'example/calendar': 'contribute' },
          }],
          properties: {
            version: { type: 'string', description: 'Value returned by the last read. Refresh if permissions changed.' },
            level: { $ref: '#/components/schemas/GithubAccessLevel' },
            repositories: { type: 'object', additionalProperties: { $ref: '#/components/schemas/GithubAccessLevel' } },
            choices: {
              type: 'array', readOnly: true,
              items: { type: 'object', required: ['repository', 'name', 'host', 'maximum'], properties: {
                repository: { type: 'string' }, name: { type: 'string' }, host: { type: 'string' },
                maximum: { $ref: '#/components/schemas/GithubAccessLevel' },
              } },
            },
          },
        },
        ...taskSchemas,
        ...workspaceSchemas,
        PairedSessions: {
          type: 'object',
          required: ['devices'],
          additionalProperties: false,
          properties: {
            devices: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['id', 'expiresAt'],
                properties: {
                  id: { type: 'string', pattern: '^[0-9a-f]{64}$' },
                  state: { type: 'string', enum: ['pending', 'trusted'] },
                  label: { type: 'string' }, platform: { type: 'string' },
                  lastUsedAt: { type: 'string', format: 'date-time' },
                  verificationCode: { type: 'string', pattern: '^[0-9]{6}$' },
                  canStayUntilRemoved: { type: 'boolean' }, untilRemoved: { type: 'boolean' },
                  expiresAt: { type: 'string', format: 'date-time' },
                },
              },
            },
          },
          examples: [{ devices: [] }],
        },
        Target: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            branch: { type: 'string' },
            baseBranches: { type: 'array', items: { type: 'string' } },
            accessModes: { type: 'array', items: { type: 'string', enum: ['read', 'workspace', 'full'] } },
            githubRepository: { type: 'string' }, githubAccount: { type: 'boolean' },
            githubAccess: { $ref: '#/components/schemas/GithubAccessLevel' },
            autoApproveTools: {
              type: 'array',
              description: 'Tools eligible for session approval on this target. Returned only in paired capabilities.',
              items: { type: 'string' },
            },
            relatedTargetIds: { type: 'array', items: { type: 'string' } },
            host: { type: 'string' },
            local: {
              type: 'boolean',
              description:
                'A host-approved Local Agent worktree. Optional debugging runs in an isolated snapshot.',
            },
            agentDebug: {
              type: 'boolean',
              description: 'An interactive user can approve debugging for a single foreground turn.',
            },
            shell: { type: 'boolean' },
            interactive: { type: 'boolean' },
          },
          required: ['id', 'name', 'branch', 'host'],
        },
        Targets: {
          type: 'object',
          properties: { targets: { type: 'array', items: { $ref: '#/components/schemas/Target' } } },
          required: ['targets'],
          examples: [{ targets: [] }],
        },
        RoutineRef: {
          type: 'object',
          required: ['id', 'name', 'kind', 'revision'],
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            kind: { enum: ['checks', 'review', 'maintenance'] },
            revision: { type: 'string' },
          },
        },
        Routines: {
          type: 'object',
          required: ['routines'],
          properties: {
            routines: {
              type: 'array',
              items: {
                allOf: [
                  { $ref: '#/components/schemas/RoutineRef' },
                  {
                    type: 'object',
                    required: ['targetId', 'model', 'prompt'],
                    properties: {
                      targetId: { type: 'string' },
                      model: { type: 'string' },
                      prompt: { type: 'string' },
                      requiresPassing: {
                        type: 'string',
                        description: 'ID of the prerequisite checks routine.',
                      },
                      prerequisiteMet: {
                        type: 'boolean',
                        description: 'Whether the latest authorized prerequisite run passed.',
                      },
                      recentRuns: {
                        type: 'array',
                        maxItems: 5,
                        description: 'Sessions created from this exact routine revision, newest first.',
                        items: {
                          type: 'object',
                          required: ['id', 'state', 'updatedAt', 'savedChecks'],
                          properties: {
                            id: { type: 'string' },
                            state: {
                              enum: ['running', 'stopping', 'stopped', 'review', 'failed', 'blocked'],
                            },
                            updatedAt: { type: 'string', format: 'date-time' },
                            savedChecks: { enum: ['passed', 'failed', 'unknown'] },
                          },
                        },
                      },
                      schedule: {
                        type: 'object',
                        required: ['id', 'remaining', 'intervalMinutes', 'nextAt'],
                        properties: {
                          id: { type: 'string' },
                          remaining: { type: 'integer', minimum: 1, maximum: 30 },
                          intervalMinutes: { type: 'integer', minimum: 60, maximum: 10080 },
                          nextAt: { type: 'string', format: 'date-time' },
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
          examples: [{ routines: [] }],
        },
        RunRoutine: {
          type: 'object',
          required: ['id', 'revision', 'requestId'],
          properties: {
            id: { type: 'string' },
            revision: { type: 'string' },
            requestId: { type: 'string', minLength: 1, maxLength: 100 },
          },
          examples: [
            {
              id: 'c45b8a90-ac83-4639-849d-7b00f12961de',
              revision: 'revision',
              requestId: '6c83162d-1274-4aa1-ad67-e8a7aa7cb093',
            },
          ],
        },
        ManageSchedule: {
          allOf: [
            { $ref: '#/components/schemas/RunRoutine' },
            {
              oneOf: [
                {
                  type: 'object',
                  required: ['intervalMinutes', 'limit'],
                  properties: {
                    intervalMinutes: { type: 'integer', minimum: 60, maximum: 10080 },
                    limit: { type: 'integer', minimum: 1, maximum: 30 },
                  },
                },
                {
                  type: 'object',
                  required: ['cancel'],
                  properties: {
                    cancel: { type: 'string', description: 'Identifier of the schedule being cancelled' },
                  },
                },
              ],
            },
          ],
          examples: [
            {
              id: 'c45b8a90-ac83-4639-849d-7b00f12961de',
              revision: 'revision',
              requestId: '6c83162d-1274-4aa1-ad67-e8a7aa7cb093',
              intervalMinutes: 60,
              limit: 1,
            },
          ],
        },
        HostedChecks: {
          type: 'object',
          required: ['sha', 'state', 'truncated', 'checks'],
          properties: {
            sha: { type: 'string' },
            state: { enum: ['passed', 'failed', 'pending', 'unknown'] },
            truncated: { type: 'boolean' },
            checks: {
              type: 'array',
              items: {
                type: 'object',
                required: ['name', 'status'],
                properties: {
                  name: { type: 'string' },
                  status: { enum: ['passed', 'failed', 'pending', 'skipped', 'unknown'] },
                },
              },
            },
          },
          examples: [
            {
              sha: '1e61e863afc1bd18799fac6c90ec7a23dab05e14',
              state: 'passed',
              truncated: false,
              checks: [],
            },
          ],
        },
        Capabilities: {
          type: 'object',
          properties: {
            version: { type: 'integer', enum: [1] },
            enabled: { type: 'boolean' },
            routines: { type: 'boolean' },
            chatDelegation: { type: 'boolean' },
            chatTasks: { type: 'boolean' },
            chatTaskPolicy: { type: 'string', enum: ['confirm', 'automatic'] },
            statusTools: { type: 'boolean' },
            statusAlerts: { type: 'boolean' },
            statusWorkflows: { type: 'boolean' },
            ci: { type: 'boolean' },
            draftScope: {
              type: 'string',
              description:
                'Opaque comparison value for in-memory drafts on paired clients. It cannot authorize a request.',
            },
            canPair: { type: 'boolean' },
            vt: { type: 'boolean' },
            customBranches: { type: 'boolean' },
            canCreate: { type: 'boolean' },
            canReview: { type: 'boolean' },
            projects: { type: 'boolean' },
            archive: { type: 'boolean' },
            failureRecovery: { type: 'boolean' },
            renameSessions: { type: 'boolean' },
            questions: { type: 'boolean' },
            toolApprovals: {
              type: 'boolean',
              description: 'Supports pending tool decisions when required by the run policy.',
            },
            ranges: { type: 'boolean' },
            rebase: { type: 'boolean' },
            mergePreview: { type: 'boolean' },
            linkedChecks: { type: 'boolean' },
            extensions: {
              type: 'array',
              items: {
                type: 'object',
                required: ['id', 'name', 'targetId', 'image', 'command', 'revision'],
                properties: {
                  id: { type: 'string' },
                  name: { type: 'string' },
                  targetId: { type: 'string' },
                  image: { type: 'string' },
                  command: { type: 'string' },
                  revision: { type: 'string' },
                },
              },
            },
            reviewScopes: { type: 'boolean' },
            sideChat: { type: 'boolean' },
            interactive: { type: 'boolean' },
            actions: { type: 'array', items: { type: 'string' } },
            targets: { type: 'array', items: { $ref: '#/components/schemas/Target' } },
            model: { type: 'string' },
            repositoryOptional: { type: 'boolean' },
            managedRepositories: { type: 'boolean' },
            webOrigin: { type: 'string', format: 'uri' },
            turnModels: { type: 'boolean' },
            reasoningEfforts: {
              type: 'object',
              description:
                'Available reasoning levels keyed by exact model ID. Omit models without selectable levels.',
              additionalProperties: { type: 'array', uniqueItems: true, items: { type: 'string' } },
            },
            worktreeStatus: { type: 'boolean' },
            models: { type: 'array', items: { type: 'string' } },
            groupedQuestions: { type: 'boolean' },
            sessionPermissions: { type: 'boolean' },
            browserSessions: { type: 'boolean' },
            checkBatches: { type: 'boolean' },
            delegationModes: { type: 'array', items: { enum: ['standard', 'team'] } },
            agentEdits: { type: 'boolean' },
            sharedAgentEdits: { type: 'boolean' },
            localAgentEdits: { type: 'boolean' },
            mediaInputs: {
              type: 'object',
              description: 'Supported attachment types keyed by model ID.',
              additionalProperties: { type: 'array', items: { enum: ['image', 'audio', 'video'] } },
            },
            steering: { type: 'boolean' },
            workflows: { type: 'boolean' },
            pairingComputers: { type: 'array', items: { type: 'string' } },
          },
          required: ['version', 'enabled', 'targets', 'canCreate', 'canReview'],
          examples: [{ version: 1, enabled: false, targets: [], canCreate: false, canReview: false }],
        },
        Organization: {
          type: 'object',
          properties: {
            linkedChecks: {
              description:
                'Last authorized ordered pair. Explicit resume must reuse the recorded request IDs and match both version and revision for each pending task.',
              type: 'array',
              minItems: 2,
              maxItems: 2,
              items: {
                type: 'object',
                required: ['sessionId', 'requestId', 'version', 'revision'],
                properties: {
                  sessionId: { type: 'string' },
                  requestId: { type: 'string', format: 'uuid' },
                  version: { type: 'integer' },
                  revision: { type: 'string' },
                },
              },
            },
            version: { type: 'integer' },
            projects: {
              type: 'array',
              items: {
                type: 'object',
                properties: { id: { type: 'string' }, name: { type: 'string' }, pinned: { type: 'boolean' } },
                required: ['id', 'name', 'pinned'],
              },
            },
            items: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  sessionId: { type: 'string' },
                  pinned: { type: 'boolean' },
                  projectId: { type: 'string' },
                  archivedVersion: { type: 'integer' },
                  acknowledgedFailureId: { type: 'string' },
                },
                required: ['sessionId', 'pinned'],
              },
            },
          },
          required: ['version', 'projects', 'items'],
          examples: [{ version: 1, projects: [], items: [] }],
        },
        Organize: {
          type: 'object',
          if: { properties: { action: { const: 'linkChecks' } } },
          then: { properties: { sessionIds: { type: 'array' } }, required: ['sessionIds'] },
          properties: {
            sessionIds: {
              description: 'Ordered pair of distinct authorized tasks for linkChecks.',
              type: 'array',
              items: { type: 'string' },
              minItems: 2,
              maxItems: 2,
              uniqueItems: true,
            },
            version: { type: 'integer' },
            action: {
              type: 'string',
              enum: [
                'create',
                'rename',
                'linkChecks',
                'unlinkChecks',
                'saveCheckBatch',
                'forgetCheckBatch',
                'pinProject',
                'remove',
                'assign',
                'pin',
                'archive',
                'acknowledgeFailure',
              ],
            },
            name: { type: 'string' },
            projectId: { type: ['string', 'null'] },
            sessionId: { type: 'string' },
            pinned: { type: 'boolean' },
            archived: { type: 'boolean' },
            acknowledged: { type: 'boolean' },
            failureId: { type: 'string' },
            sessionVersion: { type: 'integer' },
          },
          required: ['version', 'action'],
          examples: [{ version: 1, action: 'create', name: 'Calendar' }],
        },
        Pair: {
          type: 'object',
          properties: { code: { type: 'string' }, expiresAt: { type: 'string' } },
          required: ['code', 'expiresAt'],
          examples: [{ code: 'single-use-placeholder', expiresAt: '2026-05-01T18:00:00Z' }],
        },
        Exchange: {
          type: 'object',
          properties: { code: { type: 'string' } },
          required: ['code'],
          examples: [{ code: 'single-use-placeholder' }],
        },
        Token: {
          type: 'object',
          properties: {
            renewable: { type: 'boolean' },
            token: { type: 'string' },
            expiresAt: { type: 'string' },
          },
          required: ['token', 'expiresAt'],
          examples: [{ token: 'paired-token-placeholder', expiresAt: '2026-05-01T18:00:00Z' }],
        },
        Empty: { type: 'object', examples: [{}] },
        SpeechClip: {
          type: 'object',
          required: ['audio', 'mimeType', 'parts'],
          properties: {
            audio: { type: 'string' },
            mimeType: { type: 'string' },
            parts: { type: 'integer', minimum: 0 },
          },
          examples: [{ audio: 'YWJj', mimeType: 'audio/wav', parts: 1 }],
        },
        VoiceMessage: {
          type: 'object',
          required: ['id', 'at', 'text', 'speaker'],
          properties: {
            id: { type: 'string' },
            at: { type: 'string' },
            text: { type: 'string' },
            speaker: { enum: ['user', 'assistant'] },
            clip: { type: 'boolean' },
            callId: { type: 'string' },
            kind: { enum: ['status', 'speech'] },
          },
        },
      },
    },
  });
}
