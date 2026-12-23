import { ServicesContext } from '../../contexts/ServicesContext';
import { useEffect, useContext, useMemo, useState } from 'react';
import type {
  ConnectedDevice,
  Workflow,
  WorkflowCapabilities,
  TeamPreset,
  WorkflowDefinition,
  WorkflowExpression,
  WorkflowNode,
  WorkflowResourceBindings,
  WorkflowValue,
} from '@gaia-framework/browser-sdk';
import { upstreamWorkflowNodes } from '@gaia-framework/browser-sdk';
import { AssistantContext } from '../../contexts/AssistantContext';
import { WorkflowChildCatalog, WorkflowChildPicker } from './WorkflowChildPicker';
import { WorkflowDestination } from './WorkflowStepFinder';
import { WorkflowFunctionPicker } from './WorkflowFunctionPicker';
import { WorkflowAccountField } from './WorkflowAccountField';
import { SourceFields, workflowSourceFields } from './workflowSourceFields';
import { ExpressionField, Field, JsonField } from './WorkflowFields';
import { connect, ports, stepKinds, makeNode } from './workflowGraph';

function ArgumentFields({
  value,
  schema,
  nodes,
  change,
}: {
  value: Record<string, WorkflowExpression>;
  schema?: Record<string, unknown>;
  nodes: WorkflowNode[];
  change: (next: Record<string, WorkflowExpression>) => void;
}) {
  const propertyMap = (schema?.properties ?? {}) as Record<string, Record<string, unknown>>;
  function addField(key: string) {
    const field = propertyMap[key];
    const first = Array.isArray(field?.enum) ? field.enum[0] : undefined;
    const defaults: Record<string, WorkflowValue> = {
      number: 0,
      integer: 0,
      boolean: false,
      object: {},
      array: [],
      null: null,
    };
    const type = String(field?.type);
    const typeDefault = Object.hasOwn(defaults, type) ? defaults[type] : '';
    const literal = first === undefined ? typeDefault : first;
    change({ ...value, [key]: { literal } });
  }

  const [name, setName] = useState('');
  const properties = schema?.properties && typeof schema.properties === 'object' ? Object.keys(schema.properties) : [];
  const required = Array.isArray(schema?.required) ? schema.required : [];
  return (
    <div className="wf-group">
      <h4>Arguments</h4>
      {Object.entries(value).map(([key, expression]) => (
        <div className="wf-arg" key={key}>
          <ExpressionField
            label={key}
            schema={propertyMap[key]}
            value={expression}
            nodes={nodes}
            change={(next) => change({ ...value, [key]: next })}
          />
          <button
            type="button"
            className="wf-link-button"
            onClick={() => {
              const next = { ...value };
              delete next[key];
              change(next);
            }}
          >
            Remove {key}
          </button>
        </div>
      ))}
      <Field label="Argument name">
        <input list="wf-argument-names" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <datalist id="wf-argument-names">
        {properties.map((key) => (
          <option key={key} value={key}>
            {required.includes(key) ? 'Required' : 'Optional'}
          </option>
        ))}
      </datalist>
      <button
        type="button"
        className="btn btn-sm btn-outline-secondary"
        disabled={!name.trim() || Object.hasOwn(value, name.trim())}
        onClick={() => {
          addField(name.trim());
          setName('');
        }}
      >
        Add argument
      </button>
      {properties
        .filter((key) => required.includes(key) && !Object.hasOwn(value, key))
        .map((key) => (
          <button type="button" key={key} className="wf-link-button" onClick={() => addField(key)}>
            Add required {key}
          </button>
        ))}
    </div>
  );
}

