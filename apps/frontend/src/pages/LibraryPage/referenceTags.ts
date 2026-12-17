import { useRef, useState } from 'react';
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

const removedSlot = /\[removed (?:image|audio|video)\]/;
const videoMentions = /@(?:Image|Video|Audio)\d+|\bthe previous video\b/gi;
const imageMentions = /@Image\d+\b/gi;

function slotFor(tag: string) {
  const kind = tag === 'the previous video' ? 'video' : tag.slice(1).replaceAll(/\d/g, '').toLowerCase();
  return '[removed ' + kind + ']';
}

export function useReferenceTags(
  items: readonly MediaDto[], tags: string[] | undefined, prompt: string, onPrompt: (value: string) => void,
  kind: 'image' | 'video',
) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [paused, setPaused] = useState<Map<string, string>>();
  const pattern = kind === 'image' ? imageMentions : videoMentions;
  const mentions = prompt.match(pattern) ?? [];
  const missing = tags && mentions.find(mention => mention.startsWith('@') && !tags.includes(mention));
  const removed = prompt.match(removedSlot)?.[0];

  // Rewrite all labels in one pass so a renumbered clip cannot take another clip's instructions.
  // Keep the bindings while a different provider is selected, even if the selection changes.
  function reassign(next: string[] | undefined, selection = items) {
    const bound = tags ? new Map(tags.map((tag, i) => [tag, items[i].id])) : paused;
    if (!bound) return;
    if (!next) {
      setPaused(bound);
      return;
    }

    setPaused(undefined);
    const labels = new Map(selection.map((item, i) => [item.id, next[i]]));
    const updated = prompt.replace(pattern, mention => {
      const tag = mention.startsWith('@') ? mention : 'the previous video';
      const id = bound.get(tag);
      if (!id || labels.get(id) === tag) return mention;
      return labels.get(id) ?? slotFor(tag);
    });
    if (updated !== prompt) onPrompt(updated);
  }

  function validationError() {
    if (removed && (tags || paused)) return 'Replace ' + removed + ' with a reference tag or delete it from the prompt.';
    if (!tags && mentions.some(mention => paused?.has(mention.startsWith('@') ? mention : 'the previous video'))) {
      return 'Switch back to a model that supports these reference tags or remove them from the prompt.';
    }
    return missing ? 'Attach a matching reference or update ' + missing + '. Tags are case-sensitive.' : '';
  }

  function insert(tag: string) {
    const input = field.current;
    if (!input) return;
    const slot = slotFor(tag);
    const index = prompt.indexOf(slot);
    const before = prompt.slice(0, index < 0 ? input.selectionStart : index);
    const after = prompt.slice(index < 0 ? input.selectionEnd : index + slot.length);
    const left = before + (index < 0 && /\S$/.test(before) ? ' ' : '') + tag;
    const separator = index < 0 && (!after || /^\w/.test(after)) ? ' ' : '';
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

  return { field, tags, insert, reassign, error: validationError() };
}
