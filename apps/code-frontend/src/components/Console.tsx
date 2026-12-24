import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { CodeClient, ShellOutput } from '@gaia-framework/code-preview-client';

export default function Console({
  api,
  id,
  initial,
  report,
}: {
  api: CodeClient;
  id: string;
  initial: ShellOutput;
  report: (t: ShellOutput) => void;
}) {
  const node = useRef<HTMLDivElement>(null);
  const [error, warn] = useState('');
  const start = useRef(initial);
  useEffect(() => {
    const root = node.current!;
    const terminal = new Terminal({
      scrollback: 2000,
      allowProposedApi: false,
      allowTransparency: false,
      theme: { background: '#141517', foreground: '#e2e6e9' },
      fontFamily: 'Consolas, monospace',
      fontSize: 14,
      cursorBlink: true,
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(root);
    let active = true,
      reading = false,
      keys = '',
      resize = true,
      sequence = start.current.sequence,
      offset = 0,
      timer: number | undefined;
    function schedule(ms: number) {
      clearTimeout(timer);
      if (active) timer = window.setTimeout(sync, ms);
    }
    async function sync() {
      if (!active || reading) return;
      if (document.hidden) {
        schedule(600);
        return;
      }
      reading = true;
      const op = keys ? 'keys' : resize ? 'resize' : 'read';
      const chunk = keys.slice(0, 2048);
      keys = keys.slice(chunk.length);
      if (op === 'resize') resize = false;
      try {
        const t = await api.shell(id, {
          id: start.current.id,
          op,
          vt: true,
          offset,
          sequence,
          keys: chunk,
          cols: Math.min(terminal.cols, 500),
          rows: Math.min(terminal.rows, 250),
        });
        if (!active) return;
        if (t.offset === undefined || t.data === undefined) throw Error('No terminal stream');
        if (offset && t.offset - offset !== t.data.length) terminal.reset();
        if (t.data) terminal.write(t.data);
        offset = t.offset;
        sequence = t.sequence;
        report(t);
        schedule(keys ? 0 : 140);
      } catch {
        if (!active) return;
        active = false;
        warn(
          'Connection interrupted. Return to line mode to check the shell. Unconfirmed input was not resent.',
        );
      } finally {
        reading = false;
      }
    }
    const observer = new ResizeObserver(() => {
      fit.fit();
      resize = true;
      schedule(120);
    });
    observer.observe(root);
    terminal.onData((data) => {
      if (!active) return;
      if (keys.length + data.length > 8192) {
        warn('Input too long. Paste smaller sections.');
        return;
      }
      keys += data;
      schedule(10);
    });
    fit.fit();
    terminal.focus();
    schedule(0);
    return () => {
      active = false;
      clearTimeout(timer);
      observer.disconnect();
      terminal.dispose();
    };
  }, [api, id, report]);
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <div className="vt" ref={node} />
    </>
  );
}
