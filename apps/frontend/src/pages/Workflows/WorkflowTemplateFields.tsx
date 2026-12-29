import { useContext, useEffect, useMemo, useState } from 'react';
import type { ConnectedDevice, WorkflowCapabilities, WorkflowTemplate } from '@gaia-framework/browser-sdk';
import { AssistantContext } from '../../contexts/AssistantContext';
import { trustedWorkflowDevice } from './workflowDevices';
import { useServices } from '../../hooks/useServices';
import { WorkflowChildCatalog, WorkflowChildPicker } from './WorkflowChildPicker';
import { WorkflowAccountField } from './WorkflowAccountField';
import { Field } from './WorkflowFields';
import { messageOf } from './useWorkflowAction';
import { WorkflowTeamCatalog, WorkflowTeamPicker } from './WorkflowTeam';
import { childPin, teamPin } from './workflowTemplateFile';

type Slot = WorkflowTemplate['slots'][number];
type Values = Record<string, string>;
type Choice = { id: string; label: string };

export function WorkflowTemplateFields({
  template,
  project,
  values,
  change,
}: Readonly<{
  template: WorkflowTemplate;
  project: string;
  values: Values;
  change: (values: Values) => void;
}>) {
  const parent = useMemo(() => ({ id: '', projectId: project || null }), [project]);
  const { slots } = template;
  const fields = slots.filter((s) => !childPin(s) && !teamPin(s));
  const teamPins = slots.filter((s) => teamPin(s) && s.path[2] === 'teamId');
  const pins = slots.filter((s) => childPin(s) && s.path.at(-1) === 'workflowId');
  const catalog = useTemplateResources(template, project);
  function assign(id: string, value: string) {
    change({ ...values, [id]: value });
  }
  function sibling(slot: Slot, field: string) {
    const path = [...slot.path.slice(0, -1), field];
    return slots.find((s) => s.path.length === path.length && s.path.every((part, i) => path[i] === part));
  }
  return (
    <>
      {catalog.error && (
        <p role="alert">
          {catalog.error}{' '}
          <button type="button" className="wf-link-button" onClick={catalog.retry}>
            Retry resources
          </button>
        </p>
      )}
      {teamPins.length > 0 && (
        <WorkflowTeamCatalog projectId={parent.projectId} required>
          {teams => teamPins.map(slot => {
            const revision = sibling(slot, 'teamRevision');
            const node = template.definition.nodes[Number(slot.path[1])];
            if (!revision || node?.kind !== 'agent') return null;
            return (
              <fieldset key={slot.id} className="wf-expression">
                <legend>{node.label || node.id}</legend>
                <WorkflowTeamPicker
                  required
                  teams={teams}
                  node={{ ...node, teamId: values[slot.id] || undefined, teamRevision: Number(values[revision.id]) || undefined }}
                  update={next => change({
                    ...values,
                    [slot.id]: next.teamId ?? '',
                    [revision.id]: String(next.teamRevision ?? ''),
                  })}
                />
              </fieldset>
            );
          })}
        </WorkflowTeamCatalog>
      )}
      {pins.length > 0 && (
        <WorkflowChildCatalog parent={parent}>
          {pins.map((slot) => {
            const pin = sibling(slot, 'version');
            if (!pin) return null;
            const node = template.definition.nodes[Number(slot.path[1])];
            const branch = slot.path[2] === 'branches' ? ' · Branch ' + (Number(slot.path[3]) + 1) : '';
            return (
              <fieldset key={slot.id} className="wf-expression">
                <legend>{(node?.label || node?.id) + branch}</legend>
                <WorkflowChildPicker
                  workflowId={values[slot.id] || ''}
                  version={Number(values[pin.id])}
                  change={(id, version) => change({ ...values, [slot.id]: id, [pin.id]: String(version) })}
                />
              </fieldset>
            );
          })}
        </WorkflowChildCatalog>
      )}
      {fields.map((slot) => (
        <TemplateField
          key={slot.id}
          slot={slot}
          slots={slots}
          values={values}
          catalog={catalog}
          change={assign}
          reset={(next, field) => {
            const related = fields.find((s) => s.path[1] === slot.path[1] && s.path[2] === field);
            change({ ...values, [slot.id]: next, ...(related && { [related.id]: '' }) });
          }}
        />
      ))}
    </>
  );
}

