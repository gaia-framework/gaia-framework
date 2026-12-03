import { personalContextScopes } from '../../../src/core/application/services/projects/PersonalContextScopes.test.fixture.js';
import assert from 'node:assert/strict';
import { hasMediaRetrievalTools } from '../../../src/core/infrastructure/ai/llm/context/MediaRetrievalAvailability.js';
import { ConfigService } from '@gaia-framework/config';
import sinon from 'sinon';
import { ToolRegistry } from '../../../src/core/infrastructure/ai/tools/registry/ToolRegistry.js';
import { RunToolResultTool } from '../../../src/core/infrastructure/ai/tools/implementations/run-results/RunToolResultTool.js';

describe('Effective provider media retrieval definitions', () => {
  const names = ['run_media_list', 'run_media_read'];

  it('honors the real registry capability switch despite explicitly requested retrieval names', () => {
    const config = sinon.createStubInstance(ConfigService);
    const registry = new ToolRegistry(config,
      [new RunToolResultTool(async () => null)],
      personalContextScopes);
    const effective = () => registry.getSchemasForReferences(names).map(schema => ({ type: 'function', ...schema }));

    assert.equal(hasMediaRetrievalTools(effective()), true);
    config.getOptional.withArgs('tools.capabilities.runResults.enabled').returns(false);
    assert.equal(hasMediaRetrievalTools(effective()), false);
    assert.equal(registry.findToolForFunction('run_media_read'), undefined);
  });

  it('requires both actual definitions in each supported provider format', () => {
    for (const tools of [
      names.map(name => ({ type: 'function', name, parameters: {} })),
      names.map(name => ({ type: 'function', function: { name, parameters: {} } })),
      names.map(name => ({ name, input_schema: {} })),
      [{ functionDeclarations: names.map(name => ({ name, parameters: {} })) }],
    ]) assert.equal(hasMediaRetrievalTools(tools), true);
  });

  it('does not mistake requested references, missing definitions or unrelated tools for retrieval', () => {
    for (const tools of [undefined, null, [], names.map(name => ({ name })),
      [{ type: 'function', name: 'run_media_list' }],
      [{ type: 'function', name: 'run_media_read' }],
      [{ type: 'function', name: 'read_file' }],
    ]) assert.equal(hasMediaRetrievalTools(tools), false);
  });
});
