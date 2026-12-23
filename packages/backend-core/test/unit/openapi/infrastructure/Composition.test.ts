import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { middlewareErrorResponses } from '../../../../src/shared/http/openapi/middlewareResponses.js';
import { createGaiaOpenApiDocument } from '../../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';
import { composeHttpDocument, joinHttpPaths } from '../../../../src/infrastructure/api/openapi/composeDocument.js';
import type { HttpApiContract } from '../../../../src/shared/http/openapi/HttpApiContract.js';

function extension(operationId = 'exampleListWidgets'): HttpApiContract {
  return {
    router: 'ExampleWidgets',
    tags: [{ name: 'Widgets' }],
    paths: {
      '/': {
        get: {
          operationId,
          summary: 'List widgets',
          tags: ['Widgets'],
          security: [],
          responses: {
            '200': {
              description: 'Widgets',
              content: {
                'application/json': { schema: z.array(z.object({ id: z.string() })), example: [{ id: 'widget-1' }] },
              },
            },
          },
        },
      },
    },
  };
}

describe('OpenAPI composition', () => {
  it('selects middleware failures explicitly and isolates response objects between consumers', () => {
    const first = middlewareErrorResponses(400, 401, 500);
    const second = middlewareErrorResponses(401);

    assert.deepEqual(Object.keys(first), ['400', '401', '500']);
    assert.deepEqual(Object.keys(middlewareErrorResponses()), []);
    assert(first[401].headers && Object.hasOwn(first[401].headers, 'WWW-Authenticate'));
    first[401].description = 'Application-specific description';
    delete first[401].headers;

    assert.notEqual(second[401].description, first[401].description);
    assert(second[401].headers && Object.hasOwn(second[401].headers, 'WWW-Authenticate'));
    assert.throws(() => Reflect.apply(middlewareErrorResponses, undefined, [404]), /Unsupported GAIA middleware response status/);
  });

  it('does not advertise authentication on public-only operational listeners', () => {
    const document = composeHttpDocument([{ contract: extension(), mountPath: '/' }], { title: 'Probe', version: '1.0.0' });

    assert.equal(document.components?.securitySchemes, undefined);
  });

  it('links SSE payload schemas without describing the wire stream as a JSON response', () => {
    const document = createGaiaOpenApiDocument();
    const speech = document.paths?.['/api/v1/speech/stt/recognize']?.post?.responses?.['200'];

    assert(speech && !('$ref' in speech));
    const stream = speech.content?.['text/event-stream'];

    assert.deepEqual(stream?.['x-sse-data-schema'], { $ref: '#/components/schemas/TranscriptionEvent' });
    assert.deepEqual(stream?.schema, { type: 'string' });
    assert(document.components?.schemas?.TranscriptionEvent);
    const runs = document.paths?.['/api/v1/runs/{runId}/events']?.get?.responses?.['200'];

    assert(runs && !('$ref' in runs));
    assert.deepEqual(runs.content?.['text/event-stream']?.['x-sse-event-schemas'], {
      'run.recovery_required': { $ref: '#/components/schemas/CoreRunRecoveryRequiredEvent' },
      'run.completed': { $ref: '#/components/schemas/CoreRunCompletedEvent' },
      'run.waiting_for_budget': { $ref: '#/components/schemas/CoreRunBudgetRequiredEvent' },
      'subagent.created': { $ref: '#/components/schemas/CoreSubagentStateEvent' },
      'subagent.updated': { $ref: '#/components/schemas/CoreSubagentStateEvent' },
      'subagent.progress': { $ref: '#/components/schemas/CoreSubagentProgressEvent' },
      'subagent.team.updated': { $ref: '#/components/schemas/CoreTeamUpdateEvent' },
    });
    assert(document.components?.schemas?.CoreRunRecoveryRequiredEvent);
    assert(document.components?.schemas?.CoreSubagentStateEvent);
    assert(document.components?.schemas?.CoreSubagentProgressEvent);
    assert(document.components?.schemas?.CoreTeamUpdateEvent);
    assert(document.components?.schemas?.CoreRunCompletedEvent);
  });

  it('normalizes long slash runs without changing interior paths or named parameters', () => {
    const padding = '/'.repeat(100_000);

    assert.equal(joinHttpPaths(`${padding}api${padding}`, '/devices/:device_id/'), '/api/devices/{device_id}');
    assert.equal(joinHttpPaths(padding, '', padding), '/');
    assert.equal(joinHttpPaths('/api//v1/', '/items/:id'), '/api//v1/items/{id}');
  });

  it('generates deterministic 3.1.1 documents without starting GAIA', () => {
    const first = createGaiaOpenApiDocument();

    assert.equal(first.openapi, '3.1.1');
    const manifest = JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8'));

    assert.equal(first.info.version, manifest.version);
    assert.equal(JSON.stringify(first), JSON.stringify(createGaiaOpenApiDocument()));
  });

  it('applies a custom prefix to API paths but retains root discovery and health paths', () => {
    const document = createGaiaOpenApiDocument({
      apiBasePath: '/gaia/v2/',
      extensions: [{ id: 'widgets', mountPath: '/widgets/', contract: extension() }],
    });

    assert(document.paths?.['/gaia/v2/widgets']?.get);
    assert(document.paths?.['/health/ready']?.get);
    assert(document.paths?.['/.well-known/jwks.json']?.get);
    assert(!document.paths?.['/api/v1/models']);
  });

  it('rejects path, extension ID, operation ID and incompatible component collisions', () => {
    const contract = extension();

    assert.throws(
      () =>
        composeHttpDocument(
          [
            { contract, mountPath: '/widgets' },
            { contract, mountPath: '/widgets' },
          ],
          { title: 'Example', version: '1.0.0' },
        ),
      /path conflict/,
    );
    assert.throws(
      () =>
        composeHttpDocument(
          [
            { contract, mountPath: '/widgets' },
            { contract, mountPath: '/other' },
          ],
          { title: 'Example', version: '1.0.0' },
        ),
      /operationId/,
    );
    assert.throws(
      () =>
        createGaiaOpenApiDocument({
          extensions: [
            { id: 'same', mountPath: '/widgets', contract },
            { id: 'same', mountPath: '/other', contract },
          ],
        }),
      /extension id/,
    );
    assert.throws(
      () =>
        composeHttpDocument(
          [
            {
              contract: {
                ...contract,
                components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'basic' } } },
              },
              mountPath: '/widgets',
            },
          ],
          { title: 'Example', version: '1.0.0' },
        ),
      /component conflict/,
    );
  });

  it('rejects equivalent path templates even when their methods and parameter names differ', () => {
    const first = extension('getWidget');
    const second: HttpApiContract = {
      ...extension(),
      paths: { '/': { post: { ...first.paths['/']!.get!, operationId: 'createWidget' } } },
    };

    assert.throws(
      () => composeHttpDocument([
        { contract: first, mountPath: '/widgets/{id}' },
        { contract: second, mountPath: '/widgets/{name}' },
      ], { title: 'Example', version: '1.0.0' }),
      /path template conflict/,
    );
    const document = composeHttpDocument([
      { contract: first, mountPath: '/widgets/{id}' },
      { contract: second, mountPath: '/widgets/{id}' },
    ], { title: 'Example', version: '1.0.0' });

    assert(document.paths?.['/widgets/{id}']?.get);
    assert(document.paths?.['/widgets/{id}']?.post);
  });

  it('does not mutate reusable consumer contract fragments', () => {
    const contract = extension();
    const paths = JSON.stringify(contract.paths);

    createGaiaOpenApiDocument({ extensions: [{ id: 'widgets', mountPath: '/widgets', contract }] });

    assert.equal(JSON.stringify(contract.paths), paths);
  });
});
