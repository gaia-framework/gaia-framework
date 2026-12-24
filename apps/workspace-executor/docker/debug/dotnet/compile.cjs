const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const file = path.resolve('/work', process.argv[2]);
if (file.endsWith('.dll')) {
  fs.symlinkSync(path.dirname(file), '/tmp/app', 'dir');
} else {
  let project = file;
  if (file.endsWith('.cs')) {
    project = '/tmp/Program.csproj';
    if (/[<>&"']/.test(file)) throw Error('Unsupported path');
    if (process.argv[4] === 'test') {
      const testProject = fs
        .readFileSync('/opt/tests/Tests.csproj', 'utf8')
        .replace(
          '</PropertyGroup>',
          '<EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup>',
        )
        .replace('</ItemGroup>', '<Compile Include="' + file + '"/></ItemGroup>');
      fs.writeFileSync(project, testProject);
    } else
      fs.writeFileSync(
        project,
        '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework><OutputType>Exe</OutputType><ImplicitUsings>enable</ImplicitUsings><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup><Compile Include="' +
          file +
          '"/></ItemGroup></Project>',
      );
  }
  execFileSync(
    'dotnet',
    [
      'build',
      project,
      '-c',
      process.argv[3] === 'Release' ? 'Release' : 'Debug',
      '-p:UseAppHost=false',
      '-o',
      '/tmp/app',
      '-p:NuGetAudit=false',
    ],
    { stdio: 'inherit' },
  );
  const runtime = fs.readdirSync('/tmp/app').filter((f) => f.endsWith('.runtimeconfig.json'));
  const name = path.basename(project, '.csproj') + '.runtimeconfig.json';
  const selected = runtime.includes(name) ? name : runtime.length === 1 ? runtime[0] : undefined;
  if (!selected) throw Error('Select an executable .NET project');
  process.stdout.write('\nGAIA_OUTPUT=' + selected.replace(/\.runtimeconfig\.json$/, '.dll'));
}
