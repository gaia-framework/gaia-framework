import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readNotebookOutput } from './readNotebookOutput.js';

describe('readNotebookOutput', () => {
  let directory: string;
  let path: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-notebook-test-'));
    path = join(directory, 'executed.ipynb');
  });
  afterEach(() => rm(directory, { recursive: true, force: true }));

  function codeNotebook(outputs: unknown[]): string {
    return JSON.stringify({ nbformat: 4, cells: [{ cell_type: 'code', outputs }] });
  }

  it('preserves text chunks and cell order while skipping rich-only and non-code content', async () => {
    const cells = [
      { cell_type: 'markdown', source: 'intro' },
      { cell_type: 'code', outputs: [
        { output_type: 'stream', text: ['a', 'b\n'] }, { output_type: 'stream', text: 'c' },
        { output_type: 'display_data', data: { 'image/png': 'rich-only' } },
      ] },
      { cell_type: 'raw', source: ['raw'] },
      { cell_type: 'code', outputs: [
        { output_type: 'execute_result', data: { 'text/plain': ['de', 'f'] } },
        { output_type: 'display_data', data: { 'text/plain': 'g' } },
        { output_type: 'error', ename: 'ValueError', evalue: 'test', traceback: [] },
      ] },
    ];
    await writeFile(path, JSON.stringify({ nbformat: 4, cells }));
    assert.equal(await readNotebookOutput(directory, 1024, 0), 'ab\n\nc\ndef\ng');
  });

  for (const [description, content] of [
    ['invalid JSON', '{'],
    ['invalid UTF-8', Buffer.from([0xff])],
    ['missing cells', '{"nbformat":4}'],
    ['invalid code cell', '{"nbformat":4,"cells":[{"cell_type":"code"}]}'],
    ['malformed output', codeNotebook([null])],
    ['non-text stream chunk', codeNotebook([{ output_type: 'stream', text: ['ok', 4] }])],
    ['invalid MIME bundle', codeNotebook([{ output_type: 'display_data', data: [] }])],
    ['invalid plain text', codeNotebook([{ output_type: 'execute_result', data: { 'text/plain': 42 } }])],
  ] as const) {
    it(`rejects ${description} as a runtime failure`, async () => {
      await writeFile(path, content);
      await assert.rejects(readNotebookOutput(directory, 1024, 0), { code: 'runtime_execution_failed' });
    });
  }

  it('preserves nbconvert errors when no notebook was produced and rejects a missing result on success', async () => {
    assert.equal(await readNotebookOutput(directory, 1024, 1), '');
    await assert.rejects(readNotebookOutput(directory, 1024, 0), { code: 'runtime_execution_failed' });
    await writeFile(path, codeNotebook([]));
    assert.equal(await readNotebookOutput(directory, 1024, 0), '');
  });

  it('enforces both the on-disk notebook limit and the UTF-8 stdout byte limit', async () => {
    await writeFile(path, ' '.repeat(513));
    await assert.rejects(readNotebookOutput(directory, 256, 0), { code: 'runtime_resource_limit' });
    const text = 'é'.repeat(128);
    await writeFile(path, codeNotebook([{ output_type: 'stream', text }]));
    assert.equal(await readNotebookOutput(directory, 256, 0), text);
    await assert.rejects(readNotebookOutput(directory, 255, 0), { code: 'runtime_resource_limit' });
  });

  it('requires a regular file with a single link', async () => {
    const original = join(directory, 'original');
    await writeFile(original, codeNotebook([]));
    await link(original, path);
    await assert.rejects(readNotebookOutput(directory, 1024, 0), { code: 'runtime_execution_failed' });
    await rm(path);
    await mkdir(path);
    await assert.rejects(readNotebookOutput(directory, 1024, 0), { code: 'runtime_execution_failed' });
  });
});
