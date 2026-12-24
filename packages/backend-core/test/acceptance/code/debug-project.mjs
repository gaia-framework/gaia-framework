import { DebugSession } from '@gaia-framework/action-executor-core/debug';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
const debug = new DebugSession();
const root = mkdtempSync(join(tmpdir(), 'gaia-dotnet-'));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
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
    'lib/Data.cs': 'public static class Data{\npublic static int Count(){\n int n=3;\n return n;\n}\n}',
  };
  for (const [name, v] of Object.entries(files)) writeFileSync(join(root, name), v);
  git('add', '.');
  const source = {
    root,
    revision: git('write-tree'),
    files: async () =>
      Object.keys(files).map((path) => ({ path, mode: '100644', hash: git('rev-parse', ':' + path) })),
    tree: async () => git('write-tree'),
    gitEnv: process.env,
    dockerEnv: process.env,
  };
  const send = (action, args) => debug.request(source, { action, ...args });
  const pause = async () => {
    for (let i = 0; i < 600; i++) {
      if (debug.snapshot.state === 'paused') return;
      if (debug.snapshot.state === 'error') throw Error(debug.snapshot.reason);
      await wait(100);
    }
    throw Error('pause timeout');
  };
  await send('start', {
    runtime: 'dotnet',
    path: 'server/Server.csproj',
    breakpointPath: 'lib/Data.cs',
    lines: [4],
  });
  await pause();
  if (debug.snapshot.frames[0]?.path !== 'lib/Data.cs') {
    await send('continue');
    await pause();
  }
  assert.equal(debug.snapshot.frames[0]?.path, 'lib/Data.cs');
  assert.ok(debug.snapshot.variables.some((v) => v.name === 'n' && v.value === '3'));
  console.log('PASS ASP.NET project and referenced library');
} finally {
  debug.close();
  rmSync(root, { recursive: true, force: true });
}