export function WorkflowInspector({
  parent,
  graph,
  node: savedNode,
  resources,
  setResources,
  caps,
  devices,
  models,
  change,
  remove,
}: {
  parent: Pick<Workflow, 'id' | 'projectId'>;
  graph: WorkflowDefinition;
  node: WorkflowNode;
  resources: WorkflowResourceBindings;
  setResources: (value: WorkflowResourceBindings) => void;
  caps: WorkflowCapabilities;
  devices: ConnectedDevice[];
  models: string[];
  change: (next: WorkflowDefinition) => void;
  remove: () => void;
}) {
  const defaults = useMemo(() => makeNode(savedNode.kind), [savedNode.kind]);
  const hydrated = { ...defaults, ...savedNode } as WorkflowNode;
  const node =
    hydrated.kind === 'tool'
      ? { ...hydrated, function: { kind: 'registered' as const, name: hydrated.function?.name ?? '' } }
      : hydrated;
  const others = useMemo(() => upstreamWorkflowNodes(graph, node.id), [graph, node.id]);
  const destinations = graph.nodes.filter((item) => item.id !== node.id);
  const sourceFields = useMemo(() => workflowSourceFields(graph, caps), [graph, caps]);
  function update(next: WorkflowNode) {
    change({ ...graph, nodes: graph.nodes.map((item) => (item.id === next.id ? next : item)) });
  }
  const selected = node.kind === 'tool' ? caps.functions.find((fn) => fn.name === node.function.name) : undefined;
  return (
    <SourceFields.Provider value={sourceFields}>
      <aside className="wf-inspector">
        <h3>{stepKinds[node.kind]} settings</h3>
        <Field label="Step label">
          <input
            value={node.label || ''}
            placeholder={stepKinds[node.kind]}
            onChange={(e) => update({ ...node, label: e.target.value })}
          />
        </Field>
        {['subworkflow', 'parallel', 'forEach'].includes(node.kind) && (
          <WorkflowChildCatalog parent={parent}>
            <ChildWorkflowFields node={node} others={others} update={update} />
          </WorkflowChildCatalog>
        )}
        <ValueFields node={node} others={others} update={update} />
        <ConditionFields node={node} others={others} update={update} />
        <ToolFields node={node} caps={caps} update={update} />
        <AgentFields node={node} others={others} models={models} caps={caps} update={update} />
        <BoundResourceFields
          node={node}
          devices={devices}
          accountSource={selected?.accountSource}
          update={update}
          resources={resources}
          setResources={setResources}
        />
        {node.kind === 'agent' && (
          <details>
            <summary>Result schema</summary>
            <JsonField
              label="Structured result schema"
              value={node.resultSchema ?? null}
              change={(value) => update({ ...node, resultSchema: value ?? undefined })}
            />
          </details>
        )}
        <RetryFields node={node} update={update} />
        {(node.kind === 'tool' || node.kind === 'device') && (
          <ArgumentFields
            value={node.arguments}
            schema={selected?.parameters}
            nodes={others}
            change={(args) => update({ ...node, arguments: args })}
          />
        )}
        {ports(node).map((port) => (
          <WorkflowDestination
            key={port}
            label={'On ' + port}
            value={graph.edges.find((edge) => edge.from === node.id && edge.outcome === port)?.to ?? ''}
            nodes={destinations}
            choose={(id) => change(connect(graph, node.id, port, id))}
          />
        ))}
        <div className="wf-row">
          <button
            type="button"
            className="btn btn-sm btn-outline-secondary"
            disabled={graph.entry === node.id}
            onClick={() => change({ ...graph, entry: node.id })}
          >
            Set as entry
          </button>
          <button type="button" className="btn btn-sm btn-outline-danger" onClick={remove}>
            Remove step
          </button>
        </div>
        <details>
          <summary>Step JSON</summary>
          <JsonField
            label="Step definition"
            value={node}
            change={(next) => {
              if (!next || next.id !== node.id || next.kind !== node.kind)
                throw new Error('Keep this step ID and type.');
              update(next);
            }}
          />
        </details>
      </aside>
    </SourceFields.Provider>
  );
}

interface StepFields {
  node: WorkflowNode;
  update: (node: WorkflowNode) => void;
  others: WorkflowNode[];
  models: string[];
  caps: WorkflowCapabilities;
  devices: ConnectedDevice[];
}

