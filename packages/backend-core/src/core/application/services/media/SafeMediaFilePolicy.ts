import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, extname, posix } from 'node:path';
import { fileTypeFromFile } from 'file-type';
import yauzl, { type Entry } from 'yauzl';
import type { MediaType } from '../../../domain/models/media/Media.js';

export interface SafeMediaFileFormat {
  mediaType: MediaType;
  mimeType: string;
  extension: string;
  fileName: string;
}

const FORMATS: Record<string, { mimeType: string; mediaType: MediaType }> = {
  '.zip': { mimeType: 'application/zip', mediaType: 'file' },
  '.pdf': { mimeType: 'application/pdf', mediaType: 'document' },
  '.txt': { mimeType: 'text/plain', mediaType: 'document' },
  '.md': { mimeType: 'text/markdown', mediaType: 'document' },
  '.markdown': { mimeType: 'text/markdown', mediaType: 'document' },
  '.json': { mimeType: 'application/json', mediaType: 'file' },
  '.csv': { mimeType: 'text/csv', mediaType: 'file' },
  '.docx': { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', mediaType: 'file' },
  '.xlsx': { mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', mediaType: 'file' },
  '.pptx': { mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', mediaType: 'file' },
  '.jpg': { mimeType: 'image/jpeg', mediaType: 'image' },
  '.jpeg': { mimeType: 'image/jpeg', mediaType: 'image' },
  '.png': { mimeType: 'image/png', mediaType: 'image' },
  '.webp': { mimeType: 'image/webp', mediaType: 'image' },
  '.gif': { mimeType: 'image/gif', mediaType: 'image' },
  '.avif': { mimeType: 'image/avif', mediaType: 'image' },
  '.mp3': { mimeType: 'audio/mpeg', mediaType: 'audio' },
  '.wav': { mimeType: 'audio/wav', mediaType: 'audio' },
  '.ogg': { mimeType: 'audio/ogg', mediaType: 'audio' },
  '.aac': { mimeType: 'audio/aac', mediaType: 'audio' },
  '.m4a': { mimeType: 'audio/mp4', mediaType: 'audio' },
  '.mp4': { mimeType: 'video/mp4', mediaType: 'video' },
  '.webm': { mimeType: 'video/webm', mediaType: 'video' },
  '.mov': { mimeType: 'video/quicktime', mediaType: 'video' },
};
const ARCHIVES = new Set(['.zip', '.docx', '.xlsx', '.pptx']);
const MAX_ZIP_ENTRIES = 10_000;
const MAX_ZIP_UNCOMPRESSED_BYTES = 1_000_000_000;
const MAX_ZIP_RATIO = 100;

export class SafeMediaFilePolicy {
  async validate(filePath: string, requestedPath: string, declaredMimeType?: string): Promise<SafeMediaFileFormat> {
    const extension = extname(requestedPath).toLowerCase();
    const format = FORMATS[extension];
    if (!format) throw new SafeMediaFileError('Unsupported file format');
    const declared = declaredMimeType?.split(';')[0]?.trim().toLowerCase();
    if (declared && declared !== format.mimeType) throw new SafeMediaFileError('File MIME type does not match its name');

    if (ARCHIVES.has(extension)) await this.validateArchive(filePath, extension);
    else if (extension === '.pdf') {
      if ((await this.readPrefix(filePath, 5)).toString('ascii') !== '%PDF-') throw new SafeMediaFileError('Invalid PDF file');
    } else if (['.txt', '.md', '.markdown', '.json', '.csv'].includes(extension)) {
      await this.validateText(filePath, extension === '.json');
    } else {
      const detected = await fileTypeFromFile(filePath);
      if (detected?.mime !== format.mimeType) throw new SafeMediaFileError('File content does not match its name');
    }
    return { ...format, extension: extension.slice(1), fileName: basename(requestedPath, extension) };
  }

  private async validateArchive(filePath: string, extension: string): Promise<void> {
    const required = new Set(this.requiredOfficeEntries(extension));
    let entries = 0;
    let uncompressedBytes = 0;
    await this.visitZip(filePath, entry => {
      if (++entries > MAX_ZIP_ENTRIES) throw new SafeMediaFileError('Archive contains too many entries');
      this.validateZipEntry(entry);
      this.validateZipExpansion(entry.compressedSize, entry.uncompressedSize);
      required.delete(entry.fileName);
      uncompressedBytes += entry.uncompressedSize;
      if (uncompressedBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
        throw new SafeMediaFileError('Archive exceeds expansion limits');
      }
    });
    if (required.size > 0) throw new SafeMediaFileError('Office file has an invalid package structure');
  }

  private validateZipExpansion(compressedBytes: number, uncompressedBytes: number): void {
    if ((compressedBytes === 0 && uncompressedBytes > 0)
      || (compressedBytes > 0 && uncompressedBytes / compressedBytes > MAX_ZIP_RATIO)) {
      throw new SafeMediaFileError('Archive exceeds expansion limits');
    }
  }

  private validateZipEntry(entry: Entry): void {
    const name = entry.fileName.replaceAll('\\', '/');
    const comparable = name.endsWith('/') ? name.slice(0, -1) : name;
    const segments = comparable.split('/');
    if (!comparable || name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.includes('\0')
      || segments.some(segment => !segment || segment === '.' || segment === '..')
      || posix.normalize(comparable) !== comparable) throw new SafeMediaFileError('Archive contains an unsafe path');
    const lower = comparable.toLowerCase();
    if (lower.endsWith('/vbaproject.bin') || lower.includes('/macrosheets/') || lower.endsWith('/vbadata.xml')) {
      throw new SafeMediaFileError('Macro-enabled Office files are not supported');
    }
    if ((entry.generalPurposeBitFlag & 0x1) !== 0) throw new SafeMediaFileError('Encrypted archives are not supported');
    const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff;
    if ((unixMode & 0o170000) === 0o120000) throw new SafeMediaFileError('Archive contains a symbolic link');
  }

  private visitZip(filePath: string, visit: (entry: Entry) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      yauzl.open(filePath, { autoClose: false, lazyEntries: true, validateEntrySizes: true }, (error, zipFile) => {
        if (error || !zipFile) return reject(new SafeMediaFileError('Malformed archive', error));
        let settled = false;
        const fail = (cause: unknown) => {
          if (settled) return;
          settled = true;
          zipFile.close();
          reject(cause instanceof SafeMediaFileError ? cause : new SafeMediaFileError('Malformed archive', cause));
        };
        zipFile.on('error', fail);
        zipFile.on('entry', entry => {
          try { visit(entry); zipFile.readEntry(); } catch (cause) { fail(cause); }
        });
        zipFile.on('end', () => {
          if (settled) return;
          settled = true;
          zipFile.close();
          resolve();
        });
        zipFile.readEntry();
      });
    });
  }

  private requiredOfficeEntries(extension: string): string[] {
    if (extension === '.docx') return ['[Content_Types].xml', 'word/document.xml'];
    if (extension === '.xlsx') return ['[Content_Types].xml', 'xl/workbook.xml'];
    if (extension === '.pptx') return ['[Content_Types].xml', 'ppt/presentation.xml'];
    return [];
  }

  private async validateText(filePath: string, validateJson: boolean): Promise<void> {
    const content = await readFile(filePath);
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(content); }
    catch { throw new SafeMediaFileError('Text files must be valid UTF-8'); }
    const hasUnsafeControl = Array.from(text).some(character => {
      const code = character.codePointAt(0) ?? 0;
      return (code < 0x20 && character !== '\t' && character !== '\n' && character !== '\r') || code === 0x7f;
    });
    if (hasUnsafeControl
      || text.startsWith('#!')
      || text.startsWith('MZ')
      || /<\s*(?:html|script|svg|xml)\b/i.test(text)) {
      throw new SafeMediaFileError('Active content is not supported');
    }
    if (validateJson) {
      try { JSON.parse(text); } catch { throw new SafeMediaFileError('Invalid JSON file'); }
    }
  }

  private readPrefix(filePath: string, length: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      const stream = createReadStream(filePath, { start: 0, end: length - 1 });
      stream.on('data', chunk => chunks.push(Buffer.from(chunk)));
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', reject);
    });
  }
}

export class SafeMediaFileError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'SafeMediaFileError';
  }
}
