import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { resolveRunToolNames } from '../../../utils/runTools';
import { ComputerToolsHint } from './ComputerToolsHint';

it('hints only for a selected Computer with explicitly absent workspace tools and respects assistant allowlists', () => {
  const preferences = Object.freeze({ workspace_run_start: false, web_search: true });
  const view = render(<ComputerToolsHint computerId="selected" toolNames={resolveRunToolNames(undefined, preferences)} />);
  expect(screen.getByRole('link', { name: 'Settings → Tools' })).toHaveAttribute('href', '#settings/tools');
  expect(screen.getByRole('status')).toHaveTextContent('Workspace tools are off for this chat.');
  view.rerender(<ComputerToolsHint computerId="selected" toolNames={[]} />);
  expect(screen.getByRole('link', { name: 'Settings → Tools' })).toBeInTheDocument();
  view.rerender(<ComputerToolsHint computerId="selected" toolNames={undefined} />);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  view.rerender(<ComputerToolsHint computerId="selected" toolNames={['workspace_run_start']} />);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  view.rerender(<ComputerToolsHint computerId="" toolNames={[]} />);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  const assistant = { tools: [] };
  view.rerender(<ComputerToolsHint computerId="selected" toolNames={resolveRunToolNames(assistant, preferences)} assistant={assistant} />);
  expect(screen.getByRole('status')).toHaveTextContent('This assistant has no workspace tools.');
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  view.rerender(<ComputerToolsHint computerId="selected" toolNames={resolveRunToolNames({}, preferences)} assistant={{}} />);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(preferences).toEqual({ workspace_run_start: false, web_search: true });
});
