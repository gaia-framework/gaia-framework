import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildArgs, configuration } from './DebugAdapters.js';
import { guestMounts, guestStorage } from './GuestStorage.js';

test('each guest mount is private to the runtime user with a bounded size', () => {
  for (const native of [false, true]) {
    const mounts = guestMounts(64, native).filter((arg) => arg !== '--tmpfs');
    assert.equal(mounts.length, native ? 3 : 2);
    for (const mount of mounts) {
      assert.match(mount, /rw,nosuid,nodev,uid=1000,gid=1000,mode=0700/);
    }
    assert.match(mounts[0], /^\/tmp:.*size=512m$/);
    assert.match(mounts[1], /^\/work:.*size=64m$/);
    if (native) assert.match(mounts[2], /^\/build:.*exec,size=128m$/);
  }
});

test('debug launches use the compiler output paths inside the guest', () => {
  assert.equal(buildArgs('java', 'App.java', false)?.[3], guestStorage.java);
  const java = configuration('java', 'App.java', false);
  assert.ok('classPaths' in java);
  assert.deepEqual(java.classPaths, [guestStorage.java]);
  assert.equal(configuration('dotnet', 'App.cs', false).program, '/tmp/app/Program.dll');
  assert.equal(configuration('dotnet', 'lib/App.dll', false).program, '/work/lib/App.dll');
  for (const [source, output] of [['a.tsx', 'a.js'], ['a.mts', 'a.mjs'], ['a.cts', 'a.cjs']]) {
    const launch = configuration('typescript', 'src/' + source, false);
    assert.equal(launch.program, '/tmp/generated/src/' + output);
    assert.ok('outFiles' in launch && launch.outFiles?.some((glob) => glob.endsWith(output.slice(1))));
  }
});
