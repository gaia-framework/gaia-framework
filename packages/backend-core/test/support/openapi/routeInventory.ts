import { readFileSync, readdirSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import ts from 'typescript';

export interface RouteEntry {
  router: string;
  method: string;
  path: string;
  source: string;
}

export interface RouterMount {
  parent: string;
  child: string;
  path: string;
}

const httpMethods = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace', 'all']);

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);

    if (entry.isDirectory()) return files(path);
    if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) return [path];
    return [];
  });
}

function visit(node: ts.Node, callback: (node: ts.Node) => void): void {
  callback(node);
  node.forEachChild((child) => visit(child, callback));
}

function literalPath(node: ts.Node | undefined, source: ts.SourceFile): string {
  if (node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) {
    return node.text;
  }

  if (node && ts.isIdentifier(node) && node.text === 'apiBasePath') {
    return '$api';
  }

  if (node && ts.isTemplateExpression(node) && node.head.text === '' && node.templateSpans.length === 1) {
    const span = node.templateSpans[0];

    if (ts.isIdentifier(span.expression) && span.expression.text === 'apiBasePath') {
      return `$api${span.literal.text}`;
    }
  }

  throw new Error(`Unsupported HTTP route path in ${source.fileName}: ${node?.getText(source) ?? '<missing>'}`);
}

function ownerClass(node: ts.Node): string | undefined {
  let parent: ts.Node | undefined = node.parent;

  while (parent) {
    if (ts.isClassDeclaration(parent)) {
      return parent.name?.text;
    }

    parent = parent.parent;
  }

  return undefined;
}

function injectedRouterType(node: ts.Expression): string | undefined {
  if (!ts.isCallExpression(node)) return undefined;
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'get') return undefined;
  if (!ts.isIdentifier(callee.expression) || callee.expression.text !== 'container') return undefined;
  if (node.arguments.length !== 1 || node.typeArguments) return undefined;
  const service = node.arguments[0];

  return ts.isIdentifier(service) && service.text.endsWith('Router') ? service.text : undefined;
}

function routerTypes(source: ts.SourceFile): Map<string, string> {
  const types = new Map<string, string>();

  visit(source, (node) => {
    if (ts.isParameter(node) && node.type && ts.isIdentifier(node.name)) {
      types.set(node.name.text, node.type.getText(source));
    }

    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer)
    ) {
      const type = node.initializer.typeArguments?.[0];

      const injected = injectedRouterType(node.initializer);
      if (type) types.set(node.name.text, type.getText(source));
      else if (injected) types.set(node.name.text, injected);
    }
  });

  return types;
}

function mountedRouter(node: ts.Expression, types: Map<string, string>): string | undefined {
  if (ts.isPropertyAccessExpression(node) && node.name.text === 'router') {
    const receiver = node.expression;
    const injected = injectedRouterType(receiver);
    if (injected) return injected;
    if (ts.isCallExpression(receiver) && ts.isPropertyAccessExpression(receiver.expression)
      && ts.isIdentifier(receiver.expression.expression) && receiver.expression.expression.text === 'container'
      && receiver.expression.name.text === 'get' && receiver.typeArguments?.length === 1
      && receiver.arguments.length === 1) {
      const type = receiver.typeArguments[0];
      const token = receiver.arguments[0];
      if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)
        && ts.isPropertyAccessExpression(token) && ts.isIdentifier(token.expression)
        && token.expression.text === 'CoreTypes' && token.name.text === type.typeName.text)
        return type.typeName.text;
    }
    let name: string | undefined;
    if (ts.isIdentifier(receiver)) name = receiver.text;
    else if (ts.isPropertyAccessExpression(receiver)) name = receiver.name.text;

    if (!name || !types.has(name)) {
      throw new Error(`Cannot resolve mounted HTTP router: ${node.getText()}`);
    }

    return types.get(name);
  }

  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'router') {
    return 'GaiaApiRouter';
  }

  return undefined;
}

type ExpressReceiverKind = 'app' | 'router';

interface ExpressReceiver {
  router: string;
  kind: ExpressReceiverKind;
  unsupported?: string;
}

function unwrap(expression: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isNonNullExpression(expression) ||
    ts.isTypeAssertionExpression(expression) ||
    ts.isSatisfiesExpression(expression)
  )
    return unwrap(expression.expression);
  return expression;
}

