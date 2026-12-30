import type { ZodOpenApiComponentsObject } from 'zod-openapi';

export const taskSchemas: NonNullable<ZodOpenApiComponentsObject['schemas']> = {
  Summary: {
    type: 'object',
    properties: {
      approval: {
        type: 'object',
        required: ['id', 'summary', 'createdAt', 'tools'],
        properties: {
          id: { type: 'string' },
          summary: { type: 'string' },
          createdAt: { type: 'string', format: 'date-time' },
          tools: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              required: ['name', 'summary'],
              properties: {
                name: { type: 'string' },
                summary: { type: 'string' },
                detail: { type: 'string', description: 'Selected fields of the public argument preview.' },
              },
            },
          },
        },
      },
      question: {
        type: 'object',
        required: ['id', 'text', 'options'],
        properties: {
          id: { type: 'string' },
          text: { type: 'string', maxLength: 1000 },
          items: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'text', 'options'],
              properties: {
                id: { type: 'string' },
                text: { type: 'string' },
                options: { type: 'array', items: { type: 'string' } },
                draft: { type: 'string' },
                skipped: { type: 'boolean' },
              },
            },
          },
          options: {
            type: 'array',
            maxItems: 5,
            uniqueItems: true,
            items: { type: 'string', maxLength: 120 },
          },
        },
      },
      compaction: {
        type: 'object',
        required: ['state', 'at'],
        properties: {
          state: { enum: ['compacting', 'compacted', 'failed'] },
          at: { type: 'string', format: 'date-time' },
        },
      },
      routine: { $ref: '#/components/schemas/RoutineRef' },
      id: { type: 'string' },
      title: { type: 'string' },
      debugEvidence: {
        type: 'array',
        maxItems: 2,
        items: {
          type: 'object',
          required: ['label', 'revision', 'jpeg'],
          properties: {
            label: { enum: ['before', 'after'] },
            revision: { type: 'string' },
            jpeg: { type: 'string', format: 'byte', maxLength: 500000 },
          },
        },
      },
      repository: { type: 'string' },
      targetId: { type: 'string' },
      host: { type: 'string' },
      branch: { type: 'string' },
      baseBranch: { type: 'string' }, parentTaskId: { type: 'string' },
      accessMode: { type: 'string', enum: ['read', 'workspace', 'full'] },
      origin: { type: 'string' },
      draftId: { type: 'string', pattern: '^[a-f0-9]{64}$' },
      model: { type: 'string' },
      reasoningEffort: { type: 'string' },
      updatedAt: { type: 'string' },
      state: {
        type: 'string',
        enum: ['queued', 'running', 'review', 'stopped', 'stopping', 'blocked', 'failed'],
      },
      version: { type: 'integer' },
      permissions: { $ref: '#/components/schemas/Permissions' },
    },
    required: ['id', 'title', 'repository', 'host', 'branch', 'model', 'updatedAt', 'state', 'version'],
  },
  TurnActivity: {
    type: 'object',
    description: 'Public Code turn updates. Token totals are omitted for incomplete reports.',
    required: ['id', 'startedAt', 'status', 'entries'],
    properties: {
      id: { type: 'string', description: 'Opaque Code run identifier' },
      startedAt: { type: 'string', format: 'date-time' },
      finishedAt: { type: 'string', format: 'date-time' },
      status: { type: 'string', enum: ['running', 'completed', 'failed', 'stopped'] },
      omitted: { type: 'integer', minimum: 0 },
      inputTokens: { type: 'integer', minimum: 0 },
      outputTokens: { type: 'integer', minimum: 0 },
      context: {
        type: 'object',
        description:
          'Last prepared request. Divide inputTokens by usableTokens. Omit for unavailable counts.',
        required: ['at', 'accuracy', 'inputTokens', 'usableTokens', 'windowTokens', 'reservedOutputTokens'],
        properties: {
          at: { type: 'string', format: 'date-time' },
          accuracy: { type: 'string', enum: ['measured', 'estimated'] },
          inputTokens: { type: 'integer', minimum: 0 },
          usableTokens: { type: 'integer', minimum: 1 },
          windowTokens: { type: 'integer', minimum: 1 },
          reservedOutputTokens: { type: 'integer', minimum: 0 },
        },
      },
      entries: {
        type: 'array',
        items: {
          type: 'object',
          required: ['kind', 'text', 'at'],
          properties: {
            kind: { type: 'string', enum: ['tool', 'progress', 'reasoning', 'compaction', 'clarification'] },
            id: {
              description: 'Tool UUID or clarification:N for the zero-based position in this turn’s clarifications. The entry time records submission or skip.',
              oneOf: [
                { type: 'string', format: 'uuid' },
                { type: 'string', pattern: '^clarification:(0|[1-9][0-9]*)$' },
              ],
            },
            operation: {
              type: 'string',
              enum: ['list', 'read', 'edit', 'create', 'diff', 'check', 'debug', 'report', 'verify'],
            },
            state: { type: 'string', enum: ['running', 'completed', 'failed', 'stopped'] },
            path: { type: 'string' },
            command: { type: 'string' },
            additions: { type: 'integer', minimum: 0 },
            deletions: { type: 'integer', minimum: 0 },
            hasDetail: { type: 'boolean' },
            text: { type: 'string' },
            at: { type: 'string', format: 'date-time' },
          },
        },
      },
    },
  },
  Detail: {
    allOf: [
      { $ref: '#/components/schemas/Summary' },
      {
        type: 'object',
        properties: {
          attempt: { type: 'string' },
          interruptedBase: { type: 'string' },
          queuedModel: { type: 'string' },
          queuedReasoningEffort: { type: 'string' },
          queuedPrompt: { type: 'string' },
          destination: { type: 'string' },
          githubMonitor: { type: 'object', properties: { status: { type: 'string' }, sha: { type: 'string' } } },
          relatedTasks: {
            type: 'array',
            maxItems: 16,
            description: 'Separately authorized sessions started by this task. Refresh the task for current status.',
            items: {
              type: 'object',
              required: ['id', 'targetId', 'repository', 'host', 'branch', 'version', 'state', 'needsInput'],
              properties: {
                id: { type: 'string' }, targetId: { type: 'string' }, repository: { type: 'string' },
                host: { type: 'string' }, branch: { type: 'string' }, version: { type: 'integer' },
                state: { type: 'string' }, needsInput: { type: 'boolean' }, revision: { type: 'string' },
                changedFiles: { type: 'integer' }, paths: { type: 'array', maxItems: 8, items: { type: 'string' } }, checks: { type: 'array', items: { type: 'string' } },
                truncated: { type: 'boolean' }, pullRequest: { type: 'string' },
                pullRequestReady: { type: 'boolean' }, mergedSha: { type: 'string' },
              },
            },
          },
          githubActions: { type: 'array', items: { type: 'string', enum: ['push', 'draft', 'ready', 'merge'] } },
          pullRequestReady: { type: 'boolean' },
          mergedSha: { type: 'string' },
          pullRequest: { type: 'string' },
          commitSha: { type: 'string' },
          commitRevision: { type: 'string' },
          pushed: { type: 'string' },
          message: { type: 'string' },
          github: { type: 'boolean' },
          review: { $ref: '#/components/schemas/Review' },
          comments: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                body: { type: 'string' },
                path: { type: 'string' },
                revision: { type: 'string' },
                line: { type: 'integer' },
              },
              required: ['body', 'revision'],
            },
          },
          hasLastTurn: {
            type: 'boolean',
            description: 'Whether a turn comparison is available. Rebase can invalidate a previous snapshot.',
          },
          history: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                model: { type: 'string' },
                reasoningEffort: { type: 'string' },
                activity: { $ref: '#/components/schemas/TurnActivity' },
                prompt: { type: 'string' },
                summary: { type: 'string' },
                clarifications: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['question'],
                    properties: {
                      question: { type: 'string' },
                      answer: { type: 'string', description: 'Omitted when skipped.' },
                    },
                  },
                },
              },
              required: ['prompt'],
            },
          },
          checkpoints: { type: 'array', items: { type: 'string' } },
          steerable: { type: 'boolean' },
          historyStart: { type: 'integer', minimum: 0 },
          historyTotal: { type: 'integer', minimum: 0 },
        },
      },
    ],
    examples: [
      {
        id: 'c45b8a90-ac83-4639-849d-7b00f12961de',
        title: 'Review date filters',
        repository: 'calendar',
        host: 'Managed Docker',
        branch: 'develop',
        model: 'coding-model',
        updatedAt: '2026-01-01T00:00:00Z',
        state: 'queued',
        version: 1,
      },
    ],
  },
  Create: {
    type: 'object',
    properties: {
      allowDebug: { type: 'boolean', default: false },
      expectedBase: {
        type: 'string',
        description: 'Require this exact local branch tip when creating a worktree.',
      },
      requestId: { type: 'string' },
      targetId: { type: 'string' },
      model: { type: 'string' },
      reasoningEffort: { $ref: '#/components/schemas/ReasoningSelection' },
      prompt: { type: 'string' },
      origin: { type: 'string' },
      attachmentIds: { type: 'array', items: { type: 'string' } },
      permissions: { $ref: '#/components/schemas/Permissions' },
      delegation: { enum: ['standard', 'team'] },
      baseBranch: { type: 'string' },
      accessMode: { type: 'string', enum: ['read', 'workspace', 'full'] },
      additionalTargetIds: { type: 'array', uniqueItems: true, maxItems: 15, items: { type: 'string' } },
      branchName: { type: 'string', minLength: 1, maxLength: 128, description: 'New task branch, default gaia/<session ID>. The base and existing branches cannot be reused.' },
      agentEdits: { type: 'boolean' },
      agentWorkspace: { enum: ['shared', 'isolated'] },
    },
    required: ['requestId', 'targetId', 'prompt'],
    examples: [
      {
        requestId: '6c83162d-1274-4aa1-ad67-e8a7aa7cb093',
        targetId: 'calendar',
        prompt: 'Check how events are grouped.',
      },
    ],
  },
  Turn: {
    type: 'object',
    properties: {
      githubHead: {
        type: 'string',
        pattern: '^[a-f0-9]{40}$',
        description: 'Reviewed GitHub head visible in a direct follow-up. Omit for generated input. Chat publication also requires server policy and fresh authentication.',
      },
      allowDebug: { type: 'boolean', default: false },
      model: { type: 'string' },
      reasoningEffort: { $ref: '#/components/schemas/ReasoningSelection' },
      version: { type: 'integer' },
      requestId: { type: 'string' },
      prompt: { type: 'string' },
      attachmentIds: { type: 'array', items: { type: 'string' } },
      permissions: { $ref: '#/components/schemas/Permissions' },
    },
    required: ['requestId', 'version', 'prompt'],
    examples: [
      {
        requestId: '6c83162d-1274-4aa1-ad67-e8a7aa7cb093',
        version: 1,
        prompt: 'Check how events are grouped.',
      },
    ],
  },
  Queue: {
    type: 'object',
    properties: {
      model: { type: 'string' },
      reasoningEffort: { $ref: '#/components/schemas/ReasoningSelection' },
      version: { type: 'integer' },
      requestId: { type: 'string' },
      prompt: { type: 'string' },
      attempt: { type: 'string' },
      attachmentIds: { type: 'array', items: { type: 'string' } },
    },
    required: ['requestId', 'version', 'prompt', 'attempt'],
    examples: [
      {
        requestId: '6c83162d-1274-4aa1-ad67-e8a7aa7cb093',
        version: 1,
        prompt: 'Check how events are grouped.',
        attempt: 'attempt',
      },
    ],
  },
  Stop: {
    type: 'object',
    properties: { version: { type: 'integer' }, requestId: { type: 'string' }, attempt: { type: 'string' } },
    required: ['requestId', 'version'],
    examples: [{ requestId: '6c83162d-1274-4aa1-ad67-e8a7aa7cb093', version: 1 }],
  },
  Action: {
    type: 'object',
    properties: {
      version: { type: 'integer' },
      requestId: { type: 'string' },
      revision: { type: 'string' },
      action: {
        type: 'string',
        enum: [
          'comment',
          'commit',
          'push',
          'rerun',
          'restore',
          'stage',
          'unstage',
          'stageHunk',
          'unstageHunk',
          'draft',
          'ready',
          'merge',
          'snapshot',
          'recover',
        ],
      },
      path: { type: 'string' },
      body: { type: 'string' },
      hunk: { type: 'string', maxLength: 200 },
      checkpoint: { type: 'string' },
      line: { type: 'integer' },
    },
    required: ['requestId', 'version', 'revision', 'action'],
    examples: [
      {
        requestId: '6c83162d-1274-4aa1-ad67-e8a7aa7cb093',
        version: 1,
        revision: 'revision',
        action: 'comment',
        body: 'Please add a regression test for midnight.',
      },
    ],
  },
  Permissions: {
    type: 'object',
    required: ['autoApprove', 'debug'],
    properties: { autoApprove: { type: 'boolean' }, debug: { type: 'boolean' } },
  },
  Attachment: {
    type: 'object',
    required: ['id', 'name', 'mimeType', 'size'],
    properties: {
      id: { type: 'string', format: 'uuid' },
      name: { type: 'string', minLength: 1, maxLength: 180 },
      mimeType: { type: 'string' },
      size: { type: 'integer', minimum: 1 },
    },
  },
  Review: {
    type: 'object',
    properties: {
      base: { type: 'string' },
      revision: { type: 'string' },
      diff: { type: 'string' },
      truncated: { type: 'boolean' },
      files: {
        type: 'array',
        items: {
          type: 'object',
          properties: { path: { type: 'string' }, previous: { type: 'string' }, status: { type: 'string' } },
          required: ['path', 'status'],
        },
      },
      checks: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            output: { type: 'string' },
            status: { type: 'string', enum: ['passed', 'failed', 'unknown'] },
          },
          required: ['name', 'output', 'status'],
        },
      },
    },
    required: ['revision', 'diff', 'truncated', 'files', 'checks'],
    examples: [{ revision: 'revision', diff: 'diff', truncated: false, files: [], checks: [] }],
  },
  Ask: {
    type: 'object',
    properties: { requestId: { type: 'string' }, question: { type: 'string' } },
    required: ['requestId', 'question'],
    examples: [{ requestId: '6c83162d-1274-4aa1-ad67-e8a7aa7cb093', question: 'Use local dates?' }],
  },
  Replies: {
    type: 'object',
    properties: {
      messages: {
        type: 'array',
        items: {
          type: 'object',
          properties: { question: { type: 'string' }, answer: { type: 'string' } },
          required: ['question', 'answer'],
        },
      },
    },
    required: ['messages'],
    examples: [{ messages: [] }],
  },
  Events: {
    type: 'object',
    properties: {
      events: {
        type: 'array',
        items: {
          type: 'object',
          properties: { seq: { type: 'integer' }, state: { type: 'string' }, message: { type: 'string' } },
          required: ['seq', 'state', 'message'],
        },
      },
      cursor: { type: 'integer' },
    },
    required: ['events', 'cursor'],
    examples: [{ events: [], cursor: 1 }],
  },
  Page: {
    type: 'object',
    properties: {
      sessions: { type: 'array', items: { $ref: '#/components/schemas/Summary' } },
      next: { type: 'string', description: 'Opaque continuation. URL-encode when requesting the next page.' },
    },
    required: ['sessions'],
    examples: [{ sessions: [] }],
  },
  ReasoningSelection: {
    type: ['string', 'null'],
    description:
      'A supported level for this model, or null for Auto. Omission preserves the current level on same-model follow-ups.',
  },
};
