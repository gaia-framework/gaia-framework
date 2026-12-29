import { ConfirmationAuthorizationError, ExternalProviderRejection } from '../../../../../shared/integrations/ExternalProviderRejection.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import type { DeskEntry } from '../../../domain/models/Desk.js';
import { changed, DeskHttp, drive, graph, segment, unsupported } from './DeskHttp.js';

export const googleDoc = 'application/vnd.google-apps.document';
export const googleFolder = 'application/vnd.google-apps.folder';
export const driveFields = 'id,name,version,mimeType,parents,shared,ownedByMe,trashed,isAppAuthorized';
export const graphFields = 'id,name,eTag,folder,parentReference,shared,remoteItem,file,deleted,package,size';

export interface FileInfo {
  id: string;
  name: string;
  version?: string;
  eTag?: string;
  shared?: unknown;
  ownedByMe?: boolean;
  isAppAuthorized?: boolean;
  trashed?: boolean;
  remoteItem?: unknown;
  deleted?: unknown;
  package?: unknown;
  parents?: string[];
  parentReference?: { id?: string; driveId?: string; driveType?: string };
  folder?: object;
  file?: { mimeType?: string; hashes?: { sha256Hash?: string; sha1Hash?: string; quickXorHash?: string } };
  mimeType?: string;
  size?: number;
}

// A failed confirmation read says nothing definitive about a mutation already accepted.
export async function confirmWrite(read: () => Promise<string>) {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ExternalProviderRejection && error.statusCode === 401)
      throw new ConfirmationAuthorizationError(error);

    throw new AppError(502, 'Check the destination before requesting another copy.');
  }
}

function safeName(name: string) {
  return typeof name === 'string' && !!name.trim() && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(name);
}

function original(item: FileInfo) {
  return !item.deleted && !item.trashed && !item.package && !item.remoteItem
    && item.mimeType !== 'application/vnd.google-apps.shortcut';
}

function entry(item: FileInfo): DeskEntry {
  const folder = !!item.folder || item.mimeType === googleFolder;
  const kind = folder ? 'folder' : item.mimeType === googleDoc ? 'googleDoc' : 'file';
  const format = folder ? 'Folder' : item.mimeType ?? item.file?.mimeType ?? 'OneDrive file';

  return {
    id: item.id, kind, title: item.name, version: item.version ?? item.eTag,
    detail: (item.shared ? 'Shared · ' : '') + format,
  };
}

function results(items: FileInfo[], more: boolean) {
  const visible = items.filter(item => original(item) && safeName(item.name));

  return { entries: visible.map(entry), partial: more || visible.length !== items.length };
}

export async function searchFiles(http: DeskHttp, google: boolean, query: string) {
  if (google) {
    const escaped = query.replaceAll('\\', '\\\\').replaceAll("'", String.raw`\'`);
    const filter = encodeURIComponent("trashed = false" + (query ? " and name contains '" + escaped + "'" : ''));
    const result = await http.json<{ files: FileInfo[]; nextPageToken?: string; incompleteSearch?: boolean }>(
      drive + '?pageSize=25&fields=nextPageToken,incompleteSearch,files(' + driveFields + ')&q=' + filter,
    );

    return results(result.files, !!result.nextPageToken || !!result.incompleteSearch);
  }

  return searchOneDrive(http, query);
}

function sameDrive(hit: FileInfo, current: FileInfo) {
  const before = hit.parentReference?.driveId;
  const after = current.parentReference?.driveId;
  if (!before || !after) return false;
  if (before === after) return true;

  // Personal OneDrive search and item endpoints can use different casing for the same hex drive ID.
  return current.parentReference?.driveType === 'personal'
    && /^[a-f0-9]+$/i.test(before) && before.toLowerCase() === after.toLowerCase();
}

// Graph search can omit the version and sharing metadata even with an explicit $select.
async function oneDriveResult(http: DeskHttp, hit: FileInfo) {
  if (!original(hit) || hit.shared || !safeName(hit.name)) return;
  if (hit.eTag) {
    privateOneDriveItem(hit, !!hit.folder);

    return hit;
  }
  const current = await lookup(http, false, hit.id, !!hit.folder);
  if (current.name !== hit.name || !sameDrive(hit, current)) return;

  return current;
}

async function privateRoot(http: DeskHttp) {
  const root = await http.json<FileInfo & { root?: object }>(graph + '/drive/root?$select=' + graphFields + ',root');
  if (!root.root || !root.id) return;
  privateOneDriveItem(root, true);

  return { ...root, name: 'My files (OneDrive root)' };
}

