import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Button } from 'react-bootstrap';
import type {
  ConnectedDevice,
  Workflow,
  WorkflowCapabilities,
  WorkflowDefinition,
  WorkflowNode,
  WorkflowResourceBindings,
} from '@gaia-framework/browser-sdk';
import { trustedWorkflowDevice } from './workflowDevices';
import { useServices } from '../../hooks/useServices';
import FullscreenRoundedIcon from '@mui/icons-material/FullscreenRounded';
import FullscreenExitRoundedIcon from '@mui/icons-material/FullscreenExitRounded';
import { WorkflowDesignerViewport } from './WorkflowDesignerViewport';
import { WorkflowStepFinder } from './WorkflowStepFinder';
import { WorkflowOutline } from './WorkflowOutline';
import { arrangeWorkflow } from './workflowLayout';
import { WorkflowGroups, groupPrefix } from './WorkflowGroups';
import { useWorkflowGroupView } from './useWorkflowGroupView';
import WorkflowCanvas from './WorkflowCanvas';
import { WorkflowStepGuard } from './WorkflowStepGuard';
import { WorkflowInspector } from './WorkflowInspector';
import { connect, countLabel, makeNode, ports, stepKinds, stepTitle } from './workflowGraph';
import { messageOf } from './useWorkflowAction';

