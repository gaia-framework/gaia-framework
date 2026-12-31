export type TurnDraftMode = 'reuse' | 'quote';
export type InsertTurn = (mode: TurnDraftMode, text: string) => string;

export const promptLimit = 4000;

// Match the server's UTF-16 limit. Keep existing drafts and code blocks intact.
export function appendTurn(draft: string, mode: TurnDraftMode, text: string) {
  if (text.length > promptLimit || !text.trim()) return;

  const addition =
    mode === 'quote'
      ? text
          .split(/\r\n?|\n/)
          .map((line) => '> ' + line)
          .join('\n') + '\n\n'
      : text;
  const merged = draft.trim() ? draft + '\n\n' + addition : addition;
  return merged.length <= promptLimit ? merged : undefined;
}
