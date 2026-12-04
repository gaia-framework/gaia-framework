import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../types';
import MessageList from './MessageList';

const styles = ['MessageList.css', 'Message.css']
  .map(file => readFileSync(resolve(process.cwd(), 'src/components/Chat/Messages', file), 'utf8'))
  .join('\n');

vi.mock('../../../hooks/useServices', () => ({
  useServices: () => ({
    mediaService: { getMedia: vi.fn() },
    speechService: { synthesize: vi.fn() },
    realtimeService: { getEntryReplay: vi.fn() },
  }),
}));

vi.mock('../../../hooks/audio/useAudio', () => ({
  useAudio: () => ({ volume: 1, handleAudioPlay: vi.fn(), handleAudioEnd: vi.fn() }),
}));

vi.mock('../../../hooks/useVoices', () => ({ default: () => ({ currentVoice: undefined }) }));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));

const nativeImage = { type: 'image' as const, mediaId: 'generated', url: '/generated.jpeg' };
const assistant: ChatMessage = {
  renderKey: 'native-image-result',
  role: 'assistant',
  content: [
    nativeImage,
    { type: 'reasoning_text', text: 'Preserve the triangle and background.' },
    { type: 'text', text: 'Here is the blue triangle.' },
  ],
};

describe('Native assistant image presentation', () => {
  it.each(['light', 'dark'])('aligns images and edit actions with reply content in %s theme', theme => {
    const { container, rerender } = render(
      <MemoryRouter>
        <style>{styles}</style>
        <div className={`App ${theme}`}><MessageList messages={[assistant]} /></div>
      </MemoryRouter>,
    );
    const image = screen.getByRole('img');
    const gallery = container.querySelector('.image-gallery')!;
    const reply = container.querySelector('.message.assistant')!;

    expect(gallery.parentElement).toBe(reply);
    expect(getComputedStyle(reply).paddingLeft).toBe('16px');
    expect(getComputedStyle(gallery).paddingInline).not.toBe('16px');
    expect(gallery).toContainElement(screen.getByRole('button', { name: 'Use for edit' }));
    expect(reply).toContainElement(screen.getByRole('button', { name: 'Copy' }));
    expect(getComputedStyle(gallery).boxSizing).toBe('border-box');
    expect(getComputedStyle(gallery).maxWidth).toBe('100%');
    expect(getComputedStyle(gallery).flexWrap).toBe('wrap');
    expect(getComputedStyle(image).width).toBe('100%');
    expect(getComputedStyle(image).height).toBe('100%');
    expect(getComputedStyle(image).objectFit).toBe('cover');
    expect(getComputedStyle(image.parentElement!).height).toBe('100%');
    expect(getComputedStyle(image.closest('.image-wrapper')!).height).toBe('100px');
    fireEvent.load(image);

    const persisted: ChatMessage = {
      ...assistant,
      id: 'persisted',
      content: [...assistant.content, { type: 'text', text: 'Updated assistant text.' }],
    };

    rerender(
      <MemoryRouter>
        <style>{styles}</style>
        <div className={`App ${theme}`}>
          <MessageList messages={[persisted]} />
        </div>
      </MemoryRouter>,
    );

    expect(screen.getByRole('img')).toBe(image);
    expect(container.querySelector('.image-gallery')).toBe(gallery);
  });

  it('preserves right-aligned user attachments without the assistant inset', () => {
    const { container } = render(
      <>
        <style>{styles}</style>
        <MessageList messages={[{ role: 'user', content: [{ type: 'image', url: '/upload.jpeg' }] }]} />
      </>,
    );
    const gallery = container.querySelector('.message-container.user .image-gallery')!;

    expect(getComputedStyle(gallery).alignSelf).toBe('flex-end');
    expect(getComputedStyle(gallery).paddingInline).not.toBe('16px');
    expect(screen.queryByRole('button', { name: 'Use for edit' })).not.toBeInTheDocument();
  });

  it.each(['light', 'dark'])('shows a sent selection on its original image and full-size preview in %s mode', async theme => {
    const source = { type: 'image' as const, mediaId: 'source', url: '/source.png' };
    const optimistic = { maskMediaId: 'mask', maskUrl: 'data:image/png;base64,cGFpbnQ=' };
    const signed = { ...optimistic, maskUrl: '/signed-mask.png', maskUrlExpiresAt: '2026-12-04T00:00:00Z' };
    const unrelated = { ...source, mediaId: 'other', url: '/other.png', editSelection: { ...signed, maskMediaId: 'other-mask' } };
    const resolve = vi.fn().mockResolvedValue('blob:owned-mask');
    const chat = (selection: typeof optimistic, persisted = false) => <MemoryRouter><div className={`App ${theme}`}>
      <MessageList onRefreshMediaUrl={resolve} messages={[
        { role: 'user', renderKey: 'sent', ...(persisted ? { id: 'saved', sequence: 1 } : {}),
          content: [{ ...source, editSelection: selection }, unrelated] },
        { role: 'assistant', content: [unrelated] },
      ]} />
    </div></MemoryRouter>;
    const view = render(chat(optimistic));
    const original = screen.getByRole('button', { name: 'Open attachment 1 with painted selection' });
    const overlay = () => original.querySelector<HTMLElement>('.painted-selection-overlay');
    expect(overlay()?.style.maskImage).toContain(optimistic.maskUrl);
    expect(view.container.querySelectorAll('.painted-selection-overlay')).toHaveLength(1);
    expect(resolve).not.toHaveBeenCalled();
    view.rerender(chat(signed, true));
    await waitFor(() => expect(overlay()?.style.maskImage).toContain('blob:owned-mask'));
    expect(resolve.mock.calls.map(([id]) => id)).toEqual(['mask']);
    expect(within(original).getByRole('img')).toHaveAttribute('src', '/source.png');
    fireEvent.click(original);
    const dialog = screen.getByRole('dialog', { name: 'Image preview' });
    const full = within(dialog).getByRole('img');
    const toggle = within(dialog).getByRole('checkbox', { name: 'Show painted selection' });
    expect(full).toHaveAttribute('src', '/source.png');
    expect(dialog.querySelector<HTMLElement>('.painted-selection-overlay')?.style.maskImage).toContain('blob:owned-mask');
    fireEvent.click(toggle);
    expect(dialog.querySelector('.painted-selection-overlay')).toBeNull();
    expect(full).toHaveAttribute('src', '/source.png');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close image preview' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open attachment 2' }));
    expect(screen.queryByRole('checkbox', { name: 'Show painted selection' })).not.toBeInTheDocument();
  });

  it('keeps the original available when an owned selection cannot be read', async () => {
    const resolve = vi.fn().mockRejectedValue(new Error('Unavailable'));
    const view = render(<MessageList onRefreshMediaUrl={resolve} messages={[{ role: 'user', content: [
      { type: 'image', mediaId: 'source', url: '/source.png', editSelection: { maskMediaId: 'mask', maskUrl: '/expired' } },
    ] }]} />);
    expect(await screen.findByText('Selection preview unavailable')).toBeVisible();
    expect(screen.getByRole('img')).toHaveAttribute('src', '/source.png');
    expect(view.container.querySelector('.painted-selection-overlay')).toBeNull();
  });

  it('inherits the compact caption inset instead of adding a second mobile inset', () => {
    const { container } = render(<style>{styles}</style>);
    const rules = Array.from(container.querySelector('style')!.sheet!.cssRules);
    const mobileRules = rules
      .filter(rule => rule.type === CSSRule.MEDIA_RULE)
      .map(rule => rule as CSSMediaRule)
      .filter(rule => rule.conditionText === '(max-width: 540px)')
      .flatMap(rule => Array.from(rule.cssRules) as CSSStyleRule[]);
    const caption = mobileRules.find(rule => rule.selectorText === '.message.voice-caption.assistant')!;
    const extraGalleryInset = mobileRules.find(rule => rule.selectorText ===
      '.message-container.voice-caption-container.assistant > .image-gallery')!;

    expect(caption.style.getPropertyValue('padding-inline')).toBe('0.5rem');
    expect(extraGalleryInset).toBeUndefined();
  });

  it('renders reasoning, text and images in saved order, before message actions', () => {
    const message: ChatMessage = {
      ...assistant,
      content: [assistant.content[1], assistant.content[2], assistant.content[0]],
    };
    render(<MessageList messages={[message]} />);

    const reasoning = screen.getByRole('button', { name: 'Show Reasoning' });
    const text = screen.getByText('Here is the blue triangle.');
    const image = screen.getByRole('img');
    const copy = screen.getByRole('button', { name: 'Copy' });

    expect(reasoning.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(text.compareDocumentPosition(image) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(image.compareDocumentPosition(copy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps image-first replies image-first and groups only consecutive visible images', () => {
    const { container } = render(<MemoryRouter><MessageList messages={[{
      role: 'assistant',
      content: [
        { type: 'image', mediaId: 'first', url: '/first.png' },
        { type: 'image', mediaId: 'second', url: '/second.png' },
        { type: 'text', text: 'Between the pictures.' },
        { type: 'image', mediaId: 'third', url: '/third.png' },
      ],
    }]} /></MemoryRouter>);
    const galleries = container.querySelectorAll('.image-gallery');
    const images = screen.getAllByRole('img');
    const text = screen.getByText('Between the pictures.');

    expect(galleries).toHaveLength(2);
    expect(galleries[0].querySelectorAll('img')).toHaveLength(2);
    expect(images.map(image => image.getAttribute('src'))).toEqual(['/first.png', '/second.png', '/third.png']);
    expect(images[1].compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(text.compareDocumentPosition(images[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Use for edit' })).toHaveLength(3);
  });

  it('retains image-only previews when text precedes them at hydration and URLs rotate', () => {
    const initial: ChatMessage = { ...assistant, isStreaming: true, content: [assistant.content[0]] };
    const { container, rerender } = render(<MessageList messages={[initial]} />);
    const image = screen.getByRole('img');
    const gallery = container.querySelector('.image-gallery');
    fireEvent.load(image);

    const saved: ChatMessage = {
      ...initial,
      id: 'saved-reply',
      isStreaming: false,
      content: [
        { type: 'text', text: 'Here is the generated image.' },
        { ...nativeImage, contentItemId: 'saved-image' },
      ],
    };
    rerender(<MessageList messages={[saved]} />);

    expect(screen.getByRole('img')).toBe(image);
    expect(container.querySelector('.image-gallery')).toBe(gallery);
    expect(container.querySelector('.spinner-container')).toBeNull();

    rerender(<MessageList messages={[{
      ...saved,
      content: [saved.content[0], { ...nativeImage, contentItemId: 'saved-image', url: '/generated.jpeg?signature=rotated' }],
    }]} />);

    expect(screen.getByRole('img')).toBe(image);
    expect(image).toHaveAttribute('src', '/generated.jpeg?signature=rotated');
    expect(container.querySelector('.spinner-container')).toBeNull();
  });

  it('shows native images with reasoning and technical cards hidden', () => {
    render(<MessageList showReasoningText={false} showToolInvocations={false} messages={[assistant]} />);

    expect(screen.queryByRole('button', { name: 'Show Reasoning' })).not.toBeInTheDocument();
    expect(screen.getByRole('img')).toBeVisible();
    expect(screen.getByText('Here is the blue triangle.')).toBeVisible();
  });

  it('preserves visible voice-task previews outside collapsed task details', () => {
    const { container } = render(<MemoryRouter>
      <style>{styles}</style>
      <MessageList messages={[{
        ...assistant,
        voice: { kind: 'task_result', sessionId: 'voice-session' },
      }]} />
    </MemoryRouter>);
    const gallery = container.querySelector<HTMLDivElement>('.image-gallery')!;
    const details = container.querySelector<HTMLDetailsElement>('.voice-result-details')!;

    expect(screen.getByRole('img')).toBeVisible();
    expect(details).not.toHaveAttribute('open');
    expect(details).not.toContainElement(gallery);
    expect(getComputedStyle(gallery).paddingInline).toBe('1rem');
    expect(screen.getByRole('button', { name: 'Use for edit' })).toBeVisible();
    expect(container.querySelectorAll('img')).toHaveLength(1);
  });
});
