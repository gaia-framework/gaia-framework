import 'reflect-metadata';
import assert from 'node:assert/strict';
import { AgentTeamTool } from './AgentTeamTool.js';

describe('Agent Team tool catalog', () => {
  it('isolates provider edits across shared schemas, catalog reads and tool instances', () => {
    const tool = new AgentTeamTool(null!);
    const original = structuredClone(tool.getSchemas());
    const adapted = tool.getSchemas();
    const publish = adapted.find(schema => schema.name === 'team_artifact_publish')?.parameters;
    const update = adapted.find(schema => schema.name === 'team_artifact_update')?.parameters;
    assert.ok(publish && update);
    assert.deepEqual(publish, update);

    publish.properties.expectedVersion.minimum = 99;
    assert.ok(publish.required);
    publish.required.push('providerOnly');
    assert.equal(update.properties.expectedVersion.minimum, 0);
    assert.ok(!update.required?.includes('providerOnly'));
    assert.deepEqual(tool.getSchemas(), original);
    assert.deepEqual(new AgentTeamTool(null!).getSchemas(), original);
  });

  it('describes versioned artifact reads with portable inclusive limits', () => {
    const functions = new AgentTeamTool(null!).getFunctions();
    for (const name of ['team_artifact_read', 'team_artifact_compare']) {
      const params = functions.find(fn => fn.schema.name === name)?.schema.parameters;
      assert.equal(params?.properties.version.minimum, 1);
      if (name === 'team_artifact_compare') assert.equal(params?.properties.previousVersion.minimum, 1);
      assert.ok(!JSON.stringify(params).includes('exclusiveMinimum'));
    }
  });
});
