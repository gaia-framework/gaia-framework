import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import WorkflowDesigner from './WorkflowDesigner';

const services = vi.hoisted(() => ({
  workflowsService: {
    get: vi.fn(),
    saveDraft: vi.fn(),
    validate: vi.fn(),
    publish: vi.fn(),
    versions: vi.fn(),
    capabilities: vi.fn(),
    start: vi.fn(),
    executionPage: vi.fn().mockResolvedValue({ executions: [], nextCursor: null }),
  },
  modelService: {},
  connectedDevicesService: {},
}));
vi.mock('../../hooks/useServices', () => ({ useServices: () => services }));

describe('workflow designer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('preserves typed arguments and existing mappings when relabeling a step or adding a nullable field', async () => {
    const user = userEvent.setup();
    const api = services.workflowsService;
    const args = {
      enabled: { literal: false },
      payload: { literal: { nested: [3, null, true] } },
      owner: { from: 'input', path: ['owner', 'id'] },
    };
    const node = {
      id: 'tool',
      kind: 'tool',
      label: 'Read inventory',
      function: { kind: 'registered', name: 'inventory' },
      arguments: args,
      retry: { maxAttempts: 2 },
    };
    const graph = { schemaVersion: 1, entry: 'tool', nodes: [node], edges: [] };
    const item = { id: 'j', name: 'Inventory', draft: graph, revision: 1, status: 'active' };
    api.get.mockResolvedValue(item);
    api.versions.mockResolvedValue([]);
    api.capabilities.mockResolvedValue({
      nodeKinds: ['tool'],
      functions: [
        {
          name: 'inventory',
          registrationId: 'inventory',
          parameters: {
            properties: { optional: { type: 'null' }, choice: { enum: [null, 'fallback'] } },
            required: ['optional', 'choice'],
          },
        },
      ],
      runtimeProfiles: [],
    });
    api.saveDraft.mockImplementation(async (_id, draft) => ({ ...item, draft, revision: 2 }));

    render(
      <MemoryRouter>
        <WorkflowDesigner id="j" />
      </MemoryRouter>,
    );
    const label = await screen.findByLabelText('Step label');
    await user.clear(label);
    await user.type(label, 'Read stock');
    await user.click(screen.getByRole('button', { name: 'Add required optional' }));
    await user.click(screen.getByRole('button', { name: 'Add required choice' }));
    await user.click(screen.getByRole('button', { name: 'Save draft' }));

    await waitFor(() =>
      expect(api.saveDraft).toHaveBeenCalledWith(
        'j',
        {
          ...graph,
          nodes: [
            {
              ...node,
              label: 'Read stock',
              arguments: { ...args, optional: { literal: null }, choice: { literal: null } },
            },
          ],
        },
        1,
      ),
    );
  });

  it('finds hidden steps by ID on the canvas without changing the draft', async () => {
    const user = userEvent.setup();
    const api = services.workflowsService;
    const nodes = Array.from({ length: 256 }, (_, i) => ({ id: 'route-' + i, label: 'Route ' + i, kind: 'output' }));
    const graph = {
      schemaVersion: 1,
      entry: 'route-0',
      nodes,
      edges: [],
      groups: [{ id: 'west', label: 'West', nodeIds: ['route-255'], collapsed: true }],
    };
    api.get.mockResolvedValue({ id: 'large', name: 'Routes', draft: graph, revision: 1, status: 'active' });
    api.versions.mockResolvedValue([]);
    api.capabilities.mockResolvedValue({ nodeKinds: ['output'], functions: [], runtimeProfiles: [] });

    render(
      <MemoryRouter initialEntries={[{ pathname: '/workflows/large', state: { librarySearch: 'search=routes&status=all' } }]}>
        <WorkflowDesigner id="large" />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('button', { name: 'Find step' }));
    const search = screen.getByRole('searchbox', { name: 'Search steps' });
    expect(search).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Show more steps' })).toBeEnabled();
    await user.type(search, 'missing');
    expect(screen.getByText('No matching steps.')).toBeVisible();
    await user.clear(search);
    await user.type(search, 'route-255{Enter}');

    expect(screen.queryByRole('dialog', { name: 'Find step' })).toBeNull();
    expect(screen.getByLabelText('Step label')).toHaveValue('Route 255');
    const found = screen.getByRole('button', { name: /Output Route 255/ });
    expect(found).toHaveAttribute('aria-pressed', 'true');
    expect(found).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled();
    expect(graph.groups[0].collapsed).toBe(true);
    expect(screen.getByRole('link', { name: '← Workflows' })).toHaveAttribute('href', '/workflows?search=routes&status=all');

    await user.click(screen.getByRole('button', { name: 'Outline' }));
    const filter = screen.getByRole('searchbox', { name: 'Find a step' });
    fireEvent.change(filter, { target: { value: 'route-255' } });
    expect(screen.getByText('1 of 256')).toBeVisible();
    expect(screen.getByRole('button', { name: /Route 255 route-255/ })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: 'Canvas' }));
    expect(screen.getByLabelText('Step label')).toHaveValue('Route 255');
  });

  it('cancels a pending connection when its source step or outcome changes', async () => {
    const user = userEvent.setup();
    const api = services.workflowsService;
    const graph = {
      schemaVersion: 1,
      entry: 'review',
      nodes: [
        { id: 'review', kind: 'decision', label: 'Review release', prompt: 'Approve?' },
        { id: 'wait', kind: 'timer', label: 'Wait briefly', delayMs: 100 },
        { id: 'done', kind: 'output', label: 'Return result' },
      ],
      edges: [],
    };
    const item = { id: 'w', name: 'Release', draft: graph, revision: 1, status: 'active' };
    api.get.mockResolvedValue(item);
    api.versions.mockResolvedValue([]);
    api.capabilities.mockResolvedValue({
      schemaVersions: [1],
      nodeKinds: ['decision', 'timer', 'output'],
      functions: [],
      runtimeProfiles: [],
    });
    api.saveDraft.mockImplementation(async (_id, draft) => ({ ...item, draft, revision: 2 }));

    render(
      <MemoryRouter>
        <WorkflowDesigner id="w" />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('button', { name: 'Connect to step' }));
    await user.selectOptions(screen.getByLabelText('Connection outcome'), 'reject');
    expect(screen.queryByRole('button', { name: 'Cancel connection' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Connect to step' }));
    await user.click(screen.getByRole('button', { name: 'Remove step' }));
    expect(screen.getByRole('button', { name: 'Connect to step' })).toHaveAttribute('aria-pressed', 'false');
    await user.click(screen.getByRole('button', { name: /Return result/ }));
    expect(screen.getByLabelText('Step label')).toHaveValue('Return result');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(api.saveDraft).toHaveBeenCalled());
    expect(api.saveDraft.mock.calls[0][1].edges).toEqual([]);
  });

  it('edits a connected graph from the keyboard outline, validates, publishes and starts the saved revision', async () => {
    const user = userEvent.setup();
    const api = services.workflowsService;
    const graph = {
      schemaVersion: 1,
      entry: 'first',
      nodes: [{ id: 'first', kind: 'timer', delayMs: 100 }],
      edges: [],
    };
    const item = { id: 'w', name: 'Short delay', draft: graph, revision: 1, publishedVersion: null, status: 'active' };
    api.get.mockResolvedValue(item);
    api.versions.mockResolvedValue([]);
    api.capabilities.mockResolvedValue({
      schemaVersions: [1],
      nodeKinds: ['timer', 'output'],
      functions: [],
      defaultProfile: 'local',
      runtimeProfiles: [{ id: 'local', engine: 'native' }],
    });
    api.saveDraft.mockImplementation(async (_id, draft) => ({ ...item, draft, revision: 2 }));
    api.validate.mockResolvedValue({ valid: true, diagnostics: [] });
    api.publish.mockImplementation(async () => {
      api.get.mockResolvedValue({ ...item, revision: 2, publishedVersion: 1 });
      api.versions.mockResolvedValue([{ id: 'v1', version: 1, definition: graph }]);
      return { version: 1, definition: graph, createdAt: '2026-01-01T00:00:00Z' };
    });
    api.start.mockResolvedValue({ id: 'execution' });
    render(
      <MemoryRouter initialEntries={['/workflows/w']}>
        <Routes>
          <Route path="/workflows/:workflowId" element={<WorkflowDesigner id="w" />} />
          <Route path="/workflow-executions/:executionId" element={<h1>Execution opened</h1>} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Short delay' });
    await user.click(screen.getByRole('button', { name: 'Outline' }));
    await user.click(screen.getByRole('button', { name: 'Expand designer' }));
    expect(screen.getByRole('dialog', { name: 'Expanded workflow designer' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Workflow outline' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Exit expanded designer' }));
    await user.selectOptions(screen.getByLabelText('Step type'), 'output');
    await user.click(screen.getByRole('button', { name: 'Add step' }));
    const label = screen.getByLabelText('Step label');
    await user.type(label, 'Return result');
    await user.click(screen.getByRole('button', { name: 'Versions' }));
    expect(screen.getByText('No published versions yet.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Publish version 1' }));
    expect(await screen.findByRole('option', { name: 'Version 1' })).toBeInTheDocument();
    await waitFor(() => expect(api.publish).toHaveBeenCalledWith('w', 2, expect.any(String)));
    const saved = api.saveDraft.mock.calls[0][1];
    expect(saved.edges[0]).toMatchObject({ from: 'first', to: saved.nodes[1].id, outcome: 'success' });
    expect(saved.nodes[1].label).toBe('Return result');
    await user.click(screen.getByRole('button', { name: 'Run workflow' }));
    await user.click(screen.getByRole('button', { name: 'Start execution' }));
    expect(await screen.findByRole('heading', { name: 'Execution opened' })).toBeInTheDocument();
    expect(api.start).toHaveBeenCalledWith('w', { version: 1, input: {} }, expect.any(String));
  });
});
