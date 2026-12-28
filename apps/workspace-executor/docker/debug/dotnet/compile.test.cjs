const assert = require('node:assert/strict');
const { test } = require('node:test');
const { projectFile, sourceProject, selectAssembly } = require('./compile.cjs');

test('debugger accepts project, source and assembly paths within the checkout', () => {
  for (const entry of ['Tools/Example.csproj', 'src/Main file.cs', 'bin/Debug/Example.dll']) {
    assert.equal(projectFile(entry), '/work/' + entry);
  }
  for (const path of [undefined, 'a', '/other.cs', '../app.cs', 'a/../tool.cs', 'a\\b.cs', 'a//b.cs']) {
    assert.throws(() => projectFile(path), /relative .NET entry/);
  }
});

test('source projects compile one literal file and do not include other scratch sources', () => {
  const project = sourceProject('/work/My code.cs', false);
  assert.match(project, /<EnableDefaultCompileItems>false/);
  assert.match(project, /<Compile Include="\/work\/My code\.cs"/);
  for (const input of ['a;b.cs', 'a&b.cs', '*.cs', 'a$(name).cs']) {
    assert.throws(() => sourceProject(input, false), /Unsupported source path/);
  }
});

test('runtime selection handles a custom assembly name and rejects ambiguous outputs', () => {
  const a = 'Api.runtimeconfig.json';
  const b = 'Service.runtimeconfig.json';
  assert.equal(selectAssembly('Api.csproj', [a, b]), 'Api.dll');
  assert.equal(selectAssembly('Api.csproj', [b]), 'Service.dll');
  assert.throws(() => selectAssembly('Main.csproj', [a, b]), /executable/);
  assert.throws(() => selectAssembly('Main.csproj', ['Bad\n' + a]), /executable/);
});
