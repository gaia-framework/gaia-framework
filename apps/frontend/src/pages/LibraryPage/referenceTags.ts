import { useRef } from 'react';
import type { MediaDto } from '@gaia-framework/browser-sdk';

export function videoTags(references: readonly MediaDto[], extending: boolean) {
  const count = { video: 0, image: 0, audio: 0 };
  return references.map(({ type }) => {
    if (type === 'image') return '@Image' + ++count.image;
    if (type === 'audio') return '@Audio' + ++count.audio;
    if (extending && !count.video) {
      count.video++;
      return 'the previous video';
    }
    return '@Video' + (++count.video - Number(extending));
  });
}

export function useReferenceTags(tags: string[] | undefined, prompt: string, onPrompt: (value: string) => void) {
  const field = useRef<HTMLTextAreaElement>(null);
  const mentions = prompt.match(/@(?:image|video|audio)\d+/gi) ?? [];
  const missing = tags && mentions.find(mention => !tags.includes(mention));

  function insert(tag: string) {
    const input = field.current;
    if (!input) return;
    const before = prompt.slice(0, input.selectionStart);
    const after = prompt.slice(input.selectionEnd);
    const left = before + (/\S$/.test(before) ? ' ' : '') + tag;
    const separator = !after || /^\w/.test(after) ? ' ' : '';
    const next = left + separator + after;
    if (input.maxLength >= 0 && next.length > input.maxLength) return;

    onPrompt(next);
    requestAnimationFrame(() => {
      if (input !== field.current) return;
      input.focus();
      const cursor = left.length + separator.length;
      input.setSelectionRange(cursor, cursor);
    });
  }

  return {
    field, tags, insert,
    error: missing ? `Attach a matching reference or update ${missing}. Tags are case-sensitive.` : '',
  };
}
