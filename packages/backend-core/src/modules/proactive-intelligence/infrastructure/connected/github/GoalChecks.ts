import { type Goal } from '../../../domain/continuity/Continuity.js';
import { tracker, type Checks, type Proof } from '../../../domain/continuity/Tracking.js';
import type { Account } from '../../../application/Ports.js';
import { isolated, collectBounded, type Connector } from '../Binding.js';
import { npmProof } from './ReleaseChecks.js';

type Entry = [string, Proof];
// Limit concurrent reads, deduplicate across goals, and never present an
// unavailable source as proof. No session or authorization is sent to npm.
export async function goalChecks(owner: Account, goals: Goal[], github?: Connector): Promise<Checks> {
  const labels = [...new Set(goals.flatMap((g) => g.steps.map((x) => x.label)))].filter((label) =>
    tracker(label),
  );
  const grants = owner.settings.sources.filter((id) => id.startsWith('github:'));
  const checks = await isolated<Entry>(async (signal) => {
    const bindings =
      github && grants.length && labels.some((label) => tracker(label)?.kind !== 'npm')
        ? await github.bindings(owner.userId, signal, grants).catch(() => [])
        : [];
    return collectBounded<string, Entry>(
      labels,
      async (label) => {
        const step = tracker(label);
        if (!step) return [];
        if (step.kind === 'npm') return [[label, await npmProof(step, signal)]];
        const binding = bindings.find(
          (b) => grants.includes(b.source.id) && b.repository?.toLowerCase() === step.repo.toLowerCase(),
        );
        if (!binding?.verify) return [];
        const proof = await binding.verify(step, signal);
        if (proof.source !== binding.source.id) return [];
        return [[label, proof]];
      },
      signal,
    );
  });
  return new Map(checks);
}
