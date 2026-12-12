import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import WorkflowsPage from './WorkflowsPage';

const services = vi.hoisted(() => ({
  workflowsService: { listPage: vi.fn(), get: vi.fn(), versions: vi.fn(), capabilities: vi.fn() },
}));
vi.mock('../../hooks/useServices', () => ({ useServices: () => services }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ currentUser: { id: 'owner' } }) }));
vi.mock('../../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [{ id: 'demo', name: 'Demo' }], loading: false, error: '' }),
}));

it('clears the name and project when a new workflow is cancelled', async () => {
  services.workflowsService.listPage.mockResolvedValue({ workflows: [], nextCursor: null });
  const user = userEvent.setup();
  render(
    <MemoryRouter>
      <WorkflowsPage />
    </MemoryRouter>,
  );

  const open = screen.getByRole('button', { name: 'New workflow' });
  await user.click(open);
  await user.type(screen.getByLabelText('Workflow name'), 'Discarded draft');
  await user.selectOptions(screen.getByRole('combobox'), 'demo');
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await user.click(open);

  expect(screen.getByLabelText('Workflow name')).toHaveValue('');
  expect(screen.getByRole('combobox')).toHaveValue('');
  expect(screen.getByRole('button', { name: 'Create workflow' })).toBeDisabled();
});

it('searches the entire library and starts a new cursor for every status or search change', async () => {
  const { listPage } = services.workflowsService;
  const user = userEvent.setup();
  const makeRecord = (id: string, name: string) => ({
    id,
    name,
    status: 'active',
    draft: { nodes: [] },
    updatedAt: '2026-01-01T00:00:00Z',
  });
  listPage.mockImplementation(async ({ cursor, search, status }) => {
    if (status === 'archived') return { workflows: [], nextCursor: null };
    if (search === 'Overnight') return { workflows: [makeRecord('remote', 'Overnight review')], nextCursor: null };
    if (cursor) return { workflows: [makeRecord('second', 'Afternoon review')], nextCursor: 'remaining' };
    return { workflows: [makeRecord('first', 'Morning review')], nextCursor: 'next' };
  });

  render(
    <MemoryRouter>
      <WorkflowsPage />
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { name: 'Morning review' });
  await user.click(screen.getByRole('button', { name: 'Load more workflows' }));
  await screen.findByRole('heading', { name: 'Afternoon review' });
  await user.type(screen.getByRole('searchbox', { name: 'Search workflows' }), 'Overnight');
  await screen.findByRole('heading', { name: 'Overnight review' });
  expect(listPage.mock.calls.at(-1)?.[0]).toMatchObject({ cursor: undefined, status: 'active', search: 'Overnight' });
  expect(screen.queryByRole('heading', { name: 'Morning review' })).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Archived' }));
  await screen.findByRole('heading', { name: 'No matching workflows' });
  expect(listPage.mock.calls.at(-1)?.[0]).toMatchObject({ cursor: undefined, status: 'archived', search: 'Overnight' });
});

it('opens a filtered library link and preserves the search when returning from a workflow', async () => {
  const user = userEvent.setup();
  const { listPage } = services.workflowsService;
  listPage.mockResolvedValue({
    workflows: [{ id: 'release', name: 'Release pipeline', draft: { nodes: [] }, status: 'active', updatedAt: 0 }],
    nextCursor: null,
  });

  services.workflowsService.get.mockRejectedValue(new Error('Offline'));

  render(
    <MemoryRouter initialEntries={['/workflows?search=37-step&status=all']}>
      <Routes>
        <Route path="/workflows" element={<WorkflowsPage />} />
        <Route path="/workflows/:workflowId" element={<WorkflowsPage />} />
      </Routes>
    </MemoryRouter>,
  );

  await user.click(await screen.findByRole('link', { name: /Release pipeline/ }));
  await user.click(await screen.findByRole('link', { name: '← Workflows' }));
  expect(screen.getByRole('searchbox')).toHaveValue('37-step');
  expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
  expect(listPage.mock.calls.at(-1)?.[0]).toMatchObject({ search: '37-step', status: undefined });
});

it('renders the draft connections and summarizes large workflows without mounting a second canvas', async () => {
  const draft = {
    entry: 'review',
    nodes: [{ id: 'review', kind: 'decision' }, { id: 'done', kind: 'output' }],
    edges: [{ id: 'yes', from: 'review', to: 'done' }],
  };
  const large = {
    entry: '0',
    nodes: Array.from({ length: 256 }, (_, i) => ({ id: String(i), kind: 'transform' })),
    edges: [],
  };
  services.workflowsService.listPage.mockResolvedValue({
    workflows: [
      { id: 'a', name: 'Review', draft, status: 'active', updatedAt: 0 },
      { id: 'b', name: 'Regional', draft: large, status: 'active', updatedAt: 0 },
    ],
  });

  render(
    <MemoryRouter>
      <WorkflowsPage />
    </MemoryRouter>,
  );

  const review = await screen.findByRole('link', { name: /Review/ });
  expect(review.querySelectorAll('.wf-miniature > path')).toHaveLength(1);
  expect(review.querySelectorAll('.wf-miniature > g')).toHaveLength(2);

  const regional = screen.getByRole('link', { name: /Regional/ });
  expect(regional).toHaveTextContent('256 steps');
  expect(regional.querySelector('.wf-miniature')).toBeNull();
  expect(regional.querySelector('.wf-mix')).toHaveTextContent('256');
});
