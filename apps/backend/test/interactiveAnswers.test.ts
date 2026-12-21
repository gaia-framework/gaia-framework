import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfigServiceFromFiles, ToolExecutionFailure } from '@gaia-framework/backend-core';
import { load } from 'js-yaml';
import { interactiveAnswerTools } from '../src/interactiveAnswers.js';

const item = { label: 'Forest', value: '40', detail: 'Shady' };
const base = { id: 'plan', parent: '', kind: 'card', label: 'Route', value: '', items: [] };
const answer = { title: 'Trail plan', nodes: [base] };
const amount = { ...base, id: 'rate', kind: 'slider', label: 'Daily cost', value: '40|0|100|5' };
const metric = { ...base, id: 'cost', kind: 'metric', label: 'Total · USD', value: '=5*{rate}' };

function present(input: unknown) {
  return interactiveAnswerTools()[0].functions[0].handler(input, 'test-user');
}

function reject(input: unknown) {
  assert.throws(() => present(input), (error: unknown) => error instanceof ToolExecutionFailure
    && error.code === 'invalid_tool_arguments' && error.outcome === 'not_executed' && !error.retryable);
}

describe('interactive answers', () => {
  it('offers the tool by default and lets administrators disable it in YAML', () => {
    const initial = process.env.GAIA_A2UI_PREVIEW;
    const basePath = mkdtempSync(join(tmpdir(), 'gaia-interactive-answers-'));
    const enabled = () => createConfigServiceFromFiles({ basePath, argv: [], cache: false })
      .getBoolean('tools.capabilities.interactiveAnswers.enabled');

    try {
      // Load the shipped tool defaults independently of deployment credentials.
      const { tools } = load(readFileSync(new URL('../config.yaml', import.meta.url), 'utf8')) as { tools: unknown };
      writeFileSync(join(basePath, 'config.yaml'), JSON.stringify({ tools }));

      delete process.env.GAIA_A2UI_PREVIEW;
      assert.equal(enabled(), true);

      process.env.GAIA_A2UI_PREVIEW = 'false';
      assert.equal(enabled(), false);
      assert.equal(interactiveAnswerTools().length, 1);

      process.env.GAIA_A2UI_PREVIEW = 'true';
      writeFileSync(join(basePath, 'config.local.yaml'), [
        'tools:',
        '  capabilities:',
        '    interactiveAnswers:',
        '      enabled: false',
      ].join('\n'));
      assert.equal(enabled(), false);
    } finally {
      if (initial === undefined) delete process.env.GAIA_A2UI_PREVIEW;
      else process.env.GAIA_A2UI_PREVIEW = initial;
      rmSync(basePath, { recursive: true, force: true });
    }
  });

  it('registers one function for explicit selection without overriding the capability setting', () => {
    const tools = interactiveAnswerTools();
    assert.equal(tools.length, 1);
    assert.equal(tools[0].id, 'interactiveAnswers');
    assert.equal(tools[0].isEnabled, undefined);
    assert.equal(tools[0].requiresExplicitSelection, true);
    assert.deepEqual(tools[0].functions.map(fn => fn.schema.name), ['present_ui']);
  });

  it('can revise only the preceding answer without a model-provided target', () => {
    assert.deepEqual(present({ ...answer, revises: 'previous' }), { version: 2, ...answer, revises: 'previous' });
    reject({ ...answer, revises: 'some-other-message' });
  });

  it('declares every field required and disallows extra properties at each level', () => {
    const { parameters } = interactiveAnswerTools()[0].functions[0].schema;
    const node = parameters?.properties.nodes.items;
    const row = node?.properties?.items.items;
    for (const schema of [parameters, node, row]) {
      assert.ok(schema?.properties);
      assert.ok('additionalProperties' in schema && schema.additionalProperties === false);
      assert.deepEqual(schema.required, Object.keys(schema.properties));
    }
  });

  it('returns only the versioned graph, normalizes root parents and supplies choice defaults', () => {
    const nodes = [
      { ...base, parent: 'root' },
      { ...amount, parent: base.id },
      { ...base, id: 'fees', kind: 'options', items: [item, { ...item, label: 'Lake', value: '0' }] },
      { ...metric, value: '= 5 * ({rate} + .50) + {fees}' },
      { ...base, id: 'summary', kind: 'text', value: 'Stay: {cost} USD' },
      { ...base, id: 'chart', kind: 'bars', value: 'USD', items: [{ ...item, value: '={cost}-10' }] },
    ];
    const input = structuredClone({ title: ' Trail plan ', nodes });
    nodes[0].parent = '';
    nodes[2].value = '40';
    assert.deepEqual(present(input), { version: 2, title: 'Trail plan', nodes });
    assert.equal(input.nodes[2].value, '');
  });

  it('renames an explicit root container and redirects children without shadowing existing IDs', () => {
    const root = { ...base, id: 'root', kind: 'tabs' };
    const section = { ...base, id: 'root_1', parent: 'root', kind: 'accordion', items: [item] };
    const input = { ...answer, nodes: [root, section] };
    assert.deepEqual(present(input), {
      version: 2, title: answer.title, nodes: [{ ...root, id: 'root_2' }, { ...section, parent: 'root_2' }],
    });
    assert.equal(input.nodes[1].parent, 'root');
    for (const nodes of [[root, root], [section, root], [root, { ...section, parent: 'root_2' }]]) {
      reject({ ...answer, nodes });
    }
  });

  it('explains how to repair an undeclared parent without echoing model content', () => {
    const nodes = [amount, metric].map(node => ({ ...node, parent: 'missing_container' }));

    assert.throws(() => present({ ...answer, nodes }), (error: unknown) =>
      error instanceof ToolExecutionFailure && error.message.includes('Set parent to ""')
      && !error.message.includes('missing_container'));
  });

  it('supports all preview components, including connected panels and reviewed task proposals', () => {
    const type = (kind: string, value = '', items: typeof item[] = []) => ({
      ...base, id: kind + 'Block', kind, value, items,
    });
    const nodes = [
      ...['row', 'column', 'grid', 'card', 'tabs', 'accordion', 'divider', 'text', 'heading', 'icon',
        'badge', 'markdown', 'image', 'media', 'tasks', 'workflows', 'devices', 'approvals'].map(kind => type(kind)),
      ...['table', 'timeline', 'bars', 'line', 'pie', 'diagram', 'checklist', 'quiz', 'select', 'options']
        .map(kind => type(kind, ['select', 'options'].includes(kind) ? item.value : '', [item])),
      type('progress', '={cost}/4'), type('checkbox', 'true'), type('input', '4'), type('date', '2026-12-19'),
      type('button', 'create_tasks', [{ ...item, value: '' }]), amount, metric,
    ];
    assert.deepEqual(present({ ...answer, nodes }), { version: 2, title: answer.title, nodes });
  });

  it('accepts omitted empty fields and requires valid references in labels and notes', () => {
    assert.deepEqual(present({ ...answer, nodes: [{ id: 'plan', kind: 'card', label: 'Route' }] }),
      { version: 2, ...answer });
    reject({ ...answer, nodes: [{ ...base, label: 'Left {unknown}' }] });
    reject({ ...answer, nodes: [{ ...base, items: [{ ...item, detail: '{missing}' }] }] });
  });

  it('rejects malformed objects, extra fields, markup, URLs and invented connected data', () => {
    for (const input of [null, {}, { ...answer, version: 2 }, { ...answer, nodes: [] }, { ...answer, nodes: Array(1) },
      { ...answer, title: ' ' }, { ...answer, title: 'x'.repeat(91) }, { title: 'Old', sections: [] }]) reject(input);
    for (const patch of [{ kind: 'iframe' }, { action: 'run' }, { label: 'x'.repeat(141) }, { label: 'a\0b' },
      { value: 'x'.repeat(701) }, { items: null }, { kind: 'media', value: 'https://example.org' },
      { kind: 'tasks', items: [item] }, { kind: 'button', value: 'create_tasks' },
      { kind: 'button', value: 'javascript:alert(1)' }, { kind: 'markdown', value: '[go](private)' },
      { kind: 'text', value: '<img src="x">' }]) reject({ ...answer, nodes: [{ ...base, ...patch }] });
    for (const row of [null, { label: 'Incomplete' }, { ...item, onClick: 'run' }, { ...item, detail: 'www.example.org' },
      { ...item, label: 'x'.repeat(141) }, { ...item, value: 'x'.repeat(181) }, { ...item, detail: 'x'.repeat(361) }]) {
      reject({ ...answer, nodes: [{ ...base, kind: 'table', items: [row] }] });
    }
  });

  it('normalizes grouped checkboxes and a nested draft without deriving an action from an item', () => {
    const nodes = [
      { ...base, kind: 'checkbox', items: [item] },
      { ...base, id: 'more', kind: 'button', items: [{ ...item, value: 'Tell me more' }] },
    ];
    assert.deepEqual(present({ ...answer, nodes }), {
      version: 2, title: answer.title, nodes: [
        { ...nodes[0], kind: 'checklist' },
        { ...nodes[1], label: item.label, value: 'Tell me more', items: [] },
      ],
    });
    reject({ ...answer, nodes: [{ ...nodes[1], items: [{ ...item, value: 'create_tasks' }] }] });
  });

  it('requires safe unique IDs and only earlier containers as parents, with six levels at most', () => {
    for (const id of ['constructor', 'prototype', 'toString', '__proto__', 'a.b', '9bad', 'x'.repeat(41)]) {
      reject({ ...answer, nodes: [{ ...base, id }] });
    }
    for (const nodes of [[base, base], [{ ...base, parent: base.id }], [{ ...amount, parent: base.id }, base],
      [amount, { ...base, parent: amount.id }]]) reject({ ...answer, nodes });
    const levels = Array.from({ length: 7 }, (_, i) => ({ ...base, id: 'n' + i, parent: i ? 'n' + (i - 1) : '' }));
    assert.doesNotThrow(() => present({ ...answer, nodes: levels.slice(0, 6) }));
    reject({ ...answer, nodes: levels });
  });

  it('resolves unambiguous defaults without letting a label override a declared value', () => {
    const options = { ...base, kind: 'options', items: [item], value: item.label.toLowerCase() };
    assert.deepEqual(present({ ...answer, nodes: [options] }), {
      version: 2, title: answer.title, nodes: [{ ...options, value: item.value }],
    });
    reject({ ...answer, nodes: [{ ...options, items: [item, { ...item, value: '99' }] }] });
    reject({ ...answer, nodes: [{ ...options, kind: 'bars', items: [{ ...item, value: '10,20' }] }] });
  });

  it('requests a repair when a calculation copies an unused lodging choice default', () => {
    const lodging = {
      ...base, id: 'lodgingChoice', kind: 'options', label: 'Lodging', value: 'Hotel',
      items: [
        { label: 'Capsule', value: '50', detail: '' },
        { label: 'Hotel', value: '110', detail: '' },
        { label: 'Ryokan', value: '180', detail: '' },
      ],
    };
    const price = { ...metric, id: 'lodgingPrice', label: 'Nightly price', value: '=110' };
    const total = { ...metric, value: '={lodgingPrice}*4+{rate}*5' };
    const plan = (value: string) => ({ ...answer, nodes: [lodging, amount, { ...price, value }, total] });

    const needsBinding = (input: unknown, reason: RegExp) => {
      assert.throws(() => present(input), (error: unknown) => error instanceof ToolExecutionFailure
        && error.code === 'invalid_tool_arguments' && error.outcome === 'not_executed' && error.retryable
        && reason.test(error.publicMessage));
    };
    const hint = /lodgingPrice.*=\{lodgingChoice\}/;
    needsBinding(plan('=110'), hint);
    needsBinding(plan('= 110.00'), hint);
    needsBinding({ ...answer, nodes: [{ ...lodging, kind: 'select' }, amount, price, total] }, hint);
    needsBinding({
      ...answer, nodes: [lodging, { ...lodging, id: 'other' }, amount, price, total],
    }, /intended choice ID/);

    assert.doesNotThrow(() => present(plan('={lodgingChoice}')));
    assert.doesNotThrow(() => present(plan('110')));
    assert.doesNotThrow(() => present(plan('=90')));
    assert.doesNotThrow(() => present({
      ...answer, nodes: [lodging, amount, price, total, { ...base, kind: 'text', value: 'Selected: {lodgingChoice}' }],
    }));
    assert.doesNotThrow(() => present({ ...answer, nodes: [lodging, price] }));
    assert.doesNotThrow(() => present({
      ...answer, nodes: [lodging, price, { ...total, value: '={lodgingChoice}+{lodgingPrice}' }],
    }));
  });

  it('keeps currency metrics numeric and accepts singular bar charts without relaxing expression rules', () => {
    const money = { ...metric, label: 'Total', value: '={rate} USD' };
    const chart = { ...base, kind: 'bar', items: [{ ...item, value: '={cost}*4' }] };
    assert.deepEqual(present({ ...answer, nodes: [amount, money, chart] }), {
      version: 2, title: answer.title, nodes: [
        amount, { ...money, label: 'Total · USD', value: '={rate}' }, { ...chart, kind: 'bars' },
      ],
    });
    reject({ ...answer, nodes: [amount, { ...money, value: '=run({rate}) USD' }] });
    reject({ ...answer, nodes: [amount, { ...money, value: '={rate} EXTRA' }] });
  });

  it('allows a single matching slider range and rejects conflicting or malformed defaults', () => {
    const nested = { ...amount, value: '40', items: [{ ...item, value: amount.value }] };
    assert.deepEqual(present({ ...answer, nodes: [nested] }), { version: 2, title: answer.title, nodes: [amount] });
    reject({ ...answer, nodes: [{ ...nested, value: '20' }] });
    reject({ ...answer, nodes: [{ ...nested, items: [{ ...item, value: '40|0|100|0' }] }] });
  });

  it('keeps sliders within the range supported by every client', () => {
    for (const value of ['0.3|0.2|0.3|0.1', '0|0|1|0.000001', '+.5|-1|1.|.25']) {
      assert.doesNotThrow(() => present({ ...answer, nodes: [{ ...amount, value }] }));
    }
    for (const value of [
      '0|0|1|2', '0|0|1|0.0000001', '0|0|1|0.' + '0'.repeat(310) + '1',
      '0|0|1|.', '0|0|1|1e-1', '0|0|1|' + '0'.repeat(300) + 'x',
    ]) {
      reject({ ...answer, nodes: [{ ...amount, value }] });
    }
  });

  it('checks controls, required quiz answers, numeric ranges and chart expressions', () => {
    for (const value of ['1|0|10', '4|5|10|1', '2|0|10|0', '1|0|Infinity|1', '2|1|0|1']) {
      reject({ ...answer, nodes: [{ ...amount, value }] });
    }
    for (const patch of [{ kind: 'checkbox', value: 'yes' }, { kind: 'progress', value: '=-1' },
      { kind: 'progress', value: '101' }, { kind: 'quiz', items: [{ ...item, detail: '' }] },
      { kind: 'select', value: 'not listed', items: [item] }, { kind: 'options', items: [item, item] },
      { kind: 'pie', items: [{ ...item, value: '-1' }] }, { kind: 'line', items: [{ ...item, value: '5kg' }] }]) {
      reject({ ...answer, nodes: [{ ...base, ...patch }] });
    }
  });

  it('validates numeric dependencies and arithmetic without executing code or accepting cycles', () => {
    const progress = { ...base, id: 'pct', kind: 'progress' };
    for (const value of ['={unknown}', '{plan}', '={rate.constructor}', '=2/0', '=1+2)', '=Math.max(1,2)',
      '=2**5', '=alert(1)', '=1;2', '={cost}', '={rate}+{cost}', '=2.1.1', '=' + '-'.repeat(128) + '1']) {
      reject({ ...answer, nodes: [base, amount, { ...metric, value }] });
    }
    reject({ ...answer, nodes: [metric, { ...metric, id: 'rate', value: 'See {cost}' }] });
    const valid = { ...progress, value: '= -(-{cost}) / 2 + 0.5 - .5' };
    assert.doesNotThrow(() => present({ ...answer, nodes: [valid, amount, metric] }));
    reject({ ...answer, nodes: [{ ...valid, value: valid.value + '+1' }, amount, metric] });
  });

  it('caps graph size, per-node items, total items and serialized UTF-8 bytes', () => {
    const graph = (count: number, size: number, row = item) => Array.from({ length: count }, (_, i) =>
      ({ ...base, id: 'n' + i, kind: 'table', items: Array(size).fill(row) }));
    const within = [...graph(8, 16), { ...graph(1, 2)[0], id: 'end' }];
    assert.doesNotThrow(() => present({ ...answer, nodes: within }));
    reject({ ...answer, nodes: [...within, { ...graph(1, 1)[0], id: 'extra' }] });
    reject({ ...answer, nodes: graph(1, 17) });
    assert.doesNotThrow(() => present({ ...answer, nodes: graph(48, 1) }));
    reject({ ...answer, nodes: graph(49, 1) });
    const large = { ...answer, nodes: graph(2, 16, { ...item, detail: '山'.repeat(360) }) };
    assert.ok(JSON.stringify(large).length < 24 * 1024);
    reject(large);
  });
});
