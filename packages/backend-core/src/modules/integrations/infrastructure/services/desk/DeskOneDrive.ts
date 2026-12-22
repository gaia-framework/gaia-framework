import { setTimeout as wait } from 'node:timers/promises';
import { ExternalProviderRejection } from '../../../../../shared/integrations/ExternalProviderRejection.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import type { DeskContext } from '../../../application/ports/providers/DeskGateway.js';
import { changed, DeskHttp, graph, requireVersion, segment, unsupported } from './DeskHttp.js';
import { type FileInfo, confirmWrite, graphFields, lookup, privateOneDriveItem } from './DeskDriveItems.js';

const root = graph + '/drive';
const failOnConflict = '?@microsoft.graph.conflictBehavior=fail';

async function appFolder(http: DeskHttp, authorize: () => Promise<void>) {
  // Microsoft can provision the application folder on the first GET. This must never run in preview.
  await authorize();
  const item = await http.json<FileInfo>(root + '/special/approot?$select=' + graphFields);
  try {
    privateOneDriveItem(item, true);
    // A newly provisioned app folder can initially omit inherited permissions.
    // Validate its normal driveItem view before putting any user content in it.
    const current = await lookup(http, false, item.id, true);
    if (current.parentReference?.driveId !== item.parentReference?.driveId) changed();

    return current.id;
  } catch (error) {
    if (!(error instanceof AppError) || ![409, 422].includes(error.statusCode)) throw error;
    // Only the app folder itself may have been provisioned. The requested write has not started.
    throw new ExternalProviderRejection(422, 'Choose a private OneDrive folder.', 'desk_onedrive_private_folder_required');
  }
}

function verifyTarget(item: FileInfo, name: string, parent: string, folder = false) {
  if (!item.id || item.parentReference?.id !== parent || item.name !== name) changed();
  privateOneDriveItem(item, folder);
}

async function create(http: DeskHttp, context: DeskContext, authorize: () => Promise<void>) {
  const { input, document } = context;
  const parent = input.destinationId ?? await appFolder(http, authorize);
  const destination = root + '/items/' + segment(parent);
  if (input.kind === 'folder') {
    await authorize();
    const folder = await http.json<FileInfo>(destination + '/children' + failOnConflict,
      'POST', { name: input.title, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' });
    verifyTarget(folder, input.title, parent, true);

    return 'Folder created';
  }
  if (!document) changed();
  const url = destination + ':/' + encodeURIComponent(document.name) + ':/content' + failOnConflict;
  await authorize();
  const file = await http.json<FileInfo>(url, 'PUT', document.bytes, { 'Content-Type': document.mimeType });
  verifyTarget(file, document.name, parent);
  if (file.size !== document.bytes.length) changed();

  return 'Saved to OneDrive';
}

async function findCopy(http: DeskHttp, folder: string, title: string) {
  // Use the authenticated drive endpoint, never the external Location URL of an async operation.
  const url = root + '/items/' + segment(folder) + '/children?$top=200&$select=' + graphFields;
  const result = await http.json<{ value: FileInfo[]; '@odata.nextLink'?: string }>(url);
  if (result['@odata.nextLink']) unsupported('Choose a smaller folder so the new copy can be verified.');

  return result.value.find(item => item.name.toLowerCase() === title.toLowerCase());
}

function contentKey(item: FileInfo) {
  const hashes = item.file?.hashes;

  return hashes?.sha256Hash ?? hashes?.sha1Hash ?? hashes?.quickXorHash;
}

export async function checkCopy(http: DeskHttp, item: FileInfo, folder: string, title: string) {
  if (!contentKey(item) || item.size === undefined)
    unsupported('Open OneDrive to copy files without a verifiable content fingerprint.');
  if (await findCopy(http, folder, title)) changed();
}

async function copy(
  http: DeskHttp, file: FileInfo, folder: string, title: string, authorize: () => Promise<void>,
) {
  // Copy fails on conflict by default. Personal OneDrive does not support the override.
  const url = root + '/items/' + segment(file.id) + '/copy';
  await authorize();
  await http.json(url, 'POST', { name: title, parentReference: { id: folder } }, { 'If-Match': file.eTag! });

  return confirmWrite(() => verifyCopy(http, file, folder, title));
}

async function verifyCopy(http: DeskHttp, file: FileInfo, folder: string, title: string) {
  // 202 Accepted confirms submission only. No retry of the write, even if the response is lost.
  for (const delay of [0, 250, 750, 1500, 3000]) {
    if (delay) await wait(delay);
    const result = await findCopy(http, folder, title);
    if (!result) continue;
    verifyTarget(result, title, folder);
    if (result.id === file.id || result.size !== file.size || contentKey(result) !== contentKey(file)) changed();
    const original = await lookup(http, false, file.id);
    requireVersion(file.eTag, original.eTag!);

    return 'Copy verified in OneDrive';
  }

  return changed();
}

export async function writeOneDrive(
  http: DeskHttp, context: DeskContext, source: FileInfo | undefined, authorize: () => Promise<void>,
) {
  const { input } = context;
  if (input.kind === 'document' || input.kind === 'folder') return create(http, context, authorize);
  if (!source) changed();
  if (input.kind === 'copy') return copy(http, source, input.destinationId!, input.title, authorize);
  if (input.kind !== 'rename' && input.kind !== 'move') changed();
  const parent = input.destinationId ?? source.parentReference?.id;
  if (!parent) changed();
  const data = input.kind === 'move' ? { parentReference: { id: parent } } : { name: input.title };
  await authorize();
  const result = await http.json<FileInfo>(root + '/items/' + segment(source.id),
    'PATCH', data, { 'If-Match': source.eTag! });
  if (result.id !== source.id) changed();
  verifyTarget(result, input.title, parent);

  return 'File updated';
}