function scope(node: ts.Node): ts.Node {
  let parent = node.parent;
  while (
    parent &&
    !ts.isSourceFile(parent) &&
    !ts.isBlock(parent) &&
    !ts.isFunctionLike(parent) &&
    !ts.isClassDeclaration(parent)
  )
    parent = parent.parent;
  return parent ?? node;
}

function classNode(node: ts.Node): ts.ClassDeclaration | undefined {
  let parent: ts.Node | undefined = node;
  while (parent && !ts.isClassDeclaration(parent)) parent = parent.parent;
  return parent as ts.ClassDeclaration | undefined;
}

interface ExpressBindings {
  objects: Set<string>;
  factories: Set<string>;
  types: Map<string, ExpressReceiverKind>;
}

function readExpressImport(node: ts.ImportDeclaration, imports: ExpressBindings): void {
  if (!ts.isStringLiteral(node.moduleSpecifier) || node.moduleSpecifier.text !== 'express') return;
  if (node.importClause?.name) imports.objects.add(node.importClause.name.text);
  const bindings = node.importClause?.namedBindings;
  if (bindings && ts.isNamespaceImport(bindings)) imports.objects.add(bindings.name.text);
  if (!bindings || !ts.isNamedImports(bindings)) return;
  for (const entry of bindings.elements) {
    const imported = entry.propertyName?.text ?? entry.name.text;
    if (imported === 'Router') {
      imports.factories.add(entry.name.text);
      imports.types.set(entry.name.text, 'router');
    }
    if (imported === 'Express' || imported === 'Application') imports.types.set(entry.name.text, 'app');
  }
}

function readExpressRequire(node: ts.VariableDeclaration, source: ts.SourceFile, imports: ExpressBindings): void {
  const initializer = node.initializer;
  if (!initializer || !ts.isCallExpression(initializer)) return;
  if (!ts.isIdentifier(initializer.expression) || initializer.expression.text !== 'require') return;
  const module = initializer.arguments[0];
  if (!ts.isStringLiteral(module) || module.text !== 'express') return;
  if (ts.isIdentifier(node.name)) imports.objects.add(node.name.text);
  if (!ts.isObjectBindingPattern(node.name)) return;
  for (const element of node.name.elements) {
    if (ts.isIdentifier(element.name) && (element.propertyName?.getText(source) ?? element.name.text) === 'Router')
      imports.factories.add(element.name.text);
  }
}

function readExpressImportEquals(node: ts.ImportEqualsDeclaration, imports: ExpressBindings): void {
  if (!ts.isExternalModuleReference(node.moduleReference)) return;
  const expression = node.moduleReference.expression;
  if (expression && ts.isStringLiteral(expression) && expression.text === 'express') imports.objects.add(node.name.text);
}

function expressBindings(source: ts.SourceFile): ExpressBindings {
  const imports: ExpressBindings = { objects: new Set(), factories: new Set(), types: new Map() };
  visit(source, (node) => {
    if (ts.isImportDeclaration(node)) readExpressImport(node, imports);
    if (ts.isVariableDeclaration(node)) readExpressRequire(node, source, imports);
    if (ts.isImportEqualsDeclaration(node)) readExpressImportEquals(node, imports);
  });
  return imports;
}

interface ReceiverContext {
  source: ts.SourceFile;
  imports: ExpressBindings;
  bindings: Map<ts.Node, Map<string, ExpressReceiver>>;
  declaredNames: Map<ts.Node, Set<string>>;
}

type ReceiverDeclaration = ts.VariableDeclaration | ts.PropertyDeclaration | ts.ParameterDeclaration | ts.BinaryExpression;

function declarationNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) =>
    ts.isBindingElement(element) && ts.isIdentifier(element.name) ? [element.name.text] : [],
  );
}

function declaredNames(source: ts.SourceFile): Map<ts.Node, Set<string>> {
  const names = new Map<ts.Node, Set<string>>();
  visit(source, (node) => {
    if (!ts.isVariableDeclaration(node) && !ts.isParameter(node)) return;
    const owner = scope(node);
    const group = names.get(owner) ?? new Set<string>();
    declarationNames(node.name).forEach((name) => group.add(name));
    names.set(owner, group);
  });
  return names;
}

