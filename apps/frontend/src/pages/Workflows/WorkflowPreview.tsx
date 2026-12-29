import { memo } from 'react';
import AccountTreeOutlined from '@mui/icons-material/AccountTreeOutlined';
import AltRoute from '@mui/icons-material/AltRoute';
import AutoAwesomeOutlined from '@mui/icons-material/AutoAwesomeOutlined';
import BuildOutlined from '@mui/icons-material/BuildOutlined';
import DevicesOutlined from '@mui/icons-material/DevicesOutlined';
import Done from '@mui/icons-material/Done';
import FactCheckOutlined from '@mui/icons-material/FactCheckOutlined';
import NotificationsNone from '@mui/icons-material/NotificationsNone';
import Repeat from '@mui/icons-material/Repeat';
import Schedule from '@mui/icons-material/Schedule';
import Tune from '@mui/icons-material/Tune';
import type { WorkflowDefinition, WorkflowNode } from '@gaia-framework/browser-sdk';
import { arrangeWorkflow } from './workflowLayout';
import { stepKinds } from './workflowGraph';

const icons = {
  agent: AutoAwesomeOutlined,
  condition: AltRoute,
  decision: FactCheckOutlined,
  device: DevicesOutlined,
  forEach: Repeat,
  notification: NotificationsNone,
  output: Done,
  parallel: AccountTreeOutlined,
  subworkflow: AccountTreeOutlined,
  timer: Schedule,
  tool: BuildOutlined,
  transform: Tune,
};

function iconFor(kind: WorkflowNode['kind']) {
  return Object.hasOwn(icons, kind) ? icons[kind] : AccountTreeOutlined;
}

// Large graphs would shrink to illegible dots. Show the mix of step types instead.
function StepMix({ nodes }: Readonly<{ nodes: WorkflowNode[] }>) {
  const counts = new Map<WorkflowNode['kind'], number>();
  for (const node of nodes) counts.set(node.kind, (counts.get(node.kind) ?? 0) + 1);
  const types = [...counts].sort((a, b) => b[1] - a[1]);
  return (
    <span className="wf-mix">
      {types.slice(0, 3).map(([kind, total]) => {
        const Icon = iconFor(kind);
        return (
          <span key={kind} className={'wf-kind-' + kind} title={stepKinds[kind]}>
            <Icon fontSize="small" /> {total}
          </span>
        );
      })}
      {types.length > 3 && <span>+{types.length - 3}</span>}
    </span>
  );
}

export const WorkflowPreview = memo(function WorkflowPreview({ graph }: { graph: WorkflowDefinition }) {
  if (!graph.nodes.length) return <AccountTreeOutlined />;
  if (graph.nodes.length > 12) return <StepMix nodes={graph.nodes} />;

  const layout = arrangeWorkflow(graph);
  const points = Object.values(layout);
  const columns = [...new Set(points.map(p => p.x))].sort((a, b) => a - b);
  const top = Math.min(...points.map(p => p.y));
  const bottom = Math.max(...points.map(p => p.y));
  const tallest = Math.max(...columns.map(x => points.filter(p => p.x === x).length));

  if (columns.length > 6 || tallest > 3) return <StepMix nodes={graph.nodes} />;

  const gap = Math.min(66, 230 / Math.max(1, columns.length - 1));
  const center = (id: string) => ({
    x: 140 + (columns.indexOf(layout[id].x) - (columns.length - 1) / 2) * gap,
    y: 54 + ((layout[id].y - (top + bottom) / 2) / (bottom - top || 1)) * (tallest - 1) * 36,
  });

  return (
    <svg viewBox="0 0 280 108" className="wf-miniature" aria-hidden="true">
      {graph.edges.map(edge => {
        if (!Object.hasOwn(layout, edge.from) || !Object.hasOwn(layout, edge.to)) return null;
        const from = center(edge.from);
        const to = center(edge.to);
        const mid = (from.x + to.x) / 2;
        return <path key={edge.id} d={`M${from.x} ${from.y} C${mid} ${from.y} ${mid} ${to.y} ${to.x} ${to.y}`} />;
      })}
      {graph.nodes.map(node => {
        const { x, y } = center(node.id);
        const Icon = iconFor(node.kind);
        return (
          <g key={node.id} transform={`translate(${x} ${y})`} className={'wf-kind-' + node.kind}>
            <rect x="-14" y="-14" width="28" height="28" rx="8" />
            <Icon x="-9" y="-9" width="18" height="18" />
          </g>
        );
      })}
    </svg>
  );
});