function ChildWorkflowFields({ node, others, update }: Pick<StepFields, 'node' | 'others' | 'update'>) {
  return (
    <>
      {(node.kind === 'subworkflow' || node.kind === 'forEach') && (
        <>
          <WorkflowChildPicker
            workflowId={node.workflowId}
            version={node.version}
            change={(workflowId, version) => update({ ...node, workflowId, version })}
          />
          {node.kind === 'subworkflow' ? (
            <ExpressionField
              label="Child input"
              value={node.input}
              nodes={others}
              change={(input) => update({ ...node, input })}
            />
          ) : (
            <ExpressionField
              label="Items"
              value={node.items}
              nodes={others}
              change={(items) => update({ ...node, items })}
            />
          )}
        </>
      )}
      {(node.kind === 'parallel' || node.kind === 'forEach') && (
        <Field label="Maximum concurrent children">
          <input
            type="number"
            min="1"
            value={node.maxConcurrency}
            onChange={(e) => update({ ...node, maxConcurrency: Number(e.target.value) })}
          />
        </Field>
      )}
      {node.kind === 'parallel' && (
        <>
          <Field label="Wait for">
            <select
              value={node.join}
              onChange={(e) => update({ ...node, join: e.target.value === 'all' ? 'all' : 'any' })}
            >
              <option value="all">All branches</option>
              <option value="any">One successful branch</option>
            </select>
          </Field>
          {node.branches.map((branch, i) => (
            <fieldset key={branch.id} className="wf-expression">
              <legend>Branch {i + 1}</legend>
              <WorkflowChildPicker
                workflowId={branch.workflowId}
                version={branch.version}
                change={(workflowId, version) =>
                  update({
                    ...node,
                    branches: node.branches.map((b, index) => (index === i ? { ...b, workflowId, version } : b)),
                  })
                }
              />
              <ExpressionField
                label="Branch input"
                nodes={others}
                value={branch.input}
                change={(input) =>
                  update({ ...node, branches: node.branches.map((b, index) => (index === i ? { ...b, input } : b)) })
                }
              />
              <button
                className="wf-link-button"
                onClick={() => update({ ...node, branches: node.branches.filter((b) => b.id !== branch.id) })}
              >
                Remove branch
              </button>
            </fieldset>
          ))}
          <button
            className="btn btn-sm btn-outline-secondary"
            onClick={() =>
              update({
                ...node,
                branches: [
                  ...node.branches,
                  {
                    id: crypto.randomUUID(),
                    workflowId: '',
                    version: 1,
                    input: { from: 'input' },
                  },
                ],
              })
            }
          >
            Add branch
          </button>
        </>
      )}
    </>
  );
}

function ValueFields({ node, others, update }: Pick<StepFields, 'node' | 'others' | 'update'>) {
  return (
    <>
      {node.kind === 'notification' && (
        <>
          <ExpressionField
            label="Notification title"
            value={node.title}
            nodes={others}
            change={(title) => update({ ...node, title })}
          />
          <ExpressionField
            label="Notification body"
            value={node.body}
            nodes={others}
            change={(body) => update({ ...node, body })}
          />
        </>
      )}
      {node.kind === 'decision' && (
        <>
          <Field label="Decision prompt">
            <textarea value={node.prompt} onChange={(e) => update({ ...node, prompt: e.target.value })} />
          </Field>
          <Field label="Decision timeout (milliseconds)">
            <input
              type="number"
              min="1"
              value={node.timeoutMs ?? ''}
              onChange={(e) => update({ ...node, timeoutMs: e.target.value ? Number(e.target.value) : undefined })}
            />
          </Field>
        </>
      )}
      {node.kind === 'timer' && (
        <Field label="Delay (milliseconds)">
          <input
            type="number"
            min="1"
            value={node.delayMs}
            onChange={(e) => update({ ...node, delayMs: Number(e.target.value) })}
          />
        </Field>
      )}
      {(node.kind === 'output' || node.kind === 'transform') && (
        <ExpressionField
          label="Value"
          value={node.value ?? { literal: null }}
          nodes={others}
          change={(value) => update({ ...node, value })}
        />
      )}
    </>
  );
}

function ConditionFields({ node, others, update }: Pick<StepFields, 'node' | 'others' | 'update'>) {
  return (
    <>
      {node.kind === 'condition' && (
        <>
          <Field label="Condition operator">
            <select
              value={'op' in node.when ? node.when.op : 'expression'}
              onChange={(e) => {
                const op = e.target.value as 'eq' | 'gt' | 'lt' | 'and' | 'or' | 'not';
                update({
                  ...node,
                  when: { op, args: op === 'not' ? [{ from: 'input' }] : [{ from: 'input' }, { literal: true }] },
                });
              }}
            >
              <option value="expression" disabled>
                Expression
              </option>
              {['eq', 'gt', 'lt', 'and', 'or', 'not'].map((key, i) => (
                <option key={key} value={key}>
                  {['Equals', 'Greater than', 'Less than', 'All true', 'Any true', 'Not'][i]}
                </option>
              ))}
            </select>
          </Field>
          {'op' in node.when ? (
            node.when.args.map((arg, i) => (
              <ExpressionField
                key={i}
                label={'Operand ' + (i + 1)}
                value={arg}
                nodes={others}
                change={(value) => {
                  const when = node.when;
                  if ('op' in when)
                    update({
                      ...node,
                      when: { ...when, args: when.args.map((old, index) => (index === i ? value : old)) },
                    });
                }}
              />
            ))
          ) : (
            <ExpressionField
              label="Condition"
              value={node.when}
              nodes={others}
              change={(when) => update({ ...node, when })}
            />
          )}
        </>
      )}
    </>
  );
}

