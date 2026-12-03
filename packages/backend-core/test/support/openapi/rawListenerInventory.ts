import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { COLD_CURRENT_NATIVE_QUERY_PATH } from '@gaia-framework/workspace-machine-protocol';

export interface NodeHttpListener {
  source: string;
  factory: string;
  paths: string[];
}
const modules = new Set(['http', 'https', 'http2', 'node:http', 'node:https', 'node:http2']);
const factoryNames = new Set(['createServer', 'createSecureServer', 'Server']);

function walk(node: ts.Node, callback: (node: ts.Node) => void): void {
  callback(node);
  ts.forEachChild(node, (child) => walk(child, callback));
}

interface RawPathContext {
  source: ts.SourceFile;
  declarations: Map<string, ts.Expression>;
  routeExpression(node: ts.Expression): boolean;
  add(node: ts.Expression): void;
  paths: Set<string>;
}

function routeExpressionResolver(
  request: string | undefined,
  declarations: Map<string, ts.Expression>,
  source: ts.SourceFile,
) {
  const resolving = new Set<string>();
  const resolve = (node: ts.Expression): boolean => {
    if (ts.isIdentifier(node)) {
      if (resolving.has(node.text)) throw new Error(`Cyclic raw HTTP URL alias in ${source.fileName}`);
      resolving.add(node.text);
      try {
        const initializer = declarations.get(node.text);
        return initializer !== undefined && initializer !== node
          && (ts.isPropertyAccessExpression(initializer) || ts.isIdentifier(initializer)) && resolve(initializer);
      } finally { resolving.delete(node.text); }
    }
    return (
      ts.isPropertyAccessExpression(node) &&
      (node.getText(source) === `${request}.url` || node.name.text === 'pathname' ||
        (node.name.text === 'url' && ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'request'))
    );
  };
  return resolve;
}

function inspectPathMatcher(node: ts.CallExpression, context: RawPathContext): void {
  if (!ts.isPropertyAccessExpression(node.expression) || !node.arguments.some(context.routeExpression)) return;
  const receiver = node.expression.expression;
  const initializer = ts.isIdentifier(receiver) ? context.declarations.get(receiver.text) : receiver;
  const method = node.expression.name.text;
  if (
    method === 'has' &&
    initializer &&
    ts.isNewExpression(initializer) &&
    initializer.expression.getText(context.source) === 'Set'
  ) {
    const values = initializer.arguments?.[0];
    if (!values || !ts.isArrayLiteralExpression(values))
      throw new Error(`Unsupported raw HTTP path set in ${context.source.fileName}`);
    values.elements.forEach(context.add);
    return;
  }
  if (method === 'includes' && initializer && ts.isArrayLiteralExpression(initializer)) {
    initializer.elements.forEach(context.add);
    return;
  }
  if (
    method === 'test' &&
    initializer &&
    ts.isRegularExpressionLiteral(initializer) &&
    initializer.text === String.raw`/^\/robots\d+\.txt$/`
  ) {
    context.paths.add('/robots{digits}.txt');
    return;
  }
  throw new Error(`Unsupported raw HTTP path matcher in ${context.source.fileName}: ${node.getText(context.source)}`);
}

function inspectPathNode(node: ts.Node, context: RawPathContext): void {
  if (
    ts.isBinaryExpression(node) &&
    [
      ts.SyntaxKind.EqualsEqualsEqualsToken,
      ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ts.SyntaxKind.EqualsEqualsToken,
      ts.SyntaxKind.ExclamationEqualsToken,
    ].includes(node.operatorToken.kind)
  ) {
    if (context.routeExpression(node.left)) context.add(node.right);
    if (context.routeExpression(node.right)) context.add(node.left);
  }
  if (ts.isSwitchStatement(node) && context.routeExpression(node.expression)) {
    for (const clause of node.caseBlock.clauses)
      if (ts.isCaseClause(clause)) context.add(clause.expression);
  }
  if (ts.isCallExpression(node)) inspectPathMatcher(node, context);
}

