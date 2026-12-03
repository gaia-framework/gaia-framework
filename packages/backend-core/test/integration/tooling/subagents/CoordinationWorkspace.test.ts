import { personalContextScopes } from '../../../../src/core/application/services/projects/PersonalContextScopes.test.fixture.js';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { SpecTool } from '../../../../src/core/infrastructure/ai/tools/base/SpecTool.js';
import { ToolRegistry } from '../../../../src/core/infrastructure/ai/tools/registry/ToolRegistry.js';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createCoordinationWorkspaceTool } from '../../../acceptance/providers/support/CoordinationWorkspace.ts';

describe('Coordination qualification scratch workspace', () => {
  let directory: string;

  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'gaia-coordination-tool-')); });
  afterEach(async () => {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert(directory.includes('gaia-coordination-tool-'));
    await rm(directory, { recursive: true, force: true });
  });

  it('records actual file edits without enforcing ownership and rejects writes outside its fixed files', async () => {
    const tool = await createCoordinationWorkspaceTool(directory);
    const write = tool.functions.find(item => item.schema.name === 'coordination_write')!;
    const read = tool.functions.find(item => item.schema.name === 'coordination_read')!;

    await assert.rejects(() => write.handler({ file: '../outside.json', content: '{}' }, 'fixture'));
    await write.handler({ file: 'shared.json', content: '{"first":1}' }, 'fixture', undefined, { userId: 'fixture', runId: 'child-a' });
    await write.handler({ file: 'shared.json', content: '{"second":2}' }, 'fixture', undefined, { userId: 'fixture', runId: 'child-b' });
    assert.deepEqual(await read.handler({ file: 'shared.json' }, 'fixture'), { file: 'shared.json', content: '{"second":2}' });
    assert.deepEqual(await read.handler({ file: 'derived.json' }, 'fixture'), { file: 'derived.json', content: null });
    const events = (await readFile(join(directory, 'coordination-events.jsonl'), 'utf8')).trim().split('\n')
      .map(line => JSON.parse(line) as { operation: string; runId: string });

    assert.deepEqual(events.filter(event => event.operation === 'write').map(event => event.runId), ['child-a', 'child-b']);
    const validate = tool.functions.find(item => item.schema.name === 'coordination_validate')!;

    await assert.rejects(() => validate.handler({}, 'fixture'));
  });

  it('exposes all scratch functions when the fixture disables tools by default', async () => {
    const tool = await createCoordinationWorkspaceTool(directory);
    const config = sinon.createStubInstance(ConfigService);

    config.getOptional.withArgs('tools.defaults.enabled').returns(false);
    const registry = new ToolRegistry(config,
      [new SpecTool(tool)],
      personalContextScopes);

    assert.deepEqual(registry.getAllSchemas().map(schema => schema.name).sort((left, right) => left.localeCompare(right)),
      ['coordination_read', 'coordination_validate', 'coordination_write']);
  });
});
