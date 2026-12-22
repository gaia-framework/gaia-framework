import type { DeskEntry } from '../../../domain/models/Desk.js';
import { changed, type DeskHttp, gmail, graph, segment, unsupported } from './DeskHttp.js';
import { safeLine } from './DeskMailSources.js';

interface GmailLabel {
  type: string;
  id: string;
  name: string;
}

interface Folder {
  id: string;
  displayName: string;
  isHidden: boolean;
}

interface FolderBatch {
  responses: {
    id: string;
    status: number;
    body: { id?: string; value?: Folder[]; '@odata.nextLink'?: string };
  }[];
}

const blockedFolders = ['deleteditems', 'junkemail', 'drafts', 'outbox', 'sentitems'];
const limit = 50;

function gmailLabel(label: GmailLabel): DeskEntry {
  if (label.type !== 'user' || !/^Label_\d+$/u.test(label.id) || !label.name || safeLine(label.name, 225) !== label.name)
    unsupported('Select a custom Gmail label that can be displayed safely.');

  return { id: label.id, title: label.name, kind: 'label', detail: 'Gmail label' };
}

function verifiedFolders(batch: FolderBatch, query: string) {
  const results = new Map(batch.responses.map(response => [response.id, response]));
  if (results.size !== batch.responses.length || batch.responses.some(response => response.status !== 200))
    unsupported('Outlook could not verify the destination folders. Try again later.');
  const page = results.get('folders')?.body;
  if (!page?.value) changed();
  const denied = new Set(blockedFolders.map(name => {
    const id = results.get(name)?.body.id;
    if (!id) changed();

    return id;
  }));
  const rows = page.value.slice(0, limit).filter(folder =>
    folder.isHidden === false && !denied.has(folder.id) && !!folder.displayName
    && !blockedFolders.includes(folder.id.toLowerCase()) && folder.id !== 'recoverableitemsdeletions'
    && safeLine(folder.displayName, 256) === folder.displayName && folder.displayName.toLowerCase().includes(query),
  );

  return {
    entries: rows.map(folder => ({
      id: folder.id, title: folder.displayName, kind: 'folder', detail: 'Outlook folder',
    })),
    partial: !!page['@odata.nextLink'] || page.value.length > limit,
  };
}

export async function destinations(http: DeskHttp, google: boolean, query = '') {
  const text = query.trim().toLowerCase();
  if (google) {
    const data = await http.json<{ labels: GmailLabel[] }>(gmail + '/labels');
    const labels = data.labels.filter(label => label.type === 'user' && /^Label_\d+$/u.test(label.id)
      && !!label.name && label.name.toLowerCase().includes(text) && safeLine(label.name, 225) === label.name);

    return { entries: labels.slice(0, limit).map(gmailLabel), partial: labels.length > limit };
  }

  // Localized display names are not reliable enough to exclude Trash or Junk.
  // Only these fixed read operations can enter a Graph batch.
  const requests = [
    { id: 'folders', method: 'GET', url: '/me/mailFolders?$top=' + limit + '&$select=id,displayName,isHidden' },
    ...blockedFolders.map(id => ({ id, method: 'GET', url: '/me/mailFolders/' + id + '?$select=id' })),
  ];

  return verifiedFolders(await http.json<FolderBatch>(new URL('$batch', graph).href, 'POST', { requests }), text);
}

export async function destinationName(http: DeskHttp, google: boolean, id: string) {
  const key = segment(id);
  if (google) {
    if (!/^Label_\d+$/u.test(id)) changed();
    const label = gmailLabel(await http.json<GmailLabel>(gmail + '/labels/' + key));
    if (label.id !== id) changed();

    return label.title;
  }

  const { entries } = await destinations(http, false);
  const target = entries.find(entry => entry.id === id);
  if (!target) unsupported('Choose a visible Outlook folder. Restricted folders are not available.');

  return target.title;
}
