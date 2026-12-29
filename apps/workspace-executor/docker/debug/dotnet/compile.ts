import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export function projectFile(entry: unknown) {
  if (
    typeof entry !== 'string' ||
    entry.length > 511 ||
    !/\.(?:cs|csproj|dll)$/.test(entry) ||
    /[\\:]/.test(entry) ||
    Array.from(entry).some((ch) => ch.codePointAt(0)! < 32) ||
    entry.split('/').some((part) => !part || part === '.' || part === '..')
  ) {
    throw new Error('Expected a repository-relative .NET entry');
  }
  return path.posix.join('/work', entry);
}

export function sourceProject(file: string, test: boolean) {
  // A literal XML attribute must also be a single literal MSBuild item.
  if (/[<>&"'$@%;*?]/.test(file)) throw new Error('Unsupported source path');
  const item = '<Compile Include="' + file + '"/>';
  const disableDefaults = '<EnableDefaultCompileItems>false</EnableDefaultCompileItems>';
  if (test) {
    return fs
      .readFileSync('/opt/tests/Tests.csproj', 'utf8')
      .replace('</PropertyGroup>', disableDefaults + '</PropertyGroup>')
      .replace('</ItemGroup>', item + '</ItemGroup>');
  }
  return [
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>',
    '<TargetFramework>net10.0</TargetFramework><OutputType>Exe</OutputType>',
    '<ImplicitUsings>enable</ImplicitUsings>',
    disableDefaults,
    '</PropertyGroup><ItemGroup>',
    item,
    '</ItemGroup></Project>',
  ].join('');
}

export function selectAssembly(project: string, files: string[]) {
  const suffix = '.runtimeconfig.json';
  const runtime = files.filter((name) => name.endsWith(suffix));
  const name = path.basename(project, '.csproj') + suffix;
  const onlyExecutable = runtime.length === 1 ? runtime[0] : undefined;
  const selected = runtime.includes(name) ? name : onlyExecutable;
  if (!selected || /[/\\\r\n]/.test(selected)) throw new Error('Select an executable .NET project');
  return selected.slice(0, -suffix.length) + '.dll';
}

export function compile(entry: string, configuration: string, mode: string) {
  const file = projectFile(entry);
  if (fs.realpathSync(file) !== file || !fs.statSync(file).isFile()) throw new Error('Invalid .NET entry');
  // An existing assembly launches directly from the checkout.
  if (file.endsWith('.dll')) return;

  // The DAP client expects an app directory on this guest's private tmpfs.
  const output = path.join(tmpdir(), 'app');
  fs.mkdirSync(output, { mode: 0o700 });
  let project = file;
  if (file.endsWith('.cs')) {
    project = path.join(tmpdir(), 'Program.csproj');
    fs.writeFileSync(project, sourceProject(file, mode === 'test'), { flag: 'wx', mode: 0o600 });
  }
  execFileSync(
    '/usr/bin/dotnet',
    [
      'build',
      project,
      '-c',
      configuration === 'Release' ? 'Release' : 'Debug',
      '-p:UseAppHost=false',
      '-o',
      output,
      '-p:NuGetAudit=false',
    ],
    { stdio: 'inherit' },
  );
  process.stdout.write('\nGAIA_OUTPUT=' + selectAssembly(project, fs.readdirSync(output)));
}
