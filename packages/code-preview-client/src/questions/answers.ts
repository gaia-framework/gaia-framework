import type { GroupAnswer, QuestionItem } from '../CodeClient';

export type Draft = { value: string; skip: boolean };
export type Drafts = Record<string, Draft>;
const prefix = 'gaia-code-question:';

export function spoken(item: QuestionItem): Draft {
  return { value: item.draft ?? '', skip: item.skipped === true };
}

export function differsFromVoice(item: QuestionItem, edits: Drafts): boolean {
  const edit = edits[item.id];
  if (!edit || (!item.draft && !item.skipped)) return false;
  if (edit.skip || item.skipped) return edit.skip !== !!item.skipped;
  return edit.value.trim() !== item.draft?.trim();
}

export function answersFor(items: QuestionItem[], edits: Drafts) {
  return items.map((item): GroupAnswer | undefined => {
    const { skip, value } = edits[item.id] ?? spoken(item);
    if (skip) return { id: item.id, skip: true };
    return value.trim() ? { id: item.id, answer: value.trim() } : undefined;
  });
}

export function saveDrafts(key: string, drafts?: Drafts) {
  try {
    if (drafts) sessionStorage.setItem(prefix + key, JSON.stringify(drafts));
    else sessionStorage.removeItem(prefix + key);
  } catch {
    // Private windows can disable storage. In-memory drafts remain available.
  }
}

export function readDrafts(key: string, items: QuestionItem[]): Drafts {
  try {
    const saved = JSON.parse(sessionStorage.getItem(prefix + key) ?? '{}');
    return Object.fromEntries(
      items.flatMap(({ id }) => {
        const draft = saved?.[id];
        return typeof draft?.value === 'string' &&
          draft.value.length <= 4000 &&
          typeof draft.skip === 'boolean'
          ? [[id, { value: draft.value, skip: draft.skip }]]
          : [];
      }),
    );
  } catch {
    return {};
  }
}

export function clearQuestionDrafts() {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(prefix)) sessionStorage.removeItem(key);
    }
  } catch {
    // Storage is unavailable.
  }
}
