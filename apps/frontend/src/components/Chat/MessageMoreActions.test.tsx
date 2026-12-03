import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageWebSources } from '@gaia-framework/browser-sdk';
import { MessageMoreActions } from './MessageMoreActions';

const { saveAudio, themeState, viewportState } = vi.hoisted(() => ({
  saveAudio: vi.fn(),
  viewportState: { desktop: false },
  themeState: { current: 'light' as 'light' | 'dark' },
}));

vi.mock('@mui/material', async importOriginal => ({
  ...await importOriginal<typeof import('@mui/material')>(),
  useMediaQuery: () => viewportState.desktop,
}));

vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: themeState.current }) }));
vi.mock('../../hooks/audio/useMessageAudioExport', () => ({
  useMessageAudioExport: () => ({ save: saveAudio, exporting: false }),
}));
vi.mock('./Voice/VoiceSessionRecordings', () => ({ VoiceSessionRecordings: () => <div>Saved recordings</div> }));

const webSources: MessageWebSources = {
  version: 1,
  entries: [
    { sourceRef: 'other', toolInvocationId: 'search', url: 'https://other.example/page', title: 'Another result',
      observedKind: 'search_result', observedAt: '2026-10-20T12:00:00Z', citedInAnswer: false },
    { sourceRef: 'cited', toolInvocationId: 'open', url: 'https://cited.example/page', title: 'Saved source',
      observedKind: 'extracted_page', observedAt: '2026-10-20T12:00:01Z', citedInAnswer: true },
  ],
};

