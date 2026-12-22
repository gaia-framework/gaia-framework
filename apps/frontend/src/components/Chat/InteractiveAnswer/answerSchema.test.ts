import { describe, expect, it } from 'vitest';
import { displayValue, parseAnswer } from './answerSchema';
import { parseComposition } from './composition';

const item = { label: 'Stop', value: '', detail: '' };
const node = { id: 'stop', parent: '', kind: 'checklist', label: 'Plan', value: '', items: [item] };
const section = { kind: 'checklist', heading: 'Plan', items: [item, item] };

// A length check must reject an oversized list without reading any elements.
function unreadable(length: number) {
  return Object.defineProperty(new Array(length), 0, {
    get() {
      throw new Error('Unexpected traversal');
    },
  });
}

describe('interactive answer preflight', () => {
  it('bounds both levels of each format before Zod traverses them', () => {
    const legacy = { version: 1, title: 'Trip' };
    const current = { version: 2, title: 'Trip' };
    for (const value of [
      { ...legacy, sections: unreadable(5) },
      { ...legacy, sections: [{ ...section, items: unreadable(9) }] },
      { ...current, nodes: unreadable(49) },
      { ...current, nodes: [{ ...node, items: unreadable(17) }] },
      { ...current, nodes: [node], sections: unreadable(5) },
      { ...legacy, sections: [section], nodes: unreadable(49) },
    ]) {
      expect(parseComposition({ value })).toBeUndefined();
      expect(parseAnswer({ value })).toBeUndefined();
    }
  });

  it('accepts both formats at their limits and rejects aggregate excess before parsing', () => {
    const sections = Array.from({ length: 4 }, () => ({ ...section, items: Array(6).fill(item) }));
    const legacy = { value: { version: 1, title: 'Trip', sections } };
    expect(parseAnswer(legacy)).toEqual(legacy.value);
    sections[3].items = unreadable(7);
    expect(parseAnswer(legacy)).toBeUndefined();

    const nodes = Array.from({ length: 48 }, (_, i) => ({
      ...node, id: 'stop' + i, items: Array(i < 34 ? 3 : 2).fill(item),
    }));
    const current = { value: { version: 2, title: 'Trip', nodes } };
    expect(parseComposition(current)).toEqual(current.value);
    const update = { ...current.value, revises: 'previous' };
    expect(displayValue({ value: update })).toBe(update);
    nodes[47].items = unreadable(3);
    expect(parseComposition(current)).toBeUndefined();
  });

  it('rejects excessive strings, nested bindings, actions and sparse records at the boundary', () => {
    for (const invalid of [
      { ...node, label: 'x'.repeat(701) },
      { ...node, value: { '@path': '/private' } },
      { ...node, items: [{ ...item, value: { '@call': 'submit' } }] },
      { ...node, items: new Array(1) },
      { ...node, another: 'unexpected' },
    ]) {
      expect(displayValue({ value: { version: 2, title: 'Trip', nodes: [invalid] } })).toBeUndefined();
    }
  });
});
