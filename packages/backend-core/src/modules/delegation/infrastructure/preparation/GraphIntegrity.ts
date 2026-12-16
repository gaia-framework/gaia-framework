import { createHash } from 'node:crypto';
import { record } from '../release/GitHub.js';
import { validPackageEvidence, verifiedPublication } from '../PackageEvidence.js';
import type { LockName } from './IsolatedResolver.js';
import { type Dependency, PreparationBlocked } from './ManifestPatch.js';

type Lock = Record<string, unknown>;
type Pin = { coordinate: string; url?: unknown; integrity?: unknown; checksum?: unknown };
const untrusted = () =>
  new PreparationBlocked('The lockfile has an unsupported package source or a conflicting integrity value.');
const registry =
  /^https:\/\/registry\.npmjs\.org\/(?:@[a-zA-Z0-9_.-]+\/)?[a-zA-Z0-9_.-]+\/-\/[a-zA-Z0-9_.+-]+\.tgz$/;
const local = /^(?:[\w-][\w.-]*\/){0,3}[\w-][\w.-]*$/;
const archiveKey = (pin: Pin) => JSON.stringify([pin.coordinate, pin.url, pin.integrity, pin.checksum]);

function npmPins(data: Lock) {
  const pins: Pin[] = [];
  for (const [path, value] of Object.entries(record(data.packages))) {
    const row = record(value);
    if (!path || !path.includes('node_modules/')) continue;
    if (row.link) {
      if (
        typeof row.resolved !== 'string' ||
        !local.test(row.resolved) ||
        !Object.hasOwn(record(data.packages), row.resolved)
      )
        throw untrusted();
      continue;
    }
    const name = row.name ?? path.slice(path.lastIndexOf('node_modules/') + 13);
    if (typeof name !== 'string' || typeof row.version !== 'string') throw untrusted();
    pins.push({ coordinate: name + '@' + row.version, url: row.resolved, integrity: row.integrity });
  }
  return pins;
}

function pnpmPins(data: Lock) {
  return Object.entries(record(data.packages)).map(([coordinate, value]) => {
    const resolution = record(record(value).resolution);
    if (!resolution.integrity || resolution.type || resolution.directory) throw untrusted();
    return { coordinate, url: resolution.tarball, integrity: resolution.integrity };
  });
}

function yarnPins(data: Lock) {
  const pins: Pin[] = [];
  for (const [key, value] of Object.entries(data)) {
    if (key === '__metadata') continue;
    const { resolution, checksum } = record(value);
    if (typeof resolution !== 'string') throw untrusted();
    if (
      resolution.includes('@workspace:') ||
      (resolution.includes('@patch:') && resolution.includes('#optional!builtin<compat/'))
    )
      continue;
    if (!resolution.includes('@npm:') || resolution.includes('::__archiveUrl')) throw untrusted();
    pins.push({ coordinate: resolution.replace('@npm:', '@'), checksum });
  }
  return pins;
}

export function pins(lock: LockName, data: Lock): Pin[] {
  const values =
    lock === 'package-lock.json'
      ? npmPins(data)
      : lock === 'pnpm-lock.yaml'
        ? pnpmPins(data)
        : yarnPins(data);
  for (const pin of values) {
    if (pin.url !== undefined && (typeof pin.url !== 'string' || !registry.test(pin.url))) throw untrusted();
  }
  return values;
}

/** Yarn checksums cover packaged zips, not npm tarballs. Verify registry bytes separately. */
function verify(pin: Pin, dependency: Dependency, hashes: Map<string, string>) {
  const { tarball, integrity } = dependency.dist;
  if (pin.url !== undefined && pin.url !== tarball) throw untrusted();
  if (pin.integrity !== undefined && pin.integrity !== integrity) throw untrusted();
  const hash = hashes.get(tarball);
  if (hash && hash !== integrity) throw untrusted();
}

export async function verifyGraph(
  previous: Pin[],
  next: Pin[],
  requested: Dependency[],
  hashes: Map<string, string>,
  signal: AbortSignal,
) {
  const baseline = new Set(previous.map(archiveKey));
  const changed = new Map(
    next.filter((pin) => !baseline.has(archiveKey(pin))).map((pin) => [archiveKey(pin), pin]),
  );
  if (changed.size > 64)
    throw new PreparationBlocked('Split the update into changes with at most 64 new package archives each.');
  const verified = new Map(requested.map((pkg) => [pkg.name + '@' + pkg.version, pkg]));
  for (const pin of changed.values()) {
    const label = 'npm ' + pin.coordinate;
    if (!validPackageEvidence(label)) throw untrusted();
    if (!verified.has(pin.coordinate)) {
      const proof = await verifiedPublication(label, signal);
      if (!proof.done) throw untrusted();
      verified.set(pin.coordinate, proof.published);
    }
    verify(pin, verified.get(pin.coordinate)!, hashes);
  }
  for (const pkg of requested) verify({ coordinate: pkg.name + '@' + pkg.version }, pkg, hashes);
}

/** Hash exact archive bytes crossing the isolated resolver boundary. */
export function archiveDigest(data: Buffer) {
  return 'sha512-' + createHash('sha512').update(data).digest('base64');
}
