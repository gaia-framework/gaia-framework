import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../types';
import Message from './Messages/Message';

vi.mock('../../hooks/useServices', () => {
  const mediaService = { getMedia: vi.fn(), listImageModels: vi.fn().mockResolvedValue({ models: [] }) };
  return { useServices: () => ({
    mediaService,
    speechService: { synthesize: vi.fn() },
    realtimeService: { getEntryReplay: vi.fn() },
  }) };
});
vi.mock('../../hooks/audio/useAudio', () => ({ useAudio: () => ({
  volume: 1, handleAudioPlay: vi.fn(), handleAudioEnd: vi.fn(),
}) }));
vi.mock('../../hooks/useVoices', () => ({ default: () => ({ currentVoice: undefined }) }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));

const sourceUrl = 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map';
const message = (text: string): ChatMessage => ({
  id: 'markdown-answer', role: 'assistant', content: [{ type: 'text', text }],
});

function expectLocalFootnotes(block: Element) {
  const references = block.querySelectorAll<HTMLAnchorElement>('a[data-footnote-ref]');

  expect(references.length).toBeGreaterThan(0);
  references.forEach(reference => {
    expect(block).toContainElement(document.getElementById(reference.getAttribute('href')!.slice(1)));

    const description = document.getElementById(reference.getAttribute('aria-describedby')!);

    expect(block).toContainElement(description);
    expect(description).toHaveTextContent('Footnotes');
  });
  block.querySelectorAll<HTMLAnchorElement>('a[data-footnote-backref]').forEach(backlink => {
    expect(block).toContainElement(document.getElementById(backlink.getAttribute('href')!.slice(1)));
  });
}

