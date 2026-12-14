import { type Goal } from '../../../domain/continuity/Continuity.js';
import {
  tracker,
  type Checks,
  type Proof,
  type Publication,
  type ConsumerEvidence,
} from '../../../domain/continuity/Tracking.js';
import type { Account } from '../../../application/Ports.js';
import { confirmedPublications, investigating } from '../../../application/continuity/GoalProgress.js';
import { isolated, collectBounded, type Binding, type Connector } from '../Binding.js';
import { npmProof } from './ReleaseChecks.js';

type Entry = [string, Proof];
async function verify(
  owner: Account,
  labels: string[],
  bindings: Binding[],
  deadline: AbortSignal,
): Promise<Entry[]> {
  return isolated<Entry>(
    (signal) =>
      collectBounded<string, Entry>(
        labels,
        async (label) => {
          const step = tracker(label);
          if (!step) return [];
          if (step.kind === 'npm') return [[label, await npmProof(step, signal)]];
          const binding = bindings.find((b) => b.repository?.toLowerCase() === step.repo.toLowerCase());
          if (!binding?.verify) return [];
          const proof = await binding.verify(step, signal, owner);
          if (proof.source !== binding.source.id) return [];
          return [[label, proof]];
        },
        signal,
      ),
    undefined,
    deadline,
  );
}

async function discover(bindings: Binding[], targets: Publication[], checks: Checks, deadline: AbortSignal) {
  if (!targets.length) return;
  const findings = await isolated<ConsumerEvidence>(
    (signal) =>
      collectBounded(
        bindings,
        async (binding) => {
          if (!binding.repository || !binding.consumers) return [];
          const rows = await binding.consumers(targets, signal);
          return rows.filter(
            (row) => row.source === binding.source.id && row.repository === binding.repository,
          );
        },
        signal,
      ),
    undefined,
    deadline,
  );
  for (const target of targets) {
    const rows = findings.filter((r) => r.target.name === target.name && r.target.version === target.version);
    const label = 'npm ' + target.name + '@' + target.version;
    const proof = checks.get(label);
    if (proof?.done && rows.length) checks.set(label, { ...proof, consumers: rows });
  }
}

async function selectedRepositories(owner: Account, github: Connector | undefined, deadline: AbortSignal) {
  const grants = owner.settings.sources.filter((id) => id.startsWith('github:'));
  if (!github || !grants.length) return [];
  const catalog = await isolated<Binding>(
    (signal) => github.bindings(owner.userId, signal, grants),
    undefined,
    deadline,
  );
  const allowed = catalog.filter((b) => b.source.kind === 'github' && grants.includes(b.source.id));
  return [...new Map(allowed.map((b) => [b.source.id, b])).values()];
}

// A private repository never supplies a package name for a public lookup.
// An optional discovery timeout cannot erase a successful publication or explicit milestone.
export async function goalChecks(owner: Account, goals: Goal[], github?: Connector): Promise<Checks> {
  if (!investigating(owner) || !owner.settings.categories.includes('dependency')) return new Map();
  const deadline = AbortSignal.timeout(10_000);
  const labels = [
    ...new Set(goals.filter((g) => g.state === 'active').flatMap((g) => g.steps.map((x) => x.label))),
  ];
  const registry = labels.filter((label) => tracker(label)?.kind === 'npm');
  const repositories = labels.filter((label) => tracker(label) && !registry.includes(label));
  const explicit = repositories.length ? selectedRepositories(owner, github, deadline) : undefined;
  const [published, verified] = await Promise.all([
    verify(owner, registry, [], deadline),
    explicit?.then((bindings) => verify(owner, repositories, bindings, deadline)),
  ]);
  const checks = new Map([...published, ...(verified ?? [])]);
  const targets = confirmedPublications(owner, goals, checks);
  if (targets.length) {
    const bindings = await (explicit ?? selectedRepositories(owner, github, deadline));
    await discover(bindings, targets, checks, deadline);
  }
  return checks;
}
