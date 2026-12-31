import { useId } from 'react';
import type { Datum } from './VisualChart';
import { formatAmount, shareOfTotal } from './VisualNumbers';

type PlotProps = {
  data: Datum[];
  unit: string;
  active?: string;
  preview: (id?: string) => void;
};

type DonutProps = PlotProps & {
  total: number;
  select: (id: string) => void;
};

// Pointer targets in both plots mirror the keyboard-accessible legend buttons.
export function Donut({ data, unit, total, active, preview, select }: Readonly<DonutProps>) {
  const current = data.find(row => row.id === active);
  const amount = current?.amount ?? total;
  const display = formatAmount(amount, unit);
  const caption = current && total ? shareOfTotal(current.amount / total) : 'Total';
  let offset = 0;
  const slices = data.filter(row => row.amount > 0);
  return (
    <div className="visual-donut" role="img" aria-label={'Total ' + formatAmount(total, unit)}>
      <svg viewBox="0 0 110 110" fill="none" onMouseLeave={() => preview()}>
        {!total && <circle cx="55" cy="55" r="43" strokeWidth="15" stroke="var(--answer-track)" />}
        <g transform="rotate(-90 55 55)">
          {slices.map(row => {
            const percent = 100 * row.amount / total;
            const gap = slices.length > 1 ? Math.min(.55, percent * .14) : 0;
            const start = offset + gap / 2;
            offset += percent;
            return (
              <circle key={row.id} cx="55" cy="55" r="43" pathLength="100"
                stroke={row.color} strokeWidth={row.id === active ? 19 : 15}
                strokeDasharray={(percent - gap) + ' 100'} strokeDashoffset={-start}
                onMouseEnter={() => preview(row.id)} onClick={() => select(row.id)}>
                <title>{row.label + ' · ' + formatAmount(row.amount, unit)}</title>
              </circle>
            );
          })}
        </g>
      </svg>
      <div className="visual-donut-center">
        <small>{caption}</small>
        <strong title={display}>{display.length <= 9 ? display : formatAmount(amount, unit.length > 5 ? '' : unit, true)}</strong>
      </div>
    </div>
  );
}

function getRange(data: Datum[]) {
  const values = data.map(row => row.amount);
  const low = Math.min(...values);
  const high = Math.max(...values);
  if (low !== high) return { low, high };
  return { low: Math.min(low, 0), high: Math.max(high, 0) || 1 };
}

export function LinePlot({ data, unit, active, preview }: Readonly<PlotProps>) {
  const fillId = useId();
  const { low, high } = getRange(data);
  const points = data.map((row, i) => ({
    ...row,
    x: data.length === 1 ? 50 : 100 * i / (data.length - 1),
    y: 100 * (high - row.amount) / (high - low),
  }));
  const path = 'M' + points.map(({ x, y }) => x + ' ' + y).join(' L');
  const half = 50 / Math.max(points.length - 1, 1);

  return (
    <div className="visual-trend">
      <div className="visual-axis" aria-hidden="true">
        {[high, (high + low) / 2, low].map((amount, i) => (
          <span key={i}>{formatAmount(amount, '', true)}</span>
        ))}
      </div>
      <div className="visual-plot" onMouseLeave={() => preview()}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
              <stop stopColor="currentColor" stopOpacity=".25" />
              <stop offset="1" stopColor="currentColor" stopOpacity=".015" />
            </linearGradient>
          </defs>
          <path d="M0 0 H100 M0 50 H100 M0 100 H100" stroke="var(--answer-line)" fill="none"
            vectorEffect="non-scaling-stroke" strokeDasharray="4 4" />
          <path d={path + ' V100 H0 Z'} fill={'url(#' + fillId + ')'} />
          <path d={path} stroke="currentColor" strokeWidth="2.5" fill="none"
            strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
        {points.map(({ x, y, id, buttonId, amount, label, detail }) => (
          <label key={id} htmlFor={buttonId} className="visual-point" data-highlighted={id === active}
            title={label + ' · ' + formatAmount(amount, unit)}
            style={{ left: Math.max(x - half, 0) + '%', right: Math.max(100 - x - half, 0) + '%' }}
            onMouseEnter={() => preview(id)}>
            <span className="visually-hidden">{[label, formatAmount(amount, unit), detail].filter(Boolean).join(', ')}</span>
            <i style={{ top: y + '%', left: x === 0 || x === 100 ? x + '%' : '50%' }} />
          </label>
        ))}
      </div>
      <div className="visual-x-axis" aria-hidden="true">
        <span>{data[0].label}</span>
        {data.length > 1 && <span>{data[data.length - 1].label}</span>}
      </div>
    </div>
  );
}