function ToolFields({ node, caps, update }: Pick<StepFields, 'node' | 'caps' | 'update'>) {
  return (
    <>
      {node.kind === 'tool' && (
        <>
          <WorkflowFunctionPicker
            functions={caps.functions}
            value={node.function.name}
            change={(name) =>
              update({ ...node, function: { kind: 'registered', name }, arguments: {}, accountSlot: undefined })
            }
          />
          <label className="wf-check">
            <input
              type="checkbox"
              checked={Boolean(node.requireApproval)}
              onChange={(e) => update({ ...node, requireApproval: e.target.checked })}
            />{' '}
            Require approval
          </label>
        </>
      )}
    </>
  );
}

function AgentFields({
  node,
  others,
  models,
  caps,
  update,
}: Pick<StepFields, 'node' | 'others' | 'models' | 'caps' | 'update'>) {
  const assistants = useContext(AssistantContext)?.assistants ?? [];
  return (
    <>
      {node.kind === 'agent' && (
        <>
          <ExpressionField
            label="Prompt"
            value={node.prompt}
            nodes={others}
            change={(prompt) => update({ ...node, prompt })}
          />
          <WorkflowTeam node={node} update={update} />
          <Field label="Model">
            <input
              list="wf-models"
              value={node.model ?? ''}
              onChange={(e) => update({ ...node, model: e.target.value || undefined })}
            />
          </Field>
          <datalist id="wf-models">
            {models.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <Field label="Assistant">
            <select
              value={node.assistantId ?? ''}
              onChange={(e) => update({ ...node, assistantId: e.target.value || undefined })}
            >
              <option value="">Default assistant</option>
              {node.assistantId && !assistants.some((a) => a.id === node.assistantId) && (
                <option value={node.assistantId}>Saved assistant · {node.assistantId}</option>
              )}
              {assistants.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Allowed functions">
            <select
              multiple
              value={node.tools ?? []}
              onChange={(e) => update({ ...node, tools: Array.from(e.target.selectedOptions, (opt) => opt.value) })}
            >
              {caps.functions.map((fn) => (
                <option key={fn.name}>{fn.name}</option>
              ))}
            </select>
          </Field>
        </>
      )}
    </>
  );
}

function DeviceFields({ node, devices, update }: Pick<StepFields, 'node' | 'devices' | 'update'>) {
  const actions = node.kind === 'device' ? (devices.find((d) => d.id === node.deviceId)?.supportedActions ?? []) : [];
  return (
    <>
      {node.kind === 'device' && (
        <>
          <Field label="Connected device">
            <select
              value={node.deviceId}
              onChange={(e) => update({ ...node, deviceId: e.target.value, action: '', arguments: {} })}
            >
              <option value="">Select a device</option>
              {node.deviceId && !devices.some((device) => device.id === node.deviceId) && (
                <option value={node.deviceId}>Saved device · {node.deviceId}</option>
              )}
              {devices.map((device) => (
                <option key={device.id} value={device.id}>
                  {device.label || device.id}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Device action">
            <select
              value={node.action}
              disabled={!node.deviceId}
              onChange={(e) => update({ ...node, action: e.target.value })}
            >
              <option value="">Choose an advertised action</option>
              {node.action && !actions.includes(node.action) && (
                <option value={node.action}>Saved action · {node.action}</option>
              )}
              {actions.map((action) => (
                <option key={action} value={action}>
                  {action}
                </option>
              ))}
            </select>
          </Field>
        </>
      )}
    </>
  );
}

function RetryFields({ node, update }: Pick<StepFields, 'node' | 'update'>) {
  return (
    <>
      {['agent', 'device', 'tool', 'notification'].includes(node.kind) && (
        <details>
          <summary>Retry policy</summary>
          <label className="wf-check">
            <input
              type="checkbox"
              checked={!!node.retry}
              onChange={(e) =>
                update({
                  ...node,
                  retry: e.target.checked ? { maxAttempts: 3, initialDelayMs: 1000 } : undefined,
                })
              }
            />{' '}
            Retry transient pre-dispatch failures
          </label>
          {node.retry && (
            <>
              <Field label="Maximum attempts">
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={node.retry.maxAttempts}
                  onChange={(e) => update({ ...node, retry: { ...node.retry!, maxAttempts: Number(e.target.value) } })}
                />
              </Field>
              <Field label="Initial delay (ms)">
                <input
                  type="number"
                  min={100}
                  max={300000}
                  value={node.retry.initialDelayMs}
                  onChange={(e) =>
                    update({ ...node, retry: { ...node.retry!, initialDelayMs: Number(e.target.value) } })
                  }
                />
              </Field>
              <Field label="Maximum delay (ms)">
                <input
                  type="number"
                  min={100}
                  max={900000}
                  value={node.retry.maxDelayMs ?? ''}
                  onChange={(e) =>
                    update({
                      ...node,
                      retry: { ...node.retry!, maxDelayMs: e.target.value ? Number(e.target.value) : undefined },
                    })
                  }
                />
              </Field>
            </>
          )}
        </details>
      )}
    </>
  );
}

function BoundResourceFields({
  node,
  devices,
  accountSource,
  update,
  resources,
  setResources,
}: {
  node: WorkflowNode;
  devices: ConnectedDevice[];
  update: (value: WorkflowNode) => void;
  accountSource?: WorkflowCapabilities['functions'][number]['accountSource'];
  resources: WorkflowResourceBindings;
  setResources: (value: WorkflowResourceBindings) => void;
}) {
  if (node.kind !== 'device' && node.kind !== 'tool') return null;
  const kind = node.kind === 'device' ? 'device' : 'account';
  const field = node.kind === 'device' ? node.deviceId : node.accountSlot;
  const slot = field?.startsWith('slot:') ? field.slice(5) : undefined;
  const id = slot ? (resources[slot]?.resourceId ?? '') : (field ?? '');
  function bind(resourceId: string) {
    const key = slot || crypto.randomUUID();
    const next = { ...resources };
    if (resourceId) next[key] = { kind, resourceId };
    else delete next[key];
    setResources(next);
    return 'slot:' + key;
  }
  if (node.kind === 'tool')
    return (
      <WorkflowAccountField
        key={node.function.name}
        source={accountSource}
        value={id}
        change={(value) => {
          if (value) update({ ...node, accountSlot: bind(value) });
          else {
            if (slot) bind('');
            update({ ...node, accountSlot: undefined });
          }
        }}
      />
    );
  return (
    <DeviceFields
      node={{ ...node, deviceId: id }}
      devices={devices}
      update={(value) => {
        if (value.kind !== 'device') return;
        const deviceId = value.deviceId === id ? (field ?? '') : bind(value.deviceId);
        update({ ...value, deviceId });
      }}
    />
  );
}

function WorkflowTeam({ node, update }: {
  node: Extract<WorkflowNode, { kind: 'agent' }>;
  update: (node: WorkflowNode) => void;
}) {
  const client = useContext(ServicesContext)?.subagentsService?.teams?.client;
  const [teams, setTeams] = useState<TeamPreset[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    void client?.capabilities({ signal: controller.signal }).then(response => {
      if (response.enabled && response.coordinationVersion && !controller.signal.aborted) setTeams(response.presets);
    }).catch(() => {});
    return () => controller.abort();
  }, [client]);
  if (!teams.length && !node.teamId) return null;
  const stale = node.teamId && !teams.some(team => team.id === node.teamId && team.revision === node.teamRevision);
  return <Field label="Agent team">
    <select value={stale ? 'stale' : node.teamId ?? ''} onChange={event => {
      const team = teams.find(item => item.id === event.target.value);
      update({ ...node, teamId: team?.id, teamRevision: team?.revision });
    }}>
      <option value="">No delegation</option>
      {stale && <option disabled value="stale">Saved revision unavailable</option>}
      {teams.map(team => <option key={team.id} value={team.id}>{team.name} · v{team.revision}</option>)}
    </select>
  </Field>;
}
