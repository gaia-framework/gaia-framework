import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { ServicesContext, type ServicesContextValue } from '../../../../contexts/ServicesContext';
import { CodeGitHubSettings } from './CodeGitHubSettings';

it('filters approved repositories, shows server limits and saves through the existing integration', async () => {
  const user = userEvent.setup();
  const state = {
    version: 'first', level: 'read', repositories: { 'acme/archived': 'read', 'acme/tablet': 'contribute' },
    choices: ['phone', 'tablet', 'web', 'sync'].map(name => ({
      repository: 'acme/' + name, name, maximum: 'contribute', host: name === 'web' ? 'Managed Docker' : 'Studio PC',
    })),
  };
  const githubPreferences = vi.fn().mockResolvedValue(state);
  const services = { codeService: { githubPreferences } } as unknown as ServicesContextValue;
  render(<ServicesContext.Provider value={services}><CodeGitHubSettings /></ServicesContext.Provider>);
  await user.click(await screen.findByText(/GAIA Code access/));
  await user.type(screen.getByRole('searchbox'), 'docker');
  expect(screen.queryByText('acme/phone')).not.toBeInTheDocument();
  const select = screen.getByRole('combobox', { name: /acme\/web/ }) as HTMLSelectElement;
  expect(select.querySelector('option[value=maintain]')).toBeDisabled();
  await user.selectOptions(select, 'contribute');
  await user.click(screen.getByRole('button', { name: 'Save Code access' }));
  await waitFor(() => expect(githubPreferences).toHaveBeenLastCalledWith({
    version: 'first', level: 'read', repositories: { 'acme/web': 'contribute', 'acme/tablet': 'contribute' },
  }));
  expect(await screen.findByRole('status')).toHaveTextContent('Saved');
});

it('keeps normal Assistant integrations usable when Code is disabled', () => {
  const { container } = render(<CodeGitHubSettings />);
  expect(container).toBeEmptyDOMElement();
});
