import { useEffect, useRef, useState } from 'react';
import { FiCheck, FiCopy } from 'react-icons/fi';

type Props = { label: string; text: string; detail?: string };

export function CopyText({ text, label, detail }: Props) {
  const [result, show] = useState('');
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
    let message: string;
    try {
      await navigator.clipboard.writeText(text);
      message = 'Copied';
    } catch {
      message = 'Copy unavailable. Select the source instead.';
    }
    if (generation.current !== current) return;
    show(message);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(
      () => {
        if (generation.current === current) show('');
      },
      message === 'Copied' ? 1500 : 3000,
    );
  }
  return (
    <span className="copy-document">
      <button
        type="button"
        className="icon"
        aria-label={label}
        title={detail ? label + ' · ' + detail : label}
        onClick={copy}
      >
        {result === 'Copied' ? <FiCheck className="copy-check" /> : <FiCopy />}
      </button>
      <span role="status" className={result && result !== 'Copied' ? 'copy-error' : 'copy-feedback'}>
        {result}
      </span>
    </span>
  );
}
