import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import type { Responses } from 'openai/resources/responses/responses';
import { flushLatencyDiagnostics } from '../../../../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { observeOpenAIResponsesRequestShape } from './OpenAIResponsesRequestDiagnostics.js';

describe('Responses request shape diagnostics', () => {
  let previous: string | undefined;
  const observations: Array<Record<string, unknown>> = [];
  const logger = { info: (_message: string, fields: object) => observations.push(fields as Record<string, unknown>) };
  const request: Responses.ResponseCreateParamsNonStreaming = {
    model: 'test',
    input: 'PRIVATE_INPUT',
    instructions: 'PRIVATE_INSTRUCTIONS',
    tool_choice: 'auto',
    tools: [{
      type: 'function',
      name: 'PRIVATE_TOOL_NAME',
      parameters: { private: 'PRIVATE_SCHEMA' },
      strict: false
    }],
  };
  const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

  beforeEach(() => {
    previous = process.env.GAIA_LATENCY_DIAGNOSTICS;
    process.env.GAIA_LATENCY_DIAGNOSTICS = 'true';
    observations.length = 0;
  });
  afterEach(() => {
    flushLatencyDiagnostics();

    if (previous === undefined)
      delete process.env.GAIA_LATENCY_DIAGNOSTICS;
    else process.env.GAIA_LATENCY_DIAGNOSTICS = previous;
  });

  it('hashes the final tool shape without retaining payloads or mutating the request', () => {
    const before = JSON.stringify(request);

    observeOpenAIResponsesRequestShape(logger, request, { runId: 'run', continuationIndex: 2 });
    flushLatencyDiagnostics();

    assert.equal(JSON.stringify(request), before);
    assert.equal(observations.length, 1);
    assert.equal(observations[0].toolCount, 1);
    assert.equal(observations[0].toolChoice, 'auto');
    assert.equal(observations[0].toolNamesHash, hash(['PRIVATE_TOOL_NAME']));
    assert.equal(observations[0].toolSchemaHash, hash(request.tools));
    assert.equal(observations[0].continuationIndex, 2);
    assert.ok(!JSON.stringify(observations).includes('PRIVATE_'));
  });

  it('keeps absent choice unspecified and distinguishes an empty catalog', () => {
    observeOpenAIResponsesRequestShape(logger, { model: 'test', input: [] });
    flushLatencyDiagnostics();

    assert.equal(observations[0].toolCount, 0);
    assert.equal(observations[0].toolChoice, 'unspecified');
    assert.equal(observations[0].toolSchemaHash, hash([]));
  });

  it('does not hash or log when disabled', () => {
    process.env.GAIA_LATENCY_DIAGNOSTICS = 'false';

    const unsafe = {
      ...request,
      tools: new Proxy([], {
        get: () => {
          throw Error('must not read');
        }
      })
    };

    observeOpenAIResponsesRequestShape(logger, unsafe);
    flushLatencyDiagnostics();

    assert.equal(observations.length, 0);
  });

  it('bounds optional schema fingerprints without rejecting the actual request', () => {
    const large = {
      ...request,
      tools: Array.from({ length: 257 }, () => request.tools![0]!)
    };

    assert.doesNotThrow(() => observeOpenAIResponsesRequestShape(logger, large));

    flushLatencyDiagnostics();

    assert.equal(observations[0].toolCount, 257);
    assert.equal(observations[0].toolShapeObserved, false);
    assert.equal(observations[0].toolSchemaHash, undefined);
  });

  it('isolates serialization and logger failures from submission', () => {
    const cyclic: Record<string, unknown> = {};

    cyclic.self = cyclic;

    const malformed: Responses.ResponseCreateParamsNonStreaming = {
      ...request,
      tools: [{
        type: 'function',
        name: 'test',
        strict: false,
        parameters: cyclic
      }]
    };

    assert.doesNotThrow(() => observeOpenAIResponsesRequestShape(logger, malformed));
    assert.doesNotThrow(() => observeOpenAIResponsesRequestShape({
      info: () => {
        throw Error('sink');
      }
    }, request));
    assert.doesNotThrow(flushLatencyDiagnostics);
    assert.equal(observations.length, 0);
  });

  it('omits fingerprints above the byte budget without exporting oversized schemas', () => {
    const oversized: Responses.ResponseCreateParamsNonStreaming = {
      ...request,
      tools: [{
        type: 'function',
        name: 'private',
        strict: false,
        parameters: { description: 'PRIVATE_SCHEMA'.repeat(100000) }
      }],
    };

    observeOpenAIResponsesRequestShape(logger, oversized);
    flushLatencyDiagnostics();

    assert.equal(observations[0].toolCount, 1);
    assert.equal(observations[0].toolShapeObserved, false);
    assert.equal(observations[0].toolSchemaHash, undefined);
    assert.ok(!JSON.stringify(observations).includes('PRIVATE_SCHEMA'));
  });
});
