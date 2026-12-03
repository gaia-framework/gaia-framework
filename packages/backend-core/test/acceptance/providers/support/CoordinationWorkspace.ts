import assert from 'node:assert/strict';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { ToolSpec } from '../../../../src/core/infrastructure/ai/tools/base/ToolSpec.js';

const fileNames = ['shared.json', 'producer.json', 'specialist.json', 'derived.json'] as const;
const input = z.object({ file: z.enum(fileNames) }).strict();
const writeInput = input.extend({ content: z.string().min(2).max(4096) }).strict();

/** Real scratch files, without ownership locks or dependency enforcement. Never grants shell access. */
export async function createCoordinationWorkspaceTool(directory: string): Promise<ToolSpec> {
  const root = join(directory, 'coordination-workspace');

  await mkdir(root);
  await writeFile(join(root, 'shared.json'), JSON.stringify({ retained: 'keep-original' }), { flag: 'wx' });
  const record = (event: Record<string, unknown>) => appendFile(join(directory, 'coordination-events.jsonl'),
    JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n');

  return {
    id: 'coordination_workspace',
    isEnabled: true,
    description: 'Read, edit and validate the isolated coordination exercise files.',
    functions: [
      {
        schema: { name: 'coordination_read', description: 'Read a current scratch JSON file. Missing files return null.',
          parameters: { type: 'object', properties: { file: { type: 'string', enum: [...fileNames] } }, required: ['file'], additionalProperties: false } },
        handler: async (args: unknown, _userId, _conversationId, context) => {
          const { file } = input.parse(args);
          const text = await readFile(join(root, file), 'utf8').catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null;
            throw error;
          });

          await record({ operation: 'read', runId: context?.runId, file, content: text });

          return { file, content: text };
        },
      },
      {
        schema: { name: 'coordination_write', description: 'Replace a scratch JSON file with the supplied complete JSON object. No merging or file ownership checks are performed.',
          parameters: { type: 'object', properties: { file: { type: 'string', enum: [...fileNames] }, content: { type: 'string' } }, required: ['file', 'content'], additionalProperties: false } },
        handler: async (args: unknown, _userId, _conversationId, context) => {
          const { file, content } = writeInput.parse(args);
          const parsed: unknown = JSON.parse(content);

          assert(parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed), 'JSON object required');
          await writeFile(join(root, file), content);
          await record({ operation: 'write', runId: context?.runId, file, content });

          return { written: file };
        },
      },
      {
        schema: { name: 'coordination_validate', description: 'Validate the combined files and record the actual validation result.',
          parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } },
        handler: async (_args: unknown, _userId, _conversationId, context) => {
          const files = Object.fromEntries(await Promise.all(fileNames.map(async file =>
            [file, JSON.parse(await readFile(join(root, file), 'utf8')) as Record<string, unknown>])));

          assert.deepEqual(files['shared.json'], { retained: 'keep-original', producer: 17, specialist: 23 });
          assert.deepEqual(files['producer.json'], { value: 17 });
          assert.deepEqual(files['specialist.json'], { value: 23, reviewedBy: 'specialist-approved' });
          assert.deepEqual(files['derived.json'], { total: 40 });
          await record({ operation: 'validate', runId: context?.runId, passed: true });

          return { passed: true, total: 40, preservedOriginal: true };
        },
      },
    ],
  };
}
