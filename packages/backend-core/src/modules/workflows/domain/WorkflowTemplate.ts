import { z } from 'zod';
import type { WorkflowDefinition, WorkflowExpression, WorkflowNode } from './Workflow.js';
import { WorkflowError } from './Workflow.js';
import { canonicalJson } from './WorkflowInterpreter.js';
import { workflowDefinitionSchema, withinBudget } from './WorkflowValidation.js';

export interface WorkflowTemplateSlot {
  id: string;
  label: string;
  type: 'string' | 'number' | 'json';
  path: string[];
}
export interface WorkflowTemplate {
  format: 'gaia.workflow.template';
  formatVersion: 1;
  name: string;
  definition: WorkflowDefinition;
  slots: WorkflowTemplateSlot[];
}

function invalid(message: string): never {
  throw new WorkflowError(422, 'invalid_workflow_template', message);
}

// Re-export validates the graph before import. Use a schema-valid sentinel, never a real team.
const unboundTeam = '00000000-0000-0000-0000-000000000000';

const credentialName =
  /^(authorization|proxy-authorization|password|passwd|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key)$/i;
function containsCredential(value: unknown): boolean {
  if (typeof value === 'string')
    return /(?:-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|^Bearer\s+\S+)/i.test(value.trim());
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, item]) => credentialName.test(key) || containsCredential(item));
}

// Paths are generated from known graph fields after checking the JSON key and byte budgets.
function put(root: WorkflowDefinition, path: string[], value: unknown): void {
  let object = root as unknown as Record<string, unknown>;
  for (const key of path.slice(0, -1)) {
    if (!Object.hasOwn(object, key) || !object[key] || typeof object[key] !== 'object')
      invalid('Invalid template field');
    object = object[key] as Record<string, unknown>;
  }
  const key = path[path.length - 1];
  if (!Object.hasOwn(object, key)) invalid('Missing template field');
  object[key] = value;
}

export function exportWorkflowTemplate(name: string, source: WorkflowDefinition): WorkflowTemplate {
  if (!withinBudget(source)) invalid('Workflow exceeds template limits');
  if (!workflowDefinitionSchema.safeParse(source).success)
    invalid('Complete the workflow step settings before exporting a template');
  const definition = structuredClone(source);
  const slots: WorkflowTemplateSlot[] = [];
  for (const [index, node] of definition.nodes.entries()) {
    function slot(path: string[], type: WorkflowTemplateSlot['type']) {
      if (slots.length >= 512) invalid('Templates support up to 512 replacement values');
      const fieldPath = ['nodes', String(index), ...path];
      const id = 'slot-' + (slots.length + 1);
      slots.push({ id, label: (node.label || node.id) + ' · ' + path.join('.'), type, path: fieldPath });
      if (path[0] === 'teamId') return put(definition, fieldPath, unboundTeam);
      put(definition, fieldPath, type === 'number' ? 1 : type === 'string' ? 'unbound' : null);
    }
    function expression(path: string[], value: WorkflowExpression) {
      if ('literal' in value) slot([...path, 'literal'], 'json');
      else if ('op' in value) value.args.forEach((arg, i) => expression([...path, 'args', String(i)], arg));
    }
    collectSlotPaths(node, slot, expression);
  }
  const result: WorkflowTemplate = { format: 'gaia.workflow.template', formatVersion: 1, name, definition, slots };
  if (!withinBudget({ template: result, bindings: {} }, 512 * 1024))
    invalid('Portable template exceeds exchange limits');
  return result;
}

