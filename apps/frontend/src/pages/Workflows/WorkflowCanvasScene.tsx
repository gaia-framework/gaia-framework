import { memo, useMemo, type ButtonHTMLAttributes } from 'react';
import DragIndicatorRoundedIcon from '@mui/icons-material/DragIndicatorRounded';
import type { WorkflowDefinition, WorkflowNode, WorkflowPosition } from '@gaia-framework/browser-sdk';
import { edgePath, portPoint, workflowCardSize } from './workflowLayout';
import { countLabel, stepKinds, stepLabel, stepTitle } from './workflowGraph';

export type WorkflowCardHandlers = Pick<ButtonHTMLAttributes<HTMLButtonElement>,
  'onClick' | 'onDoubleClick' | 'onKeyDown' | 'onLostPointerCapture' |
  'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel'
>;

interface SceneProps {
  handlers: WorkflowCardHandlers;
  graph: WorkflowDefinition;
  selected: string;
  connecting: boolean;
  positions: Map<string, WorkflowPosition>;
  incoming: Set<string>;
  outlets: Map<string, Map<string, number>>;
  wires: Array<{ edge: WorkflowDefinition['edges'][number]; path: ReturnType<typeof edgePath> }>;
  width: number;
  height: number;
  minX: number;
  minY: number;
}

// Two lines of a narrow card can be identical for several long names. Add a stable
// identifier in the type line without measuring the DOM during pan or zoom.
function ambiguousLabels(nodes: WorkflowNode[]) {
  const first = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const node of nodes) {
    const label = stepLabel(node);
    if (!label) continue;

    const prefix = node.kind + ':' + label.slice(0, 24).toLowerCase();
    const previous = first.get(prefix);
    if (previous === undefined) {
      first.set(prefix, node.id);
    } else {
      ambiguous.add(previous);
      ambiguous.add(node.id);
    }
  }
  return ambiguous;
}

// The viewport applies a single transform. Camera motion leaves the graph's DOM and geometry intact.
export const WorkflowCanvasScene = memo(function WorkflowCanvasScene({
  graph, selected, connecting, positions, incoming, outlets, wires, width, height, minX, minY, handlers,
}: SceneProps) {
  const ambiguous = useMemo(() => ambiguousLabels(graph.nodes), [graph.nodes]);
  const groups = useMemo(() => new Map(graph.groups?.map(group => ['@group:' + group.id, group])), [graph.groups]);
  return (
    <>
      <WireLayer width={width} height={height} wires={wires} />
      {graph.nodes.map(node => (
        <Card
          key={node.id}
          handlers={handlers}
          node={node}
          entry={graph.entry === node.id}
          showId={ambiguous.has(node.id)}
          group={groups.get(node.id)}
          selected={selected === node.id}
          connecting={connecting}
          position={positions.get(node.id)!}
          minX={minX}
          minY={minY}
        />
      ))}
      <svg className="wf-port-layer" width={width} height={height} aria-hidden="true">
        {graph.nodes.map(node => (
          <Ports
            key={node.id}
            id={node.id}
            position={positions.get(node.id)!}
            minX={minX}
            minY={minY}
            incoming={incoming.has(node.id)}
            outlets={outlets.get(node.id)}
          />
        ))}
      </svg>
    </>
  );
});

type Placed = Pick<SceneProps, 'minX' | 'minY'> & { position: WorkflowPosition };
type StepGroup = NonNullable<WorkflowDefinition['groups']>[number];
type CardProps = Placed & {
  handlers: WorkflowCardHandlers;
  node: WorkflowNode;
  entry: boolean;
  showId: boolean;
  group?: StepGroup;
  connecting: boolean;
  selected: boolean;
};

const Card = memo(function Card({ node, entry, showId, group, selected, connecting, position, minX, minY, handlers }: CardProps) {
  const { title, subtitle } = nodeCaption(node, entry, showId, group);

  return (
    <button
      {...handlers}
      data-workflow-node={node.id}
      type="button"
      className={'wf-node ' + (group ? 'wf-node-group' : 'wf-kind-' + node.kind)}
      aria-pressed={selected}
      aria-label={subtitle + ' ' + title}
      style={{ left: position.x - minX, top: position.y - minY, ...workflowCardSize }}
      title={title + ' · ' + subtitle}
    >
      {!connecting && !group && (
        <span data-drag-handle aria-hidden="true" className="wf-grip">
          <DragIndicatorRoundedIcon fontSize="small" />
        </span>
      )}
      {subtitle && <span className="wf-node-type">{subtitle}</span>}
      <strong>{title}</strong>
    </button>
  );
});

type PortProps = Placed & { id: string; incoming: boolean; outlets?: Map<string, number> };

const Ports = memo(function Ports({ id, position, minX, minY, incoming, outlets }: PortProps) {
  const origin = { x: minX, y: minY };
  const input = portPoint(position, origin, 'in');

  return (
    <g data-ports={id}>
      {incoming && <circle cx={input.x} cy={input.y} r={3.5} />}
      {outlets && Array.from(outlets, ([outcome, offset]) => {
        const output = portPoint(position, origin, 'out', offset);
        return <circle key={outcome} data-outcome={outcome} cx={output.x} cy={output.y} r={3.5} />;
      })}
    </g>
  );
});

type WireLayerProps = Pick<SceneProps, 'width' | 'height' | 'wires'>;

const WireLayer = memo(function WireLayer({ width, height, wires }: WireLayerProps) {
  return (
    <svg className="wf-wires" width={width} height={height} aria-hidden="true">
      <defs>
        <marker id="wf-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto">
          <path d="M0 0 L6 3 L0 6" fill="none" stroke="currentColor" />
        </marker>
      </defs>
      <g>
        {wires.map(({ edge, path }) => (
          <path key={edge.id} data-edge={edge.id} d={path.d} markerEnd="url(#wf-arrow)" />
        ))}
      </g>
      {/* Paint labels last so a crossing or later branch cannot cover the text. */}
      <g>
        {wires.map(({ edge, path }) => edge.outcome !== 'success' && (
          <text key={edge.id} x={path.x} y={path.y}>{edge.outcome}</text>
        ))}
      </g>
    </svg>
  );
});

function nodeCaption(node: WorkflowNode, entry: boolean, showId: boolean, group?: StepGroup) {
  if (group) return { title: group.label, subtitle: 'Expand · ' + countLabel(group.nodeIds.length, 'step') };
  const kind = stepKinds[node.kind] || node.kind;
  const title = stepTitle(node);
  const caption = node.kind === 'decision' ? 'Decision' : kind;
  const fallback = title === kind ? node.id : caption + ' · ' + node.id;
  const hint = stepLabel(node) && !showId ? caption : fallback;
  const subtitle = entry ? 'Entry · ' + hint : hint;
  return { title, subtitle };
}
