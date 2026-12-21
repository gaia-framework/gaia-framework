import type { DeskHttp } from './DeskHttp.js';
import { unsupported } from './DeskHttp.js';
import { mailLimit, mailSource, type MailSource } from './DeskMailSources.js';

// These are evidence cues, never inferred obligations or instructions for a tool.
const request = /\?|\b(?:please|let me know|can you|could you|would you|reply|confirm|respond|rsvp)\b/iu;
const date = /\b(?:\d{1,4}[/.-]\d{1,2}(?:[/.-]\d{1,4})?|today|tomorrow|deadline|by [0-9]|due|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/iu;
const groups = ['Possible replies', 'Dates or deadlines', 'For reference'];

function category(source: MailSource) {
  const text = source.entry.title + ' ' + source.excerpt;
  if (request.test(text)) return 0;

  return date.test(text) ? 1 : 2;
}

export async function summarizeMail(http: DeskHttp, google: boolean, ids: string[]) {
  if (!ids.length || ids.length > mailLimit || new Set(ids).size !== ids.length)
    unsupported('Select up to ten distinct messages.');
  const sources: MailSource[] = [];
  // Bound simultaneous requests to a single mailbox, including on hosted Graph.
  for (let index = 0; index < ids.length; index += 3) {
    const batch = ids.slice(index, index + 3);

    sources.push(...await Promise.all(batch.map(id => mailSource(http, google, id))));
  }
  const unread = sources.filter(source => source.unread).length;
  // Original-message links use the selection order, even after grouping by topic.
  const excerpts = sources.map((source, index) => {
    const { title, detail, id } = source.entry;
    const prefix = sources.length > 1 ? 'Message ' + (index + 1) + ' · ' : '';

    return { group: category(source), text: prefix + title + ' · ' + detail + ' · Message ID: ' + id };
  });
  const lines = groups.flatMap((heading, index) => {
    const selected = excerpts.filter(excerpt => excerpt.group === index);
    if (selected.length === 0) return [];

    return [heading, ...selected.map(excerpt => excerpt.text)];
  });

  return [
    sources.length + ' selected · ' + unread + ' unread · Excerpts only. Check dates and requests in the originals.',
    ...lines,
  ];
}
