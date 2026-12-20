import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DeskItem } from '@gaia-framework/core-sdk';
import DeskReview, { canReview } from './DeskReview';
import DeskForm, { permitted } from './DeskForm';
import InboxBriefings from './InboxBriefings';
import MailFollowUps from './MailFollowUps';

const api = vi.hoisted(() => ({
  mailBriefings: vi.fn(async () => ({ items: [] })),
  scheduleMailBriefing: vi.fn(),
  cancelMailBriefing: vi.fn(),
  mailFollowUps: vi.fn(async () => ({ items: [] })),
  followMail: vi.fn(),
  searchDesk: vi.fn(),
}));
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({
  insightsService: api, integrationsService: { desk: api },
}) }));

const account = { provider: 'google' as const, id: 'account', label: 'Work', permissions: ['gmail.read'] };
const item: DeskItem = {
  createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(),
  digest: 'b'.repeat(64), revision: 2, status: 'pending', id: 'id',
  input: { kind: 'draft', provider: 'local', title: 'A draft', body: '<img src=x onerror=alert(1)>' },
  details: ['Private to GAIA'],
};

describe('Personal desk', () => {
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
      { id: 'second', title: 'Release', followUpEmail: 'alex@example.org', version: 'one' },
    ] });
    render(<MailFollowUps accounts={[account]} close={vi.fn()} />);
    const mailbox = screen.getByLabelText(/Check sent mail/);
    await waitFor(() => expect(mailbox.matches(':disabled')).toBe(false));
    fireEvent.change(mailbox, { target: { value: '0' } });
    fireEvent.click(await screen.findByText('Release'));
    expect(screen.queryByText('Unclear sender')).toBeNull();
    fireEvent.change(screen.getByLabelText(/Check for a reply from/), { target: { value: '2000-02-03T04:05' } });
    expect(screen.getByText('Add follow-up').hasAttribute('disabled')).toBe(true);
    expect(api.followMail).not.toHaveBeenCalled();
  });
});
