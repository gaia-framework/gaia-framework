import 'reflect-metadata';
import assert from 'node:assert/strict';
import { AgentTeamTool } from './AgentTeamTool.js';

describe('Agent Team tool catalog', () => {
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
