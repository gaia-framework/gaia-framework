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
  parentReference?: { id?: string; driveId?: string };
  folder?: object;
  file?: { mimeType?: string; hashes?: { sha256Hash?: string; sha1Hash?: string; quickXorHash?: string } };
  mimeType?: string;
  size?: number;
}

// A failed confirmation read says nothing definitive about a mutation already accepted.
export async function confirmWrite(read: () => Promise<string>) {
  try {
    return await read();
  } catch {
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
    const escaped = query.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
    const filter = encodeURIComponent("trashed = false" + (query ? " and name contains '" + escaped + "'" : ''));
    const result = await http.json<{ files: FileInfo[]; nextPageToken?: string; incompleteSearch?: boolean }>(
      drive + '?pageSize=25&fields=nextPageToken,incompleteSearch,files(' + driveFields + ')&q=' + filter,
    );

    return results(result.files, !!result.nextPageToken || !!result.incompleteSearch);
  }

  const escaped = encodeURIComponent(query.replaceAll("'", "''")).replaceAll("'", '%27');
  const path = query ? "search(q='" + escaped + "')" : 'children';
  const result = await http.json<{ value: FileInfo[]; '@odata.nextLink'?: string }>(
    graph + '/drive/root/' + path + '?$top=25&$select=' + graphFields,
  );

  return results(result.value, !!result['@odata.nextLink']);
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