/** Closed single-nonce template support. Ambiguous runtime bindings are refused, never guessed. */
function noncePathResolver(source: ts.SourceFile): (node: ts.Expression) => string {
  const bindings = new Map<string, ts.Node[]>();
  const add = (name: ts.BindingName, node: ts.Node): void => {
    if (ts.isIdentifier(name)) bindings.set(name.text, [...(bindings.get(name.text) ?? []), node]);
    else for (const element of name.elements) if (ts.isBindingElement(element)) add(element.name, node);
  };
  walk(source, node => {
    if (ts.isVariableDeclaration(node) || ts.isParameter(node)) add(node.name, node);
    if (ts.isImportSpecifier(node)) add(node.name, node);
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isFunctionExpression(node)
      || ts.isClassExpression(node) || ts.isEnumDeclaration(node) || ts.isModuleDeclaration(node)
      || ts.isImportEqualsDeclaration(node)) && node.name && ts.isIdentifier(node.name)) add(node.name, node);
    if (ts.isNamespaceImport(node)) add(node.name, node);
    if (ts.isImportClause(node) && node.name) add(node.name, node);
  });
  const binding = (identifier: ts.Identifier): ts.Node => {
    const values = bindings.get(identifier.text);
    if (values?.length !== 1) throw new Error(`Ambiguous raw HTTP nonce binding in ${source.fileName}`);
    const selected = values[0];
    let scope: ts.Node = selected.parent;
    while (!ts.isBlock(scope) && !ts.isSourceFile(scope) && !ts.isFunctionLike(scope)) scope = scope.parent;
    if (identifier.pos < scope.pos || identifier.end > scope.end)
      throw new Error(`Out-of-scope raw HTTP nonce binding in ${source.fileName}`);
    return selected;
  };
  const constant = (identifier: ts.Identifier): ts.Expression => {
    const selected = binding(identifier);
    if (!ts.isVariableDeclaration(selected) || !selected.initializer
      || !ts.isVariableDeclarationList(selected.parent) || selected.parent.getFirstToken(source)?.kind !== ts.SyntaxKind.ConstKeyword
      || !ts.isVariableStatement(selected.parent.parent) || selected.pos >= identifier.pos)
      throw new Error(`Unsupported raw HTTP immutable path in ${source.fileName}`);
    return selected.initializer;
  };
  const nonce = (expression: ts.Expression): boolean => {
    if (!ts.isIdentifier(expression)) return false;
    const value = constant(expression);
    if (!ts.isCallExpression(value) || value.arguments.length !== 1 || !ts.isStringLiteral(value.arguments[0])
      || value.arguments[0].text !== 'hex' || !ts.isPropertyAccessExpression(value.expression)
      || value.expression.name.text !== 'toString') return false;
    const bytes = value.expression.expression;
    if (!ts.isCallExpression(bytes) || bytes.arguments.length !== 1 || !ts.isNumericLiteral(bytes.arguments[0])
      || bytes.arguments[0].getText(source) !== '18' || !ts.isIdentifier(bytes.expression)) return false;
    const imported = binding(bytes.expression);
    if (!ts.isImportSpecifier(imported) || imported.isTypeOnly || (imported.propertyName?.text ?? imported.name.text) !== 'randomBytes') return false;
    const clause = imported.parent.parent, declaration = clause.parent;
    return ts.isImportClause(clause) && clause.phaseModifier !== ts.SyntaxKind.TypeKeyword && ts.isImportDeclaration(declaration)
      && ts.isStringLiteral(declaration.moduleSpecifier) && ['crypto', 'node:crypto'].includes(declaration.moduleSpecifier.text);
  };
  const resolving = new Set<ts.Expression>();
  const resolve = (node: ts.Expression): string => {
    if (resolving.has(node) || resolving.size >= 16) throw new Error(`Cyclic raw HTTP path alias in ${source.fileName}`);
    resolving.add(node);
    try {
      if (ts.isStringLiteral(node) && node.text.startsWith('/')) return node.text;
      if (ts.isIdentifier(node)) {
        const selected = binding(node);
        if (ts.isImportSpecifier(selected)) {
          const clause = selected.parent.parent, declaration = clause.parent;
          if (!selected.isTypeOnly && ts.isImportClause(clause) && clause.phaseModifier !== ts.SyntaxKind.TypeKeyword
            && ts.isImportDeclaration(declaration) && ts.isStringLiteral(declaration.moduleSpecifier)
            && declaration.moduleSpecifier.text === '@gaia-framework/workspace-machine-protocol'
            && (selected.propertyName?.text ?? selected.name.text) === 'COLD_CURRENT_NATIVE_QUERY_PATH')
            return COLD_CURRENT_NATIVE_QUERY_PATH;
        }
        return resolve(constant(node));
      }
      if (ts.isTemplateExpression(node) && node.head.text.startsWith('/') && node.templateSpans.length === 1
        && node.templateSpans[0].literal.text === '' && nonce(node.templateSpans[0].expression)) {
        return `${node.head.text}{nonce}`;
      }
      throw new Error(`Unsupported raw HTTP path in ${source.fileName}: ${node.getText(source)}`);
    } finally { resolving.delete(node); }
  };

  return resolve;
}

