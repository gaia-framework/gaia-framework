import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CodeBlock from './CodeBlock';
import ReactMarkdown from 'react-markdown';

describe('code copying', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('copies textual code children supplied by the real Markdown renderer', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<ReactMarkdown components={{ code: CodeBlock }}>{'```typescript\nconst value = "🌍";\n```'}</ReactMarkdown>);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByRole('button', { name: 'Copied!' })).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith('const value = "🌍";\n');
  });

  it('reports success only after the exact code was copied', async () => {
    let finish!: () => void;
    const writeText = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<CodeBlock className="language-typescript">{'const value = "🌍";\n'}</CodeBlock>);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith('const value = "🌍";\n');
    expect(screen.queryByText('Copied!')).not.toBeInTheDocument();
    await act(async () => finish());
    expect(screen.getByRole('button', { name: 'Copied!' })).toBeInTheDocument();
  });

  it('keeps copy feedback tied to the code actually written as a message streams', async () => {
    let finish!: () => void;
    const writeText = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const markdown = (code: string) => <ReactMarkdown components={{ code: CodeBlock }}>{`\`\`\`js\n${code}\n\`\`\``}</ReactMarkdown>;
    const view = render(markdown('first'));
    const button = screen.getByRole('button', { name: 'Copy' });
    fireEvent.click(button);
    view.rerender(markdown('first plus more'));
    await act(async () => finish());
    expect(button).toHaveAccessibleName('Copy');
    expect(writeText).toHaveBeenLastCalledWith('first\n');

    fireEvent.click(button);
    await act(async () => finish());
    expect(button).toHaveAccessibleName('Copied!');
    expect(writeText).toHaveBeenLastCalledWith('first plus more\n');
    view.rerender(markdown('complete'));
    expect(button).toHaveAccessibleName('Copy');
  });

  it('keeps the latest clipboard result when a previous attempt settles later', async () => {
    let failFirst!: (error: Error) => void;
    const writeText = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((_, reject) => { failFirst = reject; }))
      .mockResolvedValueOnce(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<CodeBlock className="language-text">same code</CodeBlock>);
    const button = screen.getByRole('button', { name: 'Copy' });
    fireEvent.click(button);
    fireEvent.click(button);
    await screen.findByRole('button', { name: 'Copied!' });
    await act(async () => failFirst(new Error('previous attempt failed')));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(button).toHaveAccessibleName('Copied!');
  });

  it.each(['denied', 'unavailable'])('keeps the code accessible when clipboard access is %s', async mode => {
    vi.stubGlobal('navigator', mode === 'denied'
      ? { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } }
      : {});
    render(<CodeBlock className="language-text">{'original code\n'}</CodeBlock>);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByRole('status')).toHaveTextContent('copy it manually');
    expect(screen.queryByText('Copied!')).not.toBeInTheDocument();
    expect(screen.getByText('original code')).toBeInTheDocument();
  });
});
