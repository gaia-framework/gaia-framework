import { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { WorkflowChildCatalog, WorkflowChildPicker } from './WorkflowChildPicker';

const api = vi.hoisted(() => ({ listPage: vi.fn(), get: vi.fn(), versions: vi.fn() }));
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({ workflowsService: api }) }));
const parent = { id: 'parent', projectId: null };

it('keeps a saved pin, searches past the first page, and ignores stale version lookups', async () => {
  const user = userEvent.setup();
  const child = (id: string, name = id) => ({ id, name, projectId: null, status: 'active', publishedVersion: 3 });
  api.listPage.mockImplementation(async ({ cursor, search }) =>
    search || cursor
      ? { workflows: [child('other', 'Evening review')], nextCursor: null }
      : {
          workflows: [
            child('parent'),
            child('first'),
            { ...child('project'), projectId: 'outside' },
            { ...child('draft'), publishedVersion: null },
            { ...child('old'), status: 'archived' },
          ],
          nextCursor: 'next',
        },
  );
  let resolveSaved!: (versions: { version: number }[]) => void;
  api.get.mockImplementation(async (id) => child(id));
  api.versions.mockImplementation((id) =>
    id === 'saved'
      ? new Promise((resolve) => {
          resolveSaved = resolve;
        })
      : Promise.resolve([{ version: 3 }, { version: 2 }]),
  );
  const change = vi.fn();
  function Editor() {
    const [pin, setPin] = useState({ id: 'saved', version: 1 });
    return (
      <WorkflowChildCatalog parent={parent}>
        <WorkflowChildPicker
          workflowId={pin.id}
          version={pin.version}
          change={(id, version) => {
            change(id, version);
            setPin({ id, version });
          }}
        />
      </WorkflowChildCatalog>
    );
  }
  render(<Editor />);
  await screen.findByRole('option', { name: 'first' });
  expect(screen.queryByRole('option', { name: /^(parent|project|draft|old)$/ })).toBeNull();
  const workflow = screen.getByLabelText('Child workflow');
  const version = screen.getByLabelText('Pinned version');
  expect(workflow).toHaveValue('saved');
  expect(version).toHaveValue('1');
  expect(change).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: 'Load more child workflows' }));
  await user.selectOptions(workflow, 'other');
  await waitFor(() => expect(version).toBeEnabled());
  await user.selectOptions(version, '2');
  resolveSaved([{ version: 1 }]);
  await user.type(screen.getByLabelText('Find child workflows'), 'Evening');
  await waitFor(() =>
    expect(api.listPage).toHaveBeenCalledWith(
      expect.objectContaining({ search: 'Evening', cursor: undefined }),
      expect.anything(),
    ),
  );
  expect(workflow).toHaveValue('other');
  expect(version).toHaveValue('2');
  expect(change.mock.calls).toEqual([
    ['other', 3],
    ['other', 2],
  ]);
});
