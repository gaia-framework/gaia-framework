import type { WorkflowDefinition, WorkflowNode } from '../../../src/modules/workflows/domain/Workflow.js';

const choices = [
  { field: 'north', question: 'Serve the north district?', yes: 'North', no: 'South' },
  { field: 'east', question: 'Use the eastern depot?', yes: 'East', no: 'West' },
  { field: 'coast', question: 'Deliver on the coast?', yes: 'Coastal', no: 'Inland' },
  { field: 'rural', question: 'Use a rural route?', yes: 'Rural', no: 'Urban' },
  { field: 'express', question: 'Expedite this delivery?', yes: 'Express', no: 'Standard' },
  { field: 'signature', question: 'Require a signature?', yes: 'Signed handoff', no: 'Doorstep' },
  { field: 'weekend', question: 'Use the weekend timetable?', yes: 'Weekend', no: 'Weekday' },
] as const;

const outcomeId = (depth: number, index: number) =>
  depth === choices.length ? 'route-' + index : 'gate-' + (2 ** depth + index);

/** Each node is a real dispatch decision or service promise. The eighth level has 128 distinct outcomes. */
export function dispatchGraph(): WorkflowDefinition {
  const sectors = 2 ** choices.length;
  const nodes: WorkflowNode[] = [
    { id: 'intake', label: 'Read regional delivery request', kind: 'transform', value: { from: 'input' } },
  ];
  const edges: WorkflowDefinition['edges'] = [{ id: 'begin', from: 'intake', to: outcomeId(0, 0), outcome: 'success' }];
  const layout: NonNullable<WorkflowDefinition['layout']> = { intake: { x: 32, y: sectors * 72 } };
  for (let depth = 0; depth <= choices.length; depth++) {
    const breadth = 2 ** depth;
    for (let index = 0; index < breadth; index++) {
      const id = outcomeId(depth, index);
      const position = index.toString(2).padStart(depth, '0');
      const labels = [...position].slice(0, depth).map((bit, i) => (bit === '1' ? choices[i].yes : choices[i].no));
      layout[id] = { x: 32 + (depth + 1) * 340, y: (((index + 0.5) * sectors) / breadth) * 144 };
      if (depth === choices.length) {
        nodes.push({
          id,
          kind: 'output',
          label: labels.join(' · '),
          value: { literal: { route: index + 1, service: labels } },
        });
        continue;
      }
      const choice = choices[depth];
      nodes.push({
        id,
        kind: 'condition',
        label: [...labels.slice(-2), choice.question].join(' · '),
        when: { from: 'step', nodeId: 'intake', path: [choice.field] },
      });
      edges.push(
        { id: id + '-no', from: id, outcome: 'false', to: outcomeId(depth + 1, index * 2) },
        { id: id + '-yes', from: id, outcome: 'true', to: outcomeId(depth + 1, index * 2 + 1) },
      );
    }
  }
  return {
    schemaVersion: 1,
    entry: 'intake',
    nodes,
    edges,
    layout,
    inputSchema: {
      type: 'object',
      properties: Object.fromEntries(choices.map((choice) => [choice.field, { type: 'boolean' }])),
      required: choices.map((choice) => choice.field),
    },
  };
}

export const dispatchName = 'Regional delivery · 128 service routes';
export const dispatchCases = [
  {
    title: 'Depot route 1',
    flags: [false, false, false, false, false, false, false],
    expected: { route: 1, service: ['South', 'West', 'Inland', 'Urban', 'Standard', 'Doorstep', 'Weekday'] },
  },
  {
    title: 'Depot route 86',
    flags: [true, false, true, false, true, false, true],
    expected: { route: 86, service: ['North', 'West', 'Coastal', 'Urban', 'Express', 'Doorstep', 'Weekend'] },
  },
  {
    title: 'Depot route 128',
    flags: [true, true, true, true, true, true, true],
    expected: { route: 128, service: ['North', 'East', 'Coastal', 'Rural', 'Express', 'Signed handoff', 'Weekend'] },
  },
];

export function dispatchInput(flags: boolean[]) {
  return Object.fromEntries(choices.map((choice, i) => [choice.field, flags[i]]));
}
