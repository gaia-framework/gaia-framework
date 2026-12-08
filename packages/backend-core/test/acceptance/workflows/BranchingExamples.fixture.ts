import type {
  WorkflowDefinition,
  WorkflowExpression,
  WorkflowNode,
  WorkflowValueSchema,
} from '../../../src/modules/workflows/domain/Workflow.js';
import type { WorkflowTarget } from '../../../src/modules/workflows/domain/WorkflowChildren.js';

type PositionedNode = [column: number, row: number, node: WorkflowNode];
type Connection = [from: string, to: string, outcome?: string];

const input = (...path: string[]): WorkflowExpression => ({ from: 'input', path });
const step = (nodeId: string, ...path: string[]): WorkflowExpression => ({ from: 'step', nodeId, path });
const literal = (value: unknown): WorkflowExpression => ({ literal: value });
const compare = (op: 'eq' | 'gt', left: WorkflowExpression, right: unknown): WorkflowExpression => ({
  op,
  args: [left, literal(right)],
});

function graph(
  nodes: PositionedNode[],
  connections: Connection[],
  inputSchema?: WorkflowValueSchema,
): WorkflowDefinition {
  return {
    schemaVersion: 1,
    entry: nodes[0][2].id,
    nodes: nodes.map(([, , node]) => node),
    layout: Object.fromEntries(
      nodes.map(([column, row, node]) => [node.id, { x: 48 + 312 * column, y: 48 + 196 * row }]),
    ),
    edges: connections.map(([from, to, outcome = 'success']) => ({ id: `${from}-${outcome}`, from, to, outcome })),
    ...(inputSchema ? { inputSchema } : {}),
  };
}

const out = (id: string, label: string, value: WorkflowExpression): WorkflowNode => ({
  id,
  label,
  kind: 'output',
  value,
});
const map = (id: string, label: string, value: WorkflowExpression): WorkflowNode => ({
  id,
  label,
  kind: 'transform',
  value,
});
const gate = (id: string, label: string, when: WorkflowExpression): WorkflowNode => ({
  id,
  label,
  kind: 'condition',
  when,
});
const object = (properties: Record<string, WorkflowValueSchema>): WorkflowValueSchema => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
});

export const names = {
  reference: 'Example component · Check one grant reference',
  references: 'Example component · Collect grant references',
  budget: 'Example component · Assess grant budget',
  quote: 'Example component · Read carrier estimate',
  standby: 'Example component · Await dispatcher estimate',
  grant: 'Grant review · Intake, panel and award',
  shipment: 'Shipment planning · Carrier race and exceptions',
};

const referenceSchema = object({ reviewer: { type: 'string' }, verified: { type: 'boolean' } });

export const reference = graph(
  [
    [0, 0.5, gate('verified', 'Reference verified?', input('verified'))],
    [1, 0, out('accepted', 'Record verified reviewer', input('reviewer'))],
    [1, 1, out('missing', 'Flag unverified reference', literal('follow-up'))],
  ],
  [
    ['verified', 'accepted', 'true'],
    ['verified', 'missing', 'false'],
  ],
  referenceSchema,
);

export const references = (ref: WorkflowTarget) =>
  graph(
    [
      [
        0,
        0,
        {
          id: 'collect',
          label: 'Check two references at a time',
          kind: 'forEach',
          ...ref,
          items: input(),
          maxConcurrency: 2,
        },
      ],
      [1, 0, out('summary', 'Return references in intake order', step('collect'))],
    ],
    [['collect', 'summary']],
    { type: 'array', items: referenceSchema },
  );

export const budget = graph(
  [
    [0, 0.5, gate('excess', 'Above panel ceiling?', compare('gt', input(), 50000))],
    [1, 0, out('exception', 'Flag ceiling exception', literal('exception'))],
    [1, 1, out('within', 'Confirm budget is within ceiling', literal('within ceiling'))],
  ],
  [
    ['excess', 'exception', 'true'],
    ['excess', 'within', 'false'],
  ],
  { type: 'number' },
);

