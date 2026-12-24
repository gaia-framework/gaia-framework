import { useState } from 'react';

const presets = {
  'Node.js': {
    start: 'node inspect',
    step: 'step',
    over: 'next',
    resume: 'cont',
    trace: 'backtrace',
    list: 'list(5)',
    stop: '.exit',
  },
  Python: {
    start: 'python3 -m pdb',
    step: 'step',
    over: 'next',
    resume: 'continue',
    trace: 'where',
    list: 'list',
    stop: 'quit',
  },
};
export function DebugControls({ busy, send }: { busy: boolean; send: (line: string) => void }) {
  const [language, set] = useState<keyof typeof presets>('Node.js'),
    [path, type] = useState(''),
    [line, at] = useState('');
  const commands = presets[language];
  const allowed =
    /^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(path) &&
    !path.split('/').includes('..') &&
    (language === 'Node.js' ? /\.[cm]?js$/.test(path) : path.endsWith('.py'));
  return (
    <details className="debug-controls">
      <summary>Debugger controls</summary>
      <p>
        Use a fresh shell. The debugger runs the selected script in this isolated copy. Wait for its prompt
        between commands.
      </p>
      <div className="ops">
        <select
          value={language}
          aria-label="Debugger"
          disabled={busy}
          onChange={(e) => set(e.target.value as keyof typeof presets)}
        >
          {Object.keys(presets).map((lang) => (
            <option key={lang}>{lang}</option>
          ))}
        </select>
        <input
          aria-label="Script path"
          placeholder={language === 'Node.js' ? 'src/main.js' : 'main.py'}
          value={path}
          maxLength={500}
          onChange={(e) => type(e.target.value)}
        />
        <button type="button" disabled={busy || !allowed} onClick={() => send(commands.start + ' ./' + path)}>
          Start debugger
        </button>
      </div>
      <div className="ops">
        <input
          aria-label="Breakpoint line"
          inputMode="numeric"
          placeholder="Line"
          value={line}
          maxLength={7}
          onChange={(e) => at(e.target.value)}
        />
        <button
          type="button"
          disabled={busy || !/^[1-9]\d{0,6}$/.test(line)}
          onClick={() => send(language === 'Node.js' ? 'setBreakpoint(' + line + ')' : 'break ' + line)}
        >
          Set breakpoint
        </button>
        {Object.entries({
          Step: commands.step,
          'Step over': commands.over,
          Continue: commands.resume,
          Stack: commands.trace,
          Source: commands.list,
          'Quit debugger': commands.stop,
        }).map(([name, command]) => (
          <button key={name} type="button" disabled={busy} onClick={() => send(command)}>
            {name}
          </button>
        ))}
      </div>
    </details>
  );
}
