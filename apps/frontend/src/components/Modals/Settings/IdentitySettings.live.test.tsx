import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { GaiaFrameworkClient } from '@gaia-framework/browser-sdk';
import { expect, it } from 'vitest';
import { ServicesContext, type ServicesContextValue } from '../../../contexts/ServicesContext';
import { AssistantService } from '../../../services/AssistantService';
import { MemoryService } from '../../../services/MemoryService';
import IdentitySettings from './IdentitySettings';

// Opt in with a disposable account whose named Assistant has a sourced journal entry.
const api = process.env.GAIA_IDENTITY_FIXTURE_API;

it.skipIf(!api)(
  'opens a real project entry, checks its evidence and reversibly changes its pin',
  async () => {
    const url = new URL(api!);
    expect(url.hostname).toBe('127.0.0.1');
    const token = process.env.GAIA_IDENTITY_FIXTURE_TOKEN;
    const id = process.env.GAIA_IDENTITY_FIXTURE_ASSISTANT;
    const projectId = process.env.GAIA_IDENTITY_FIXTURE_PROJECT;
    expect(Boolean(token && id && projectId)).toBe(true);
    const client = new GaiaFrameworkClient({ endpoint: url.href, auth: { credential: { token: token! } } });
    const memoryService = new MemoryService(client);
    const owner = memoryService.identity(id);
    const original = (await owner.journal({ projectId })).entries[0];
    expect(original?.evidence).toBeTruthy();
    const services = {
      memoryService,
      projectsService: client.projects,
      assistantService: new AssistantService(client),
    };
    render(
      <ServicesContext.Provider value={services as unknown as ServicesContextValue}>
        <IdentitySettings assistantId={id} />
      </ServicesContext.Provider>,
    );
    fireEvent.click(await screen.findByRole('tab', { name: 'Journal' }));
    const projects = await client.projects.list();
    const destination = projects.find((project) => project.id === projectId);
    fireEvent.click(screen.getByLabelText('Destination'));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: destination!.name }));
    const card = () => within(screen.getByText(original.content).closest('article')!);
    await waitFor(() => expect(card().getByRole('button', { name: 'Evidence and changes' })).toBeTruthy());
    fireEvent.click(card().getByRole('button', { name: 'Evidence and changes' }));
    const modal = await screen.findByRole('dialog');
    expect(within(modal).getAllByText(original.evidence).length).toBeGreaterThan(0);
    expect(
      within(modal)
        .getAllByRole('link', { name: /Open source message/ })[0]
        .getAttribute('href'),
    ).toBe('/conversations/' + original.conversationId + '?messageId=' + original.messageId);
    fireEvent.click(within(modal).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    try {
      fireEvent.click(card().getByRole('button', { name: 'Manage entry' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: original.pinned ? 'Unpin' : 'Pin' }));
      await waitFor(async () =>
        expect((await owner.detail(original.id)).entry.pinned).toBe(!original.pinned),
      );
    } finally {
      const latest = (await owner.detail(original.id)).entry;
      if (latest.pinned !== original.pinned)
        await owner.edit(latest.id, { revision: latest.revision, pinned: original.pinned });
    }
  },
  15000,
);