export default function WorkflowDesignBoard({
  parent,
  graph,
  resources,
  setResources,
  caps,
  busy,
  selected,
  setSelected,
  change,
}: Readonly<{
  parent: Pick<Workflow, 'id' | 'projectId'>;
  graph: WorkflowDefinition;
  resources: WorkflowResourceBindings;
  setResources: (bindings: WorkflowResourceBindings) => void;
  caps: WorkflowCapabilities;
  busy: boolean;
  selected: string;
  setSelected: (id: string) => void;
  change: (graph: WorkflowDefinition) => void;
}>) {
  const [expanded, setExpanded] = useState(false);
  const expandControl = useRef<HTMLButtonElement>(null);
  function collapse() {
    setExpanded(false);
    requestAnimationFrame(() => expandControl.current?.focus());
  }
  const [focusRequest, setFocusRequest] = useState<{ id: string }>();
  const [outline, setOutline] = useState(false);
  const [sourcePort, setSourcePort] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [kind, setKind] = useState<WorkflowNode['kind']>('transform');
  const node = graph.nodes.find((item) => item.id === selected);
  const groupView = useWorkflowGroupView(graph);
  function selectVisible(id: string) {
    if (!groupView.reveal(id)) setSelected(id);
  }
  function findStep(id: string) {
    setConnecting(false);
    selectVisible(id);
    setFocusRequest({ id });
  }
  const outgoing = ports(node);
  const activePort = outgoing.includes(sourcePort) ? sourcePort : outgoing[0];
  useLayoutEffect(() => {
    setConnecting(false);
  }, [parent.id, selected, activePort, busy]);

  const { devices, models, loadError } = useNodeResources(node?.kind);
  const supported = editableKinds(caps);
  function append() {
    const item = makeNode(kind);
    let next = { ...graph, entry: graph.entry || item.id, nodes: [...graph.nodes, item] };
    if (node?.kind === 'output' && ports(item).length) {
      next.entry = next.entry === node.id ? item.id : next.entry;
      next.edges = next.edges.map((edge) => (edge.to === node.id ? { ...edge, to: item.id } : edge));
      next = connect(next, item.id, ports(item)[0], node.id);
    } else if (node) {
      const available = ports(node).find(
        (port) => !next.edges.some((edge) => edge.from === node.id && edge.outcome === port),
      );
      if (available) next = connect(next, node.id, available, item.id);
    }
    change(next);
    setSelected(item.id);
    setConnecting(false);
  }
  return (
    <>
      {loadError && <Alert variant="danger">{loadError}</Alert>}
      <WorkflowDesignerViewport expanded={expanded} collapse={collapse}>
        <fieldset className="wf-design" disabled={busy}>
          <section className="wf-board" aria-label="Workflow steps">
            <div className="wf-board-toolbar">
              <div className="wf-row">
                <select
                  aria-label="Step type"
                  value={kind}
                  onChange={(e) => setKind(e.target.value as WorkflowNode['kind'])}
                >
                  {supported.map((k) => (
                    <option key={k} value={k}>
                      {stepKinds[k]}
                    </option>
                  ))}
                </select>
                <Button variant="outline-primary" size="sm" onClick={append}>
                  Add step
                </Button>
                {canArrange(outline, graph) && (
                  <Button
                    variant="outline-secondary"
                    size="sm"
                    title="Arrange steps from entry to output"
                    onClick={() => change({ ...graph, layout: arrangeWorkflow(graph) })}
                  >
                    Auto arrange
                  </Button>
                )}
              </div>
              <div className="wf-board-views">
                <div className="wf-toggle" role="group" aria-label="Designer view">
                  <button aria-pressed={!outline} onClick={() => setOutline(false)}>
                    Canvas
                  </button>
                  <button
                    aria-pressed={outline}
                    onClick={() => {
                      setOutline(true);
                      setFocusRequest(undefined);
                      setConnecting(false);
                    }}
                  >
                    Outline
                  </button>
                </div>
                <button
                  ref={expandControl}
                  type="button"
                  data-designer-expand
                  className="wf-expand"
                  aria-label={expanded ? 'Exit expanded designer' : 'Expand designer'}
                  title={expanded ? 'Exit expanded designer' : 'Expand designer'}
                  aria-expanded={expanded}
                  onClick={() => (expanded ? collapse() : setExpanded(true))}
                >
                  {expanded ? <FullscreenExitRoundedIcon /> : <FullscreenRoundedIcon />}
                </button>
              </div>
            </div>
            <div className="wf-organization">
              <GraphSummary graph={graph} view={groupView} />
              {!outline && graph.nodes.length > 12 && <WorkflowStepFinder nodes={graph.nodes} choose={findStep} />}
              <WorkflowGroups
                key={parent.id}
                graph={graph}
                selected={selected}
                change={change}
                resetView={() => groupView.setAll(false)}
              />
            </div>
            {!outline && node && (
              <ConnectionControls
                node={node}
                outgoing={outgoing}
                activePort={activePort}
                setSourcePort={setSourcePort}
                connecting={connecting}
                toggle={() => setConnecting((value) => !value)}
                availableTargets={graph.nodes.length > 1}
              />
            )}
            {outline ? (
              <WorkflowOutline graph={groupView.visible} fullGraph={graph} selected={selected} setSelected={selectVisible} />
            ) : (
              <WorkflowCanvas
                focusRequest={focusRequest}
                expanded={expanded}
                initialFit={groupView.initialFit}
                graph={groupView.visible}
                selected={selected}
                select={selectVisible}
                connectTarget={
                  connecting && activePort
                    ? (target) => {
                        if (groupView.reveal(target) || target === selected) return;
                        change(connect(graph, selected, activePort, target));
                        setConnecting(false);
                      }
                    : undefined
                }
                move={(nodeId, pos) =>
                  !nodeId.startsWith(groupPrefix) && change({ ...graph, layout: { ...graph.layout, [nodeId]: pos } })
                }
              />
            )}
            {!graph.nodes.length && <p className="wf-empty">Add a step to begin.</p>}
          </section>
          {node ? (
            <WorkflowStepGuard
              key={node.id + ':' + node.kind}
              node={node}
              replace={(next) => {
                change({ ...graph, nodes: graph.nodes.map((n) => (n.id === node.id ? next : n)) });
              }}
            >
              <WorkflowInspector
                parent={parent}
                key={node.id}
                resources={resources}
                setResources={setResources}
                graph={graph}
                node={node}
                caps={caps}
                devices={devices}
                models={models}
                change={change}
                remove={() => {
                  const nodes = graph.nodes.filter((n) => n.id !== node.id);
                  const entry = graph.entry === node.id ? nodes[0]?.id || '' : graph.entry;
                  const layout = { ...graph.layout };
                  delete layout[node.id];
                  change({
                    ...graph,
                    nodes,
                    groups: graph.groups?.map((group) => ({
                      ...group,
                      nodeIds: group.nodeIds.filter((id) => id !== node.id),
                    })),
                    entry,
                    layout,
                    edges: graph.edges.filter((e) => e.from !== node.id && e.to !== node.id),
                  });
                  setSelected(entry);
                }}
              />
            </WorkflowStepGuard>
          ) : (
            <aside className="wf-inspector">
              <h3>Step settings</h3>
              <p className="wf-muted">Select a step to configure it.</p>
            </aside>
          )}
        </fieldset>
      </WorkflowDesignerViewport>
    </>
  );
}

