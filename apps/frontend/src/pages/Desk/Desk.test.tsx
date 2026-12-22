import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeskEntry, DeskItem } from '@gaia-framework/core-sdk';
import DeskPage from './DeskPage';
import * as evidence from './documentEvidence';
import DeskReview, { canReview } from './DeskReview';
import DeskForm, { permitted, SearchPicker } from './DeskForm';
import InboxBriefings from './InboxBriefings';
import MailFollowUps from './MailFollowUps';

const api = vi.hoisted(() => ({
  mailBriefings: vi.fn(async () => ({ items: [] })),
  scheduleMailBriefing: vi.fn(),
  cancelMailBriefing: vi.fn(),
  mailFollowUps: vi.fn(async () => ({ items: [] })),
  followMail: vi.fn(),
  searchDesk: vi.fn(),
  listDesk: vi.fn(async (): Promise<{ items: DeskItem[]; contacts: DeskEntry[] }> => ({ items: [], contacts: [] })),
  getDeskItem: vi.fn(),
  decideDesk: vi.fn(),
  downloadDeskDocument: vi.fn(),
  prepareDesk: vi.fn(),
}));
const integrationsService = vi.hoisted(() => ({
  desk: api,
  listGoogleAccounts: async () => ({ accounts: [{
    status: 'connected', provider: 'google', providerAccountId: 'work', email: 'alex@example.org',
    enabledCapabilities: ['contacts.write', 'gmail.send', 'drive.create'], grantedCapabilities: ['contacts.write', 'gmail.send', 'drive.create'],
  }] }),
  listMicrosoftAccounts: async () => ({ accounts: [] }),
}));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ currentUser: { id: 'owner' } }) }));
const userService = vi.hoisted(() => ({ getMe: async () => ({ id: 'owner' }) }));
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({
  insightsService: api, integrationsService, userService,
}) }));

const account = { provider: 'google' as const, id: 'account', label: 'Work', permissions: ['gmail.read'] };
const mailbox = { ...account, permissions: ['gmail.read', 'gmail.drafts', 'gmail.organize'] };
const inbox: DeskEntry[] = [
  { id: 'draft', title: 'Draft copy', detail: '', mailState: 'draft', canReply: false },
  { id: 'read', title: 'Read copy', detail: '', mailState: 'read', canReply: true, email: 'ada@example.org', version: 'v1' },
  { id: 'unread', title: 'New copy', detail: '', mailState: 'unread', canReply: false },
  { id: 'legacy', title: 'Legacy copy', detail: 'Draft · Unread', email: 'alex@example.org', version: 'v1' },
];
const item: DeskItem = {
  createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(),
  digest: 'b'.repeat(64), revision: 2, status: 'pending', id: 'id',
  input: { kind: 'draft', provider: 'local', title: 'A draft', body: '<img src=x onerror=alert(1)>' },
  details: ['Private to GAIA'],
};