function receiverName(source: ts.SourceFile, node: ts.Node, kind: ExpressReceiverKind): string {
  const owner = ownerClass(node);
  if (owner !== undefined) return owner;
  const file = source.fileName.replaceAll('\\', '/');
  if (file.endsWith('/infrastructure/api/v1/router.ts')) return 'GaiaApiRouter';
  if (file.endsWith('/infrastructure/server/server.ts')) return 'GaiaHttpServer';
  if (file.endsWith('/openapi/OpenApiDocumentation.ts'))
    return kind === 'app' ? 'OpenApiDocumentationHost' : 'OpenApiDocumentation';
  return basename(file, '.ts');
}

function typeKind(type: ts.TypeNode | undefined, imports: ExpressBindings): ExpressReceiverKind | undefined {
  if (!type) return undefined;
  if (ts.isUnionTypeNode(type)) return type.types.map((member) => typeKind(member, imports)).find(Boolean);
  if (!ts.isTypeReferenceNode(type)) return undefined;
  if (ts.isIdentifier(type.typeName)) return imports.types.get(type.typeName.text);
  if (ts.isIdentifier(type.typeName.left) && imports.objects.has(type.typeName.left.text)) {
    if (type.typeName.right.text === 'Router') return 'router';
    if (['Express', 'Application'].includes(type.typeName.right.text)) return 'app';
  }
  return undefined;
}

function lookupReceiver(node: ts.Identifier, context: ReceiverContext): ExpressReceiver | undefined {
  let parent: ts.Node | undefined = node;
  while (parent) {
    const binding = context.bindings.get(parent)?.get(node.text);
    if (binding) return binding;
    if (context.declaredNames.get(parent)?.has(node.text)) return undefined;
    parent = parent.parent;
  }
  return undefined;
}

function memberReceiver(
  node: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  context: ReceiverContext,
): ExpressReceiver | undefined {
  const owner = classNode(node) ?? context.source;
  if (ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword)
    return context.bindings.get(owner)?.get(`this.${node.name.text}`);
  if (
    ts.isElementAccessExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ThisKeyword &&
    ts.isStringLiteral(node.argumentExpression)
  ) {
    const receiver = context.bindings.get(owner)?.get(`this.${node.argumentExpression.text}`);
    if (receiver) return { ...receiver, unsupported: 'computed receiver property' };
  }
  const receiver = resolveReceiver(node.expression, context);
  if (receiver) return { ...receiver, unsupported: 'method alias or computed property' };
  return undefined;
}

function calledReceiver(node: ts.CallExpression, context: ReceiverContext): ExpressReceiver | undefined {
  const callee = unwrap(node.expression);
  const { imports, source } = context;
  if (ts.isIdentifier(callee) && imports.objects.has(callee.text))
    return { router: receiverName(source, node, 'app'), kind: 'app' };
  if (ts.isIdentifier(callee) && imports.factories.has(callee.text))
    return { router: receiverName(source, node, 'router'), kind: 'router' };
  if (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    imports.objects.has(callee.expression.text) &&
    callee.name.text === 'Router'
  )
    return { router: receiverName(source, node, 'router'), kind: 'router' };
  if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
    const receiver = resolveReceiver(callee.expression, context);
    if (receiver) return { ...receiver, unsupported: 'chained registration' };
  }
  return undefined;
}

function resolveReceiver(expression: ts.Expression, context: ReceiverContext): ExpressReceiver | undefined {
  const node = unwrap(expression);
  if (ts.isIdentifier(node)) return lookupReceiver(node, context);
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return memberReceiver(node, context);
  if (ts.isCallExpression(node)) return calledReceiver(node, context);
  return undefined;
}

