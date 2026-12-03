import type { ZodOpenApiOperationObject, ZodOpenApiContentObject, ZodOpenApiResponseObject } from 'zod-openapi';
import type { HttpApiContract } from './HttpApiContract.js';

export interface HttpOperationExamples {
  request?: unknown;
  response?: unknown;
  responses?: Record<string, unknown>;
}

function withContentExample(content: ZodOpenApiContentObject, example: unknown): ZodOpenApiContentObject {
  return Object.fromEntries(
    Object.entries(content).map(([mime, media]) => [
      mime,
      media && media.example === undefined ? { ...media, example } : media,
    ]),
  );
}

/** Attach reviewed synthetic wire examples without changing the underlying runtime schemas. */
export function withHttpExamples(
  operation: ZodOpenApiOperationObject,
  successExample: unknown,
  requestExample?: unknown,
): ZodOpenApiOperationObject {
  const responses = Object.fromEntries(
    Object.entries(operation.responses ?? {}).map(([status, response]) => {
      if (!/^2\d\d$/.test(status) || !response || typeof response !== 'object' || !('content' in response))
        return [status, response];
      const typed = response as ZodOpenApiResponseObject;
      if (!typed.content || successExample === undefined) return [status, response];
      return [status, { ...typed, content: withContentExample(typed.content, successExample) }];
    }),
  );
  const body = operation.requestBody;
  const requestBody =
    body && 'content' in body && requestExample !== undefined
      ? {
          ...body,
          content: withContentExample(body.content, requestExample),
        }
      : body;
  return { ...operation, responses, ...(requestBody ? { requestBody } : {}) };
}

function withStatusExamples(
  operation: ZodOpenApiOperationObject,
  sample: HttpOperationExamples,
): ZodOpenApiOperationObject {
  const decorated = withHttpExamples(operation, sample.response, sample.request);

  for (const [status, example] of Object.entries(sample.responses ?? {})) {
    const response = decorated.responses[status as `2${string}`];
    if (response && 'content' in response && response.content) {
      decorated.responses[status as `2${string}`] = {
        ...response,
        content: withContentExample(response.content, example),
      };
    }
  }

  return decorated;
}

/** Examples remain beside each router; composition only selects the operation's sample. */
export function withOperationExamples(
  contract: HttpApiContract,
  examples: Record<string, HttpOperationExamples>,
): HttpApiContract {
  const paths = { ...contract.paths };
  for (const [path, original] of Object.entries(paths)) {
    const item = { ...original };
    paths[path] = item;
    for (const method of ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const) {
      const operation = item[method];
      const sample = operation?.operationId ? examples[operation.operationId] : undefined;
      if (!operation || !sample) continue;
      item[method] = withStatusExamples(operation, sample);
    }
  }
  return { ...contract, paths };
}
