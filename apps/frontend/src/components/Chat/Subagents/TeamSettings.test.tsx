import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DelegationSettings } from '@gaia-framework/browser-sdk';
import { TeamSettings } from './TeamSettings';

const { teams, assistants } = vi.hoisted(() => ({
  teams: { client: { capabilities: vi.fn() }, pending: vi.fn(), savePreset: vi.fn() },
  assistants: { getAssistants: vi.fn() },
}));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ subagentsService: { teams }, assistantService: assistants }) }));

function Settings() {
  const [value, set] = useState<DelegationSettings>({ enabled: true });
  return <form><TeamSettings value={value} onChange={set} /><output>{JSON.stringify(value)}</output></form>;
}
const capabilities = { enabled: true, messaging: true, presets: [] };

describe('Team settings', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    assistants.getAssistants.mockResolvedValue({ assistants: [{ id: 'assistant', name: 'Data specialist' }] });
  });

  it('hides team mode for older or disabled servers without rewriting delegation', async () => {
    teams.client.capabilities.mockRejectedValueOnce({ status: 404 }).mockResolvedValueOnce({ ...capabilities, enabled: false });
    const view = render(<Settings />);
    await waitFor(() => expect(teams.client.capabilities).toHaveBeenCalledOnce());
    expect(screen.queryByText('Agent Teams')).toBeNull();
    view.unmount();
    render(<Settings />);
    await waitFor(() => expect(teams.client.capabilities).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('Agent Teams')).toBeNull();
    expect(screen.getByRole('status', { hidden: true })).toHaveTextContent('{"enabled":true}');
  });

  it('shows all delegation choices directly and respects server limits when saving fails', async () => {
    teams.client.capabilities.mockResolvedValue({ ...capabilities, messaging: false, limits: { maxTasks: 1 } });
    teams.savePreset.mockRejectedValueOnce(new Error('Offline'));
    render(<Settings />);
    fireEvent.click(await screen.findByLabelText('Off'));
    expect(screen.getByRole('status')).toHaveTextContent('{"enabled":false}');
    fireEvent.click(screen.getByLabelText('Agent Teams'));
    expect(screen.getByText(/Peer messaging is disabled/)).toBeVisible();
    fireEvent.click(screen.getByText('Create team'));
    expect(screen.getByText('Add role')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Team name'), { target: { value: 'Export' } });
    fireEvent.change(screen.getByLabelText('Role 1'), { target: { value: 'Reviewer' } });
    fireEvent.click(screen.getByText('Save team'));
    expect(await screen.findByText('Offline')).toBeVisible();
    expect(screen.getByLabelText('Role 1')).toHaveValue('Reviewer');
    fireEvent.click(screen.getByText('Cancel'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByLabelText('Subagents'));
    expect(screen.queryByLabelText('Saved team')).toBeNull();
  });

  it('creates, updates and explicitly deletes a revisioned preset with Assistant selection', async () => {
    const preset = { id: 'preset', name: 'Check', roles: [{ key: 'role1', name: 'Verifier', assistantId: 'assistant' }], revision: 1 };
    const updated = { ...preset, name: 'Release', revision: 2 };
    teams.client.capabilities.mockResolvedValueOnce(capabilities)
      .mockResolvedValueOnce({ ...capabilities, presets: [preset] })
      .mockResolvedValueOnce({ ...capabilities, presets: [updated] })
      .mockResolvedValue(capabilities);
    teams.savePreset.mockResolvedValueOnce(preset).mockResolvedValueOnce(updated).mockResolvedValue(undefined);
    render(<Settings />);
    fireEvent.click(await screen.findByLabelText('Agent Teams'));
    fireEvent.click(screen.getByText('Create team'));
    fireEvent.change(screen.getByLabelText('Team name'), { target: { value: 'Check' } });
    fireEvent.change(screen.getByLabelText('Role 1'), { target: { value: 'Verifier' } });
    await screen.findByText('Data specialist');
    fireEvent.change(screen.getByLabelText('Assistant for role 1'), { target: { value: 'assistant' } });
    fireEvent.click(screen.getByText('Save team'));
    fireEvent.click(await screen.findByText('Edit roles'));
    expect(teams.savePreset).toHaveBeenCalledWith({ kind: 'createPreset', body: { name: 'Check', roles: preset.roles } });
    expect(screen.getByRole('status', { hidden: true })).toHaveTextContent('{"enabled":true,"mode":"team","teamId":"preset"}');
    await screen.findByText('Data specialist');
    fireEvent.change(screen.getByLabelText('Team name'), { target: { value: 'Release' } });
    fireEvent.click(screen.getByText('Save team'));
    await screen.findByText('Release');
    expect(teams.savePreset).toHaveBeenCalledWith({ kind: 'updatePreset', id: 'preset', body: {
      expectedRevision: 1, name: 'Release', roles: preset.roles,
    } });
    fireEvent.click(screen.getByText('Delete team'));
    expect(teams.savePreset).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByText('Confirm deletion'));
    expect(teams.savePreset).toHaveBeenCalledWith({ kind: 'deletePreset', id: 'preset', expectedRevision: 2 });
    await waitFor(() => expect(screen.getByRole('status', { hidden: true })).toHaveTextContent('{"enabled":true,"mode":"team"}'));
  });
});
