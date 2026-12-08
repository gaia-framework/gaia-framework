import {
  WorkflowError,
  type WorkflowDefinition,
  type WorkflowNode,
  type WorkflowResourceBindings,
} from './Workflow.js';

function resourceField(node: WorkflowNode) {
  if (node.kind === 'tool' && typeof node.accountSlot === 'string') {
    return { field: 'accountSlot' as const, kind: 'account' as const, value: node.accountSlot };
  }
  if (node.kind === 'device' && typeof node.deviceId === 'string') {
    return { field: 'deviceId' as const, kind: 'device' as const, value: node.deviceId };
  }
}

/** Legacy callers can send concrete IDs. Keep them outside the portable graph when a draft is installed. */
export function bindWorkflowDraft(definition: WorkflowDefinition, supplied: WorkflowResourceBindings = {}) {
  const resourceBindings: WorkflowResourceBindings = {};
  const reserved = new Set(
    definition.nodes.flatMap((node) => {
      const value = resourceField(node)?.value;
      return value?.startsWith('slot:') ? [value.slice(5)] : [];
    }),
  );
  const nodes = definition.nodes.map((node) => {
    const field = resourceField(node);
    if (!field?.value) return node;
    if (field.value.startsWith('slot:')) {
      const key = field.value.slice(5);
      if (Object.hasOwn(supplied, key)) resourceBindings[key] = supplied[key];
      return node;
    }
    let key = node.id.slice(0, 155);
    let index = 1;
    while (reserved.has(key) || Object.hasOwn(resourceBindings, key)) key = node.id.slice(0, 140) + '-' + index++;
    resourceBindings[key] = { kind: field.kind, resourceId: field.value };
    return { ...node, [field.field]: 'slot:' + key };
  });
  return { draft: { ...definition, nodes }, resourceBindings };
}

export function resolveWorkflowNode(node: WorkflowNode, bindings: WorkflowResourceBindings = {}): WorkflowNode {
  const field = resourceField(node);
  if (!field || !field.value.startsWith('slot:')) return node;
  const key = field.value.slice(5);
  const bound = Object.hasOwn(bindings, key) ? bindings[key] : undefined;
  if (!bound || bound.kind !== field.kind) {
    throw new WorkflowError(422, 'workflow_resource_unbound', 'Choose a ' + field.kind + ' for resource slot ' + key);
  }
  return { ...node, [field.field]: bound.resourceId };
}