describe('Desk', () => {
  beforeEach(() => {
    for (const method of Object.values(api)) method.mockReset();
  });

  it('groups mail decisions and history separately from saved files and contacts', async () => {
    api.listDesk.mockResolvedValueOnce({
      contacts: [],
      items: [
        item,
        { ...item, id: 'saved', status: 'completed', input: { ...item.input, title: 'Saved example' } },
        { ...item, id: 'error', status: 'unknown', input: { ...item.input, title: 'Uncertain email' } },
        { ...item, id: 'closed', status: 'cancelled', input: { ...item.input, title: 'Canceled example' } },
        { ...item, id: 'file', input: { ...item.input, kind: 'document', title: 'Report' } },
      ],
    });
    render(<MemoryRouter initialEntries={['/desk']}><DeskPage /></MemoryRouter>);
    await screen.findByText('Ask GAIA');
    expect(screen.getByRole('heading', { name: 'Desk' })).toBeVisible();
    expect(screen.getByRole('navigation', { name: 'Desk sections' })).toBeVisible();
    expect(screen.queryByRole('combobox', { name: 'Mail actions' })).toBeNull();
    expect(screen.queryByText('New draft')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send email' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Follow-ups' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Scheduled briefings' })).toBeVisible();
    expect(screen.getByRole('heading', { name: /Awaiting your review/ }).parentElement).toHaveTextContent('A draft');
    expect(screen.getByRole('heading', { name: /Saved drafts/ }).parentElement).toHaveTextContent('Saved example');
    expect(screen.getByRole('heading', { name: /Check with the provider/ }).parentElement).toHaveTextContent('Uncertain email');
    expect(screen.getByRole('heading', { name: /Recent activity/ }).parentElement).toHaveTextContent('Canceled example');
    expect(screen.queryByText('Report')).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: /Files.*1.*awaiting review/ }));
    expect(screen.getByText('Report')).toBeVisible();
    expect(screen.queryByText('Saved example')).toBeNull();
  });

  it.each([['draft', 'send', 'Prepare to send'], ['send', 'draft', 'Save as draft instead']] as const)(
    'converts a pending %s to a %s with a fresh review of the same item', async (kind, target, action) => {
      const previous = { ...item, input: { ...item.input, kind, provider: 'google', providerAccountId: 'work', to: ['sam@example.org'] } };
      const next = { ...previous, input: { ...previous.input, kind: target }, revision: 3, digest: 'a'.repeat(64) };
      const accounts = vi.spyOn(integrationsService, 'listGoogleAccounts').mockResolvedValueOnce({ accounts: [{
        status: 'connected', provider: 'google', providerAccountId: 'work', email: 'work@example.org',
        enabledCapabilities: ['gmail.send', 'gmail.drafts'], grantedCapabilities: ['gmail.send', 'gmail.drafts'],
      }] });
      try {
        api.decideDesk.mockClear();
        api.getDeskItem.mockResolvedValueOnce(previous);
        api.prepareDesk.mockResolvedValueOnce(next);
        api.decideDesk.mockResolvedValueOnce({ ...next, status: 'completed' });
        render(<MemoryRouter initialEntries={['/desk/id']}>
          <Routes><Route path="/desk/:id" element={<DeskPage />} /></Routes>
        </MemoryRouter>);
        fireEvent.click(await screen.findByText(action));
        expect(screen.getByLabelText('To')).toHaveValue('sam@example.org');
        fireEvent.click(screen.getByText('Review'));
        await screen.findByText(/Revision 3/);
        expect(api.prepareDesk).toHaveBeenLastCalledWith(expect.objectContaining({
          id: previous.id, revision: previous.revision, kind: target, providerAccountId: 'work', to: previous.input.to,
        }));
        expect(api.decideDesk).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: target === 'draft' ? 'Save draft' : 'Send email' }));
        await screen.findByText('Completed · Revision 3');
        expect(api.decideDesk).toHaveBeenLastCalledWith(next.id, { decision: 'approve', revision: 3, digest: next.digest, reviewVersion: 1 });
      } finally {
        api.decideDesk.mockClear();
        accounts.mockRestore();
      }
    },
  );

  it('rechecks a proposal changed from chat when returning to the review tab', async () => {
    api.getDeskItem.mockResolvedValueOnce(item).mockResolvedValueOnce({ ...item, revision: 3, input: { ...item.input, body: 'Revised text' } });
    render(<MemoryRouter initialEntries={['/desk/id']}>
      <Routes><Route path="/desk/:id" element={<DeskPage />} /></Routes>
    </MemoryRouter>);
    await screen.findByText(item.input.body!);
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    try {
      fireEvent(document, new Event('visibilitychange'));
      expect(await screen.findByText('Revised text')).toBeVisible();
      expect(screen.queryByText(item.input.body!)).toBeNull();
    } finally {
      visible.mockRestore();
    }
  });

  it('abandons an approval if the review closes during attachment verification', async () => {
    const pending = Promise.withResolvers<DeskItem>();
    const attachmentId = '9d81a53f-3231-49f0-820a-3ff1fa4ffb43';
    const evidence = 'Report.txt · 4 bytes · SHA-256 ' + 'a'.repeat(64);
    const details = ['Private to GAIA', evidence];
    api.decideDesk.mockClear();
    api.getDeskItem.mockResolvedValueOnce({ ...item, details, input: { ...item.input, attachmentId } })
      .mockReturnValueOnce(pending.promise);
    const view = render(<MemoryRouter initialEntries={['/desk/id']}>
      <Routes><Route path="/desk/:id" element={<DeskPage />} /></Routes>
    </MemoryRouter>);
    expect(await screen.findByRole('link', { name: 'Report.txt' })).toHaveAttribute('href', '/desk/' + attachmentId);
    fireEvent.click(screen.getByText('Save privately'));
    expect(api.getDeskItem).toHaveBeenLastCalledWith(attachmentId);
    view.unmount();
    await act(async () => pending.resolve({
      ...item, id: attachmentId, status: 'completed', details, input: { ...item.input, kind: 'document', title: 'Report.txt' },
    }));
    expect(api.decideDesk).not.toHaveBeenCalled();
  });

  it('blocks drafts and unsupported replies without parsing preview text from older servers', async () => {
    api.searchDesk.mockResolvedValueOnce({ entries: inbox });
    const draft = { ...item.input, provider: mailbox.provider, providerAccountId: mailbox.id };
    render(<DeskForm value={draft} items={[]} accounts={[mailbox]} contacts={[]}
      cancel={vi.fn()} pending={false} submit={vi.fn()} />);
    fireEvent.click(screen.getByText('Search'));
    expect(await screen.findByRole('button', { name: /Draft copy/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /New copy/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Legacy copy/ })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: /Read copy/ }));
    expect(screen.getByLabelText('To')).toHaveValue('ada@example.org');
  });

  it('keeps draft excerpts available for read-only summaries', async () => {
    api.searchDesk.mockResolvedValueOnce({ entries: inbox });
    const input = { kind: 'summary' as const, title: 'Review messages', provider: mailbox.provider, providerAccountId: mailbox.id };
    render(<DeskForm value={input} items={[]} accounts={[mailbox]} contacts={[]}
      cancel={vi.fn()} pending={false} submit={vi.fn()} />);
    fireEvent.click(screen.getByText('Search'));
    expect(await screen.findByRole('button', { name: /Draft copy/ })).toBeEnabled();
  });

  it('keeps valid selections and requires explicit removal of incompatible messages when an action changes', async () => {
    const outlook = { ...account, provider: 'microsoft' as const, permissions: ['outlook.read', 'outlook.organize'] };
    const input = { kind: 'organize' as const, title: 'Organize mail', provider: outlook.provider, providerAccountId: outlook.id };
    const submit = vi.fn();
    api.searchDesk.mockResolvedValueOnce({ entries: inbox });
    render(<DeskForm value={input} items={[]} accounts={[outlook]} contacts={[]}
      cancel={vi.fn()} pending={false} submit={submit} />);
    fireEvent.click(screen.getByText('Search'));
    expect(await screen.findByRole('button', { name: /Draft copy/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /New copy/ }));
    fireEvent.click(screen.getByRole('button', { name: /Read copy/ }));
    const action = screen.getByLabelText('Action');
    fireEvent.change(action, { target: { value: 'unread' } });
    expect(screen.getByRole('button', { name: /New copy/, pressed: true })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Read copy/, pressed: true })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Remove New copy/ })).toBeEnabled();
    fireEvent.change(action, { target: { value: 'read' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Read copy');
    expect(screen.getByText('Review')).toBeDisabled();
    fireEvent.submit(action.closest('form')!);
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Deselect unavailable messages'));
    fireEvent.click(screen.getByText('Review'));
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ ids: ['unread'], action: 'read' }));
  });

  it('detects a newly read message on repeat search before preparing a change', async () => {
    api.searchDesk.mockResolvedValueOnce({ entries: inbox })
      .mockResolvedValueOnce({ entries: [{ ...inbox[2], mailState: 'read' }] });
    const input = { kind: 'organize' as const, action: 'read' as const, title: 'Organize mail',
      provider: mailbox.provider, providerAccountId: mailbox.id };
    render(<DeskForm value={input} items={[]} accounts={[mailbox]} contacts={[]}
      cancel={vi.fn()} pending={false} submit={vi.fn()} />);
    fireEvent.click(screen.getByText('Search'));
    fireEvent.click(await screen.findByRole('button', { name: /New copy/ }));
    expect(screen.getByText('Review')).toBeEnabled();
    fireEvent.click(screen.getByText('Search'));
    expect(await screen.findByRole('alert')).toHaveTextContent('New copy');
    expect(screen.getByText('Review')).toBeDisabled();
  });

  it('ignores late results from a previously selected mailbox even if message IDs overlap', async () => {
    const previous = Promise.withResolvers<{ entries: typeof inbox }>();
    api.searchDesk.mockReturnValueOnce(previous.promise).mockResolvedValueOnce({ entries: inbox });
    const second = { ...mailbox, id: 'other', label: 'Personal' };
    const input = { kind: 'organize' as const, title: 'Organize mail', provider: mailbox.provider, providerAccountId: mailbox.id };
    render(<DeskForm value={input} items={[]} accounts={[mailbox, second]} contacts={[]}
      cancel={vi.fn()} pending={false} submit={vi.fn()} />);
    fireEvent.click(screen.getByText('Search'));
    fireEvent.change(screen.getByLabelText('Account'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'read' } });
    fireEvent.click(screen.getByText('Search'));
    fireEvent.click(await screen.findByRole('button', { name: /New copy/ }));
    await act(async () => previous.resolve({ entries: [{ ...inbox[2], title: 'Other mailbox', mailState: 'read' }] }));
    expect(screen.queryByText(/Other mailbox/)).not.toBeInTheDocument();
    expect(screen.getByText('Review')).toBeEnabled();
  });

  it('clears old matches on editing the query and ignores late responses for an earlier search', async () => {
    const previous = Promise.withResolvers<{ entries: typeof inbox }>();
    api.searchDesk.mockReturnValueOnce(previous.promise).mockResolvedValueOnce({ entries: [inbox[1]] });
    render(<SearchPicker label="Search mail" account={account} source="mail" select={vi.fn()} />);
    fireEvent.click(screen.getByText('Search'));
    const field = screen.getByLabelText('Search mail');
    fireEvent.change(field, { target: { value: 'Read' } });
    fireEvent.click(screen.getByText('Search'));
    expect(await screen.findByText('Read copy')).toBeInTheDocument();
    await act(async () => previous.resolve({ entries: [inbox[0]] }));
    expect(screen.queryByText('Draft copy')).not.toBeInTheDocument();
    expect(screen.getByText('Read copy')).toBeInTheDocument();
    fireEvent.change(field, { target: { value: 'Other' } });
    expect(screen.queryByText('Read copy')).not.toBeInTheDocument();
  });

  it('limits comparisons to two Google Docs and keeps selections removable after another search', async () => {
    const drive = { ...account, permissions: ['drive.read'] };
    const docs = ['Alpha', 'Beta', 'Gamma'].map(title => ({ id: title, title, kind: 'googleDoc', detail: '' }));
    api.searchDesk.mockResolvedValueOnce({ entries: docs.slice(0, 2) }).mockResolvedValueOnce({ entries: [docs[2]] });
    const submit = vi.fn();
    render(<DeskForm value={{ kind: 'compare', title: 'Compare', provider: drive.provider, providerAccountId: drive.id }}
      accounts={[drive]} items={[]} contacts={[]} cancel={vi.fn()} pending={false} submit={submit} />);
    fireEvent.click(screen.getByText('Search'));
    fireEvent.click(await screen.findByText('Alpha'));
    fireEvent.click(screen.getByText('Beta'));
    fireEvent.change(screen.getByLabelText('Select source'), { target: { value: 'Gamma' } });
    fireEvent.click(screen.getByText('Search'));
    expect(await screen.findByRole('button', { name: /Gamma/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Remove Alpha/ }));
    expect(screen.getByText('Review')).toBeDisabled();
    fireEvent.click(screen.getByText('Gamma'));
    fireEvent.click(screen.getByText('Review'));
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ ids: ['Beta', 'Gamma'] }));
  });

  it('explains why a contact without a verified address cannot be added', async () => {
    const addressBook = { ...account, permissions: ['contacts.read', 'gmail.drafts'] };
    api.searchDesk.mockResolvedValueOnce({ entries: [{ id: 'no-address', title: 'Alex', detail: '' }] });
    render(<DeskForm value={{ ...item.input, provider: addressBook.provider, providerAccountId: addressBook.id }}
      accounts={[addressBook]} items={[]} contacts={[]} cancel={vi.fn()} pending={false} submit={vi.fn()} />);
    fireEvent.click(screen.getByText('Search'));
    expect(await screen.findByRole('button', { name: /Alex.*No verified address/ })).toBeDisabled();
  });

  it('caps selection across searches while keeping earlier selections removable', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => 'message' + i);
    const input = { kind: 'summary' as const, title: 'Review messages', provider: mailbox.provider, providerAccountId: mailbox.id, ids };
    api.searchDesk.mockResolvedValueOnce({ entries: [{ ...inbox[1], id: ids[0] }, inbox[2]] });
    render(<DeskForm value={input} items={[]} accounts={[mailbox]} contacts={[]}
      cancel={vi.fn()} pending={false} submit={vi.fn()} />);
    fireEvent.click(screen.getByText('Search'));
    expect(await screen.findByRole('button', { name: /New copy/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Read copy/ }));
    expect(screen.getByRole('button', { name: /New copy/ })).toBeEnabled();
  });

  it.each([
    [400, 'desk_onedrive_license_required', 'SharePoint Online license'],
    [403, 'desk_google_people_disabled', 'enable the People API'],
    [403, 'desk_google_docs_disabled', 'enable the Google Docs API'],
    [403, 'unrecognized', 'Could not search this account'],
    [502, 'desk_google_people_disabled', 'Could not search this account'],
  ])('only shows allowlisted setup guidance for %s %s', async (status, code, message) => {
    api.searchDesk.mockRejectedValueOnce({ status, code, message: 'Untrusted provider text' });
    render(<SearchPicker label="Search files" account={account} source="files" select={vi.fn()} />);
    fireEvent.click(screen.getByText('Search'));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(message));
    expect(screen.queryByText(/Untrusted provider/)).not.toBeInTheDocument();
  });

  it('allows private work while an unrelated connected provider is still loading', async () => {
    const slow = vi.spyOn(integrationsService, 'listGoogleAccounts').mockReturnValueOnce(new Promise(() => {}));
    try {
      render(<MemoryRouter initialEntries={['/desk?view=people']}><DeskPage /></MemoryRouter>);
      fireEvent.click(await screen.findByText('New contact'));
      expect(screen.getByLabelText('Account')).toHaveValue('-1');
      expect(screen.getByText(/Checking connected accounts/)).toBeInTheDocument();
      expect(screen.getByLabelText('Name')).toBeInTheDocument();
    } finally {
      slow.mockRestore();
    }
  });

  it('avoids suggesting a reconnect while mailbox permissions are still loading', async () => {
    const slow = vi.spyOn(integrationsService, 'listGoogleAccounts').mockReturnValueOnce(new Promise(() => {}));
    try {
      render(<MemoryRouter><DeskPage /></MemoryRouter>);
      fireEvent.click(await screen.findByRole('button', { name: 'Follow-ups' }));
      expect(screen.getByText(/Checking connected accounts/)).toBeInTheDocument();
      expect(screen.queryByText(/Enable mailbox reading/)).not.toBeInTheDocument();
    } finally {
      slow.mockRestore();
    }
  });

  it('starts a private draft for the exact address picked on a multi-address contact', async () => {
    api.listDesk.mockResolvedValueOnce({ items: [], contacts: [{
      id: 'sam', title: 'Sam', detail: '', email: 'sam@example.org', version: '1',
      otherEmails: ['work@example.org'], alias: 'Studio',
    }] });
    render(<MemoryRouter><DeskPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('link', { name: 'People' }));
    fireEvent.change(await screen.findByLabelText('Find items or people'), { target: { value: 'studio' } });
    fireEvent.click(screen.getByRole('button', { name: 'Draft email to Sam at work@example.org' }));
    expect(screen.getByLabelText('To')).toHaveValue('work@example.org');
    expect(screen.getByLabelText('Account')).toHaveValue('-1');
    expect(screen.getByRole('heading', { name: 'Save draft' })).toHaveFocus();
    const linked = screen.getByText('Linked contacts').parentElement;
    expect(linked).toHaveTextContent('Sam · work@example.org');
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'work@EXAMPLE.ORG' } });
    expect(linked).toBeVisible();
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'elsewhere@example.org' } });
    expect(screen.queryByText('Linked contacts')).toBeNull();
  });

  it('retains a connected address-book selection when choosing the first mailbox for a private draft', () => {
    const submit = vi.fn();
    const source = { provider: 'microsoft' as const, providerAccountId: 'directory', id: 'contact', version: 'v1', email: 'sam@example.org' };
    const value = { ...item.input, recipientSources: [source], to: [source.email], cc: ['copy@example.org'] };
    render(<DeskForm value={value} items={[]} accounts={[mailbox]} contacts={[]}
      pending={false} submit={submit} cancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Account'), { target: { value: '0' } });
    fireEvent.click(screen.getByText('Review'));
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      to: value.to, cc: value.cc, provider: 'google', recipientSources: [source],
    }));
  });

  it.each([
    mailbox,
    { provider: 'microsoft' as const, id: 'work', label: 'Outlook', permissions: ['outlook.read', 'outlook.drafts'] },
  ])('keeps only the matching linked contact when picking a $provider reply', async account => {
    const submit = vi.fn();
    const sender = { provider: 'local' as const, id: 'ada', version: 'v2', email: 'ada@EXAMPLE.org' };
    const hidden = { ...sender, id: 'private', email: 'hidden@example.org' };
    const value = { ...item.input, provider: account.provider, providerAccountId: account.id,
      to: [sender.email], bcc: [hidden.email], recipientSources: [sender, hidden] };
    api.searchDesk.mockResolvedValueOnce({ entries: inbox });
    render(<DeskForm value={value} items={[]} accounts={[account]} contacts={[]}
      pending={false} submit={submit} cancel={vi.fn()} />);
    fireEvent.click(screen.getByText('Search'));
    fireEvent.click(await screen.findByText('Read copy'));
    fireEvent.click(screen.getByText('Review'));
    expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({
      resourceId: 'read', to: [sender.email], cc: [], bcc: [], recipientSources: [sender],
    }));
    fireEvent.click(screen.getByText('Legacy copy'));
    fireEvent.click(screen.getByText('Review'));
    expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({
      resourceId: 'legacy', to: ['alex@example.org'], cc: [], bcc: [], recipientSources: undefined,
    }));
  });

  it('keeps the original Gmail sender first when refreshing a contact proof', () => {
    const submit = vi.fn();
    const value = { ...item.input, provider: mailbox.provider, providerAccountId: mailbox.id,
      resourceId: 'message', version: 'v1', to: ['sam@example.org', 'extra@example.org'] };
    const entry = { id: 'one', title: 'Sam', email: 'sam@EXAMPLE.org', version: 'v2', detail: '' };
    render(<DeskForm value={value} items={[]} accounts={[mailbox]} contacts={[entry]}
      pending={false} submit={submit} cancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Choose a saved contact'), { target: { value: '0' } });
    fireEvent.click(screen.getByText('Review'));
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      to: [entry.email, 'extra@example.org'],
      recipientSources: [expect.objectContaining({ id: entry.id, email: entry.email, version: entry.version })],
    }));
  });

  it('binds an explicitly selected secondary address to its original contact and revision', () => {
    const submit = vi.fn();
    const entry = { id: 'one', title: 'Sam', email: 'first@example.org', otherEmails: ['alt@example.org'], version: 'v1', detail: '' };
    render(<DeskForm value={item.input} items={[]} accounts={[]} contacts={[entry]}
      pending={false} submit={submit} cancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Choose a saved contact'), { target: { value: '1' } });
    fireEvent.click(screen.getByText('Review'));
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      to: ['alt@example.org'],
      recipientSources: [expect.objectContaining({ id: 'one', email: 'alt@example.org', version: 'v1' })],
    }));
  });

  it('shows safe setup guidance on preparation failure without discarding the contact', async () => {
    api.prepareDesk.mockRejectedValueOnce({ status: 403, code: 'desk_google_people_disabled', message: 'Private error' });
    render(<MemoryRouter initialEntries={['/desk?view=people']}><DeskPage /></MemoryRouter>);
    fireEvent.click(await screen.findByText('New contact'));
    fireEvent.change(screen.getByLabelText('Account'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ada' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ada@example.org' } });
    fireEvent.click(screen.getByText('Review'));
    expect(await screen.findByRole('alert')).toHaveTextContent('enable the People API');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
    expect(screen.queryByText(/Private error/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Ada');
  });

  it('can decide another review while the previous response is in flight', async () => {
    const previous = Promise.withResolvers<DeskItem>();
    const next = { ...item, id: 'next', input: { ...item.input, title: 'Second draft' } };
    api.getDeskItem.mockResolvedValueOnce(item).mockResolvedValueOnce(next);
    api.decideDesk.mockClear().mockReturnValueOnce(previous.promise);
    render(<MemoryRouter initialEntries={['/desk/id']}>
      <Link to="/desk/next">Next item</Link>
      <Routes><Route path="/desk/:id" element={<DeskPage />} /></Routes>
    </MemoryRouter>);
    fireEvent.click(await screen.findByText('Discard'));
    fireEvent.click(screen.getByText('Next item'));
    await screen.findByText('Second draft');
    try {
      api.decideDesk.mockResolvedValueOnce({ ...next, status: 'completed' });
      fireEvent.click(screen.getByText('Save privately'));
      expect(api.decideDesk).toHaveBeenLastCalledWith(next.id, expect.objectContaining({ decision: 'approve' }));
      await act(async () => previous.resolve({ ...item, status: 'cancelled' }));
      expect(await screen.findByText(/Completed · Revision/)).toBeVisible();
      expect(screen.getByText('Second draft')).toBeVisible();
    } finally {
      api.decideDesk.mockReset();
    }
  });

  it('withholds stale approval controls after a lost decision and a failed refresh', async () => {
    const review = {
      ...item, input: { kind: 'send', provider: 'google', providerAccountId: 'work',
        title: 'A note', body: 'Hello', to: ['alex@example.org'] },
    };
    api.getDeskItem.mockResolvedValueOnce(review).mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...review, status: 'completed' });
    api.decideDesk.mockRejectedValueOnce(new Error('response lost'));
    render(<MemoryRouter initialEntries={['/desk/id']}>
      <Routes><Route path="/desk/:id" element={<DeskPage />} /></Routes>
    </MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Send email' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm');
    expect(screen.queryByRole('button', { name: 'Send email' })).toBeNull();
    fireEvent.click(screen.getByText('Reload item'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not refresh');
    expect(screen.queryByRole('button', { name: 'Send email' })).toBeNull();
    fireEvent.click(screen.getByText('Reload item'));
    expect(await screen.findByText(/Completed · Revision/)).toBeInTheDocument();
    expect(api.decideDesk).toHaveBeenCalledTimes(1);
  });

  it('disables an open approval at expiry and rechecks when the timer has been suspended', () => {
    vi.useFakeTimers();
    try {
      const choose = vi.fn();
      const review = { ...item, expiresAt: new Date(Date.now() + 1000).toISOString() };
      render(<DeskReview item={review} busy={false} choose={choose} close={vi.fn()} download={vi.fn()} edit={vi.fn()} />);
      const button = screen.getByText('Save privately');
      expect(button).toBeEnabled();
      vi.setSystemTime(Date.now() + 1200);
      fireEvent.click(button);
      fireEvent.click(screen.getByText('Discard'));
      expect(choose).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(1000));
      expect(button).toBeDisabled();
      expect(screen.getByText('Discard')).toBeDisabled();
      expect(screen.getByText('Edit')).toBeDisabled();
      expect(screen.getByRole('alert')).toHaveTextContent('expired');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not start a private download after leaving the review', async () => {
    api.getDeskItem.mockResolvedValueOnce({
      ...item, status: 'completed', input: { kind: 'document', provider: 'local', title: 'Report', body: 'abc' },
    });
    const verification = vi.spyOn(evidence, 'verifiedDownload');
    const createUrl = vi.fn();
    vi.stubGlobal('URL', class extends URL { static createObjectURL = createUrl; });
    try {
      const { promise: file, resolve: finish } = Promise.withResolvers<Blob>();
      verification.mockReturnValueOnce(file);
      const view = render(<MemoryRouter initialEntries={['/desk/id']}>
        <Routes><Route path="/desk/:id" element={<DeskPage />} /></Routes>
      </MemoryRouter>);
      fireEvent.click(await screen.findByText('Download'));
      await waitFor(() => expect(verification).toHaveBeenCalled());
      view.unmount();
      finish(new Blob(['abc']));
      await file;
      expect(createUrl).not.toHaveBeenCalled();
    } finally {
      verification.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('offers an editable private revision after a saved document was copied to the cloud', async () => {
    api.getDeskItem.mockResolvedValueOnce({
      ...item, status: 'completed',
      details: ['Report.txt · 8 bytes · SHA-256 ' + 'a'.repeat(64), 'New copy of Report · Original unchanged', 'google · alex@example.org'],
      input: { kind: 'document', title: 'Report', provider: 'google', providerAccountId: 'work',
        body: 'original', format: 'text', sourceDocumentId: 'original-id', destinationId: 'folder' },
    });
    render(<MemoryRouter initialEntries={['/desk/id']}>
      <Routes><Route path="/desk/:id" element={<DeskPage />} /></Routes>
    </MemoryRouter>);
    fireEvent.click(await screen.findByText('Revise a copy'));
    expect(screen.getByDisplayValue('Report')).not.toHaveAttribute('readonly');
    expect(screen.getByDisplayValue('original')).not.toHaveAttribute('readonly');
    expect(screen.getByLabelText('Account')).toHaveValue('-1');
    fireEvent.change(screen.getByDisplayValue('original'), { target: { value: 'updated' } });
    api.prepareDesk.mockRejectedValueOnce({ status: 409 });
    fireEvent.click(screen.getByText('Review'));
    await screen.findByRole('alert');
    expect(api.prepareDesk).toHaveBeenLastCalledWith(expect.objectContaining({
      body: 'updated', provider: 'local', sourceDocumentId: 'original-id', providerAccountId: undefined, destinationId: undefined,
    }));
  });

  it('blocks a send if the mailbox is available but the selected contact account is missing', async () => {
    api.getDeskItem.mockResolvedValueOnce({
      ...item, input: { kind: 'send', title: 'Report', provider: 'google', providerAccountId: 'work', body: 'Hi',
        to: ['a@example.test'], recipientSources: [{ provider: 'microsoft', id: 'c1', version: 'v1',
          email: 'a@example.test', providerAccountId: 'gone' }] },
    });
    render(<MemoryRouter initialEntries={['/desk/id']}>
      <Routes><Route path="/desk/:id" element={<DeskPage />} /></Routes>
    </MemoryRouter>);
    expect(await screen.findByRole('button', { name: 'Send email' })).toBeDisabled();
    expect(await screen.findByText(/Check access to the selected account/)).toBeVisible();
    expect(screen.getByText('Discard')).toBeEnabled();
  });

  it('does not copy or send a completed draft with unrecognized data', () => {
    const draft: DeskItem = { ...item, status: 'completed', input: { ...item.input, ...{ futureField: 'unsupported' } } };
    render(<DeskReview item={draft} busy={false} choose={vi.fn()} close={vi.fn()} download={vi.fn()} edit={vi.fn()} />);
    expect(screen.queryByText('Prepare a separate send')).toBeNull();
    expect(screen.queryByText('Revise a copy')).toBeNull();
  });

  it('requires an exact approval deadline without date rollover or a missing time zone', () => {
    const choose = vi.fn();
    const review = { ...item, expiresAt: '2099-02-29T12:00:00Z' };
    render(<DeskReview item={review} busy={false} choose={choose} close={vi.fn()} download={vi.fn()} edit={vi.fn()} />);
    expect(screen.getByText('Save privately')).toBeDisabled();
    expect(screen.getByText('Edit')).toBeDisabled();
    expect(screen.getByText('Discard')).toBeDisabled();
    expect(canReview({ ...item, expiresAt: '2099-03-01T12:00:00' })).toBe(false);
    expect(canReview({ ...item, expiresAt: '2099-03-01T12:00:00+05:30' })).toBe(true);
    expect(choose).not.toHaveBeenCalled();
  });

  it('renders source instructions literally and rejects stale or unrecognized fields', () => {
    const choose = vi.fn();
    render(<DeskReview item={item} busy={false} choose={choose} close={vi.fn()} download={vi.fn()} edit={vi.fn()} />);
    expect(screen.getByText(item.input.body!)).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
    expect(choose).not.toHaveBeenCalled();
    expect(canReview({ ...item, expiresAt: new Date(0).toISOString() })).toBe(false);
    expect(canReview({ ...item, input: { ...item.input, ...{ futureParameter: 'unseen' } } })).toBe(false);
    fireEvent.click(screen.getByText('Save privately'));
    expect(choose).toHaveBeenCalledWith('approve');
  });

  it('requires an explicit decision for a missing attachment and blocks incomplete reviews', () => {
    const draft = { ...item.input, attachmentId: 'missing' };
    const submit = vi.fn();
    render(<DeskForm value={draft} items={[]} accounts={[]} contacts={[]} cancel={vi.fn()} pending={false} submit={submit} />);
    const picker = screen.getByLabelText('Attachment') as HTMLSelectElement;
    expect(picker.selectedOptions[0].textContent).toContain('Attachment unavailable');
    fireEvent.submit(picker.closest('form')!);
    expect(submit).not.toHaveBeenCalled();
    fireEvent.change(picker, { target: { value: '' } });
    fireEvent.click(screen.getByText('Review'));
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: undefined }));
    expect(canReview({ ...item, input: draft })).toBe(false);
    expect(canReview({ ...item, details: [' '] })).toBe(false);
    expect(canReview({ ...item, input: { ...item.input, provider: 'google', providerAccountId: 'a', kind: 'send' } })).toBe(false);
  });

  it('never substitutes another mailbox when a saved draft account lacks send access', () => {
    const submit = vi.fn();
    const draft = { ...item.input, provider: account.provider, providerAccountId: account.id,
      kind: 'send' as const, to: ['ada@example.org'] };
    const other = { ...account, id: 'other', label: 'Personal', permissions: ['gmail.send'] };
    render(<DeskForm value={draft} items={[]} accounts={[account, other]} contacts={[]}
      cancel={vi.fn()} pending={false} submit={submit} />);
    const picker = screen.getByLabelText('Account') as HTMLSelectElement;
    expect(picker.selectedOptions[0].textContent).toBe('Choose an account');
    fireEvent.submit(picker.closest('form')!);
    expect(submit).not.toHaveBeenCalled();
    fireEvent.change(picker, { target: { value: '1' } });
    expect(screen.queryByText('Reply to a message (optional)')).toBeNull();
    fireEvent.click(screen.getByText('Review'));
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ providerAccountId: other.id }));
  });

  it('checks every recipient against the Desk address rules before requesting a review', () => {
    const submit = vi.fn();
    render(<DeskForm value={item.input} items={[]} accounts={[]} contacts={[]}
      cancel={vi.fn()} pending={false} submit={submit} />);
    for (const field of ['To', 'CC', 'BCC']) {
      const control = screen.getByLabelText(field);
      for (const invalid of ['a@company', 'a..b@example.org', 'a@-example.org', 'a'.repeat(250) + '@example.org']) {
        fireEvent.change(control, { target: { value: 'alex@example.org,' + invalid } });
        fireEvent.click(screen.getByText('Review'));
        expect(submit).not.toHaveBeenCalled();
        expect(control).toBeInvalid();
      }
      fireEvent.change(control, { target: { value: 'alex+' + field + '@example.org' } });
      expect(control).toBeValid();
    }
    fireEvent.click(screen.getByText('Review'));
    expect(submit).toHaveBeenCalledOnce();
  });

  it('checks contact addresses and allows phone-only contacts', () => {
    const submit = vi.fn();
    render(<DeskForm value={{ kind: 'contact', title: 'Sam', provider: 'local', phone: '123' }}
      items={[]} accounts={[]} contacts={[]} cancel={vi.fn()} pending={false} submit={submit} />);
    const primary = screen.getByLabelText('Email');
    const extras = screen.getByLabelText(/Additional email/);
    fireEvent.change(primary, { target: { value: 'sam@company' } });
    expect(primary).toBeInvalid();
    fireEvent.change(primary, { target: { value: "Sam.O'Neil@example.org" } });
    expect(primary).toBeValid();
    fireEvent.change(extras, { target: { value: 'a@example.org,b..c@example.org' } });
    expect(extras).toBeInvalid();
    fireEvent.change(extras, { target: { value: '' } });
    fireEvent.change(primary, { target: { value: '' } });
    fireEvent.click(screen.getByText('Review'));
    expect(submit).toHaveBeenCalledOnce();
  });

  it('binds connected contact edits to the original account', () => {
    const accounts = ['first', 'second'].map(id => ({ ...account, id, permissions: ['contacts.write', 'contacts.read'] }));
    const submit = vi.fn();
    render(<DeskForm value={{ kind: 'contact', provider: 'google', providerAccountId: 'first', resourceId: 'person',
      version: 'v1', title: 'John', email: 'john@example.org' }} items={[]} accounts={accounts} contacts={[]}
      cancel={vi.fn()} pending={false} submit={submit} />);
    expect(screen.getByLabelText('Account')).toBeDisabled();
    fireEvent.click(screen.getByText('Review'));
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ resourceId: 'person', providerAccountId: 'first' }));
  });

  it.each(['cc', 'bcc'] as const)('keeps the contact linked when moved to %s without adding it back to To', field => {
    const email = 'Ada@EXAMPLE.org';
    const source = { provider: 'local' as const, id: 'one', version: 'v1', email };
    const submit = vi.fn();
    const value = { kind: 'send' as const, provider: 'google' as const, providerAccountId: account.id,
      title: 'Test', body: 'Hello', to: [email], recipientSources: [source] };
    render(<DeskForm value={value} accounts={[{ ...account, permissions: ['gmail.send'] }]} items={[]}
      contacts={[{ ...source, title: 'Ada', detail: email, version: 'v2' }]} cancel={vi.fn()} pending={false} submit={submit} />);
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'other@example.org' } });
    fireEvent.change(screen.getByLabelText(field.toUpperCase()), { target: { value: 'Ada@example.org' } });
    expect(screen.getByText('Linked contacts')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Review'));
    expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({
      to: ['other@example.org'], [field]: [email], recipientSources: [source],
    }));
    expect(canReview({ ...item, input: submit.mock.calls[0][0] })).toBe(true);
    fireEvent.change(screen.getByLabelText('Choose a saved contact'), { target: { value: '0' } });
    fireEvent.click(screen.getByText('Review'));
    expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({
      to: ['other@example.org'], [field]: [email], recipientSources: [expect.objectContaining({ version: 'v2' })],
    }));
  });

  it('counts linked addresses across all fields without limiting unrelated manual recipients', () => {
    const sources = Array.from({ length: 26 }, (_, i) => ({
      provider: 'local' as const, id: String(i), version: 'v1', email: 'person' + i + '@example.org',
    }));
    const addresses = sources.map(source => source.email);
    render(<DeskForm value={{ ...item.input, to: addresses.slice(0, 20), cc: addresses.slice(20, 25),
      bcc: addresses.slice(25), recipientSources: sources }} items={[]} accounts={[]} contacts={[]}
      cancel={vi.fn()} pending={false} submit={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent('25 linked contacts');
    expect(screen.getByText('Review')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('BCC'), { target: { value: 'manual@example.org' } });
    expect(screen.getByText('Review')).toBeEnabled();
  });

  it('preserves contact verification on a domain case change and clears it when switching mailboxes', () => {
    const email = 'Person@EXAMPLE.test';
    const person = { id: 'p', email, provider: 'google' as const, providerAccountId: 'first', version: 'r' };
    const accounts = ['first', 'second'].map(id => ({ ...account, id, permissions: ['gmail.send', 'contacts.read'] }));
    const submit = vi.fn();
    render(<DeskForm value={{ kind: 'send', provider: 'google', providerAccountId: 'first', title: 'Test', body: 'Hi',
      to: [email], recipientSources: [person] }} items={[]} accounts={accounts} contacts={[]}
      cancel={vi.fn()} pending={false} submit={submit} />);
    const field = screen.getByLabelText('To');
    fireEvent.change(field, { target: { value: 'Person@example.test' } });
    fireEvent.click(screen.getByText('Review'));
    expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({ to: [email], recipientSources: [person] }));
    fireEvent.change(field, { target: { value: 'person@example.test' } });
    fireEvent.click(screen.getByText('Review'));
    expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({ to: ['person@example.test'], recipientSources: undefined }));
    fireEvent.change(field, { target: { value: 'Person@example.test' } });
    fireEvent.change(screen.getByLabelText('Account'), { target: { value: '1' } });
    expect(field).toHaveValue('');
  });

  it('drops the previous mailbox reply and bound recipient when changing the sending account', () => {
    const submit = vi.fn();
    const first = { ...account, permissions: ['gmail.read', 'gmail.drafts'] };
    const other = { ...first, id: 'other', label: 'Personal' };
    const reply = { ...item.input, provider: account.provider, providerAccountId: account.id,
      resourceId: 'thread', version: 'v1', to: ['ada@example.org'], cc: ['team@example.org'] };
    render(<DeskForm value={reply} items={[]} accounts={[first, other]} contacts={[]}
      cancel={vi.fn()} pending={false} submit={submit} />);
    fireEvent.change(screen.getByLabelText('Account'), { target: { value: '1' } });
    fireEvent.click(screen.getByText('Review'));
    expect(submit.mock.calls[0][0]).toMatchObject({ providerAccountId: other.id, to: [], cc: [], bcc: [] });
    expect(submit.mock.calls[0][0].resourceId).toBeUndefined();
  });

  it('explains Outlook reply constraints and clears the bound recipient when detaching', () => {
    const outlook = { provider: 'microsoft' as const, id: 'work', label: 'Outlook', permissions: ['outlook.read', 'outlook.drafts'] };
    const reply = { ...item.input, provider: outlook.provider, providerAccountId: outlook.id,
      resourceId: 'thread', version: 'v1', to: ['ada@example.org'], attachmentId: 'previous' };
    const submit = vi.fn();
    render(<DeskForm value={reply} items={[]} accounts={[outlook]} contacts={[]}
      cancel={vi.fn()} pending={false} submit={submit} />);
    expect(screen.getByLabelText('To')).toHaveProperty('readOnly', true);
    expect(screen.queryByLabelText('BCC')).toBeNull();
    expect(screen.getByText('Review')).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText('Attachment'), { target: { value: '' } });
    expect(screen.getByText('Review')).toHaveProperty('disabled', false);
    fireEvent.click(screen.getByText('Clear reply and recipients'));
    expect(screen.getByLabelText('To')).toHaveProperty('value', '');
    expect(screen.getByLabelText('BCC')).toBeTruthy();
    fireEvent.click(screen.getByText('Review'));
    expect(submit.mock.calls[0][0].resourceId).toBeUndefined();
  });

  it('clears copied recipients on a mailbox change even without a reply reference', () => {
    const submit = vi.fn();
    const work = { ...account, permissions: ['gmail.drafts'] };
    const other = { ...work, id: 'other' };
    const draft = { ...item.input, provider: account.provider, providerAccountId: account.id,
      to: ['team@example.org'], cc: ['project@example.org'], bcc: ['hidden@example.org'] };
    render(<DeskForm value={draft} items={[]} accounts={[work, other]} contacts={[]}
      cancel={vi.fn()} pending={false} submit={submit} />);
    fireEvent.change(screen.getByLabelText('Account'), { target: { value: '1' } });
    fireEvent.click(screen.getByText('Review'));
    expect(submit.mock.calls[0][0]).toMatchObject({ providerAccountId: other.id, to: draft.to, cc: [], bcc: [] });
  });

  it('checks read and write permissions together for selected mailbox and file changes', () => {
    expect(permitted({ ...account, permissions: ['gmail.organize'] }, 'organize')).toBe(false);
    expect(permitted({ ...account, permissions: ['drive.write'] }, 'edit')).toBe(false);
    const drive = { ...account, provider: 'microsoft' as const, permissions: ['onedrive.read', 'onedrive.write'] };
    expect(permitted(drive, 'document')).toBe(true);
    expect(permitted(drive, 'folder')).toBe(true);
    expect(permitted(drive, 'move')).toBe(true);
    expect(permitted(drive, 'edit')).toBe(false);
  });

  it('sends the selected contact version and address without substituting a namesake', () => {
    const submit = vi.fn();
    const contacts = ['work', 'personal'].map(id => ({
      id, title: 'Alex', detail: id, email: id + '@example.org', version: 'v1',
    }));
    render(<DeskForm value={item.input} items={[]} accounts={[]} contacts={contacts}
      cancel={vi.fn()} pending={false} submit={submit} />);
    fireEvent.change(screen.getByLabelText(/Choose a saved contact/), { target: { value: '1' } });
    fireEvent.click(screen.getByText('Review'));
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      to: ['personal@example.org'],
      recipientSources: [expect.objectContaining({ provider: 'local', id: 'personal', version: 'v1' })],
    }));
  });

  it('requires explicit inbox selection and time, labels partial counts and lets the owner stop', async () => {
    api.scheduleMailBriefing.mockResolvedValue({
      id: 'watch', provider: 'google', providerAccountId: 'account', status: 'available', partial: true,
      localTime: '13:30', lookbackHours: 12, unread: 30,
    });
    render(<InboxBriefings accounts={[account]} close={vi.fn()} />);
    const schedule = screen.getByText('Schedule checks');
    await waitFor(() => expect(screen.getByLabelText('Mailbox').matches(':disabled')).toBe(false));
    expect(schedule.hasAttribute('disabled')).toBe(true);
    expect(api.scheduleMailBriefing).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Mailbox'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText(/Check at/), { target: { value: '13:30' } });
    fireEvent.change(screen.getByLabelText(/Include unread/), { target: { value: '12' } });
    fireEvent.click(schedule);
    await screen.findByText(/At least 30 unread/);
    expect(api.scheduleMailBriefing).toHaveBeenCalledWith(expect.objectContaining({
      providerAccountId: 'account', localTime: '13:30', weekdaysOnly: true, lookbackHours: 12,
    }));
    fireEvent.click(screen.getByText('Stop checks'));
    await waitFor(() => expect(screen.queryByText(/At least 30 unread/)).toBeNull());
    expect(api.cancelMailBriefing).toHaveBeenCalledWith('watch');
  });

  it('shows eligible sent mail only and requires a future time before opting in', async () => {
    api.searchDesk.mockResolvedValue({ entries: [
      { id: 'first', title: 'Unclear sender' },
      { id: 'third', title: 'Invalid recipient', followUpEmail: 'a..b@example.org', version: 'one' },
      { id: 'second', title: 'Release', followUpEmail: 'alex@example.org', version: 'one' },
    ] });
    render(<MailFollowUps accounts={[account]} close={vi.fn()} />);
    const mailbox = screen.getByLabelText(/Check sent mail/);
    await waitFor(() => expect(mailbox.matches(':disabled')).toBe(false));
    fireEvent.change(mailbox, { target: { value: '0' } });
    fireEvent.click(await screen.findByText('Release'));
    expect(screen.queryByText('Unclear sender')).toBeNull();
    expect(screen.queryByText('Invalid recipient')).toBeNull();
    fireEvent.change(screen.getByLabelText(/Check for a reply from/), { target: { value: '2000-02-03T04:05' } });
    expect(screen.getByText('Add follow-up').hasAttribute('disabled')).toBe(true);
    expect(api.followMail).not.toHaveBeenCalled();
  });
});