function rawPaths(callback: ts.ArrowFunction | ts.FunctionExpression, source: ts.SourceFile): string[] {
  const declarations = new Map<string, ts.Expression>();
  walk(source, (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
      declarations.set(node.name.text, node.initializer);
  });
  const paths = new Set<string>();
  const resolvePath = noncePathResolver(source);
  const context: RawPathContext = {
    source,
    declarations,
    paths,
    routeExpression: routeExpressionResolver(callback.parameters[0]?.name.getText(source), declarations, source),
    add(node) {
      paths.add(resolvePath(node));
    },
  };
  // Only actual same-class delegates reached by this listener are inspected.
  let ancestor: ts.Node | undefined = callback.parent;
  while (ancestor && !ts.isClassDeclaration(ancestor) && !ts.isClassExpression(ancestor)) ancestor = ancestor.parent;
  const members = new Map<string, ts.MethodDeclaration>();
  if (ancestor && (ts.isClassDeclaration(ancestor) || ts.isClassExpression(ancestor))) {
    for (const member of ancestor.members) {
      if (!ts.isMethodDeclaration(member) || !member.body) continue;
      if (!ts.isIdentifier(member.name) && !ts.isStringLiteral(member.name)) throw new Error(`Computed raw HTTP delegate in ${source.fileName}`);
      if (members.has(member.name.text)) throw new Error(`Ambiguous raw HTTP delegate in ${source.fileName}`);
      members.set(member.name.text, member);
    }
  }
  const visiting = new Set<string>(), visited = new Set<string>();
  const inspectBody = (body: ts.Node): void => {
    walk(body, node => {
      inspectPathNode(node, context);
      if (!ts.isCallExpression(node)) return;
      if (ts.isElementAccessExpression(node.expression) && node.expression.expression.kind === ts.SyntaxKind.ThisKeyword)
        throw new Error(`Computed raw HTTP delegate call in ${source.fileName}`);
      if (!ts.isPropertyAccessExpression(node.expression) || node.expression.expression.kind !== ts.SyntaxKind.ThisKeyword) return;
      const name = node.expression.name.text, member = members.get(name);
      if (!member?.body) throw new Error(`Unresolved same-class raw HTTP delegate ${name} in ${source.fileName}`);
      if (visiting.has(name)) throw new Error(`Cyclic raw HTTP delegate ${name} in ${source.fileName}`);
      if (visited.has(name)) return;
      visiting.add(name); inspectBody(member.body); visiting.delete(name); visited.add(name);
    });
  };
  inspectBody(callback.body);
  return [...paths].sort((left, right) => left.localeCompare(right));
}

