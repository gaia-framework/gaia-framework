import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  integrationDownloadActions,
  integrationDownloadReference,
  integrationDownloadReferencesInText,
  readIntegrationDownload,
  saveIntegrationDownload
} from './downloadIntegrationFile';
import type { ChatContentItem } from '../types';

const id = 'a'.repeat(32);

describe('integration download references', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each(['.txt', '.pdf', '.docx', '.gz'])('preserves %s on long downloaded filenames', async extension => {
    const name = 'a'.repeat(300) + extension;
    const response = new Response('synthetic bytes', { headers: { 'Content-Disposition': `attachment; filename="${name}"` } });

    const result = await readIntegrationDownload(response, new AbortController().signal);

    expect(result.fileName).toHaveLength(200);
    expect(result.fileName.endsWith(extension)).toBe(true);
    expect(result.blob.size).toBe(15);
  });

  it.each(['google', 'microsoft'] as const)('recognizes whole %s receipt references without extracting foreign URL paths', provider => {
    const path = `/integrations/${provider}/downloads/${id}`;

    expect(integrationDownloadReferencesInText(`Your file is ready. URL: \`${path}\`\n${path} "${path}"`))
      .toEqual([{ provider, id }]);

    for (const invalid of [`https://evil.test${path}`, `//evil.test${path}`, `${path}?token=x`,
    `${path}#fragment`, `${path}/extra`, `${path}x`, path.replace('aaaa', '%61aaa'),
    `https://evil.test/?next="${path}"`, `https://graph.microsoft.com/v1.0${path}`]) {
      expect(integrationDownloadReferencesInText(invalid), invalid).toEqual([]);
    }
  });

  it('projects one stable action from text and a completed canonical receipt, preserving a Markdown label', () => {
    const path = `/integrations/microsoft/downloads/${id}`;
    const receipt: ChatContentItem = {
      type: 'tool_invocation', toolInvocationId: 'download', toolId: 'onedrive',
      functionName: 'onedrive_download', status: 'completed', displayResult: {
        value: {
          status: 'download_ready', download: { id, url: path, name: 'fixture.txt' },
        }
      }
    };
    const text: ChatContentItem = { type: 'text', text: `File ready: \`${path}\`` };

    expect(integrationDownloadActions([text, receipt], 'http://localhost:4001/api/v1'))
      .toEqual([{ provider: 'microsoft', id, label: 'Download fixture.txt' }]);
    expect(integrationDownloadActions(
      [receipt, { type: 'text', text: `[Save fixture](${path}) ${path}` }],
      'http://localhost:4001/api/v1'
    ))
      .toEqual([{ provider: 'microsoft', id, label: 'Save fixture' }]);
    expect(integrationDownloadActions([{ ...receipt, status: 'failed' }], 'http://localhost:4001/api/v1')).toEqual([]);
    expect(integrationDownloadActions([{
      ...receipt, displayResult: {
        value: {
          status: 'download_ready', download: { id: 'b'.repeat(32), url: path },
        }
      }
    }], 'http://localhost:4001/api/v1')).toEqual([]);
  });

  it.each(['google', 'microsoft'] as const)('admits only exact relative %s server references', provider => {
    const path = `/integrations/${provider}/downloads/${id}`;

    expect(integrationDownloadReference(path)).toEqual({ provider, id });

    for (const href of [undefined, `${path}\n`, `${path}?token=secret`, `${path}#fragment`, `${path}/`,
      `https://example.com${path}`, `//example.com${path}`, `https://user:pass@example.com${path}`,
      `/integrations/${provider}/downloads/${'a'.repeat(31)}`, `/integrations/${provider}/downloads/${'a'.repeat(33)}`,
      `/integrations/${provider}/downloads/../accounts`, `/integrations/${provider}/downloads/${'%61'.repeat(32)}`,
      `/integrations/${provider}/downloads/${'a'.repeat(31)}%`, `/${path}`, `.${path}`]) {
      expect(integrationDownloadReference(href), href).toBeUndefined();
    }
  });

  it.each(['google', 'microsoft'] as const)('admits absolute %s references only at the exact configured API endpoint', provider => {
    const endpoint = 'http://localhost:4001/api/v1';
    const path = `/integrations/${provider}/downloads/${id}`;
    const href = `${endpoint}${path}`;

    expect(integrationDownloadReference(href, endpoint)).toEqual({ provider, id });
    expect(integrationDownloadReference(href)).toBeUndefined();

    for (const untrusted of [
      `https://foreign.example/api/v1${path}`, `http://localhost:4000/api/v1${path}`,
      `http://localhost:4001${path}`, `http://localhost:4001/api/v10${path}`,
      `http://user:secret@localhost:4001/api/v1${path}`, `//localhost:4001/api/v1${path}`,
      `${href}?token=untrusted`, `${href}#fragment`, `${href}/`, `${href}\n`,
      `${endpoint}/extra/..${path}`, `${endpoint}/integrations/github/downloads/${id}`,
    ]) expect(integrationDownloadReference(untrusted, endpoint), untrusted).toBeUndefined();
  });

  it.each([
    ["attachment; filename*=UTF-8''r%C3%A9sum%C3%A9%20%E6%9D%B1%E4%BA%AC.txt", 'résumé 東京.txt'],
    ['attachment; filename="../../report.txt"', 'report.txt'],
    ["attachment; filename*=UTF-8''..%2F..%5Csecret%0A%3Cname%3E.txt", 'secret__name_.txt'],
    ['attachment; filename="CON.txt"', '_CON.txt'],
    ["attachment; filename*=UTF-8''%E2%80%AEevil.txt", '_evil.txt'],
    ["attachment; filename*=UTF-8''%broken; filename=report.txt", 'report.txt'],
    ['attachment; filename=".."', 'integration-download.bin'],
    ['', 'integration-download.bin'],
  ])('preserves bytes and safely names %s', async (disposition, fileName) => {
    const bytes = new Uint8Array([0, 255, 13, 10, 97]);
    const response = new Response(bytes, { headers: { 'Content-Disposition': disposition, 'Content-Type': 'text/html' } });

    const file = await readIntegrationDownload(response, new AbortController().signal);

    expect(file.fileName).toBe(fileName);
    expect(file.blob.type).toBe('application/octet-stream');

    expect(new Uint8Array(await file.blob.arrayBuffer())).toEqual(bytes);
  });

  it.each([true, false])('bounds %s declared and streamed content and cancels the source', async declared => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({
      start(stream) {
        if (!declared) stream.enqueue(new Uint8Array(10 * 1024 * 1024 + 1));
      }, cancel,
    }), { headers: declared ? { 'content-length': String(10 * 1024 * 1024 + 1) } : {} });

    await expect(readIntegrationDownload(response, new AbortController().signal)).rejects.toThrow('limit');

    expect(cancel).toHaveBeenCalledOnce();
    expect(response.body?.locked).toBe(false);
  });

  it.each([false, true])('cancels blocked reads without waiting for source cleanup, slow=%s', async slow => {
    const cancel = vi.fn(() => slow ? new Promise<void>(() => undefined) : undefined);
    const response = new Response(new ReadableStream({ cancel }));
    const controller = new AbortController();
    const reading = readIntegrationDownload(response, controller.signal);
    const rejected = expect(reading).rejects.toMatchObject({ name: 'AbortError' });

    await Promise.resolve();

    controller.abort();

    await rejected;

    expect(cancel).toHaveBeenCalledOnce();
    expect(response.body?.locked).toBe(false);
  });

  it('rejects failed, redirected and pre-cancelled downloads', async () => {
    await expect(readIntegrationDownload(new Response('private error', { status: 404 }), new AbortController().signal)).rejects.toThrow('unavailable');

    const redirected = new Response('other origin');
    Object.defineProperty(redirected, 'redirected', { value: true });

    await expect(readIntegrationDownload(redirected, new AbortController().signal)).rejects.toThrow('unavailable');

    const controller = new AbortController();
    controller.abort();

    await expect(readIntegrationDownload(new Response('bytes'), controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('releases a downloaded blob after the browser consumes it or when disposed early', () => {
    vi.useFakeTimers();
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:google');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    let downloadedName: string | undefined;
    let downloadedHref: string | undefined;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function(this: HTMLAnchorElement) {
      downloadedName = this.download;
      downloadedHref = this.href;
    });
    const release = saveIntegrationDownload(new Blob(['bytes']), 'report.txt');

    expect(create).toHaveBeenCalledOnce();
    expect(downloadedName).toBe('report.txt');
    expect(downloadedHref).toBe('blob:google');
    expect(document.querySelector('a[href="blob:google"]')).toBeNull();
    expect(revoke).not.toHaveBeenCalled();
    release();
    vi.runAllTimers();

    expect(revoke).toHaveBeenCalledOnce();
    saveIntegrationDownload(new Blob(['bytes']), 'again.txt');
    vi.advanceTimersByTime(30_000);

    expect(revoke).toHaveBeenCalledTimes(2);
  });
});
