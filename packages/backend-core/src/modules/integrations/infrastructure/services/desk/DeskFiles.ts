import { randomUUID } from 'node:crypto';
import type { DeskContext } from '../../../application/ports/providers/DeskGateway.js';
import type { DeskInput } from '../../../domain/models/Desk.js';
import { changed, DeskHttp, drive, fingerprint, requireVersion, segment, unsupported } from './DeskHttp.js';
import { type FileInfo, checkOrganization, confirmWrite, driveFields, googleDoc, googleFolder, lookup } from './DeskDriveItems.js';
import { docReview, readDoc, replaceDoc } from './DeskGoogleDocs.js';
import { checkCopy, writeOneDrive } from './DeskOneDrive.js';

export { searchFiles as findFiles } from './DeskDriveItems.js';

async function compareDocs(http: DeskHttp, input: DeskInput) {
  if (input.provider !== 'google' || input.ids?.length !== 2 || input.ids[0] === input.ids[1])
    unsupported('Choose two different Google Docs for text comparison.');
  const [left, right] = await Promise.all(input.ids.map(async id => {
    const file = await lookup(http, true, id, false, false);
    if (file.mimeType !== googleDoc) unsupported('Choose two Google Docs for text comparison.');
    const snapshot = await readDoc(http, id);
    const current = await lookup(http, true, id, false, false);
    requireVersion(file.version, current.version!);

    return { name: file.name, version: file.version, text: snapshot.text.split('\n') };
  }));
  const differences: string[] = [];
  for (let i = 0; i < Math.max(left.text.length, right.text.length); i++) {
    if (left.text[i] === right.text[i]) continue;
    differences.push('Line ' + (i + 1) + '\n− ' + (left.text[i] ?? '') + '\n+ ' + (right.text[i] ?? ''));
    if (differences.length > 200) unsupported('Too many differences for a complete review.');
  }

  return [
    'Text comparison only. Formatting and comments are excluded.',
    '− ' + left.name + ' · ' + left.version, '+ ' + right.name + ' · ' + right.version,
    ...(differences.length ? differences : ['No text differences']),
  ];
}

async function sourceDetails(http: DeskHttp, input: DeskInput, source: FileInfo) {
  const google = input.provider === 'google';
  const version = google ? source.version : source.eTag;
  requireVersion(input.version, version!);
  const parent = google ? source.parents?.[0] : source.parentReference?.id;
  const details = ['Private original: ' + source.name + ' · ' + version, 'Current folder: ' + (parent ?? 'My Drive')];
  if (input.kind === 'edit') {
    if (!google || source.mimeType !== googleDoc)
      unsupported('Choose a Google Doc. For Word, create a separate revised copy.');
    const doc = await readDoc(http, source.id);

    return [...details, ...docReview(doc, input.body).lines];
  }
  if (google && input.kind !== 'copy')
    unsupported('Open Drive for changes without conditional version support.');
  checkOrganization(source, input.title);
  if (input.kind === 'move' && (input.title !== source.name || input.destinationId === parent))
    unsupported('Choose another folder. Rename the file separately.');
  if (input.kind === 'rename' && input.title === source.name) unsupported('Choose a new name.');

  return details;
}

async function destinationDetails(http: DeskHttp, input: DeskInput, source?: FileInfo) {
  const google = input.provider === 'google';
  if (!input.destinationId) {
    if (input.kind === 'edit' || input.kind === 'rename') return [];
    if (input.kind === 'move' || input.kind === 'copy') changed();

    return [google ? 'Destination: My Drive'
      : 'Destination: GAIA app folder. OneDrive may create it. If it appears shared, choose a private folder instead.'];
  }
  const folder = await lookup(http, google, input.destinationId, true);
  if (!google && source && source.parentReference?.driveId !== folder.parentReference?.driveId)
    unsupported('Choose a folder in the same drive.');
  if (!google && source && input.kind === 'copy') await checkCopy(http, source, folder.id, input.title);
  const version = google ? folder.version : folder.eTag;

  return ['Private folder: ' + folder.name + ' · ' + folder.id + ' · ' + version];
}