interface HttpBindings {
  namespaces: Set<string>;
  factories: Set<string>;
}

function readHttpImport(node: ts.ImportDeclaration, bindings: HttpBindings): void {
  if (!ts.isStringLiteral(node.moduleSpecifier) || !modules.has(node.moduleSpecifier.text)) return;
  if (node.importClause?.name) bindings.namespaces.add(node.importClause.name.text);
  const named = node.importClause?.namedBindings;
  if (named && ts.isNamespaceImport(named)) bindings.namespaces.add(named.name.text);
  if (named && ts.isNamedImports(named))
    for (const element of named.elements)
      if (factoryNames.has(element.propertyName?.text ?? element.name.text)) bindings.factories.add(element.name.text);
}

function readHttpRequire(node: ts.VariableDeclaration, source: ts.SourceFile, bindings: HttpBindings): void {
  const initializer = node.initializer;
  if (!initializer || !ts.isCallExpression(initializer) || initializer.expression.getText(source) !== 'require') return;
  const module = initializer.arguments[0];
  if (!ts.isStringLiteral(module) || !modules.has(module.text)) return;
  if (ts.isIdentifier(node.name)) bindings.namespaces.add(node.name.text);
  if (ts.isObjectBindingPattern(node.name))
    for (const element of node.name.elements)
      if (ts.isIdentifier(element.name) && factoryNames.has(element.propertyName?.getText(source) ?? element.name.text))
        bindings.factories.add(element.name.text);
}

function httpFactory(expression: ts.Expression, bindings: HttpBindings): boolean {
  return (
    (ts.isIdentifier(expression) && bindings.factories.has(expression.text)) ||
    (ts.isPropertyAccessExpression(expression) &&
      ts.isIdentifier(expression.expression) &&
      bindings.namespaces.has(expression.expression.text) &&
      factoryNames.has(expression.name.text))
  );
}

function inspectListenerNode(
  node: ts.Node,
  source: ts.SourceFile,
  bindings: HttpBindings,
  fileName: string,
): NodeHttpListener | undefined {
  if (ts.isVariableDeclaration(node) && node.initializer && httpFactory(node.initializer, bindings))
    throw new Error(`Unsupported Node HTTP factory alias in ${fileName}: ${node.getText(source)}`);
  if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return undefined;
  if (
    ts.isElementAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    bindings.namespaces.has(node.expression.expression.text)
  )
    throw new Error(`Unsupported computed Node HTTP factory in ${fileName}`);
  if (!httpFactory(node.expression, bindings)) return undefined;
  const callback = node.arguments?.find(
    (argument) => ts.isArrowFunction(argument) || ts.isFunctionExpression(argument),
  );
  const paths =
    callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))
      ? rawPaths(callback, source)
      : [];
  return { source: fileName, factory: node.expression.getText(source), paths };
}

export function inventoryNodeHttpSource(text: string, fileName = 'Listener.ts'): NodeHttpListener[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const bindings: HttpBindings = { namespaces: new Set(), factories: new Set() };
  walk(source, (node) => {
    if (ts.isImportDeclaration(node)) readHttpImport(node, bindings);
    if (ts.isVariableDeclaration(node)) readHttpRequire(node, source, bindings);
  });
  const listeners: NodeHttpListener[] = [];
  walk(source, (node) => {
    const listener = inspectListenerNode(node, source, bindings, fileName);
    if (listener) listeners.push(listener);
  });
  return listeners;
}

function scanListeners(directory: string): NodeHttpListener[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) return scanListeners(file);
    if (entry.name.endsWith('.ts') && !/\.(test|openapi)\.ts$/.test(entry.name))
      return inventoryNodeHttpSource(readFileSync(file, 'utf8'), file);
    return [];
  });
}

/** Scope is production source only. Tests/support fixtures are outside these explicitly supplied roots. */
export function inventoryNodeHttpListeners(roots: string[]): NodeHttpListener[] {
  return roots.flatMap(scanListeners);
}
