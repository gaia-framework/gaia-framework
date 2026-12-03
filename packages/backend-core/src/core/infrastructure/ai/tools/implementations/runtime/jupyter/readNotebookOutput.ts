import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { RuntimeExecutionError } from '../../../../../../domain/models/runtime/RuntimeExecution.js';

const multiline = z.union([z.string(), z.array(z.string()).transform(lines => lines.join(''))]);
const mimeBundle = z.object({ 'text/plain': multiline.optional() });
const outputSchema = z.discriminatedUnion('output_type', [
  z.object({ output_type: z.literal('stream'), text: multiline }),
  z.object({ output_type: z.literal(['display_data', 'execute_result']), data: mimeBundle }),
  z.object({ output_type: z.literal('error') }),
]);
const notebookSchema = z.object({
  nbformat: z.literal(4),
  cells: z.array(z.discriminatedUnion('cell_type', [
    z.object({ cell_type: z.literal('code'), outputs: z.array(outputSchema) }),
    z.object({ cell_type: z.literal(['markdown', 'raw']) }),
  ])),
});

function invalidNotebook(): RuntimeExecutionError {
  return new RuntimeExecutionError('runtime_execution_failed', 'Runtime returned an invalid notebook');
}

function parseNotebook(bytes: Buffer): z.infer<typeof notebookSchema> {
  let document: unknown;
  try {
    document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw invalidNotebook();
  }

  const result = notebookSchema.safeParse(document);
  if (!result.success) throw invalidNotebook();
  return result.data;
}

function notebookText(bytes: Buffer): string {
  const chunks: string[] = [];
  for (const cell of parseNotebook(bytes).cells) {
    if (cell.cell_type !== 'code') continue;
    for (const output of cell.outputs) {
      if (output.output_type === 'error') continue;
      const text = output.output_type === 'stream' ? output.text : output.data['text/plain'];
      if (text !== undefined) chunks.push(text);
    }
  }
  return chunks.join('\n');
}

export async function readNotebookOutput(directory: string, stdoutLimit: number, exitCode: number): Promise<string> {
  const path = join(directory, 'executed.ipynb');
  const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  // nbconvert can exit with a Python error before writing an executed notebook.
  if (!entry && exitCode !== 0) return '';
  if (!entry?.isFile() || entry.nlink !== 1) throw invalidNotebook();

  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.dev !== entry.dev || info.ino !== entry.ino) throw invalidNotebook();
    if (info.size > stdoutLimit * 2) {
      throw new RuntimeExecutionError('runtime_resource_limit', 'Runtime notebook output exceeded its limit');
    }

    // Read only the size observed after the guest stopped, plus one byte to detect growth.
    const buffer = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length !== info.size) throw invalidNotebook();

    const text = notebookText(buffer.subarray(0, length));
    if (Buffer.byteLength(text) > stdoutLimit) {
      throw new RuntimeExecutionError('runtime_resource_limit', 'Runtime stdout exceeded its limit');
    }
    return text;
  } finally {
    await handle.close();
  }
}
