import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMachineAgentReleaseManifest, RELEASE_ENTRYPOINT } from './MachineAgentReleaseManifest.js';

function release() {
  return { formatVersion: 1, protocolVersion: 1, agentStateVersion: 1, nodeMajor: 24, architecture: 'linux/amd64',
    sourceRevision: 'a'.repeat(40), imageId: `sha256:${'b'.repeat(64)}`, entrypoint: RELEASE_ENTRYPOINT,
    entries: [{ kind: 'file', path: RELEASE_ENTRYPOINT, mode: 0o644, bytes: 1, sha256: 'c'.repeat(64) }] };
}
const parse = (value: unknown) => parseMachineAgentReleaseManifest(JSON.stringify(value));

test('release compatibility refuses a newer retained-state/protocol format or mutable image', () => {
  for (const value of [{ ...release(), agentStateVersion: 2 }, { ...release(), protocolVersion: 2 },
    { ...release(), nodeMajor: 25 }, { ...release(), imageId: 'agent:latest' }]) assert.throws(() => parse(value));
});
test('release identity requires the explicit entrypoint, source commit and supported architecture', () => {
  assert.equal(parse(release()).architecture, 'linux/amd64');
  assert.equal(parse({ ...release(), architecture: 'linux/arm64' }).architecture, 'linux/arm64');
  for (const value of [{ ...release(), architecture: 'win32/x64' }, { ...release(), sourceRevision: 'main' },
    { ...release(), entrypoint: 'shell.js' }, { ...release(), extraAuthority: 'FORBIDDEN' }]) assert.throws(() => parse(value));
});
test('release entries cannot alias, escape, duplicate or omit the executable path', () => {
  const original = release();
  for (const path of ['/etc/passwd', '../outside', 'a/../outside', 'a\\outside', 'a//b', 'release-manifest.json']) {
    assert.throws(() => parse({ ...original, entries: [{ ...original.entries[0], path }] }));
  }
  assert.throws(() => parse({ ...original, entries: [...original.entries, ...original.entries] }));
  assert.throws(() => parse({ ...original, entries: [] }));
});
test('release entries refuse writable and privileged modes, excess bytes and embedded extra fields', () => {
  const original = release();
  for (const update of [{ mode: 0o666 }, { mode: 0o4755 }, { bytes: -1 }, { bytes: 67_108_865 },
    { sha256: 'not-a-digest' }, { runtimeToken: 'FORBIDDEN' }]) {
    assert.throws(() => parse({ ...original, entries: [{ ...original.entries[0], ...update }] }));
  }
});
test('release links must be relative and cannot carry additional authority', () => {
  const original = release();
  const link = { kind: 'symlink', path: 'node_modules/protocol', target: '../packages/protocol' };
  assert.equal(parse({ ...original, entries: [...original.entries, link] }).entries.length, 2);
  for (const target of ['/etc/passwd', '', 'a\\b', 'a\0b']) assert.throws(() => parse({ ...original, entries: [...original.entries, { ...link, target }] }));
});