export function importWorkflowTemplate(
  template: WorkflowTemplate,
  bindings: Record<string, unknown>,
): WorkflowDefinition {
  if (!withinBudget(template, 512 * 1024) || !withinBudget(bindings)) invalid('Template exceeds JSON limits');
  const expected = exportWorkflowTemplate(template.name, template.definition);
  if (canonicalJson(expected) !== canonicalJson(template))
    invalid('Template must use its declared replacement slots and contain no prebound values.');
  if (Object.keys(bindings).length !== expected.slots.length) invalid('Supply exactly one value per template slot.');
  for (const slot of expected.slots) {
    const value = boundValue(slot, bindings);
    if (slot.path[2] === 'teamId' && (value === unboundTeam || !z.uuid().safeParse(value).success))
      invalid('Choose a saved team for ' + slot.label);
    put(expected.definition, slot.path, value);
  }
  return expected.definition;
}

type SlotPath = (path: string[], type: WorkflowTemplateSlot['type']) => void;
type ExpressionPath = (path: string[], value: WorkflowExpression) => void;

function collectSlotPaths(node: WorkflowNode, slot: SlotPath, expression: ExpressionPath) {
  collectArgumentSlots(node, expression);
  switch (node.kind) {
    case 'tool':
      slot(['function', 'name'], 'string');
      if (node.accountSlot !== undefined) slot(['accountSlot'], 'string');
      break;
    case 'agent':
      collectAgentSlots(node, slot, expression);
      break;
    case 'device':
      slot(['deviceId'], 'string');
      slot(['action'], 'string');
      break;
    case 'notification':
      expression(['title'], node.title);
      expression(['body'], node.body);
      break;
    case 'decision':
      slot(['prompt'], 'string');
      break;
    case 'condition':
      expression(['when'], node.when);
      break;
    case 'transform':
    case 'output':
      if (node.value) expression(['value'], node.value);
      break;
    case 'subworkflow':
    case 'forEach':
    case 'parallel':
      collectChildSlots(node, slot, expression);
      break;
    case 'timer':
      break;
  }
}
function collectAgentSlots(node: Extract<WorkflowNode, { kind: 'agent' }>, slot: SlotPath, expression: ExpressionPath) {
  expression(['prompt'], node.prompt);
  if (node.model !== undefined) slot(['model'], 'string');
  if (node.assistantId !== undefined) slot(['assistantId'], 'string');
  if (node.teamId !== undefined) {
    slot(['teamId'], 'string');
    slot(['teamRevision'], 'number');
  }
  node.tools?.forEach((_, i) => slot(['tools', String(i)], 'string'));
}
function collectChildSlots(
  node: Extract<WorkflowNode, { kind: 'subworkflow' | 'forEach' | 'parallel' }>,
  slot: SlotPath,
  expression: ExpressionPath,
) {
  switch (node.kind) {
    case 'subworkflow':
      slot(['workflowId'], 'string');
      slot(['version'], 'number');
      expression(['input'], node.input);
      break;
    case 'forEach':
      slot(['workflowId'], 'string');
      slot(['version'], 'number');
      expression(['items'], node.items);
      break;
    case 'parallel':
      node.branches.forEach((branch, i) => {
        const prefix = ['branches', String(i)];
        slot([...prefix, 'workflowId'], 'string');
        slot([...prefix, 'version'], 'number');
        expression([...prefix, 'input'], branch.input);
      });
      break;
  }
}

function boundValue(slot: WorkflowTemplateSlot, bindings: Record<string, unknown>): unknown {
  if (!Object.hasOwn(bindings, slot.id)) invalid('Missing binding for ' + slot.label);
  const value = bindings[slot.id];
  if (slot.path.some((part) => credentialName.test(part)) || containsCredential(value))
    invalid('Use the configured GAIA connection for credentials.');
  if (slot.type === 'string' && (typeof value !== 'string' || !value.trim()))
    invalid('Enter a value for ' + slot.label);
  if (slot.type === 'number' && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1))
    invalid('Enter a positive version for ' + slot.label);
  return value;
}

function collectArgumentSlots(node: WorkflowNode, expression: ExpressionPath) {
  if ('arguments' in node) {
    for (const key of Object.keys(node.arguments).sort((a, b) => a < b ? -1 : Number(a > b))) expression(['arguments', key], node.arguments[key]);
  }
}
