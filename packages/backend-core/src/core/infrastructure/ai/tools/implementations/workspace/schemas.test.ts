import { expect } from 'chai';
import { workspaceToolSchemas } from './schemas.js';

describe('workspaceToolSchemas', () => {
  it('exposes the optional failure summary for workspace_run_finish', () => {
    const parameters = workspaceToolSchemas.workspace_run_finish.parameters as {
      properties: Record<string, { type?: string; maxLength?: number }>;
      required: string[];
    };

    expect(parameters.properties.error).to.deep.include({ type: 'string', maxLength: 1000 });
    expect(parameters.required).to.deep.equal(['runId']);
  });
});
