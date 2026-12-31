import { VisualChart } from './VisualChart';
import { VisualSteps, VisualTable } from './VisualDetails';
import { formatAmount } from './VisualNumbers';
import './VisualBlock.css';

export type VisualItem = { label: string; value: string; detail: string };
export type VisualProps = { label: string; value: string; items: VisualItem[]; search?: string };

function Figure({ label, value, progress }: Readonly<{ label: string; value: string; progress: boolean }>) {
  const number = Number(value);
  const valid = value.trim() !== '' && Number.isFinite(number);
  const amount = valid ? formatAmount(number, progress ? '%' : '') : value;
  return (
    <section className="answer-visual visual-figure" aria-label={label}>
      <h4>{label}</h4>
      <strong>{amount}</strong>
      {valid && progress && <progress aria-label={label} value={number} max={100} />}
    </section>
  );
}

export function VisualBlock({ kind, ...props }: Readonly<VisualProps & { kind: string }>) {
  switch (kind) {
    case 'bars':
    case 'line':
    case 'pie':
      return <VisualChart key={kind} kind={kind} {...props} />;
    case 'table':
      return <VisualTable {...props} />;
    case 'diagram':
    case 'timeline':
      return <VisualSteps kind={kind} {...props} />;
    case 'progress':
    case 'metric':
      return <Figure label={props.label} value={props.value} progress={kind === 'progress'} />;
    default:
      return null;
  }
}
