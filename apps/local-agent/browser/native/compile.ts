import { lstat, readFile } from 'node:fs/promises';
import ts from 'typescript';

// Keep module boundaries stable for Chrome's service worker and Node's
// standalone demo. Plain options scripts stay classic scripts. No runtime
// loader, source maps, filesystem paths or TS sources enter the package.
export async function compile(source: URL) {
  if (!(await lstat(source)).isFile()) throw new Error('Expected a regular script.');
  const input = (await readFile(source, 'utf8')).replaceAll('\r\n', '\n');
  const { outputText, diagnostics } = ts.transpileModule(input, {
    fileName: source.pathname.split('/').at(-1),
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleDetection: ts.ModuleDetectionKind.Legacy,
      rewriteRelativeImportExtensions: true,
      newLine: ts.NewLineKind.LineFeed,
    },
  });
  if (diagnostics?.length) {
    throw new Error(ts.flattenDiagnosticMessageText(diagnostics[0].messageText, '\n'));
  }
  return Buffer.from(outputText);
}
