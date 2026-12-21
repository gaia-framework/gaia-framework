import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import DeskMessageLink from './DeskMessageLink';

const integrationsService = vi.hoisted(() => ({ desk: { getDeskMessageLink: vi.fn() } }));
const { desk } = integrationsService;
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({ integrationsService }) }));

const gmail = { provider: 'google' as const, providerAccountId: 'work', messageId: 'a123' };
const outlook = { ...gmail, provider: 'microsoft' as const };
const googleUrl = 'https://mail.google.com/mail/u/?authuser=me%40example.org#all/a123';
const microsoftUrl = 'https://outlook.office.com/mail/deeplink/read/AB%2F123';

function simulateTab() {
  const tab = { opener: window as Window | null, location: { replace: vi.fn() }, close: vi.fn(), closed: false };
  vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
  return tab;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('Original mail links', () => {
  it.each([
    [gmail, googleUrl],
    [outlook, microsoftUrl],
    [outlook, 'https://outlook.live.com/owa/?ItemID=abc&viewmodel=ReadMessageItem'],
    [outlook, 'https://outlook.office365.com/owa/?ItemID=abc&viewmodel=ReadMessageItem'],
  ] as const)('opens only an explicitly requested original in its selected provider %j', async (source, url) => {
    const tab = simulateTab();
    desk.getDeskMessageLink.mockResolvedValueOnce({ url });
    render(<DeskMessageLink source={source} />);
    expect(desk.getDeskMessageLink).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith(url));
    expect(tab.opener).toBeNull();
    expect(desk.getDeskMessageLink).toHaveBeenCalledWith(source);
  });

  it.each([
    googleUrl.replace('https:', 'http:'),
    googleUrl.replace('mail.google.com', 'mail.google.com.example.org'),
    googleUrl.replace('mail.google.com', 'mail.google.com:8080'),
    googleUrl.replace('mail.google.com', 'user@mail.google.com'),
    googleUrl.replace('#all/a123', '#all/ff90'),
    googleUrl.replace('#all', '&continue=https://example.org/#all'),
    microsoftUrl,
    'javascript:alert(1)',
  ])('closes the tab for an unsupported response %s', async url => {
    const tab = simulateTab();
    desk.getDeskMessageLink.mockResolvedValueOnce({ url });
    render(<DeskMessageLink source={gmail} />);
    fireEvent.click(screen.getByText(/Open original in Gmail/));
    expect(await screen.findByRole('status')).toHaveTextContent('unavailable');
    expect(tab.close).toHaveBeenCalled();
    expect(tab.location.replace).not.toHaveBeenCalled();
  });

  it('ignores delayed lookups after leaving the review', async () => {
    const tab = simulateTab();
    const result = Promise.withResolvers<{ url: string }>();
    desk.getDeskMessageLink.mockReturnValueOnce(result.promise);
    const view = render(<DeskMessageLink source={outlook} />);
    fireEvent.click(screen.getByText(/Open original in Outlook/));
    view.unmount();
    await act(async () => result.resolve({ url: microsoftUrl }));
    expect(tab.close).toHaveBeenCalled();
    expect(tab.location.replace).not.toHaveBeenCalled();
  });
});
