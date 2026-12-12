import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { WorkflowTemplate } from '@gaia-framework/browser-sdk';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowTemplateImport } from './WorkflowTemplates';
import { readTemplate, templateBindings, templateBlob, templateFileLimit } from './workflowTemplateFile';

const services = vi.hoisted(() => ({
  workflowsService: { importTemplate: vi.fn() },
}));
vi.mock('../../hooks/useServices', () => ({ useServices: () => services }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [{ id: 'demo', name: 'Demo' }], loading: false, error: '' }),
}));

const template: WorkflowTemplate = {
  format: 'gaia.workflow.template',
  formatVersion: 1,
  name: 'Regional summary',
  definition: {
    schemaVersion: 1,
    entry: 'done',
    nodes: [{ id: 'done', kind: 'output', value: { literal: null } }],
    edges: [],
  },
  slots: [{ id: 'slot-1', label: 'done · value.literal', type: 'json', path: ['nodes', '0', 'value', 'literal'] }],
};

function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

describe('workflow template exchange', () => {
  it('previews the exported JSON and imports only the new local bindings into a draft', async () => {
    const opened = vi.fn();
    const user = userEvent.setup();
    const blob = templateBlob(template);
    const file = new File([blob], 'summary.workflow.json', { type: blob.type });
    Object.defineProperty(file, 'text', { value: () => blobText(file) });
    services.workflowsService.importTemplate.mockResolvedValue({ id: 'new-draft' });
    render(<WorkflowTemplateImport close={vi.fn()} opened={opened} />);

    fireEvent.change(screen.getByLabelText('Template file'), { target: { files: [file] } });
    await screen.findByRole('heading', { name: template.name });
    expect(services.workflowsService.importTemplate).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByLabelText('Project (optional)'), 'demo');
    const literal = screen.getByLabelText('done · value.literal (JSON)');
    fireEvent.change(literal, { target: { value: 'Not JSON' } });
    await user.click(screen.getByRole('button', { name: 'Create draft' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a JSON value');
    expect(services.workflowsService.importTemplate).not.toHaveBeenCalled();

    fireEvent.change(literal, { target: { value: '{"stock": 5}' } });
    await user.click(screen.getByRole('button', { name: 'Create draft' }));
    await waitFor(() => expect(opened).toHaveBeenCalledWith('new-draft'));
    expect(services.workflowsService.importTemplate).toHaveBeenCalledWith({
      name: template.name,
      template,
      bindings: { 'slot-1': { stock: 5 } },
      projectId: 'demo',
    });
  });

  it('keeps malformed or unsupported JSON out of the preview and clears the previous values on Back', async () => {
    const user = userEvent.setup();
    render(<WorkflowTemplateImport close={vi.fn()} opened={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /Paste JSON/ }));
    const text = screen.getByLabelText('Template JSON');
    const preview = screen.getByRole('button', { name: 'Preview template' });
    fireEvent.change(text, { target: { value: '{"invalid":' } });
    await user.click(preview);
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid JSON');
    fireEvent.change(text, { target: { value: JSON.stringify({ ...template, formatVersion: 2 }) } });
    await user.click(preview);
    expect(screen.getByRole('alert')).toHaveTextContent('version 1');
    expect(screen.queryByRole('button', { name: 'Create draft' })).toBeNull();

    fireEvent.change(text, { target: { value: JSON.stringify(template) } });
    await user.click(preview);
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('button', { name: /Use review template/ }));
    expect(screen.getByLabelText('Review · prompt')).toHaveValue('');
    expect(screen.getByLabelText('New workflow name')).toHaveValue('Review an input');
  });

  it('rejects numeric overflow in template JSON and replacements before it can become null', () => {
    const raw = JSON.stringify(template).replace('"literal":null', '"literal":1e309');
    expect(() => readTemplate(raw)).toThrow('Invalid JSON');
    expect(() => templateBindings(template, { 'slot-1': '{"items":[1e309]}' })).toThrow('finite numbers');
    expect(templateBindings(template, { 'slot-1': 'null' })).toEqual({ 'slot-1': null });
  });

  it('requires child workflow and version slots in the same branch before previewing', () => {
    const path = ['nodes', '0', 'branches', '0'];
    const id = { id: 'slot-1', type: 'string', label: 'Child', path: [...path, 'workflowId'] };
    const version = { id: 'slot-2', type: 'number', label: 'Version', path: [...path, 'version'] };
    const draft = (slots: unknown[]) => readTemplate(JSON.stringify({ ...template, slots }));

    expect(() => draft([id])).toThrow('published version');
    expect(() => draft([id, { ...version, path: ['nodes', '0', 'branches', '1', 'version'] }])).toThrow('published version');
    expect(draft([id, version]).slots).toEqual([id, version]);
  });

  it('accepts a BOM and whitespace, rejects oversize files and invalid slot IDs before rendering', () => {
    expect(readTemplate('\uFEFF' + JSON.stringify(template))).toEqual(template);
    expect(() => readTemplate(' '.repeat(templateFileLimit + 1))).toThrow('2 MiB');
    const slots = [{ ...template.slots[0], id: 'constructor' }];
    expect(() => readTemplate(JSON.stringify({ ...template, slots }))).toThrow('version 1');
    const definition = { ...template.definition, nodes: [null] };
    expect(() => readTemplate(JSON.stringify({ ...template, definition }))).toThrow('version 1');
  });
});
