import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { VisualBlock } from './VisualBlock';

const data = [
  { label: 'Rent', value: '1200', detail: 'Main office' },
  { label: 'Travel', value: '600', detail: 'Train and taxi' },
  { label: 'Equipment', value: '2200', detail: '' },
];

function block(kind: string, items = data, value = 'USD') {
  return <VisualBlock kind={kind} label="Expenses" value={value} items={items} />;
}

describe('VisualBlock', () => {
  it.each(['bars', 'pie', 'line'])('uses long %s descriptions as a single caption', kind => {
    const caption = 'Total cost and fixed supplies';
    const view = render(block(kind, data, caption));
    expect(screen.getByText(caption)).toBeVisible();
    expect(screen.getByRole('group', { name: 'Data points' })).not.toHaveTextContent(caption);
    view.rerender(block(kind, data, 'kg'));
    expect(screen.queryByText(caption)).toBeNull();
    expect(screen.getByRole('button', { name: /Travel/ })).toHaveTextContent('600 kg');
  });

  it('shows currency, shares and an interactive donut, including zero totals', () => {
    const view = render(block('pie'));
    expect(screen.getByRole('img', { name: 'Total $4,000' })).toBeVisible();
    expect(screen.getByText('$4,000')).toBeInTheDocument();
    const train = screen.getByRole('button', { name: /Travel/ });
    expect(train).toHaveTextContent('$600');
    expect(train).toHaveTextContent('15%');
    expect(train).toHaveTextContent('Train and taxi');
    const slices = view.container.querySelectorAll('.visual-donut circle');
    expect(slices).toHaveLength(3);
    fireEvent.mouseEnter(slices[1]);
    expect(slices[1]).toHaveAttribute('stroke-width', '19');
    fireEvent.click(slices[1]);
    fireEvent.mouseLeave(slices[1]);
    expect(train).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(train);
    expect(screen.getByText('$4,000')).toBeInTheDocument();

    view.rerender(block('pie', data.map(item => ({ ...item, value: '0' }))));
    expect(view.container.querySelector('.visual-donut')).toHaveTextContent('Total$0');
    expect(view.container.outerHTML).not.toMatch(/NaN|Infinity/);
  });

  it.each(['bars', 'pie', 'line'])('retains %s selection and sort across live values and reordered data', kind => {
    const view = render(block(kind));
    const points = within(screen.getByRole('group', { name: 'Data points' }));
    fireEvent.click(points.getByRole('button', { name: /Travel/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Highest first' }));
    expect(points.getAllByRole('button')[0]).toHaveTextContent('Equipment');
    view.rerender(block(kind, [{ ...data[1], value: '3000' }, data[0], data[2]]));
    const first = points.getAllByRole('button')[0];
    expect(first).toHaveTextContent('Travel');
    expect(first).toHaveTextContent('$3,000');
    expect(first).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Highest first' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('provides arrow keys, Home and End alongside native button activation', () => {
    render(block('pie'));
    const points = within(screen.getByRole('group')).getAllByRole('button');
    fireEvent.keyDown(points[0], { key: 'ArrowRight' });
    expect(points[1]).toHaveFocus();
    fireEvent.keyDown(points[1], { key: 'End' });
    expect(points[2]).toHaveFocus();
    fireEvent.keyDown(points[2], { key: 'Home' });
    expect(points[0]).toHaveFocus();
    fireEvent.keyDown(points[0], { key: 'ArrowUp' });
    expect(points[2]).toHaveFocus();
  });

  it('uses the same accessible button for a point and its legend even after sorting', () => {
    const view = render(block('line'));
    fireEvent.click(screen.getByRole('button', { name: 'Highest first' }));
    const travel = screen.getByRole('button', { name: 'Travel, $600, Train and taxi' });
    const point = view.container.querySelectorAll('.visual-point')[1];
    fireEvent.click(point);
    expect(travel).toHaveAttribute('aria-pressed', 'true');
    expect(point).toHaveAttribute('data-highlighted', 'true');
    fireEvent.click(travel);
    expect(travel).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps the line in observation order and renders flat series and signed bars', () => {
    const series = data.map(item => ({ ...item, value: '-3.5' }));
    const view = render(block('line', series, '°C'));
    const path = view.container.querySelector('.visual-trend path:last-child');
    expect(path?.getAttribute('d')).not.toMatch(/Infinity|NaN/);
    fireEvent.click(screen.getByRole('button', { name: 'Highest first' }));
    expect(view.container.querySelector('.visual-x-axis')).toHaveTextContent('RentEquipment');
    view.rerender(block('bars', [series[0], { ...series[1], value: '3.5' }], '°C'));
    expect(screen.getByText('−3.5°C')).toBeVisible();
    const bars = view.container.querySelectorAll('.visual-bar > span');
    expect(bars[0]).toHaveStyle({ width: '50%', left: '0%' });
    expect(bars[1]).toHaveStyle({ width: '50%', left: '50%' });
  });

  it('fits custom table headers, sorts numbers, filters details and paginates', () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ label: 'Entry ' + (i + 1), detail: 'Zone ' + i, value: String(i + 1) }));
    render(block('table', rows, 'Name | Count | Location'));
    const table = within(screen.getByRole('table', { name: 'Expenses' }));
    expect(table.getByRole('columnheader', { name: 'Location' })).toBeVisible();
    expect(table.getAllByRole('row')).toHaveLength(7);
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(table.getByText('Entry 10')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    const sort = screen.getByRole('button', { name: 'Count' });
    fireEvent.click(sort);
    fireEvent.click(sort);
    expect(table.getAllByRole('rowheader')[0]).toHaveTextContent('Entry 10');
    const input = screen.getByRole('searchbox', { name: 'Filter Expenses' });
    fireEvent.change(input, { target: { value: 'zone 3' } });
    expect(table.getAllByRole('rowheader')).toHaveLength(1);
    expect(table.getByText('Entry 4')).toBeVisible();
    fireEvent.change(input, { target: { value: 'missing' } });
    expect(screen.getByText('No matching rows')).toBeVisible();
    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();
  });

  it('follows named and implicit steps and never interprets diagram text as HTML', () => {
    const rows = [
      { label: 'Start', value: 'Finish', detail: 'Prepare' },
      { label: 'Skip', value: '', detail: 'Optional' },
      { label: 'Finish', value: '', detail: '<img src="image.png" />' },
    ];
    const view = render(block('diagram', rows));
    const start = screen.getAllByRole('listitem')[0];
    fireEvent.click(within(start).getByRole('button', { name: 'Finish' }));
    expect(screen.getByRole('button', { name: 'Finish' })).toHaveFocus();
    expect(screen.getByText(rows[2].detail)).toBeVisible();
    expect(view.container.querySelector('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(screen.getByText('Optional')).toBeVisible();
    expect(within(screen.getAllByRole('listitem')[1]).getByRole('button', { name: 'Finish' })).toBeVisible();
  });

  it('reveals timeline details and updates a labeled progress meter and metric', () => {
    const view = render(block('timeline'));
    fireEvent.click(screen.getByRole('button', { name: /Travel/ }));
    expect(screen.getByText('Train and taxi')).toBeVisible();
    view.rerender(block('progress', [], '42'));
    expect(screen.getByRole('progressbar', { name: 'Expenses' })).toHaveAttribute('value', '42');
    view.rerender(block('progress', [], '53'));
    expect(screen.getByText('53%')).toBeVisible();
    view.rerender(block('metric', [], '13000'));
    expect(screen.getByText('13,000')).toBeVisible();
  });
});