async function oneDrivePath(http: DeskHttp, query: string) {
  const names = query.slice(1).split('/');
  if (names.some(name => !safeName(name) || name === '.' || name === '..' || /[\\:*?"<>|%]/u.test(name)))
    unsupported('Use a path like /Documents/Report.docx with ordinary folder and file names.');
  const path = names.map(name => encodeURIComponent(name)).join('/');
  const hit = await http.json<FileInfo>(graph + '/drive/root:/' + path + '?$select=' + graphFields)
    .catch(error => {
      if (error instanceof AppError && error.statusCode === 404) return;
      throw error;
    });
  if (!hit) return results([], false);
  if (hit.name !== names.at(-1)) changed();
  segment(hit.id);
  privateOneDriveItem(hit, !!hit.folder);

  return results([hit], false);
}

function skipUnavailableItem(error: unknown) {
  if (error instanceof AppError && [403, 404, 409, 422].includes(error.statusCode)) return;
  throw error;
}

async function searchOneDrive(http: DeskHttp, query: string) {
  if (query.startsWith('/')) return oneDrivePath(http, query);
  const escaped = encodeURIComponent(query.replaceAll("'", "''")).replaceAll("'", '%27');
  const path = query ? "search(q='" + escaped + "')" : 'children';
  const limit = query ? 10 : 24;
  const page = await http.json<{ value: FileInfo[]; '@odata.nextLink'?: string }>(
    graph + '/drive/root/' + path + '?$top=' + limit + '&$select=' + graphFields,
  );
  const hits = page.value.slice(0, limit);
  const items: FileInfo[] = [];
  // Limit metadata lookups and never follow a provider-supplied continuation URL.
  for (let offset = 0; offset < hits.length; offset += 4) {
    const batch = hits.slice(offset, offset + 4);
    const found = await Promise.all(batch.map(hit => oneDriveResult(http, hit).catch(skipUnavailableItem)));
    for (const result of found) if (result) items.push(result);
  }
  const partial = !!page['@odata.nextLink'] || items.length !== page.value.length;
  if (!query) {
    const root = await privateRoot(http).catch(skipUnavailableItem);
    if (root) items.unshift(root);
  }

  return results(items, partial);
}

function privateGoogleItem(item: FileInfo, folder: boolean, writable: boolean) {
  if (item.shared !== false || !item.ownedByMe || item.trashed !== false || !item.version)
    unsupported('Choose a private item in your own My Drive.');
  if (writable && !item.isAppAuthorized)
    unsupported('Choose a Google Drive item created by or explicitly opened with GAIA.');
  if (folder !== (item.mimeType === googleFolder)) changed();
}

export function privateOneDriveItem(item: FileInfo, folder: boolean) {
  if (!original(item) || item.shared || !item.parentReference?.driveId || !safeName(item.name))
    unsupported('Choose a private item in your own OneDrive.');
  if (folder !== !!item.folder || folder === !!item.file) changed();
  // Accept a single strong Graph ETag, never wildcard or multiple If-Match values.
  if (!item.eTag || !/^"[^\p{Cc}"\s]+"$/u.test(item.eTag)) changed();
}

export async function lookup(
  http: DeskHttp, google: boolean, id: string, folder = false, writable = true,
) {
  const item = await http.json<FileInfo>(google
    ? drive + '/' + segment(id) + '?fields=' + driveFields
    : graph + '/drive/items/' + segment(id) + '?$select=' + graphFields);
  if (item.id !== id || !original(item) || !safeName(item.name)) changed();
  if (google) privateGoogleItem(item, folder, writable);
  else privateOneDriveItem(item, folder);

  return item;
}

const formats: Record<string, string[]> = {
  txt: ['text/plain'],
  md: ['text/plain', 'text/markdown', 'text/x-markdown'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  pdf: ['application/pdf'],
};

export function checkOrganization(source: FileInfo, title: string) {
  if (source.mimeType === googleDoc) return;
  const extension = source.name.slice(source.name.lastIndexOf('.') + 1).toLowerCase();
  const mime = source.mimeType ?? source.file?.mimeType;
  if (!source.name.includes('.') || !Object.hasOwn(formats, extension) || !mime || !formats[extension].includes(mime))
    unsupported('Choose a text, Markdown, DOCX or PDF file with its original extension.');
  if (!title.toLowerCase().endsWith('.' + extension)) unsupported('Keep the original file extension.');
}