function receiverDeclarations(source: ts.SourceFile): ReceiverDeclaration[] {
  const declarations: ReceiverDeclaration[] = [];
  visit(source, (node) => {
    if (
      ts.isVariableDeclaration(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isParameter(node) ||
      (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    ) {
      declarations.push(node);
    }
  });
  return declarations;
}

function declarationReceiver(node: ReceiverDeclaration, context: ReceiverContext): ExpressReceiver | undefined {
  const initializer = ts.isBinaryExpression(node) ? node.right : node.initializer;
  const resolved = initializer ? resolveReceiver(initializer, context) : undefined;
  if (resolved) {
    if (initializer && !ts.isCallExpression(unwrap(initializer)))
      return { ...resolved, unsupported: resolved.unsupported ?? 'router alias' };
    return { ...resolved };
  }
  const kind = ts.isBinaryExpression(node) ? undefined : typeKind(node.type, context.imports);
  if (kind) return { router: receiverName(context.source, node, kind), kind };
  return undefined;
}

function insertBinding(context: ReceiverContext, owner: ts.Node, key: string, receiver: ExpressReceiver): boolean {
  const group = context.bindings.get(owner) ?? new Map<string, ExpressReceiver>();
  if (group.has(key)) return false;
  group.set(key, receiver);
  context.bindings.set(owner, group);
  return true;
}

function bindDestructured(
  target: ts.ObjectBindingPattern,
  owner: ts.Node,
  receiver: ExpressReceiver,
  context: ReceiverContext,
): boolean {
  let changed = false;
  for (const element of target.elements) {
    if (ts.isIdentifier(element.name)) {
      const inserted = insertBinding(context, owner, element.name.text, {
        ...receiver,
        unsupported: 'destructured method alias',
      });
      changed = inserted || changed;
    }
  }
  return changed;
}

function bindDeclaration(node: ReceiverDeclaration, context: ReceiverContext): boolean {
  const receiver = declarationReceiver(node, context);
  if (!receiver) return false;
  const target = ts.isBinaryExpression(node) ? node.left : node.name;
  const owner = classNode(node) ?? context.source;
  if (ts.isPropertyDeclaration(node) && ts.isIdentifier(target))
    return insertBinding(context, owner, `this.${target.text}`, receiver);
  if (ts.isIdentifier(target)) return insertBinding(context, scope(node), target.text, receiver);
  if (ts.isPropertyAccessExpression(target) && target.expression.kind === ts.SyntaxKind.ThisKeyword)
    return insertBinding(context, owner, `this.${target.name.text}`, receiver);
  if (ts.isObjectBindingPattern(target)) return bindDestructured(target, scope(node), receiver, context);
  return false;
}

function receiverResolver(source: ts.SourceFile) {
  const context: ReceiverContext = {
    source,
    imports: expressBindings(source),
    bindings: new Map(),
    declaredNames: declaredNames(source),
  };
  const declarations = receiverDeclarations(source);
  // Fixed point covers forward declarations and multi-step aliases without executing user code.
  for (let pass = 0; pass <= declarations.length; pass++) {
    let changed = false;
    for (const node of declarations) {
      const inserted = bindDeclaration(node, context);
      changed = inserted || changed;
    }
    if (!changed) break;
  }
  return (expression: ts.Expression) => resolveReceiver(expression, context);
}

function consumerMount(source: ts.SourceFile, call: ts.CallExpression): boolean {
  if (!source.fileName.replaceAll('\\', '/').endsWith('/infrastructure/builders/GaiaBackendBuilder.ts')) return false;
  // Consumer routers are supplied at runtime and opt into their own extension contracts. Only these
  // two mount forms are excluded; new built-in endpoints in the builder are still inventoried.
  const argumentsText = call.arguments.map((argument) => argument.getText(source));
  return argumentsText.join('|') === 'fullPath|maybeRouter' || argumentsText.join('|') === 'apiBasePath|pathOrRouter';
}

type ReceiverResolver = (expression: ts.Expression) => ExpressReceiver | undefined;

function receiverDeclarationParent(node: ts.CallExpression): ts.Node {
  let parent = node.parent;
  while (
    ts.isParenthesizedExpression(parent) ||
    ts.isAsExpression(parent) ||
    ts.isNonNullExpression(parent) ||
    ts.isTypeAssertionExpression(parent) ||
    ts.isSatisfiesExpression(parent)
  )
    parent = parent.parent;
  return parent;
}

function validateReceiverDeclaration(node: ts.CallExpression, source: ts.SourceFile, resolve: ReceiverResolver): void {
  const created = resolve(node);
  if (!created || created.unsupported) return;
  const parent = receiverDeclarationParent(node);
  const declared = (ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent)) && ts.isIdentifier(parent.name);
  const assigned =
    ts.isBinaryExpression(parent) &&
    ts.isPropertyAccessExpression(parent.left) &&
    parent.left.expression.kind === ts.SyntaxKind.ThisKeyword;
  if (!declared && !assigned)
    throw new Error(`Unsupported Express receiver declaration in ${source.fileName}: ${parent.getText(source)}`);
}

function registrationReceiver(node: ts.CallExpression, source: ts.SourceFile, resolve: ReceiverResolver) {
  const callee = unwrap(node.expression);
  const accessed = ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee);
  const receiver = resolve(accessed ? callee.expression : callee);
  if (!receiver) return undefined;
  if (receiver.unsupported || !accessed || ts.isElementAccessExpression(callee))
    throw new Error(
      `Unsupported HTTP registration form in ${source.fileName}: ${receiver.unsupported ?? 'computed method'} (${node.getText(source)})`,
    );
  return { receiver, method: callee.name.text };
}

