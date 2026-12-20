import { StrictMode } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import InteractiveAnswer from './InteractiveAnswer';
import { calculate } from './calculation';
import { parseComposition, resolveBlocks, type Block } from './composition';

const block = (id: string, kind: Block['kind'], label: string, value = '', parent = '', items: Block['items'] = []) =>
  ({ id, kind, label, value, parent, items });
const item = (label: string, value: string, detail = '') => ({ label, value, detail });
const budget = [
  block('trip', 'tabs', 'Vacation'),
  block('first', 'column', 'Budget', '', 'trip'),
  block('hotel', 'options', 'Stay', '100', 'first', [item('Inn', '100'), item('Resort', '160')]),
  block('extra', 'slider', 'Upgrade', '0|0|100|10', 'first'),
  block('total', 'metric', 'Cost', '=4*({hotel}+{extra})', 'first'),
  block('money', 'metric', 'Left', '=3000-{total}-1500', 'first'),
  block('chart', 'pie', 'Expenses', 'USD', 'first', [item('Hotel', '={total}'), item('Flight', '1500')]),
  block('days', 'accordion', 'Days', '', 'trip', [item('Monday', 'Visit the park.')]),
];

function present(nodes: Block[]) {
  return <StrictMode><InteractiveAnswer invocation="composed"
    result={{ value: { version: 2, title: 'Trip', nodes } }} /></StrictMode>;
}

