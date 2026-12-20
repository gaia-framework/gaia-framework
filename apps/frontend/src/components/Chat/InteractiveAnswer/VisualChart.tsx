import { useId, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { FiArrowDown, FiCheck } from 'react-icons/fi';
import type { VisualItem, VisualProps } from './VisualBlock';
import { formatAmount, shareOfTotal } from './VisualNumbers';
import { Donut, LinePlot } from './VisualPlots';

type ChartKind = 'bars' | 'line' | 'pie';
export type Datum = VisualItem & { id: string; buttonId: string; amount: number; color: string };
const palette = [
  '#08b8a3', '#6471f3', '#f5b544', '#24b7e6', '#f37568', '#ad74e7',
  '#86bd45', '#df639a', '#3b90da', '#de8134', '#577ed2', '#15a984',
];

function chartData(items: VisualItem[], chartId: string): Datum[] {
  const counts = new Map<string, number>();
  return items.map((item, index) => {
    const count = counts.get(item.label) ?? 0;
    counts.set(item.label, count + 1);
    return {
      ...item, id: count + '/' + item.label, color: palette[index % palette.length],
      buttonId: chartId + '-point-' + index,
      amount: item.value.trim() ? Number(item.value) : Number.NaN,
    };
  });
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
  const index = buttons.findIndex(button => button === event.target);
  const next = {
    ArrowRight: index + 1, ArrowDown: index + 1,
    ArrowLeft: index - 1, ArrowUp: index - 1,
    Home: 0, End: buttons.length - 1,
  };
  if (index < 0 || !Object.hasOwn(next, event.key)) return;
  event.preventDefault();
  const target = next[event.key as keyof typeof next];
  buttons[(target + buttons.length) % buttons.length].focus();
}

function Bar({ amount, min, max }: { amount: number; min: number; max: number }) {
  const scale = 100 / (max - min || 1);
  const width = Math.abs(amount) * scale;
  const left = (Math.min(amount, 0) - min) * scale;
  return (
    <span className="visual-bar" aria-hidden="true">
      <span style={{ width: width + '%', left: left + '%' }} />
      {min < 0 && max > 0 && <i style={{ left: -min * scale + '%' }} />}
    </span>
  );
}

type ChartControls = {
  kind: ChartKind;
  unit: string;
  entries: Datum[];
  total: number;
  selected?: string;
  active?: string;
  select: (id: string) => void;
  preview: (id?: string) => void;
};

function Legend({ kind, unit, entries, total, selected, active, select, preview }: ChartControls) {
  const max = Math.max(0, ...entries.map(row => row.amount));
  const min = Math.min(0, ...entries.map(row => row.amount));
  return (
    <div className={'visual-legend visual-legend-' + kind} role="group" aria-label="Data points"
      onKeyDown={moveFocus} onMouseLeave={() => preview()} onBlur={() => preview()}>
      {entries.map(({ id, buttonId, color, amount, label, detail }) => (
        <button type="button" key={id} id={buttonId} aria-pressed={selected === id}
          aria-label={kind === 'line' ? [label, formatAmount(amount, unit), detail].filter(Boolean).join(', ') : undefined}
          data-highlighted={active === id}
          style={{ '--answer-color': kind === 'line' ? 'var(--answer-teal)' : color } as CSSProperties}
          onClick={() => select(id)} onMouseEnter={() => preview(id)} onFocus={() => preview(id)}>
          <span className="visual-mark" aria-hidden="true">{selected === id && <FiCheck />}</span>
          <span className="visual-category">{label}</span>
          <strong>{formatAmount(amount, unit)}</strong>
          {kind === 'pie' && <span className="visual-share">{shareOfTotal(total ? amount / total : 0)}</span>}
          {kind === 'bars' && <Bar amount={amount} min={min} max={max} />}
          {detail && <span className="visual-detail">{detail}</span>}
        </button>
      ))}
    </div>
  );
}

export function VisualChart({ kind, label, value, items }: VisualProps & { kind: ChartKind }) {
  const [sorted, setSorted] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [hovered, preview] = useState<string>();
  const chartId = useId();
  const data = chartData(items, chartId);
  const total = data.reduce((sum, row) => sum + row.amount, 0);
  const invalid = data.some(row => !Number.isFinite(row.amount) || (kind === 'pie' && row.amount < 0));
  if (!data.length || invalid || !Number.isFinite(total)) return (
    <section className="answer-visual" aria-label={label}>
      <h4>{label}</h4>
      <small>Chart data unavailable.</small>
    </section>
  );

  const entries = sorted ? [...data].sort((a, b) => b.amount - a.amount) : data;
  const active = hovered ?? selected;
  const select = (id: string) => {
    preview(undefined);
    setSelected(current => current === id ? undefined : id);
  };
  // Some models supply a caption in place of a short unit. Keep it visible
  // once, without crowding the legend or repeating it for screen readers.
  const caption = value.trim().length > 16 ? value.trim() : '';
  const plotProps = { active, unit: caption ? '' : value, preview, select };

  return (
    <section className="answer-visual" aria-label={label}>
      <div className="visual-heading">
        <h4>{label}</h4>
        <button type="button" aria-pressed={sorted} onClick={() => setSorted(!sorted)}
          title={kind === 'line' ? 'Sort the list without changing the line' : undefined}>
          <FiArrowDown aria-hidden="true" /> Highest first
        </button>
      </div>
      {caption && caption !== label && <small>{caption}</small>}
      <div className={'visual-chart visual-' + kind}>
        {kind === 'pie' && <Donut {...plotProps} data={entries} total={total} />}
        {kind === 'line' && <LinePlot {...plotProps} data={data} />}
        <Legend {...plotProps} kind={kind} entries={entries} total={total} selected={selected} />
      </div>
    </section>
  );
}