function GraphSummary({ graph, view }: Readonly<{
  graph: WorkflowDefinition;
  view: ReturnType<typeof useWorkflowGroupView>;
}>) {
  return (
    <div className="wf-graph-summary">
      <span>{countLabel(graph.nodes.length, 'step')} · {countLabel(graph.edges.length, 'connection')}</span>
      {view.hiddenCount > 0 && (
        <span>{view.hiddenCount} inside {countLabel(view.hiddenGroups.length, 'collapsed group')}</span>
      )}
      {view.collapsed.length > 0 && (
        <button type="button" className="wf-link-button" onClick={() => view.setAll(view.hiddenCount > 0)}>
          {view.hiddenCount > 0 ? 'Show all ' + countLabel(graph.nodes.length, 'step') : 'Use saved grouping'}
        </button>
      )}
    </div>
  );
}

function useNodeResources(kind: WorkflowNode['kind'] | undefined) {
  const { modelService, connectedDevicesService } = useServices();
  const [loadError, setLoadError] = useState('');
  const [devices, setDevices] = useState<ConnectedDevice[]>([]);
  const [models, setModels] = useState<string[]>([]);
  useEffect(() => {
    let current = true;
    if (kind === 'device')
      connectedDevicesService
        .listDevices()
        .then((rows) => {
          if (current) setDevices(rows.filter(trustedWorkflowDevice));
        })
        .catch((cause) => {
          if (current) setLoadError(messageOf(cause));
        });
    if (kind === 'agent')
      modelService
        .fetchModels()
        .then((rows) => {
          if (current) setModels(rows.map((item) => item.id));
        })
        .catch((cause) => {
          if (current) setLoadError(messageOf(cause));
        });
    return () => {
      current = false;
    };
  }, [kind, modelService, connectedDevicesService]);
  return { devices, models, loadError };
}

function ConnectionControls({
  node,
  outgoing,
  activePort,
  setSourcePort,
  connecting,
  toggle,
  availableTargets,
}: Readonly<{
  node: WorkflowNode;
  outgoing: string[];
  activePort: string;
  setSourcePort: (value: string) => void;
  connecting: boolean;
  toggle: () => void;
  availableTargets: boolean;
}>) {
  if (!outgoing.length) return null;
  return (
    <div className="wf-connect wf-row">
      <span className="wf-source-name" title={stepTitle(node)}>{stepTitle(node)}</span>
      <select aria-label="Connection outcome" value={activePort} onChange={(e) => setSourcePort(e.target.value)}>
        {outgoing.map((port) => (
          <option key={port}>{port}</option>
        ))}
      </select>
      <button
        type="button"
        className="btn btn-sm btn-outline-secondary"
        disabled={!availableTargets}
        aria-pressed={connecting}
        onClick={toggle}
      >
        {connecting ? 'Cancel connection' : 'Connect to step'}
      </button>
      {connecting && <span role="status">Choose a destination on the canvas.</span>}
    </div>
  );
}

function editableKinds(caps: WorkflowCapabilities) {
  return caps.nodeKinds.filter((candidate): candidate is WorkflowNode['kind'] => Object.hasOwn(stepKinds, candidate));
}

function canArrange(outline: boolean, graph: WorkflowDefinition) {
  return !outline && graph.nodes.length > 1;
}
