import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { WorkflowAccountField } from './WorkflowAccountField';

const service = vi.hoisted(() => ({ getGithubAppInstallations: vi.fn() }));
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({ integrationsService: service }) }));

it('accepts an explicit account for a registration with a manual resolver', async () => {
  const user = userEvent.setup();
  function Editor() {
    const [account, setAccount] = useState('');
    return (
      <WorkflowAccountField required source="manual" label="Deployment account" value={account} change={setAccount} />
    );
  }
  render(<Editor />);
  const field = screen.getByLabelText('Deployment account');
  await user.type(field, 'team-account');
  expect(field).toHaveValue('team-account');
  expect(field).toBeValid();
  expect(service.getGithubAppInstallations).not.toHaveBeenCalled();
});

it('uses the linked installation catalog and keeps an unavailable saved choice', async () => {
  service.getGithubAppInstallations.mockResolvedValue([{ id: '42', accountId: '10', accountLogin: 'Engineering' }]);
  const change = vi.fn();
  render(
    <WorkflowAccountField required source="github-installation" label="Installation" value="11" change={change} />,
  );
  await screen.findByRole('option', { name: 'Engineering' });
  expect(service.getGithubAppInstallations).toHaveBeenCalledWith('linked');
  const combo = screen.getByLabelText('Installation');
  expect(combo).toHaveValue('11');
  expect(change).not.toHaveBeenCalled();
  await userEvent.selectOptions(combo, '42');
  expect(change).toHaveBeenCalledWith('42');
});
