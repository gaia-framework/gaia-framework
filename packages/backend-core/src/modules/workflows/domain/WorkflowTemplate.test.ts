import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { exportWorkflowTemplate, importWorkflowTemplate } from './WorkflowTemplate.js';

describe('portable team assignments', () => {
  it('requires a destination team and revision and rejects embedded or unbound teams', () => {
    const teamId = randomUUID();
    const node = { id: 'review', kind: 'agent' as const, prompt: { literal: 'Check' }, teamId, teamRevision: 12 };
    const template = exportWorkflowTemplate('Review', {
      schemaVersion: 1, entry: node.id, nodes: [node], edges: [],
    });
    assert.equal(JSON.stringify(template).includes(teamId), false);
    assert.deepEqual(template.slots.map(slot => slot.path[2]), ['prompt', 'teamId', 'teamRevision']);
    const pin = template.definition.nodes[0];
    assert.ok(pin.kind === 'agent');
    assert.equal(pin.teamRevision, 1);
    const replacement = randomUUID();
    const values = { 'slot-1': 'Check', 'slot-2': replacement, 'slot-3': 3 };
    assert.deepEqual(importWorkflowTemplate(template, values).nodes, [{ ...node, teamId: replacement, teamRevision: 3 }]);
    for (const invalid of [pin.teamId, 'invalid', '']) {
      assert.throws(() => importWorkflowTemplate(template, { ...values, 'slot-2': invalid }), /saved team|Enter a value/);
    }
    assert.throws(() => importWorkflowTemplate(template, { ...values, 'slot-3': 0 }), /positive version/);
    pin.teamId = teamId;
    assert.throws(() => importWorkflowTemplate(template, values), /prebound/);
  });
});