export function grant(referencesTarget: WorkflowTarget, budgetTarget: WorkflowTarget): WorkflowDefinition {
  return graph(
    [
      [0, 1, map('intake', 'Read grant application', input())],
      [1, 1, gate('complete', 'Application complete?', step('intake', 'complete'))],
      [2, 0, map('missing', 'Identify missing materials', input('missingMaterials'))],
      [2, 2, gate('large', 'Requires a panel review?', compare('gt', input('amount'), 5000))],
      [
        3,
        1,
        {
          id: 'diligence',
          label: 'Gather references and budget in parallel',
          kind: 'parallel',
          join: 'all',
          maxConcurrency: 2,
          branches: [
            { id: 'references', ...referencesTarget, input: input('references') },
            { id: 'budget', ...budgetTarget, input: input('amount') },
          ],
        },
      ],
      [3, 3, gate('merit', 'Meets fast-track merit score?', compare('gt', input('score'), 79))],
      [
        4,
        1,
        {
          id: 'panel',
          label: 'Request panel decision',
          kind: 'decision',
          prompt: 'After reviewing the reference and budget results, award this grant?',
        },
      ],
      [4, 3, map('fast', 'Record fast-track recommendation', input('caseNumber'))],
      [5, 0, map('defer', 'Record need for follow-up', input('caseNumber'))],
      [5, 2, map('offer', 'Prepare award notice', input('award'))],
      [6, 0, out('held', 'Return follow-up case number', step('defer'))],
      [6, 2, out('awarded', 'Return award terms', step('offer'))],
    ],
    [
      ['intake', 'complete'],
      ['complete', 'large', 'true'],
      ['complete', 'missing', 'false'],
      ['missing', 'defer'],
      ['large', 'diligence', 'true'],
      ['large', 'merit', 'false'],
      ['diligence', 'panel'],
      ['merit', 'fast', 'true'],
      ['merit', 'defer', 'false'],
      ['panel', 'offer', 'approve'],
      ['panel', 'defer', 'reject'],
      ['fast', 'offer'],
      ['defer', 'held'],
      ['offer', 'awarded'],
    ],
    object({
      caseNumber: { type: 'string' },
      complete: { type: 'boolean' },
      amount: { type: 'number' },
      score: { type: 'number' },
      references: { type: 'array', items: referenceSchema },
      missingMaterials: { type: 'array', items: { type: 'string' } },
      award: object({ amount: { type: 'number' }, currency: { type: 'string' } }),
    }),
  );
}

const estimateSchema = object({ carrier: { type: 'string' }, days: { type: 'number' } });
export const quote = graph([[0, 0, out('rate', 'Return published carrier estimate', input())]], [], estimateSchema);
export const standby = graph(
  [
    [
      0,
      0.5,
      {
        id: 'dispatch',
        kind: 'decision',
        label: 'Wait for a dispatcher quote',
        prompt: 'Offer the manual carrier estimate?',
      },
    ],
    [1, 0, out('rate', 'Return dispatcher estimate', input())],
    [1, 1, out('declined', 'Withdraw manual quote', literal(null))],
  ],
  [
    ['dispatch', 'rate', 'approve'],
    ['dispatch', 'declined', 'reject'],
  ],
  estimateSchema,
);

export function shipment(rate: WorkflowTarget, dispatch: WorkflowTarget): WorkflowDefinition {
  return graph(
    [
      [0, 1, map('order', 'Read shipping order', input())],
      [1, 1, gate('export', 'Crosses a customs border?', step('order', 'international'))],
      [2, 0, gate('documents', 'Customs documents ready?', input('customsReady'))],
      [2, 2, map('domestic', 'Select domestic service area', input('destination'))],
      [3, 0, out('hold', 'Return customs hold', literal('awaiting customs paperwork'))],
      [3, 1, map('cleared', 'Record customs clearance', input('destination'))],
      [4, 1, gate('priority', 'Compare express estimates?', input('express'))],
      [
        5,
        0,
        {
          id: 'race',
          label: 'Accept the first available estimate',
          kind: 'parallel',
          join: 'any',
          maxConcurrency: 2,
          branches: [
            { id: 'published', ...rate, input: input('expressRate') },
            { id: 'dispatcher', ...dispatch, input: input('manualRate') },
          ],
        },
      ],
      [5, 2, { id: 'window', label: 'Wait for the standard dispatch window', kind: 'timer', delayMs: 1000 }],
      [6, 0, out('express', 'Return winning express estimate', step('race', 'output'))],
      [6, 2, out('standard', 'Return standard delivery promise', input('standardRate'))],
    ],
    [
      ['order', 'export'],
      ['export', 'documents', 'true'],
      ['export', 'domestic', 'false'],
      ['documents', 'cleared', 'true'],
      ['documents', 'hold', 'false'],
      ['cleared', 'priority'],
      ['domestic', 'priority'],
      ['priority', 'race', 'true'],
      ['priority', 'window', 'false'],
      ['race', 'express'],
      ['window', 'standard'],
    ],
    object({
      international: { type: 'boolean' },
      customsReady: { type: 'boolean' },
      express: { type: 'boolean' },
      destination: { type: 'string' },
      expressRate: estimateSchema,
      manualRate: estimateSchema,
      standardRate: estimateSchema,
    }),
  );
}
