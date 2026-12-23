import type { WorkflowDefinition, WorkflowTemplate, WorkflowValue } from '@gaia-framework/browser-sdk';

type Slot = WorkflowTemplate['slots'][number];
const exchangeLimit = 512 * 1024;
const formatError = 'Choose a GAIA workflow template in JSON format, version 1.';

// Allow whitespace from desktop editors but always enforce the API limit on compact JSON.
export const templateFileLimit = 2 * 1024 * 1024;
export const fileSizeError = 'Choose a JSON file up to 2 MiB.';

function validId(value: string) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(value)
    && !['__proto__', 'prototype', 'constructor'].includes(value);
}

function validSlot(slot: Slot, index: number) {
  return slot?.id === 'slot-' + (index + 1)
    && typeof slot.label === 'string'
    && ['json', 'string', 'number'].includes(slot.type)
    && Array.isArray(slot.path)
    && slot.path.length >= 3
    && slot.path.length <= 96
    && slot.path[0] === 'nodes'
    && slot.path.every((part) => typeof part === 'string');
}

export function childPin(slot: Slot) {
  const path = slot.path;
  if (path.length !== 3 && !(path.length === 5 && path[2] === 'branches')) return false;
  return path.at(-1) === 'workflowId' || path.at(-1) === 'version';
}

export function teamPin(slot: Slot) {
  return slot.path.length === 3 && ['teamId', 'teamRevision'].includes(slot.path[2]);
}

function pairedPins(pins: Slot[], id: string, version: string) {
  const types = new Map(pins.map((slot) => [JSON.stringify(slot.path), slot.type]));
  if (types.size !== pins.length) return false;

  return pins.every(({ path }) => {
    const base = path.slice(0, -1);
    return types.get(JSON.stringify([...base, id])) === 'string'
      && types.get(JSON.stringify([...base, version])) === 'number';
  });
}

// JSON.parse can produce infinity for large exponents, which the SDK would serialize as null.
function finiteValue(_key: string, value: unknown) {
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Invalid number');
  return value;
}

// Validate the fields the preview renders. The server verifies the graph and each binding.
function previewable(graph: WorkflowDefinition) {
  return graph?.schemaVersion === 1
    && typeof graph.entry === 'string'
    && Array.isArray(graph.nodes)
    && graph.nodes.length <= 256
    && graph.nodes.every((node) => validId(node?.id) && validId(node.kind)
      && (node.label === undefined || typeof node.label === 'string'))
    && Array.isArray(graph.edges)
    && graph.edges.length <= 1024
    && graph.edges.every((edge) => validId(edge?.id) && validId(edge.from) && validId(edge.to));
}

function validTemplate(template: WorkflowTemplate) {
  return template?.format === 'gaia.workflow.template'
    && template.formatVersion === 1
    && typeof template.name === 'string'
    && template.name.trim().length > 0
    && template.name.length <= 160
    && previewable(template.definition)
    && Array.isArray(template.slots)
    && template.slots.length <= 512
    && template.slots.every(validSlot);
}

export function readTemplate(text: string): WorkflowTemplate {
  if (new Blob([text]).size > templateFileLimit) throw new Error(fileSizeError);

  let template: WorkflowTemplate;
  try {
    template = JSON.parse(text.replace(/^\uFEFF/, ''), finiteValue);
  } catch {
    throw new Error('Invalid JSON. Paste the complete template or choose another file.');
  }

  if (!validTemplate(template)) throw new Error(formatError);
  if (!pairedPins(template.slots.filter(teamPin), 'teamId', 'teamRevision'))
    throw new Error('Each team needs both a team ID and a revision. Export the template again.');
  if (!pairedPins(template.slots.filter(childPin), 'workflowId', 'version'))
    throw new Error('Each child workflow needs both a workflow ID and a published version. Export the template again.');
  checkExchangeSize({ template, bindings: {} });
  return template;
}

export function checkExchangeSize(payload: unknown) {
  if (new Blob([JSON.stringify(payload)]).size > exchangeLimit)
    throw new Error('The template and replacement values must fit within 512 KiB.');
}

export function templateBlob(template: WorkflowTemplate) {
  const type = 'application/json';
  const pretty = new Blob([JSON.stringify(template, null, 2)], { type });
  return pretty.size <= exchangeLimit ? pretty : new Blob([JSON.stringify(template)], { type });
}

function replacement(slot: Slot, raw: string): WorkflowValue {
  if (!raw.trim()) throw new Error('Supply a replacement for ' + slot.label + '.');
  if (slot.type === 'number') {
    const version = Number(raw);
    if (!Number.isSafeInteger(version) || version < 1)
      throw new Error('Choose a published version for ' + slot.label + '.');
    return version;
  }
  if (slot.type !== 'json') return raw;

  try {
    return JSON.parse(raw, finiteValue);
  } catch {
    throw new Error('Enter a JSON value for ' + slot.label + '. Use finite numbers and quotation marks around text.');
  }
}

export function templateBindings(template: WorkflowTemplate, values: Record<string, string>) {
  return Object.fromEntries(template.slots.map((slot) => [slot.id, replacement(slot, values[slot.id] ?? '')]));
}
