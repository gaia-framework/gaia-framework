import { useEffect, useRef, useState } from 'react';
import { FiCheck, FiCopy } from 'react-icons/fi';

type Props = { label: string; text: string; detail?: string; showLabel?: boolean; path?: boolean };

export function CopyText({ text, label, detail, showLabel, path }: Readonly<Props>) {
  const [result, setResult] = useState('');
  const generation = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      ++generation.current;
      window.clearTimeout(timer.current);
    },
    [],
  );

  async function copy() {
    const current = ++generation.current;
    window.clearTimeout(timer.current);
    setResult('');
    let message: string;
    try {
      await navigator.clipboard.writeText(text);
      message = 'Copied';
    } catch {
      message = path ? 'Select the path to copy it manually.' : 'Copy unavailable. Select the text instead.';
    }
    if (generation.current !== current) return;
    setResult(message);
    if (path && message !== 'Copied') return;
    timer.current = window.setTimeout(
      () => {
        if (generation.current === current) setResult('');
      },
      message === 'Copied' ? 1500 : 3000,
    );
  }

  return (
    <span
      className="copy-document"
      onBlur={(event) => {
        if (path && !event.currentTarget.contains(event.relatedTarget)) setResult('');
      }}
    >
      <button
        type="button"
        className={showLabel ? undefined : 'icon'}
        aria-label={label}
        title={detail ? label + ' · ' + detail : label}
        onClick={copy}
      >
        {result === 'Copied' ? <FiCheck className="copy-check" /> : <FiCopy />}
        {showLabel && label}
      </button>
      <output className={result && result !== 'Copied' ? 'copy-error' : 'copy-feedback'}>
        {result}
        {path && result && result !== 'Copied' && (
          <input aria-label="File path" value={text} readOnly onFocus={(event) => event.target.select()} />
        )}
      </output>
    </span>
  );
}

export function CopyPath({ path, inMenu = false }: Readonly<{ path: string; inMenu?: boolean }>) {
  return (
    <CopyText
      key={path}
      label={inMenu ? 'Copy path' : 'Copy path · ' + path}
      detail={inMenu ? path : undefined}
      text={path}
      showLabel={inMenu}
      path
    />
  );
}
