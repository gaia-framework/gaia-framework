import * as chai from 'chai';
import { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { WorkspaceArtifactFormatError, WorkspaceArtifactFormatPolicy } from './WorkspaceArtifactFormatPolicy.js';

chai.use(chaiAsPromised);

describe('WorkspaceArtifactFormatPolicy', () => {
  let directory: string;
  const policy = new WorkspaceArtifactFormatPolicy();

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-artifact-policy-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('accepts safe UTF-8, JSON, PDF, and ZIP artifacts', async () => {
    const text = join(directory, 'readme.md');
    const json = join(directory, 'result.json');
    const pdf = join(directory, 'report.pdf');
    const zip = join(directory, 'project.zip');
    await writeFile(text, '# Result\n');
    await writeFile(json, '{"ok":true}\n');
    await writeFile(pdf, Buffer.from('%PDF-1.7\n'));
    await writeFile(zip, Buffer.from('UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==', 'base64'));

    expect(await policy.validate(text, 'artifacts/readme.md', 'text/markdown')).to.include({
      mediaType: 'file',
      mimeType: 'text/markdown',
    });
    expect((await policy.validate(json, 'artifacts/result.json', 'application/json')).mimeType).to.equal('application/json');
    expect((await policy.validate(pdf, 'artifacts/report.pdf', 'application/pdf')).mimeType).to.equal('application/pdf');
    expect((await policy.validate(zip, 'artifacts/project.zip', 'application/zip')).mimeType).to.equal('application/zip');
  });

  it('registers safe image deliverables as downloadable file artifacts', async () => {
    const image = join(directory, 'preview.png');
    await writeFile(image, Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ));

    expect(await policy.validate(image, 'artifacts/preview.png', 'image/png')).to.include({
      mediaType: 'file',
      mimeType: 'image/png',
      extension: 'png',
    });
  });

  it('rejects MIME spoofing, active text, malformed archives, and macro formats', async () => {
    const active = join(directory, 'active.md');
    const lateActive = join(directory, 'late-active.md');
    const malformed = join(directory, 'bad.zip');
    await writeFile(active, '<script>alert(1)</script>');
    await writeFile(lateActive, `${'safe '.repeat(2_000)}<svg></svg>`);
    await writeFile(malformed, 'not a zip');

    await expect(policy.validate(active, 'artifacts/active.md', 'text/markdown'))
      .to.be.rejectedWith(WorkspaceArtifactFormatError, 'Active content');
    await expect(policy.validate(lateActive, 'artifacts/late-active.md', 'text/markdown'))
      .to.be.rejectedWith(WorkspaceArtifactFormatError, 'Active content');
    await expect(policy.validate(malformed, 'artifacts/bad.zip', 'application/zip'))
      .to.be.rejectedWith(WorkspaceArtifactFormatError, 'Malformed artifact archive');
    await expect(policy.validate(active, 'artifacts/active.md', 'text/plain'))
      .to.be.rejectedWith(WorkspaceArtifactFormatError, 'MIME type');
    await expect(policy.validate(active, 'artifacts/macro.docm', 'application/vnd.ms-word.document.macroEnabled.12'))
      .to.be.rejectedWith(WorkspaceArtifactFormatError, 'Unsupported artifact format');
  });

  it('rejects traversal directories and embedded Office macro payloads', async () => {
    const traversal = join(directory, 'traversal.zip');
    const macro = join(directory, 'macro.docx');
    await writeFile(traversal, createStoredZip('safe/../escape/'));
    await writeFile(macro, createStoredZip('word/vbaProject.bin'));

    await expect(policy.validate(traversal, 'artifacts/traversal.zip', 'application/zip'))
      .to.be.rejectedWith(WorkspaceArtifactFormatError, 'Malformed artifact archive');
    await expect(policy.validate(macro, 'artifacts/macro.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'))
      .to.be.rejectedWith(WorkspaceArtifactFormatError, 'Macro-enabled');
  });

  it('rejects a single-entry decompression bomb even when the archive is otherwise small', async () => {
    const bomb = join(directory, 'bomb.zip');
    await writeFile(bomb, createDeflatedZip('result.txt', Buffer.alloc(100_000, 0x41)));

    await expect(policy.validate(bomb, 'artifacts/bomb.zip', 'application/zip'))
      .to.be.rejectedWith(WorkspaceArtifactFormatError, 'expansion limits');
  });
});

function createStoredZip(entryName: string): Buffer {
  const name = Buffer.from(entryName, 'utf8');
  const local = Buffer.alloc(30 + name.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(name.length, 26);
  name.copy(local, 30);

  const central = Buffer.alloc(46 + name.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(0, 42);
  name.copy(central, 46);

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, central, end]);
}

function createDeflatedZip(entryName: string, content: Buffer): Buffer {
  const name = Buffer.from(entryName, 'utf8');
  const compressed = deflateRawSync(content);
  const crc = crc32(content);
  const local = Buffer.alloc(30 + name.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(name.length, 26);
  name.copy(local, 30);

  const central = Buffer.alloc(46 + name.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(name.length, 28);
  name.copy(central, 46);

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length + compressed.length, 16);
  return Buffer.concat([local, compressed, central, end]);
}

function crc32(content: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of content) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