describe('Message Markdown', () => {
  it.each(['text', 'intermediate_text'] as const)('makes a bare citation clickable in %s without sentence punctuation', type => {
    render(<Message message={{ id: 'citation', role: 'assistant', content: [{ type, text: `Source: ${sourceUrl}.` }] }} />);

    expect(screen.getByRole('link', { name: sourceUrl })).toHaveAttribute('href', sourceUrl);
  });

  it.each(['persisted', 'streaming'] as const)('makes bare citations clickable in expanded %s reasoning', kind => {
    const reasoning: ChatMessage = kind === 'persisted'
      ? { id: 'reasoning', role: 'assistant', content: [{ type: 'reasoning_text', text: `Check ${sourceUrl}.` }] }
      : { ...message('Answer'), reasoningText: `Check ${sourceUrl}.` };

    render(<Message message={reasoning} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show Reasoning' }));

    expect(screen.getByRole('link', { name: sourceUrl })).toHaveAttribute('href', sourceUrl);
  });

  it('preserves explicit Markdown links and angle-bracket autolinks', () => {
    render(<Message message={message(`[MDN](${sourceUrl}) and <https://example.com/reference?q=map#result>`)} />);

    expect(screen.getByRole('link', { name: 'MDN' })).toHaveAttribute('href', sourceUrl);
    expect(screen.getByRole('link', { name: 'https://example.com/reference?q=map#result' }))
      .toHaveAttribute('href', 'https://example.com/reference?q=map#result');
  });

  it('preserves footnote reference targets and accessible return links', () => {
    render(<Message message={message('Claim[^note].\n\n[^note]: Evidence footnote.')} />);

    const reference = screen.getByRole('link', { name: '1' });

    expect(reference.id).not.toBe('');
    expect(reference).toHaveAttribute('data-footnote-ref');
    expect(reference).toHaveAccessibleDescription('Footnotes');
    expect(reference).not.toHaveAttribute('node');
    expect(document.getElementById(reference.getAttribute('href')!.slice(1))).toHaveTextContent('Evidence footnote.');
    expect(screen.getByRole('heading', { name: 'Footnotes' })).toHaveAttribute('id', reference.getAttribute('aria-describedby'));

    const returnLink = screen.getByRole('link', { name: 'Back to reference 1' });

    expect(returnLink).toHaveAttribute('href', `#${reference.id}`);
    expect(returnLink).toHaveAttribute('data-footnote-backref');
  });

  it('isolates repeated footnote labels across messages and keeps IDs stable when an answer is saved', () => {
    const first: ChatMessage = { ...message('First[^1].\n\n[^1]: First evidence.'), id: undefined, isStreaming: true };
    const second: ChatMessage = { ...message('Second[^1].\n\n[^1]: Second evidence.'), id: 'second' };
    const { container, rerender } = render(<><Message message={first} /><Message message={second} /></>);

    container.querySelectorAll('.markdown').forEach(expectLocalFootnotes);

    const ids = Array.from(container.querySelectorAll('[id]'), element => element.id);

    expect(new Set(ids).size).toBe(ids.length);

    rerender(<><Message message={{ ...first, id: 'saved-first', isStreaming: false }} /><Message message={second} /></>);

    expect(Array.from(container.querySelectorAll('[id]'), element => element.id)).toEqual(ids);
    container.querySelectorAll('.markdown').forEach(expectLocalFootnotes);
  });

  it('isolates footnotes in each answer, intermediate, persisted and streaming reasoning block', () => {
    const footnote = (label: string) => `${label}[^1].\n\n[^1]: ${label} evidence.`;
    const { container } = render(<Message message={{ id: 'mixed-footnotes', role: 'assistant',
      reasoningText: footnote('Live reasoning'), content: [
        { type: 'reasoning_text', contentItemId: 'reason-one', text: footnote('First reasoning') },
        { type: 'reasoning_text', contentItemId: 'reason-two', text: footnote('Second reasoning') },
        { type: 'intermediate_text', text: footnote('Progress') },
        { type: 'text', text: footnote('First answer') },
        { type: 'text', text: footnote('Second answer') },
      ] }} />);

    screen.getAllByRole('button', { name: /^Show Reasoning/ }).forEach(button => fireEvent.click(button));

    const blocks = container.querySelectorAll('.reasoning-text, .message-content-item');

    expect(blocks).toHaveLength(6);
    blocks.forEach(expectLocalFootnotes);

    const ids = Array.from(container.querySelectorAll('[id]'), element => element.id);

    expect(new Set(ids).size).toBe(ids.length);
  });

  it('keeps inline and fenced code URLs inert through the existing CodeBlock renderer', () => {
    const { container } = render(<Message message={message(
      `\`${sourceUrl}\`\n\n\`\`\`javascript\nconst source = "https://example.com/code";\n\`\`\``,
    )} />);

    expect(screen.queryByRole('link')).toBeNull();
    expect(container.querySelector('.inline-code')).toHaveTextContent(sourceUrl);
    expect(container.querySelector('.code-block code')).toHaveTextContent('https://example.com/code');
  });

  it('retains URL sanitization and does not execute literal HTML', () => {
    const { container } = render(<Message message={message(
      '[Unsafe](javascript:alert%281%29) [Data](data:text/html,hello)\n\n<img src=x onerror=alert(1)>',
    )} />);

    expect(container.querySelector('a[href^="javascript:"], a[href^="data:"], img, script')).toBeNull();
    expect(screen.getByText('Unsafe')).toBeInTheDocument();
    expect(screen.getByText('Data')).toBeInTheDocument();
  });

  it('resolves attachment citations only through the matching structured media item', () => {
    const mediaId = '58b8d061-50b9-49dd-a967-0e050a5cd8bc';
    const missingId = '88b8d061-50b9-49dd-a967-0e050a5cd8bc';

    render(<Message message={{ id: 'attachment', role: 'assistant', content: [
        { type: 'text', text: `[report.zip](attachment://${mediaId}) [missing](attachment://${missingId})` },
        { type: 'file', mediaId, url: 'https://delivery.example/report.zip', fileName: 'report.zip',
          mimeType: 'application/zip', fileSize: 1024, urlExpiresAt: '2099-01-01T00:00:00Z' },
      ] }} />);

    const download = screen.getByRole('link', { name: 'report.zip' });

    expect(download).toHaveAttribute('href', 'https://delivery.example/report.zip');
    expect(download).toHaveAttribute('target', '_blank');
    expect(download).toHaveAttribute('rel', 'noopener noreferrer');
    expect(download).toHaveAttribute('download');
    expect(screen.getByText('missing').closest('a')).toBeNull();
  });

  it('shows the tool image once when the assistant echoes an attachment image reference', () => {
    const text = 'Done. ![Duplicate lake](attachment://58b8d061-50b9-49dd-a967-0e050a5cd8bc) ![Map](https://example.com/map.png)';
    const { container } = render(<Message message={{ ...message(text), content: [
      { type: 'tool_invocation', toolInvocationId: 'result', toolId: 'imageGeneration', functionName: 'generate_image',
        status: 'completed', displayResult: { value: { images: [{ type: 'image', mediaId: 'saved', url: '/lake.jpg' }] }, redactions: [], collapsed: [] } },
      { type: 'text', text },
    ] }} />);
    expect(Array.from(container.querySelectorAll('img'), img => img.getAttribute('src'))).toEqual(['/lake.jpg', 'https://example.com/map.png']);
    expect(screen.queryByText('Duplicate lake')).not.toBeInTheDocument();
    expect(screen.getByText('Done.')).toBeVisible();
  });

  it('keeps surrounding prose without issuing an image request for an internal attachment ID', () => {
    render(<Message message={message('An alpine lake. ![Lake](attachment://58b8d061-50b9-49dd-a967-0e050a5cd8bc)')} />);
    expect(screen.getByText('An alpine lake.')).toBeVisible();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('renders GFM tables and read-only task lists with clickable cell citations', () => {
    render(<Message message={message(
      `| Source | Purpose |\n| :--- | ---: |\n| ${sourceUrl} | \`Documentation\` |\n\n- [x] Retrieved\n- [ ] Reviewed`,
    )} />);

    const region = screen.getByRole('region', { name: 'Message table' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region).toContainElement(screen.getByRole('table'));
    expect(screen.getByRole('columnheader', { name: 'Purpose' })).toHaveStyle({ textAlign: 'right' });
    expect(screen.getByText('Documentation').tagName).toBe('CODE');
    expect(screen.getAllByRole('row')).toHaveLength(2);
    expect(screen.getByRole('link', { name: sourceUrl })).toHaveAttribute('href', sourceUrl);

    const tasks = screen.getAllByRole('checkbox');

    expect(tasks).toHaveLength(2);
    expect(tasks[0]).toBeChecked();
    expect(tasks[1]).not.toBeChecked();
    tasks.forEach(task => expect(task).toBeDisabled());
  });
});
