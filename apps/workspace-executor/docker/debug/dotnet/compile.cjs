const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

function projectFile(entry) {
  if (
    typeof entry !== 'string' ||
    entry.length > 511 ||
    !/\.(?:cs|csproj|dll)$/.test(entry) ||
    /[\\:]/.test(entry) ||
    Array.from(entry).some((ch) => ch.charCodeAt(0) < 32) ||
    entry.split('/').some((part) => !part || part === '.' || part === '..')
  ) {
    throw Error('Expected a repository-relative .NET entry');
  }
  return path.posix.join('/work', entry);
}

function sourceProject(file, test) {
  // A literal XML attribute must also be a single literal MSBuild item.
  if (/[<>&"'$@%;*?]/.test(file)) throw Error('Unsupported source path');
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

function selectAssembly(project, files) {
  const suffix = '.runtimeconfig.json';
  const runtime = files.filter((name) => name.endsWith(suffix));
  const name = path.basename(project, '.csproj') + suffix;
  const selected = runtime.includes(name) ? name : runtime.length === 1 ? runtime[0] : undefined;
  if (!selected || /[/\\\r\n]/.test(selected)) throw Error('Select an executable .NET project');
  return selected.slice(0, -suffix.length) + '.dll';
}

function compile(entry, configuration, mode) {
  const file = projectFile(entry);
  if (fs.realpathSync(file) !== file || !fs.statSync(file).isFile()) throw Error('Invalid .NET entry');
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

if (require.main === module) compile(process.argv[2], process.argv[3], process.argv[4]);

module.exports = { projectFile, sourceProject, selectAssembly };
