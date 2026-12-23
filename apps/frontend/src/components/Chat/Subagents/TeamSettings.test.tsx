import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DelegationSettings } from '@gaia-framework/browser-sdk';
import { TeamSettings } from './TeamSettings';

const { teams, assistants } = vi.hoisted(() => ({
  teams: { client: { capabilities: vi.fn() }, pending: vi.fn(), savePreset: vi.fn() },
  assistants: { getAssistants: vi.fn() },
}));
vi.mock('../../../hooks/useModels', () => ({ default: () => ({
  modelCatalog: [{ id: 'test/fast', supportsTools: true }, { id: 'test/plain', supportsTools: false }],
}) }));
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

  it('captures backup models and separates shared reads from exclusive claims on v2', async () => {
    teams.client.capabilities.mockResolvedValue({ ...capabilities, coordinationVersion: 2 });
    teams.savePreset.mockResolvedValue({ id: 'new' });
    render(<TeamSettings value={{ enabled: true, mode: 'team' }} onChange={vi.fn()} management />);
    fireEvent.click(await screen.findByText('Create team'));
    const fill = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fill('Team name', 'Review');
    fill('Role 1', 'Reviewer');
    fill('Execution strategy', 'hybrid');
    fireEvent.click(screen.getByText('Backup models'));
    await screen.findByLabelText('Add backup model');
    expect(screen.queryByText('test/plain')).toBeNull();
    fill('Add backup model', 'test/fast');
    fireEvent.click(screen.getByText('Add template task'));
    fill('Instructions', 'Read');
    fill('Acceptance criteria', 'Check');
    fireEvent.click(screen.getByText('Evidence and limits'));
    fill(/Shared read access/, 'Report');
    fill(/Exclusive resources/, 'Report');
    expect(screen.getByText('Save team')).toBeDisabled();
    fill(/Exclusive resources/, 'Summary');
    fireEvent.click(screen.getByText('Save team'));
    expect(JSON.stringify(teams.savePreset.mock.calls[0])).toContain('"readResources":["Report"]');
    expect(JSON.stringify(teams.savePreset.mock.calls[0])).toContain('"fallbackModels":["test/fast"]');
  });

  it('protects assigned roles and keeps dependencies intact when changing task keys', async () => {
    const task = { key: 'first', role: 'role1', instructions: 'Read', acceptance: 'Checked', dependsOn: [] };
    const preset = { id: 'preset', revision: 1, name: 'Audit', roles: [
      { key: 'role1', name: 'Reader' }, { key: 'role2', name: 'Verifier' },
    ], tasks: [task, { ...task, key: 'second', role: 'role2', dependsOn: ['first'] }] };
    teams.client.capabilities.mockResolvedValue({ ...capabilities, coordinationVersion: 2, presets: [preset] });
    teams.savePreset.mockResolvedValue({ ...preset, revision: 2 });
    render(<TeamSettings value={{ enabled: true, mode: 'team', teamId: 'preset' }} onChange={vi.fn()} management />);
    fireEvent.click(await screen.findByText('Edit team'));
    expect(screen.getByLabelText('Remove role 1')).toBeDisabled();
    expect(screen.getAllByText('Remove task')[0]).toBeDisabled();
    expect(screen.getByLabelText(/second · Verifier · Depends on this task/)).toBeDisabled();
    fireEvent.click(screen.getByLabelText('first · Reader'));
    const later = screen.getByLabelText('second · Verifier');
    fireEvent.click(later);
    expect(screen.getByLabelText(/first · Reader · Depends on this task/)).toBeDisabled();
    fireEvent.click(later);
    fireEvent.click(screen.getByLabelText('first · Reader'));
    const key = screen.getAllByLabelText('Task key')[0];
    fireEvent.change(key, { target: { value: 'second' } });
    expect(screen.getByText('Rename')).toBeDisabled();
    fireEvent.change(key, { target: { value: 'research' } });
    expect(screen.getByText('Save team')).toBeDisabled();
    fireEvent.click(screen.getByText('Rename'));
    fireEvent.click(screen.getByText('Save team'));
    expect(JSON.stringify(teams.savePreset.mock.calls[0])).toContain('"dependsOn":["research"]');
  });

  it('shows only teams allowed by the current project and fresh chat settings', async () => {
    teams.client.capabilities.mockResolvedValue({ ...capabilities, presets: [
      { id: 'first', name: 'Global', roles: [] },
      { id: 'second', name: 'Private', roles: [], projectId: 'current', shareKnowledge: true },
      { id: 'third', name: 'Outside', roles: [], projectId: 'other' },
    ] });
    const props = { value: { enabled: true, mode: 'team' as const }, onChange: vi.fn(), projectId: 'current' };
    const view = render(<TeamSettings {...props} />);
    expect(await screen.findByText('Private')).toBeVisible();
    expect(screen.queryByText('Outside')).toBeNull();
    view.rerender(<TeamSettings {...props} fresh />);
    expect(screen.queryByText('Private')).toBeNull();
    expect(screen.getByText('Global')).toBeVisible();
    expect(props.onChange).not.toHaveBeenCalled();
  });

  it('keeps the task editor open while typing and captures a structured result and call limit', async () => {
    teams.client.capabilities.mockResolvedValue({ ...capabilities, coordinationVersion: 1 });
    teams.savePreset.mockResolvedValue({ id: 'new' });
    render(<TeamSettings value={{ enabled: true, mode: 'team' }} onChange={vi.fn()} management />);
    fireEvent.click(await screen.findByText('Create team'));
    const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fill('Team name', 'Audit');
    fill('Role 1', 'Verifier');
    fill('Execution strategy', 'hybrid');
    fireEvent.click(screen.getByText('Add template task'));
    fill('Instructions', 'Check the product');
    expect(screen.getByLabelText('Instructions').closest('details')?.open).toBe(true);
    fill('Acceptance criteria', 'Include the count');
    fireEvent.click(screen.getByText('Evidence and limits'));
    fill('Model calls per attempt', '4');
    fill('Field name', 'count');
    fill('Field type', 'integer');
    fireEvent.click(screen.getByText('Add field'));
    fireEvent.click(screen.getByText('Save team'));
    expect(JSON.stringify(teams.savePreset.mock.calls[0])).toContain('"required":["count"]');
    expect(JSON.stringify(teams.savePreset.mock.calls[0])).toContain('"maxRequests":4');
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
