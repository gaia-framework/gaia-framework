import { snapshot } from './snapshot.ts';
import { hostExecutable } from '@gaia-framework/action-executor-core/checkout';
import { DebugSession } from '@gaia-framework/action-executor-core/debug';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
const debug = new DebugSession();
const release = process.argv.includes('--release');
const root = mkdtempSync(join(tmpdir(), 'gaia-dotnet-'));
const git = (...args: string[]) => execFileSync(hostExecutable('git', root), args, { cwd: root, encoding: 'utf8' }).trim();
try {
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  mkdirSync(join(root, 'server'));
  mkdirSync(join(root, 'lib'));
  const files = {
    'server/Server.csproj':
      '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net10.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><ProjectReference Include="../lib/Data.csproj" /></ItemGroup></Project>',
    'server/Program.cs':
      'var builder=WebApplication.CreateBuilder(args);\nvar app=builder.Build();\nint count=Data.Count();\napp.MapGet("/",()=> count);\napp.Run();',
    'lib/Data.csproj':
      '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>',
    // Keep the breakpoint on an observable call, even with Release optimizations.
    'lib/Data.cs': [
      'public static class Data {',
      '    [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]',
      '    public static int Count() {',
      '        int n = System.Int32.Parse("3");',
      '        System.Console.WriteLine(n);',
      '        return n;',
      '    }',
      '}',
    ].join('\n'),
  };
  for (const [name, v] of Object.entries(files)) writeFileSync(join(root, name), v);
  git('add', '.');
  const source = {
    root,
    revision: git('write-tree'),
    files: () => Promise.resolve(
      Object.keys(files).map((path) => ({ path, mode: '100644', hash: git('rev-parse', ':' + path) }))),
    tree: () => Promise.resolve( git('write-tree')),
    gitEnv: process.env,
    dockerEnv: process.env,
  };
  const send = (action: string, args: object = {}) => debug.request(source, { action, ...args });
  const pause = async () => {
    for (let i = 0; i < 600; i++) {
      if (snapshot(debug).state === 'paused') return;
      if (snapshot(debug).state === 'error') throw new Error(snapshot(debug).reason);
      await wait(100);
    }
    throw new Error('pause timeout in ' + snapshot(debug).state);
  };
  await send('start', {
    runtime: release ? 'dotnet-release' : 'dotnet',
    path: 'server/Server.csproj',
    breakpointPath: 'lib/Data.cs',
    lines: [5],
  });
  await pause();
  if (snapshot(debug).frames[0]?.path !== 'lib/Data.cs') {
    await send('continue');
    await pause();
  }
  assert.equal(snapshot(debug).frames[0]?.path, 'lib/Data.cs');
  assert.equal(snapshot(debug).frames[0].line, 5);
  const state = snapshot(debug);
  const declined = release && !state.variables.length;
  if (declined) assert.match(state.output, /Locals unavailable/);
  if (!release) assert.ok(state.variables.some((v) => v.name === 'n' && v.value === '3'));

  await send('watch', { expression: 'n' });
  const expected = declined ? 'Locals unavailable' : '3';
  assert.equal(state.watches[0].value, expected);
  const caller = state.frames.find((frame) => frame.path === 'server/Program.cs');
  assert.ok(caller);
  await send('frame', { frameId: caller.id });
  assert.equal(state.frameId, caller.id);
  assert.notEqual(state.watches[0].value, '3', 'Caller must not retain the callee’s locals');
  await send('frame', { frameId: state.frames[0].id });
  assert.equal(state.watches[0].value, expected);
  assert.equal((state.output.match(/GAIA Code: Locals unavailable/g) ?? []).length, declined ? 1 : 0);

  await send('next');
  await pause();
  assert.equal(state.frames[0].path, 'lib/Data.cs');
  assert.equal(state.frames[0].line, 6);
  await send('continue');
  const printedValue = /(?:^|\n)3\r?(?:\n|$)/;
  for (let i = 0; i < 100 && !printedValue.test(snapshot(debug).output); i++) await wait(100);
  assert.match(snapshot(debug).output, printedValue);
  assert.doesNotMatch(snapshot(debug).output, /GAIA_OUTPUT=/);
  await send('stop');
  assert.equal(snapshot(debug).state, 'ended');
  console.log('PASS ASP.NET project and referenced library', release ? 'Release' : 'Debug');
} finally {
  debug.close();
  rmSync(root, { recursive: true, force: true });
}