function useTemplateResources(template: WorkflowTemplate, project: string) {
  const { workflowsService, connectedDevicesService, modelService } = useServices();
  const assistants = useContext(AssistantContext)?.assistants ?? [];
  const [devices, setDevices] = useState<ConnectedDevice[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [functions, setFunctions] = useState<WorkflowCapabilities['functions']>([]);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    const { signal } = abort;
    const fields = new Set(template.slots.map((slot) => slot.path[2]));
    async function load() {
      const [deviceList, modelList, capabilities] = await Promise.all([
        fields.has('deviceId') ? connectedDevicesService.listDevices() : [],
        fields.has('model') ? modelService.fetchModels() : [],
        fields.has('function') || fields.has('tools')
          ? workflowsService.capabilities({ projectId: project || undefined }, { signal })
          : undefined,
      ]);
      if (signal.aborted) return;
      setDevices(deviceList.filter(trustedWorkflowDevice));
      setModels(modelList.map((m) => m.id));
      setFunctions(capabilities?.functions ?? []);
    }
    setError('');
    setDevices([]);
    setModels([]);
    setFunctions([]);
    load().catch((cause) => {
      if (!signal.aborted) setError(messageOf(cause));
    });
    return () => abort.abort();
  }, [template, project, attempt, workflowsService, connectedDevicesService, modelService]);
  return { devices, models, functions, assistants, error, retry: () => setAttempt((n) => n + 1) };
}

function TemplateField({
  slot,
  slots,
  values,
  catalog,
  change,
  reset,
}: Readonly<{
  slot: Slot;
  slots: Slot[];
  values: Values;
  catalog: ReturnType<typeof useTemplateResources>;
  change: (id: string, value: string) => void;
  reset: (value: string, field: string) => void;
}>) {
  const field = slot.path[2];
  const value = values[slot.id] ?? '';
  function bound(field: string) {
    const sibling = slots.find((s) => s.path[1] === slot.path[1] && s.path[2] === field);
    return sibling && values[sibling.id];
  }
  const options = templateOptions(field, bound('deviceId'), catalog);
  if (field === 'accountSlot') {
    const source = catalog.functions.find((fn) => fn.name === bound('function'))?.accountSource;
    if (source)
      return (
        <WorkflowAccountField
          source={source}
          required
          label={slot.label}
          value={value}
          change={(v) => change(slot.id, v)}
        />
      );
  }
  if (options)
    return (
      <Field label={slot.label}>
        <select
          value={value}
          required
          onChange={(e) => {
            if (field === 'deviceId') reset(e.target.value, 'action');
            else if (field === 'function') reset(e.target.value, 'accountSlot');
            else change(slot.id, e.target.value);
          }}
        >
          <option value="">Choose {slot.label.split(' · ').at(-1)}</option>
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </Field>
    );
  if (slot.type === 'json') {
    return (
      <Field label={slot.label + ' (JSON)'}>
        <textarea
          required
          rows={2}
          spellCheck={false}
          className="wf-code"
          placeholder='For example, "Ready", true or 42'
          value={value}
          onChange={(event) => change(slot.id, event.target.value)}
        />
      </Field>
    );
  }
  return (
    <Field label={slot.label}>
      <input
        required
        type={slot.type === 'number' ? 'number' : 'text'}
        value={value}
        onChange={(e) => change(slot.id, e.target.value)}
      />
    </Field>
  );
}

function templateOptions(
  field: string,
  deviceId: string | undefined,
  catalog: ReturnType<typeof useTemplateResources>,
): Choice[] | undefined {
  const names = (items: string[]) => items.map((id) => ({ id, label: id }));
  switch (field) {
    case 'assistantId':
      return catalog.assistants.map((a) => ({ id: a.id, label: a.name }));
    case 'model':
      return names(catalog.models);
    case 'tools':
    case 'function':
      return names(catalog.functions.map((fn) => fn.name));
    case 'deviceId':
      return catalog.devices.map((d) => ({ id: d.id, label: d.label || d.id }));
    case 'action':
      return names(catalog.devices.find((d) => d.id === deviceId)?.supportedActions ?? []);
    default:
      return undefined;
  }
}
