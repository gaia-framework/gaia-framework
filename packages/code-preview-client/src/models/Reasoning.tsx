import { useCallback, useState } from 'react';
import type { CodeCapabilities, CodeSession } from '../CodeClient';

export function reasoningLabel(value: string) {
  switch (value) {
    case '':
      return 'Auto';
    case 'xhigh':
      return 'Extra high';
    case 'max':
      return 'Maximum';
    default:
      return value.charAt(0).toUpperCase() + value.slice(1);
  }
}

export function useCodeReasoning(
  caps: CodeCapabilities | null | undefined,
  model: string | undefined,
  session?: CodeSession,
) {
  const [choices, setChoices] = useState<Map<string, string>>(() => new Map());
  const supported = model ? caps?.reasoningEfforts?.[model] : undefined;
  const levels = Array.isArray(supported) ? supported.filter((v) => typeof v === 'string' && v) : [];
  const key = 'gaia.code.reasoning:' + model;
  let choice = choices.get(key);
  if (choice === undefined && levels.length) {
    try {
      choice = localStorage.getItem(key) ?? undefined;
    } catch {
      // Disabled browser storage still permits an in-memory preference.
    }
  }
  const previous = session?.model === model ? session?.reasoningEffort : undefined;
  const effort = levels.find((v) => v === (choice ?? previous));
  // A re-paired draft belongs to this tab. Keep its choice even if another
  // tab has since changed the model preference, without overwriting that preference.
  const restoreEffort = useCallback((id: string, value: string | null | undefined) => {
    if (value !== undefined) {
      setChoices((current) => new Map(current).set('gaia.code.reasoning:' + id, value ?? ''));
    }
  }, []);
  const set = (value: string) => {
    if (!model || (value && !levels.includes(value))) return;
    restoreEffort(model, value);
    try {
      localStorage.setItem(key, value);
    } catch {
      // Keep the selection in this window.
    }
  };
  // Omit on legacy servers. An explicit Auto clears a previous effort on this model.
  const requested = levels.length || (previous && caps?.reasoningEfforts) ? (effort ?? null) : undefined;

  return { requested, effort, set, levels, restoreEffort, available: !!levels.length };
}
