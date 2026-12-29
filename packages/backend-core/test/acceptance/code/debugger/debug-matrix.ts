import { snapshot } from './snapshot.ts';
import { hostExecutable } from '@gaia-framework/action-executor-core/checkout';
// Build the optional images and configure their immutable IDs before running this live suite.
import { DebugSession, adapters } from '@gaia-framework/action-executor-core/debug';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';

type Entry = [path: string, script: string, line: number];

const fixtures: Record<string, Entry> = {
  python: ['demo.py', 'n=3\nprint(n)\n', 2],
  node: ['demo.js', 'const n=3;\nconsole.log(n);\n', 2],
  typescript: ['demo.ts', 'const n:number=3;\nconsole.log(n);\n', 2],
  browser: [
    'App.tsx',
    'import React from "react";\nexport default function App(){\n const n:number=3;\n return <button onClick={e=>e.currentTarget.textContent="Fixed"}>{n}</button>\n}',
    4,
  ],
  dotnet: ['Program.cs', 'int n = 3;\nConsole.WriteLine(n);\n', 2],
  'dotnet-release': ['Program.cs', 'Console.WriteLine("entry");\nConsole.WriteLine("done");\n', 2],
  go: ['demo.go', 'package main\nfunc main(){\n n:=3\n println(n)\n}\n', 4],
  cpp: ['demo.cpp', '#include<cstdio>\nint main(){\n int n=3;\n printf("%d",n);\n}\n', 4],
  rust: ['demo.rs', 'fn main(){\n let n=3;\n println!("{}",n);\n}', 3],
  java: [
    'Demo.java',
    'class Demo {\npublic static void main(String[] args){\n int n=3;\n System.out.println(n);\n}\n}',
    4,
  ],
};

const tests: Record<string, Entry> = {
  python: [
    'example_test.py',
    'import unittest\nclass Example(unittest.TestCase):\n def test_one(self):\n  n=3\n  self.assertEqual(n,3)\n',
    5,
  ],
  node: [
    'example.test.js',
    'const test=require("node:test");\ntest("works",()=>{\n const n=3;\n console.log(n);\n});\n',
    4,
  ],
  typescript: [
    'example.test.ts',
    'const test=require("node:test");\ntest("works",()=>{\n const n:number=3;\n console.log(n);\n});\n',
    4,
  ],
  dotnet: [
    'Example.cs',
    'using Microsoft.VisualStudio.TestTools.UnitTesting;\n[TestClass] public class Example {\n [TestMethod] public void Add(){\n int n=3;\n Assert.AreEqual(3,n);\n }\n}',
    5,
  ],
  rust: ['example.rs', '#[test]\nfn add(){\n let n=3;\n assert_eq!(n,3);\n}', 4],
  go: [
    'sample_test.go',
    'package example\nimport "testing"\nfunc TestExample(t *testing.T){\n n:=3\n t.Log(n)\n}\n',
    5,
  ],
};
tests['dotnet-release'] = tests.dotnet;

const buttonScript = [
  'const button = document.createElement("button");',
  'const n = 3;',
  'button.textContent = String(n);',
  'button.onclick = () => { button.textContent = "Fixed"; };',
  'document.body.appendChild(button);',
].join('\n');

const extraEntries: Record<string, Entry[]> = {
  node: ['.cjs', '.mjs'].map((ext) => ['demo' + ext, fixtures.node[1], 2]),
  browser: [
    ['App.jsx', fixtures.browser[1].replace('n:number', 'n'), 4],
    ['demo.js', buttonScript, 3],
    ['demo.ts', buttonScript, 3],
  ],
  cpp: [
    ['demo.c', '#include<stdio.h>\nint main(){\n int n=3;\n printf("%d",n);\n}\n', 4],
    ['demo.cc', fixtures.cpp[1], 4],
    ['demo.cxx', fixtures.cpp[1], 4],
  ],
  typescript: ['.cts', '.mts', '.tsx'].map((ext) => [
    'demo' + ext,
    'const n:number=3;\nconsole.log(n);\n',
    2,
  ]),
};

async function exercise(runtime: string, test = false, entry?: Entry) {
  const [path, script, line] = entry ?? (test ? tests : fixtures)[runtime];
  const root = mkdtempSync(join(tmpdir(), 'gaia-debug-'));
  const git = (...args: string[]) =>
    execFileSync(hostExecutable('git', root), args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  const debug = new DebugSession();
  try {
    git('init', '-q');
    writeFileSync(join(root, path), script);
    git('config', 'core.autocrlf', 'false');
    git('add', '--', path);
    const revision = git('write-tree');
    const files = () => Promise.resolve( [{ path, mode: '100644', hash: git('rev-parse', ':' + path) }]);
    const source = {
      root,
      files,
      revision,
      tree: () => Promise.resolve( git('write-tree')),
      gitEnv: process.env,
      dockerEnv: process.env,
    };
    const send = (action: string, body: object = {}) => debug.request(source, { ...body, action });
    await assert.rejects(send('start', { runtime, path: '../' + path }));
    await send('start', { runtime, path, mode: test ? 'test' : 'run', lines: [line] });
    async function pause() {
      for (let i = 0; i < 500; i++) {
        const state = snapshot(debug);
        assert.ok(
          !['error', 'ended'].includes(state.state),
          runtime + ' ' + state.state + ' ' + state.reason + ' ' + state.output.slice(-120),
        );
        if (state.state === 'paused') {
          if (runtime === 'cpp' || runtime === 'rust') {
            assert.equal(state.line, line, 'First LLDB stop must be in the requested source');
          }
          if (state.line === line) return state;
          await send('continue');
        }
        await wait(120);
      }
      throw new Error('Missing breakpoint for ' + runtime);
    }
    const state = await pause();
    assert.equal(state.frames[0].path, path);
    assert.ok(state.threads.length > 0);
    if (runtime !== 'dotnet-release') {
      await send('watch', { expression: 'n' });
      assert.equal(state.watches[0]?.value, '3');
      await assert.rejects(send('watch', { expression: 'run()' }));
    }
    if (runtime === 'browser') {
      await send('continue');
      await wait(750);
      await send('capture');
      assert.match(state.screenshot ?? '', /^\/9j/);
      assert.equal(state.page, '3');
      await send('click', { x: 19, y: 17 });
      assert.equal(state.page, 'Fixed');
    }
    if (runtime === 'python' && !test) {
      await send('breakpoints', { lines: [2], conditions: ['n == 3'] });
      await send('restart');
      const again = await pause();
      assert.equal(again.points[0].condition, 'n == 3');
      assert.equal(again.watches[0].value, '3');
    }
    await send('stop');
    assert.equal(snapshot(debug).state, 'ended');
    console.log('PASS', runtime, test ? 'test' : 'run', path);
  } finally {
    debug.close();
    rmSync(root, { recursive: true, force: true });
  }
}
const selected = process.argv.slice(2);
const available: string[] = adapters().map((a) => a.id);
const ids = selected.length ? selected : available;
assert.ok(ids.length, 'Configure one or more debug images');
for (const id of ids) {
  assert.ok(available.includes(id), 'Missing adapter ' + id);
  try {
    await exercise(id);
    for (const entry of extraEntries[id] ?? []) await exercise(id, false, entry);
    if (tests[id]) await exercise(id, true);
  } catch (error) {
    console.error('FAILED', id, String(error).slice(0, 250));
    process.exitCode = 1;
  }
}
