import type { createDocument } from 'zod-openapi';
import { createRequestParserErrorResponse } from '../../../shared/http/openapi/middlewareResponses.js';
import { joinHttpPaths, type MountedHttpContract } from './composeDocument.js';

type Document = ReturnType<typeof createDocument>;
type Path = NonNullable<Document['paths']>[string];
type Operation = NonNullable<Path['post']>;

const methods = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'] as const;
const parserStatuses = [400, 413, 415] as const;

function usesGlobalParser(content: Record<string, unknown>): boolean {
  return Object.keys(content).some(type => type === 'application/json' || type.endsWith('+json') ||
    type === 'application/x-www-form-urlencoded' || type === 'application/octet-stream');
}

function addParserErrors(operation: Operation): void {
  const responses = operation.responses ??= {};
  for (const status of parserStatuses) {
    const existing = responses[status];
    if (existing && '$ref' in existing) continue;

    const parser = createRequestParserErrorResponse(status);
    const parserJson = parser.content['application/json'];
    const json = existing?.content?.['application/json'];
    responses[status] = {
      ...existing,
      description: [existing?.description, parser.description].filter(Boolean).join(' '),
      content: {
        ...existing?.content,
        'application/json': {
          ...json,
          schema: json?.schema ? { anyOf: [json.schema, parserJson.schema] } : parserJson.schema,
          ...(json?.example === undefined && json?.examples === undefined ? { example: parserJson.example } : {}),
        },
      },
    };
  }
}

function addPathParserResponses(path: Path | undefined, ownedMethods: readonly (typeof methods)[number][]): void {
  for (const method of ownedMethods) {
    const operation = path?.[method];
    // The Code owner authenticates and consumes this binary range directly.
    if (operation?.operationId === 'uploadCodeGitRange') continue;
    const body = operation?.requestBody;
    if (!operation || !body || '$ref' in body || !usesGlobalParser(body.content)) continue;

    addParserErrors(operation);
  }
}

/** Mirror the shared parsers in server.ts without changing router-owned responses. */
export function addRequestParserResponses(
  document: ReturnType<typeof createDocument>,
  mounts: readonly MountedHttpContract[],
): void {
  // These routers run before the global parsers and own their raw-body limits/contracts.
  const rawRouters = new Set(['WebhookRouter', 'CodeReviewWebhookRouter']);

  for (const { contract, mountPath } of mounts) {
    if (rawRouters.has(contract.router)) continue;

    for (const [relativePath, sourcePath] of Object.entries(contract.paths)) {
      const ownedMethods = methods.filter(method => sourcePath?.[method]);
      addPathParserResponses(document.paths?.[joinHttpPaths(mountPath, relativePath)], ownedMethods);
    }
  }
}
