import type { CallLine, SpeechOptions } from '@gaia-framework/code-preview-client';

export type TranscriptPage = { messages: CallLine[]; before?: string; after?: string };

const pageSize = 80;

// An empty model list can still have archived calls. Older hosts omit the flag.
export function canLoadCallHistory(options?: SpeechOptions) {
  return options !== undefined && options.historyEnabled !== false;
}

// Older hosts return all messages without cursors. Page that single response
// locally so opening history never mounts the entire conversation.
export function needsLocalPaging(source: TranscriptPage) {
  return !source.before && !source.after && source.messages.length > pageSize;
}

export function transcriptPage(source: TranscriptPage, pagesBack: number): TranscriptPage {
  if (!needsLocalPaging(source)) return source;

  const lastPage = Math.floor((source.messages.length - 1) / pageSize);
  const page = Math.max(0, Math.min(pagesBack, lastPage));
  const end = source.messages.length - page * pageSize;
  const start = Math.max(0, end - pageSize);
  const messages = source.messages.slice(start, end);
  return {
    messages,
    before: start > 0 ? messages[0].id : undefined,
    after: page > 0 ? messages.at(-1)!.id : undefined,
  };
}
