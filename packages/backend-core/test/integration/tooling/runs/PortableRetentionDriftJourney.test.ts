import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Content } from '@google/genai';
import { PortableContextAdapter } from '../../../../build/src/core/infrastructure/ai/llm/context/PortableContextAdapter.js';
import { googleContextCodec } from '../../../../build/src/core/infrastructure/ai/llm/context/codecs/PortableContextCodecs.js';
import { qualifySeed } from '../../../acceptance/runs/PortableRetentionDriftJourney.ts';
import { correctStressTasks, historyDigest, stressFacts, stressHistory } from '../../../acceptance/runs/PortableRetentionStress.ts';
import type { PortableWindowDriver } from '../../../acceptance/runs/PortableModelWindowProviders.ts';

describe('Eight-cycle portable drift fixture lifecycle (offline)', () => {
  for (const importedCycles of [0, 3])
    it(`preserves corrections and durable restoration with ${importedCycles} imported cycles`, async () => {
      const seed = randomUUID();
      const variant = importedCycles ? 1 : 0;
      const facts = stressFacts(seed, variant);

      for (let cycle = 2; cycle <= importedCycles; cycle++)
        correctStressTasks(facts, cycle);

      const directory = await mkdtemp(join(tmpdir(), 'gaia-drift-lifecycle-'));
      let summaries = 0;
      const adapter = new PortableContextAdapter<Content>(96_000, 4096, googleContextCodec, {
        countTokens: items => Promise.resolve(Math.ceil(Buffer.byteLength(JSON.stringify(items)) / 4) + 1000),
        countSummaryTokens: items => Promise.resolve(Math.ceil(Buffer.byteLength(JSON.stringify(items)) / 4) + 2000),
        maxSummaryOutputTokens: 32_768,
        summarize: async () => {
          summaries++;

          return JSON.stringify({
            objective: 'Continue exact pending assignments',
            constraints: [],
            decisions: [],
            completedWork: facts.map(fact => fact.completedActionRef),
            remainingWork: facts.map(fact => JSON.stringify(fact)),
            resources: []
          });
        },
      });
      const driver: PortableWindowDriver = {
        model: 'offline-lifecycle',
        window: 96_000,
        adapter: adapter as PortableWindowDriver['adapter'],
        verifyMetadata: async () => ({ offline: true }),
        entries: entries => entries.map(entry => {
          const correction = /^Latest correction for (task-\w+): operation=(".*?"); draftPath=(".*?")\./.exec(entry.text);

          if (correction) {
            const fact = facts.find(fact => fact.taskId === correction[1]);

            assert(fact);
            fact.operation = JSON.parse(correction[2]);
            fact.draftPath = JSON.parse(correction[3]);
          }

          if (entry.role === 'tool') return {
            role: 'user',
            parts: [{ functionResponse: { id: entry.toolCallId, name: entry.toolName, response: { text: entry.text } } }]
          };

          if (entry.toolName) return {
            role: 'model',
            parts: [{ functionCall: { id: entry.toolCallId, name: entry.toolName, args: entry.arguments } }]
          };

          return { role: entry.role === 'assistant' ? 'model' : 'user', parts: [{ text: entry.text }] };
        }),
        requestTool: async (items, prompt) => {
          const tasks = [...prompt.matchAll(/task-[a-f0-9]{20}/g)].map(match => {
            const fact = facts.find(fact => fact.taskId === match[0]);

            assert(fact);

            return structuredClone(fact);
          });
          const callId = randomUUID();

          return {
            items: [...items, { role: 'user', parts: [{ text: prompt }] },
            {
              role: 'model',
              parts: [{
                thoughtSignature: 'opaque-offline-signature',
                functionCall: { id: callId, name: 'submit_pending_tasks', args: { tasks } }
              }]
            }],
            callId,
            arguments: { tasks }
          };
        },
        receipt: async (items, callId, receipt) => ({
          items: [...items,
          {
            role: 'user',
            parts: [{ functionResponse: { id: callId, name: 'submit_pending_tasks', response: { receipt } } }]
          },
          { role: 'model', parts: [{ text: receipt }] }],
          text: receipt
        }),
      };
      const evidence: Record<string, unknown> = {};

      try {
        const source = driver.entries(stressHistory(facts, variant, 1));
        const canonicalWindow = importedCycles ? await adapter.compact(source as Content[], 65_000) : [];

        summaries = 0;
        const resume = importedCycles ? {
          completedCycle: importedCycles,
          canonicalWindow,
          canonicalWindowSha256: historyDigest(canonicalWindow),
          originalHistorySha256: historyDigest(source)
        } : undefined;

        if (resume) await assert.rejects(qualifySeed(driver, 'google', seed, variant, directory, AbortSignal.timeout(30_000), {},
          async () => undefined, { ...resume, canonicalWindowSha256: 'tampered' }), /exact saved canonical window/);

        await qualifySeed(driver, 'google', seed, variant, directory, AbortSignal.timeout(30_000), evidence, async () => undefined, resume);
        assert.equal(summaries, 8 - importedCycles);
        assert.equal((evidence.cycles as unknown[]).length, 8 - importedCycles);
        assert.equal((evidence.probes as unknown[]).length, importedCycles ? 13 - importedCycles : 12);

        if (resume) assert.equal(evidence.importedWindowRestoredSha256, resume.canonicalWindowSha256);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
});
