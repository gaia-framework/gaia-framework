const ts = require('typescript');
const path = require('node:path');
const fs = require('node:fs');
const target = '/tmp/generated';
const entry = path.resolve('/work', process.argv[2]);
const program = ts.createProgram([entry], {
  sourceMap: true,
  jsx: ts.JsxEmit.ReactJSX,
  inlineSources: true,
  noCheck: true,
  skipLibCheck: true,
  rootDir: '/work',
  outDir: target,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
});
if (program.emit().emitSkipped) throw Error('TypeScript compilation failed');
const pkg = fs.existsSync('/work/package.json')
  ? JSON.parse(fs.readFileSync('/work/package.json', 'utf8'))
  : {};
fs.writeFileSync(
  path.join(target, 'package.json'),
  JSON.stringify({ type: pkg.type === 'module' ? 'module' : 'commonjs' }),
);
fs.symlinkSync(
  fs.existsSync('/work/node_modules') ? '/work/node_modules' : '/opt/web/node_modules',
  path.join(target, 'node_modules'),
);
