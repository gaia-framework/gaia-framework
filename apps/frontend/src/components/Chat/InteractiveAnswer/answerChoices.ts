import type { Answer } from './answerSchema';
import { sliderSettings, type Block, type Composition, type Inputs } from './composition';

type Choice = Pick<Block, 'id' | 'kind' | 'label' | 'items' | 'value'>;
export type Selections = Record<string, string>;

export function choiceControls(answer: Answer | Composition): Choice[] {
  if (answer.version === 2) {
    return answer.nodes.filter(node => ['checkbox', 'slider', 'options', 'select', 'checklist'].includes(node.kind));
  }

  return answer.sections.flatMap((section, index) => section.kind === 'checklist'
    ? [{ ...section, kind: 'checklist' as const, id: 'section' + index, label: section.heading, value: '' }] : []);
}

function decode(control: Choice, stored: string) {
  switch (control.kind) {
    case 'slider': {
      const { min, max, step } = sliderSettings(control.value);
      const num = Number(stored);
      const ticks = (num - min) / step;
      if (Number.isFinite(num) && String(num) === stored && num >= min && num <= max
        && Number.isFinite(ticks) && Math.abs(ticks - Math.round(ticks)) <= 1e-7) return stored;
      break;
    }
    case 'checkbox':
      if (stored === 'true' || stored === 'false') return stored;
      break;
    case 'checklist':
      if (stored.length === control.items.length && /^[01]+$/.test(stored)) return stored;
      break;
    case 'options':
    case 'select':
      if (/^(?:0|[1-9]\d?)$/.test(stored)) return control.items[Number(stored)]?.value;
  }
}

export function readChoices(controls: Choice[], stored: Selections) {
  const inputs = new Map<string, string>();
  for (const control of controls) {
    const value = stored[control.id];
    if (typeof value !== 'string') continue;
    const result = decode(control, value);
    if (result !== undefined) inputs.set(control.id, result);
  }
  return inputs;
}

export function writeChoices(controls: Choice[], inputs: Inputs): Selections {
  const stored: Selections = {};
  for (const control of controls) {
    const value = inputs.get(control.id);
    if (value === undefined) continue;
    const selection = control.kind === 'options' || control.kind === 'select'
      ? String(control.items.findIndex(item => item.value === value)) : value;

    if (decode(control, selection) === value) stored[control.id] = selection;
  }
  return stored;
}

function uniqueIndex(control: Choice, label: string) {
  const matches = control.items.flatMap((item, i) => item.label === label ? [i] : []);
  return matches.length === 1 ? matches[0] : -1;
}

function compatibleSetting(earlier: Choice, control: Choice) {
  // Different models can reword a slider's caption while keeping its ID,
  // initial value, bounds and step. A checkbox still needs its original label.
  if (control.kind === 'slider' && earlier.value === control.value) return true;

  return earlier.label === control.label && earlier.value.split('|')[0] === control.value.split('|')[0];
}

// A replacement may reorder choices, change prices or redefine a control.
// Carry only explicit compatible selections. Never copy arbitrary form text.
export function carryChoices(before: Choice[], after: Choice[], previous: Inputs) {
  const inputs = new Map<string, string>();
  for (const control of after) {
    const earlier = before.find(node => node.id === control.id && node.kind === control.kind);
    if (!earlier) continue;
    const selected = previous.get(earlier.id);
    if (selected === undefined) continue;

    if (control.kind === 'checklist') {
      const checked = control.items.map(({ label }) =>
        uniqueIndex(control, label) >= 0 && selected[uniqueIndex(earlier, label)] === '1' ? '1' : '0');
      if (checked.includes('1')) inputs.set(control.id, checked.join(''));
    } else if (control.kind === 'select' || control.kind === 'options') {
      const label = earlier.items.find(item => item.value === selected)?.label;
      if (!label || uniqueIndex(earlier, label) < 0) continue;
      const choice = control.items[uniqueIndex(control, label)];
      if (choice) inputs.set(control.id, choice.value);
    } else if (compatibleSetting(earlier, control) && decode(control, selected) !== undefined) {
      inputs.set(control.id, selected);
    }
  }
  return inputs;
}