describe('Message sources actions', () => {
  beforeEach(() => {
    themeState.current = 'light';
    saveAudio.mockClear();
    viewportState.desktop = false;
  });

  it('opens the bottom sheet from the unique-source count and restores shortcut focus', async () => {
    const user = userEvent.setup();

    render(<MessageMoreActions webSources={{ version: 1, entries: [...webSources.entries, webSources.entries[1]] }} />);
    const shortcut = screen.getByRole('button', { name: 'Sources · 2' });

    await user.click(shortcut);
    const sheet = await screen.findByRole('dialog', { name: 'Sources' });

    expect(shortcut).toHaveAttribute('aria-expanded', 'true');
    expect(sheet).toHaveClass('message-sources-sheet');
    expect(within(sheet).getAllByRole('link')).toHaveLength(2);
    await user.click(within(sheet).getByRole('button', { name: 'Close sources' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    expect(shortcut).toHaveFocus();
    expect(shortcut).toHaveAttribute('aria-expanded', 'false');
  });

  it('preserves the open sources and shortcut focus across desktop/mobile resizing', async () => {
    viewportState.desktop = true;
    const user = userEvent.setup();
    const view = render(<MessageMoreActions webSources={webSources} />);
    const shortcut = screen.getByRole('button', { name: 'Sources · 2' });

    await user.click(shortcut);

    expect(screen.getByRole('complementary')).toBeVisible();
    viewportState.desktop = false;
    view.rerender(<MessageMoreActions webSources={webSources} />);
    const sheet = await screen.findByRole('dialog', { name: 'Sources' });

    expect(within(sheet).getAllByRole('link')).toHaveLength(2);
    await user.click(within(sheet).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    expect(shortcut).toHaveFocus();
  });

  it('keeps desktop chat interactive, switches source panels and closes with Escape', async () => {
    viewportState.desktop = true;
    const user = userEvent.setup();

    render(<><button>Chat control</button><MessageMoreActions webSources={webSources} />
      <MessageMoreActions webSources={{ version: 1, entries: [webSources.entries[0]] }} /></>);
    await user.click(screen.getByRole('button', { name: 'Sources · 2' }));
    const sidebar = await screen.findByRole('complementary', { name: 'Sources' });

    expect(sidebar).toHaveClass('message-sources-sidebar');
    expect(sidebar).toHaveFocus();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Chat control' }));

    expect(screen.getByRole('button', { name: 'Chat control' })).toHaveFocus();
    const second = screen.getByRole('button', { name: 'Sources · 1' });

    await user.click(second);

    expect(screen.getAllByRole('complementary')).toHaveLength(1);
    expect(within(screen.getByRole('complementary')).getAllByRole('link')).toHaveLength(1);
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    expect(second).toHaveFocus();
  });

  it.each(['light', 'dark'] as const)('carries the selected %s theme into the portalled source panel', async theme => {
    themeState.current = theme;

    const view = render(<MessageMoreActions webSources={webSources} />);

    expect(screen.queryByRole('button', { name: 'More' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Sources/ }));

    const dialog = await screen.findByRole('dialog', { name: 'Sources' });

    expect(view.container).not.toContainElement(dialog);
    expect(dialog).toHaveClass('message-source-surface', 'message-sources-panel', theme);
    expect(dialog).not.toHaveClass(theme === 'dark' ? 'light' : 'dark');
    expect(within(dialog).getAllByRole('region').map(region => region.getAttribute('aria-label')))
      .toEqual(['Cited in answer', 'Other retrieved sources']);
    expect(within(dialog).getAllByRole('heading').map(heading => heading.textContent))
      .toEqual(['Sources', 'Cited in answer', 'Other retrieved sources']);
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeVisible();
  });

  it('updates an open source panel when the selected theme changes', async () => {
    const user = userEvent.setup();

    themeState.current = 'dark';

    const view = render(<MessageMoreActions webSources={webSources} />);

    themeState.current = 'light';
    view.rerender(<MessageMoreActions webSources={webSources} />);
    await user.click(screen.getByRole('button', { name: /Sources/ }));

    const dialog = await screen.findByRole('dialog', { name: 'Sources' });

    expect(dialog).toHaveClass('light');
    themeState.current = 'dark';
    view.rerender(<MessageMoreActions webSources={webSources} />);

    expect(dialog).toHaveClass('dark');
    expect(dialog).not.toHaveClass('light');
    expect(within(dialog).getAllByRole('link').map(link => link.textContent)).toEqual(['Saved source', 'Another result']);
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: /Sources/ })).toHaveFocus());
  });

  it('opens the saved sources using the keyboard, cited first, and closes with Escape', async () => {
    const user = userEvent.setup();

    render(<MessageMoreActions webSources={webSources} />);

    const more = screen.getByRole('button', { name: /Sources/ });

    await user.tab();

    expect(more).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(more).toHaveAttribute('aria-expanded', 'true');

    const dialog = await screen.findByRole('dialog', { name: 'Sources' });

    expect(within(dialog).getAllByRole('link').map(link => link.textContent)).toEqual(['Saved source', 'Another result']);
    expect(within(dialog).getByText('cited.example · Opened')).toBeVisible();
    expect(within(dialog).getByText('other.example · Search result')).toBeVisible();
    expect(within(dialog).getByRole('link', { name: 'Saved source' })).toHaveAttribute('rel', 'noopener noreferrer');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(more).toHaveFocus());
  });

  it('treats titles as text and excludes unsafe URLs', async () => {
    const entries = ['javascript:alert(1)', 'data:text/html,bad', 'file:///tmp/test', 'https://user:password@example.com', 'https://example.com/\nredirect']
      .map((url, index) => ({ ...webSources.entries[0], sourceRef: `unsafe-${index}`, url }));

    render(<MessageMoreActions webSources={{ version: 1, entries: [
        ...entries,
        { ...webSources.entries[0], title: '<img src=x onerror=alert(1)>', url: 'https://safe.example/' },
      ] }} />);
    fireEvent.click(screen.getByRole('button', { name: /Sources/ }));

    const dialog = await screen.findByRole('dialog');

    expect(within(dialog).getAllByRole('link')).toHaveLength(1);
    expect(within(dialog).getByRole('link')).toHaveTextContent('<img src=x onerror=alert(1)>');
    expect(dialog.querySelector('img')).toBeNull();
  });

  it.each(['light', 'dark'] as const)('shows one titled, opened page when search and extraction overlap in %s mode', async theme => {
    themeState.current = theme;

    const url = 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map';

    render(<MessageMoreActions webSources={{ version: 1, entries: [
        { ...webSources.entries[0], url, title: 'Array.prototype.map() - JavaScript | MDN' },
        { ...webSources.entries[1], url, title: undefined },
      ] }} />);
    fireEvent.click(screen.getByRole('button', { name: /Sources/ }));

    const dialog = await screen.findByRole('dialog', { name: 'Sources' });

    expect(within(dialog).getAllByRole('link')).toHaveLength(1);
    expect(within(dialog).getByRole('link', { name: 'Array.prototype.map() - JavaScript | MDN' })).toHaveAttribute('href', url);
    expect(within(dialog).getByText('developer.mozilla.org · Opened')).toBeVisible();
    expect(within(dialog).getByRole('region', { name: 'Cited in answer' })).toBeVisible();
    expect(within(dialog).queryByRole('region', { name: 'Other retrieved sources' })).toBeNull();
  });

  it('keeps only audio actions in the menu while sources use their badge', async () => {
    themeState.current = 'dark';
    render(<MessageMoreActions webSources={webSources} sessionId="call" entryId="entry" />);

    expect(screen.getAllByRole('button', { name: 'More' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));

    expect(await screen.findByRole('menuitem', { name: 'Export message audio' })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: 'View sources' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('menuitem')).toHaveLength(2);
    expect(screen.getByRole('menu').closest('.message-source-surface')).toHaveClass('dark');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export message audio' }));

    expect(saveAudio).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Call recordings & export' }));

    expect(await screen.findByText('Saved recordings')).toBeVisible();
  });

  it('keeps old messages without sources free of an empty menu', () => {
    const view = render(<MessageMoreActions />);

    expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
    view.rerender(<MessageMoreActions webSources={{ version: 1, entries: [] }} />);

    expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
  });

  it('loads optional decorative icons only in the dialog and restores a globe on image failure', async () => {
    const faviconUrl = 'https://cited.example/favicon.ico';
    const entries = webSources.entries.map(source => ({ ...source, faviconUrl: source.citedInAnswer ? faviconUrl : undefined }));
    const view = render(<MessageMoreActions webSources={{ version: 1, entries }} />);

    expect(document.querySelector('.message-source-icon img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Sources/ }));

    const dialog = await screen.findByRole('dialog', { name: 'Sources' });
    const icon = dialog.querySelector('img')!;
    const slot = icon.parentElement!;

    expect(icon).toHaveAttribute('src', faviconUrl);
    expect(icon).toHaveAttribute('alt', '');
    expect(icon).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(icon).toHaveAttribute('crossorigin', 'anonymous');
    expect(icon).toHaveAttribute('loading', 'lazy');
    expect(slot).toHaveAttribute('aria-hidden', 'true');
    expect(slot.querySelector('svg')).not.toBeNull();
    fireEvent.load(icon);

    expect(icon).toHaveClass('is-loaded');
    expect(slot.querySelector('svg')).toBeNull();
    fireEvent.error(icon);

    expect(slot.querySelector('img')).toBeNull();
    expect(slot.querySelector('svg')).not.toBeNull();
    expect(within(dialog).getByRole('link', { name: 'Saved source' })).toHaveAttribute('href', entries[1].url);
    expect(within(dialog).getByText('cited.example · Opened')).toBeVisible();

    const changed = entries.map(source => ({ ...source, faviconUrl: source.citedInAnswer ? 'https://cited.example/new-icon.png' : undefined }));

    view.rerender(<MessageMoreActions webSources={{ version: 1, entries: changed }} />);

    expect(dialog.querySelector('img')).toHaveAttribute('src', 'https://cited.example/new-icon.png');
    expect(dialog.querySelector('img')).not.toHaveClass('is-loaded');
  });

  it.each(['light', 'dark'] as const)('keeps all 20 long-titled sources, fallback icons and Close keyboard-accessible in %s', async theme => {
    themeState.current = theme;

    const user = userEvent.setup();
    const entries = Array.from({ length: 20 }, (_, index) => ({
      ...webSources.entries[index < 5 ? 1 : 0], sourceRef: `source-${index}`,
      title: `Page ${index + 1} — ${'long title '.repeat(16)}`, url: `https://source.example/page-${index}`,
      faviconUrl: index % 3 === 0 ? 'https://source.example/icon.png' : index % 3 === 1 ? undefined : 'javascript:alert(1)',
    }));

    render(<MessageMoreActions webSources={{ version: 1, entries }} />);
    await user.click(screen.getByRole('button', { name: /Sources/ }));

    const dialog = await screen.findByRole('dialog', { name: 'Sources' });

    expect(dialog).toHaveClass(theme);
    expect(within(dialog).getAllByRole('link')).toHaveLength(20);
    expect(within(within(dialog).getByRole('region', { name: 'Cited in answer' })).getAllByRole('link')).toHaveLength(5);
    expect(within(within(dialog).getByRole('region', { name: 'Other retrieved sources' })).getAllByRole('link')).toHaveLength(15);
    expect(dialog.querySelectorAll('.message-source-icon')).toHaveLength(20);
    expect(dialog.querySelectorAll('.message-source-icon img')).toHaveLength(7);
    expect(dialog.querySelectorAll('.message-source-icon svg')).toHaveLength(20);

    await user.tab();

    expect(within(dialog).getByRole('button', { name: 'Close sources' })).toHaveFocus();

    for (let index = 0; index < 20; index++) {
      await user.tab();
      expect(within(dialog).getAllByRole('link')[index]).toHaveFocus();
    }

    await user.tab();

    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: /Sources/ })).toHaveFocus());
  });
});