describe('composed answers', () => {
  it('uses the compact row only when every cell is a figure', async () => {
    const { container } = render(present([
      block('summary', 'row', ''),
      block('total', 'metric', 'Trip estimate', '2200', 'summary'),
      block('remaining', 'metric', 'Remaining cash', '800', 'summary'),
      block('controls', 'row', ''),
      block('extra', 'slider', 'Upgrade', '0|0|100|10', 'controls'),
      block('price', 'metric', 'Cost', '=2200+{extra}', 'controls'),
    ]));

    expect(await screen.findByRole('slider', { name: 'Upgrade' }, { timeout: 15000 })).toBeVisible();
    const figures = container.querySelectorAll('.compose-figures');
    expect(figures).toHaveLength(1);
    expect(figures[0]).toHaveTextContent('Trip estimate');
    expect(figures[0]).toHaveTextContent('Remaining cash');
  }, 25000);

  it('binds controls, metrics and chart points, keeping focus, selection and state as sections arrive', async () => {
    const view = render(present(budget));
    const slider = await screen.findByRole('slider', { name: 'Upgrade' }, { timeout: 15000 });
    fireEvent.click(screen.getByRole('radio', { name: /Resort/ }));
    slider.focus();
    fireEvent.change(slider, { target: { value: '30' } });
    expect(slider).toHaveFocus();
    expect(screen.getByRole('region', { name: 'Cost' })).toHaveTextContent('760');
    expect(screen.getByRole('region', { name: 'Left' })).toHaveTextContent('740');
    expect(within(screen.getByRole('region', { name: 'Expenses' })).getByText(/760/, { selector: 'strong' })).toBeVisible();
    const tab = screen.getByRole('tab', { name: 'Budget' });
    fireEvent.keyDown(tab, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Days' })).toHaveFocus();
    fireEvent.click(screen.getByText('Monday'));
    expect(screen.getByText('Visit the park.')).toBeVisible();
    view.rerender(present([...budget, block('more', 'text', '', 'New section')]));
    expect(await screen.findByText('New section')).toBeVisible();
    expect(screen.getByText('Visit the park.')).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: 'Budget' }));
    expect(screen.getByRole('slider')).toHaveValue('30');
    expect(screen.getByRole('radio', { name: /Resort/ })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Text view' }));
    expect(screen.getByText('740', { selector: 'p' })).toBeVisible();
    expect(screen.getByText('Selected ·', { selector: 'strong' }).parentElement).toHaveTextContent('Selected · Resort · 160');
    expect(screen.getByRole('button', { name: 'Interactive view' })).toBeVisible();
  }, 25000);

  it('recalculates the nightly rate and trip total as the lodging choice changes', async () => {
    render(present([
      block('lodgingChoice', 'options', 'Lodging', '110', '', [
        item('Capsule', '50'), item('Hotel', '110'), item('Ryokan', '180'),
      ]),
      block('foodPerDay', 'slider', 'Daily food', '60|20|120|5'),
      block('lodgingPrice', 'metric', 'Nightly rate', '={lodgingChoice}'),
      block('total', 'metric', 'Trip cost', '={lodgingPrice}*4+{foodPerDay}*5'),
    ]));

    const total = await screen.findByRole('region', { name: 'Trip cost' });
    const rate = screen.getByRole('region', { name: 'Nightly rate' });
    expect(total).toHaveTextContent('740');

    fireEvent.click(screen.getByRole('radio', { name: /Capsule/ }));
    expect(rate).toHaveTextContent('50');
    expect(total).toHaveTextContent('500');

    fireEvent.click(screen.getByRole('radio', { name: /Ryokan/ }));
    expect(rate).toHaveTextContent('180');
    expect(total).toHaveTextContent(/1,?020/);
  });

  it('shows the current status of each task in text view and retains it on return', async () => {
    render(present([
      block('gear', 'checklist', 'Pack', '', '', [item('Charger', ''), item('Adapter', '')]),
      block('train', 'checkbox', 'Rail pass', 'true'),
    ]));

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Adapter' }));
    fireEvent.click(screen.getByRole('button', { name: 'Text view' }));
    expect(screen.getByText('To do · Charger')).toBeVisible();
    expect(screen.getByText('Done · Adapter')).toBeVisible();
    expect(screen.getByText('Checked', { selector: 'p' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Interactive view' }));
    expect(screen.getByRole('checkbox', { name: 'Adapter' })).toBeChecked();
  });

  it('uses inert Markdown, dates, selections and local text without executing expressions from inputs', async () => {
    const { container } = render(present([
      block('name', 'input', 'Trip name'),
      block('start', 'date', 'Start'),
      block('carry', 'checkbox', 'Carry on', 'false'),
      block('choice', 'select', 'Time', '', '', [item('A', '8'), item('B', '9')]),
      block('note', 'markdown', '', '**{name}** {start} at {choice} [unsafe](https://invalid.example)'),
      block('cost', 'metric', 'Bag fee', '=35*(1-{carry})'),
    ]));
    const field = await screen.findByRole('textbox', { name: 'Trip name' });
    fireEvent.change(field, { target: { value: '{choice}' } });
    fireEvent.change(screen.getByLabelText('Start'), { target: { value: '2027-12-01' } });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Carry on' }));
    expect(screen.getByRole('region', { name: 'Bag fee' })).toHaveTextContent('0');
    expect(container).toHaveTextContent('{choice} 2027-12-01 at 9');
    expect(container.querySelector('a,script,img,iframe')).toBeNull();
  });

  it('renders the contents of nested cards and binds a sibling table filter', async () => {
    render(present([
      block('days', 'accordion', 'Daily plans'),
      block('one', 'card', 'First day', 'See the gardens', 'days'),
      block('two', 'card', 'Second day', 'Walk by the river', 'days'),
      block('table_filter', 'input', 'Filter by name or season'),
      block('table', 'table', 'Plan', 'Name|Days|Cost|Season', '', [
        item('Tomato', '60', '$5 | Summer'), item('Carrot', '70', '$4 | Spring'),
      ]),
    ]));
    fireEvent.click(await screen.findByText('First day'));
    expect(screen.getByText('See the gardens')).toBeVisible();
    expect(screen.getByRole('columnheader', { name: 'Season' })).toBeVisible();
    const search = screen.getByRole('textbox', { name: 'Filter by name or season' });
    fireEvent.change(search, { target: { value: 'Summer' } });
    expect(screen.getByRole('rowheader')).toHaveTextContent('Tomato');
    fireEvent.change(search, { target: { value: '' } });
    expect(screen.getAllByRole('rowheader')).toHaveLength(2);
  });

  it('checks the step count of saved sliders before creating a control', () => {
    function parseSlider(value: string) {
      return parseComposition({ value: { version: 2, title: 'Scale', nodes: [block('a', 'slider', 'Scale', value)] } });
    }
    expect(parseSlider('0.3|0.2|0.3|0.1')).toBeDefined();
    expect(parseSlider('0|0|1|0.000001')).toBeDefined();
    expect(parseSlider('0|0|1|2')).toBeUndefined();
    expect(parseSlider('0|0|1|0.0000001')).toBeUndefined();
    expect(parseSlider('0|0|1|0.' + '0'.repeat(310) + '1')).toBeUndefined();
  });

  it('rejects unavailable results, invalid trees, raw operations, and invalid calculations', () => {
    const value = { version: 2, title: 'Plan', nodes: budget };
    for (const nodes of [
      [...budget, budget[0]], [block('constructor', 'input', 'Unsafe')], [block('a', 'slider', 'Scale', '9|1|3|1')],
      [block('a', 'text', '', '', 'next')], [block('a', 'quiz', 'Empty')],
      [{ ...budget[0], action: 'submit' }], [{ ...budget[0], kind: 'script' }],
    ]) expect(parseComposition({ value: { ...value, nodes } })).toBeUndefined();
    expect(parseComposition({ value, redactions: ['hidden'] })).toBeUndefined();
    expect(parseComposition({ value, collapsed: ['hidden'] })).toBeUndefined();
    for (const source of ['{a}', '1 / 0', '(1+2', '1.2.3', 'Math.random()', '1+'.repeat(200) + '1']) {
      expect(() => calculate(source, () => '1 + 200')).toThrow();
    }
    expect(calculate('-(2 + 3) * .5 + {a}', () => '4')).toBe(1.5);
    expect(resolveBlocks({ version: 2, title: 'Empty', nodes: [
      block('a', 'metric', 'A', '={b}'), block('b', 'metric', 'B', '={a}'),
    ] }, new Map())[0].value).toBe('—');
  });

  it('keeps full precision between calculations and projects boolean chart values as numbers', () => {
    const blocks = resolveBlocks({ version: 2, title: 'Math', nodes: [
      block('rate', 'metric', 'Factor', '=1/30000'),
      block('sum', 'metric', 'Total', '={rate}*30000'),
      block('count', 'checkbox', 'Count', 'true'),
      block('bars', 'bars', 'Included', '', '', [item('Task', '{count}')]),
    ] }, new Map());
    expect(blocks[1].value).toBe('1');
    expect(blocks[3].items[0].value).toBe('1');
  });
});
