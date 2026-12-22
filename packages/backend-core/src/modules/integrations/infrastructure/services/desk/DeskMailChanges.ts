import type { DeskInput } from '../../../domain/models/Desk.js';
import { changed, type DeskHttp, fingerprint, gmail, graph, segment, unsupported } from './DeskHttp.js';
import { destinationName } from './DeskMailDestinations.js';
import { mailSource, type MailSource } from './DeskMailSources.js';

interface Change {
  action: string;
  url: string;
  method: 'POST' | 'PATCH';
  body: object;
  headers?: Record<string, string>;
}

function googleChange(input: DeskInput, source: MailSource, destination: string): Change {
  const url = gmail + '/messages/' + segment(source.entry.id) + '/modify';
  const labels = source.labels ?? [];
  const custom = input.action === 'label' || input.action === 'unlabel';
  const label = custom ? input.destinationId! : input.action === 'archive' ? 'INBOX' : 'UNREAD';
  const add = input.action === 'unread' || input.action === 'label';
  if (labels.includes(label) === add) unsupported('The Gmail message already has the requested state.');
  const change = { url, body: add ? { addLabelIds: [label] } : { removeLabelIds: [label] } };

  switch (input.action) {
    case 'archive': return { ...change, method: 'POST', action: 'Archive by removing the Inbox label' };
    case 'read': return { ...change, method: 'POST', action: 'Mark as read' };
    case 'unread': return { ...change, method: 'POST', action: 'Mark as unread' };
    case 'label': return { ...change, method: 'POST', action: 'Apply Gmail label ' + destination };
    case 'unlabel': return { ...change, method: 'POST', action: 'Remove Gmail label ' + destination };
    default: return unsupported('Choose a Gmail action.');
  }
}

function outlookChange(input: DeskInput, source: MailSource, destination: string): Change {
  const url = graph + '/messages/' + segment(source.entry.id);
  if (input.action === 'archive' || input.action === 'move') {
    const archive = input.action === 'archive';
    const destinationId = archive ? 'archive' : input.destinationId;
    if (source.folder === destinationId) unsupported('The message is already in that folder.');

    return {
      url: url + '/move', method: 'POST', body: { destinationId },
      action: 'Move to ' + (archive ? 'Outlook Archive' : destination) + '. Outlook may assign a new message ID.',
    };
  }
  if (input.action !== 'read' && input.action !== 'unread') unsupported('Choose an Outlook action.');
  const isRead = input.action === 'read';
  if (source.unread !== isRead) unsupported('The Outlook message already has the requested state.');

  return {
    url, method: 'PATCH', body: { isRead }, action: isRead ? 'Mark as read' : 'Mark as unread',
    headers: source.etag ? { 'If-Match': source.etag } : {},
  };
}

async function prepareChange(http: DeskHttp, input: DeskInput) {
  if (input.ids?.length !== 1) unsupported('Review each message separately.');
  const google = input.provider === 'google';
  const source = await mailSource(http, google, input.ids[0]);
  if (source.draft) unsupported('Select a received message instead of a draft.');
  const target = ['label', 'unlabel', 'move'].includes(input.action ?? '');
  const name = target ? await destinationName(http, google, input.destinationId!) : '';
  const change = google ? googleChange(input, source, name) : outlookChange(input, source, name);
  const { id, title, detail, version } = source.entry;
  const reference = fingerprint([id, version, input.action, input.destinationId, name]);
  const lines = [title + ' · ' + detail, change.action + ' · Review ID: ' + reference];

  return { change, lines };
}

export async function previewChange(http: DeskHttp, input: DeskInput) {
  return (await prepareChange(http, input)).lines;
}

export async function organize(
  http: DeskHttp, input: DeskInput, authorize: () => Promise<void>, approved: string[],
) {
  const { change, lines } = await prepareChange(http, input);
  // The service verifies the exact batch offset. Bind this last read to the
  // approved pair too, including the source revision and destination name.
  const confirmed = approved.some((line, index) =>
    index % 2 === 1 && line === lines[0] && approved[index + 1] === lines[1],
  );
  if (!confirmed) changed();
  await authorize();
  const result = await http.json<{ id?: string }>(change.url, change.method, change.body, change.headers);

  return result.id ? 'Message updated · ID: ' + segment(result.id) : 'Message updated';
}