async function inspectWrite(http: DeskHttp, context: DeskContext) {
  const { input, document } = context;
  const google = input.provider === 'google';
  if (input.provider === 'local') changed();
  const source = input.resourceId ? await lookup(http, google, input.resourceId) : undefined;
  const details = source ? await sourceDetails(http, input, source) : [];
  if (input.kind !== 'edit') {
    const name = input.format === 'googleDoc' ? input.title : document?.name ?? input.title;
    details.push('Name: ' + name);
  }
  details.push(...await destinationDetails(http, input, source));

  return { details, source };
}

export async function previewFiles(http: DeskHttp, context: DeskContext) {
  if (context.input.kind === 'compare') return compareDocs(http, context.input);

  return (await inspectWrite(http, context)).details;
}

async function createDriveFile(http: DeskHttp, context: DeskContext, authorize: () => Promise<void>) {
  const { input, document } = context;
  const metadata = {
    name: input.format === 'googleDoc' ? input.title : document?.name ?? input.title,
    parents: input.destinationId ? [input.destinationId] : undefined,
  };
  const fields = '?fields=' + driveFields;
  let created: FileInfo;
  if (input.kind === 'folder' || input.kind === 'copy') {
    const copy = input.kind === 'copy';
    const target = copy ? drive + '/' + segment(input.resourceId) + '/copy' : drive;
    await authorize();
    created = await http.json<FileInfo>(target + fields, 'POST', copy ? metadata : { ...metadata, mimeType: googleFolder });
  } else {
    if (input.kind !== 'document' || !document) changed();
    const boundary = randomUUID();
    const header = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'
      + JSON.stringify({ ...metadata, mimeType: input.format === 'googleDoc' ? googleDoc : document.mimeType })
      + '\r\n--' + boundary + '\r\nContent-Type: ' + document.mimeType + '\r\n\r\n';
    const body = Buffer.concat([Buffer.from(header), document.bytes, Buffer.from('\r\n--' + boundary + '--\r\n')]);
    await authorize();
    created = await http.json<FileInfo>('https://www.googleapis.com/upload/drive/v3/files' + fields + '&uploadType=multipart',
      'POST', body, { 'Content-Type': 'multipart/related; boundary=' + boundary });
  }

  return confirmWrite(() => verifyDriveWrite(http, input, metadata.name, created));
}

async function verifyDriveWrite(http: DeskHttp, input: DeskInput, name: string, item: FileInfo) {
  if (!item.id || item.name !== name || item.shared !== false || !item.ownedByMe || item.trashed) changed();
  if (input.destinationId && item.parents?.[0] !== input.destinationId) changed();
  if (input.kind === 'copy') {
    const original = await lookup(http, true, input.resourceId!);
    requireVersion(input.version, original.version!);
    if (item.id === original.id || item.mimeType !== original.mimeType) changed();

    return 'Copy created';
  }
  if (input.kind === 'folder') {
    if (item.mimeType !== googleFolder) changed();

    return 'Folder created';
  }
  if (input.format === 'googleDoc' && item.mimeType !== googleDoc) changed();

  return 'Saved to Google Drive';
}

export async function applyFiles(
  http: DeskHttp, context: DeskContext, approved: string[], authorize: () => Promise<void>,
) {
  const { input } = context;
  if (input.kind === 'edit') {
    if (input.provider !== 'google' || !input.resourceId) changed();
    const current = await lookup(http, true, input.resourceId);
    requireVersion(input.version, current.version!);
    if (current.mimeType !== googleDoc) changed();

    return replaceDoc(http, input, approved, authorize);
  }
  // Rebind the exact provider snapshot at the dispatch boundary. Earlier lines carry sender and artifact data.
  const { details, source } = await inspectWrite(http, context);
  if (fingerprint(approved.slice(-details.length)) !== fingerprint(details)) changed();
  if (input.provider === 'google') return createDriveFile(http, context, authorize);

  return writeOneDrive(http, context, source, authorize);
}