function mountPath(node: ts.CallExpression, argument: ts.Expression, receiver: ExpressReceiver, source: ts.SourceFile): string {
  const first = node.arguments[0];
  if (argument === first) return '/';
  if (first.getText(source) === 'options.apiBasePath' && receiver.router === 'OpenApiDocumentationHost') return '$api';
  return literalPath(first, source);
}

function collectMounts(
  node: ts.CallExpression,
  receiver: ExpressReceiver,
  source: ts.SourceFile,
  resolve: ReceiverResolver,
  types: Map<string, string>,
  mounts: RouterMount[],
): void {
  for (const argument of node.arguments) {
    const direct = resolve(argument);
    if (direct?.unsupported)
      throw new Error(`Unsupported mounted HTTP router alias in ${source.fileName}: ${argument.getText(source)}`);
    const child = direct?.router ?? mountedRouter(argument, types);
    if (child) mounts.push({ parent: receiver.router, child, path: mountPath(node, argument, receiver, source) });
  }
}

/** A built-in Express router passed through the builder still mounts under the API base path. */
function collectBuilderMount(
  node: ts.CallExpression,
  source: ts.SourceFile,
  resolve: ReceiverResolver,
  mounts: RouterMount[],
): void {
  const [first, second] = node.arguments;
  const base = first && resolve(first);
  const child = base ?? (second && resolve(second));
  if (!child || child.kind !== 'router' || child.unsupported)
    throw new Error(`Cannot resolve builder router in ${source.fileName}: ${node.getText(source)}`);

  const path = base ? '' : literalPath(first, source);
  mounts.push({ parent: 'GaiaHttpServer', child: child.router, path: '$api' + path });
}

function collectRoute(
  node: ts.CallExpression,
  receiver: ExpressReceiver,
  method: string,
  source: ts.SourceFile,
  root: string,
  routes: RouteEntry[],
): void {
  if (method === 'all') throw new Error(`Explicit method contracts required for router.all in ${source.fileName}`);
  // Express app.get(name) reads an application setting; endpoint registration needs handlers.
  if (receiver.kind === 'app' && method === 'get' && node.arguments.length === 1) return;
  routes.push({
    router: receiver.router,
    method,
    path: literalPath(node.arguments[0], source),
    source: relative(root, source.fileName),
  });
}

function inspectSource(source: ts.SourceFile, root: string, routes: RouteEntry[], mounts: RouterMount[]): void {
  const resolve = receiverResolver(source);
  const types = routerTypes(source);
  visit(source, (node) => {
    if (!ts.isCallExpression(node)) return;
    validateReceiverDeclaration(node, source, resolve);
    if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'registerRouter') {
      collectBuilderMount(node, source, resolve, mounts);
      return;
    }
    const registration = registrationReceiver(node, source, resolve);
    if (!registration) return;
    const { receiver, method } = registration;
    if (method === 'route') throw new Error(`Unsupported HTTP registration form in ${source.fileName}: router.route`);
    if (httpMethods.has(method)) collectRoute(node, receiver, method, source, root, routes);
    else if (method === 'use' && !consumerMount(source, node)) collectMounts(node, receiver, source, resolve, types, mounts);
  });
}

/** Deliberately supports GAIA's current registration syntax, not arbitrary executable routing code. */
export function inventoryExpressRoutes(sourceRoot: string): { routes: RouteEntry[]; mounts: RouterMount[] } {
  const routes: RouteEntry[] = [];
  const mounts: RouterMount[] = [];

  for (const file of files(sourceRoot)) {
    const text = readFileSync(file, 'utf8');

    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    inspectSource(source, sourceRoot, routes, mounts);
  }

  return { routes, mounts };
}

export function inventorySource(
  text: string,
  fileName = 'ExampleRouter.ts',
): { routes: RouteEntry[]; mounts: RouterMount[] } {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const routes: RouteEntry[] = [];
  const mounts: RouterMount[] = [];
  inspectSource(source, '.', routes, mounts);

  return { routes, mounts };
}
