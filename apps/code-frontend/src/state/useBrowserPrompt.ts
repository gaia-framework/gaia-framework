import { useCallback, useEffect, useRef } from 'react';
import { browserPrompt } from './browserDevice';

// Serialize writes to avoid a slow encryption restoring a draft after send.
// No commands, files, attachments, tokens or approval fields are restored.
export function useBrowserPrompt(
  context: string | undefined,
  prompt: string,
  setPrompt: (text: string) => void,
) {
  const owner = useRef<string | undefined>(undefined);
  const last = useRef('');
  const queue = useRef(Promise.resolve());
  const write = useCallback((scope: string, value: string) => {
    const slot = browserPrompt(scope);
    queue.current = queue.current.then(() => slot.write(value)).catch(() => {});
  }, []);
  const discard = useCallback(() => {
    if (owner.current && last.current) write(owner.current, '');
    last.current = '';
  }, [write]);

  useEffect(() => {
    if (!context) return;
    if (owner.current === context && !prompt && last.current) {
      discard();
      return;
    }
    owner.current = context;
    last.current = prompt;
    if (prompt) {
      const timer = window.setTimeout(() => write(context, prompt), 150);
      return () => window.clearTimeout(timer);
    }
    let current = true;
    const slot = browserPrompt(context);
    void queue.current.then(() => slot.read()).then(saved => {
      if (current && saved) setPrompt(saved);
    }).catch(() => {});
    return () => { current = false; };
  }, [context, discard, prompt, setPrompt, write]);
  return discard;
}
