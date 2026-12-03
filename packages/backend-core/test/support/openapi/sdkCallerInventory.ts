import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

export interface SdkHttpCall {
  method: string;
  path: string;
  source: string;
}

function memberName(member: ts.ClassElement): string | undefined {
  const name = member.name;
  return name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : undefined;
}

function outerReturns(body: ts.Block): ts.ReturnStatement[] {
  const returns: ts.ReturnStatement[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node)) return;
    if (ts.isReturnStatement(node)) returns.push(node);
    ts.forEachChild(node, visit);
  };
  visit(body);
  return returns;
}

function transparentMethod(owner: ts.ClassDeclaration, name: string): ts.MethodDeclaration | undefined {
  if (owner.members.some((member) => member.name && ts.isComputedPropertyName(member.name))) return undefined;
  const members = owner.members.filter((member) => memberName(member) === name);
  if (members.length !== 1 || !ts.isMethodDeclaration(members[0])) return undefined;
  const method = members[0];
  if (!method.body || method.asteriskToken) return undefined;
  if (method.modifiers?.some((modifier) => [ts.SyntaxKind.AsyncKeyword, ts.SyntaxKind.StaticKeyword].includes(modifier.kind))) return undefined;

  return method;
}

function ownMethodReturn(call: ts.CallExpression): ts.Expression | undefined {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.expression.kind !== ts.SyntaxKind.ThisKeyword) return undefined;
  let owner: ts.Node | undefined = call.parent;
  while (owner && !ts.isClassDeclaration(owner)) owner = owner.parent;
  if (!owner || !ts.isClassDeclaration(owner)) return undefined;
  const method = transparentMethod(owner, callee.name.text);
  const body = method?.body;
  if (!body) return undefined;
  const final = body.statements[body.statements.length - 1];
  if (!final || !ts.isReturnStatement(final)) return undefined;
  const returns = outerReturns(body);

  return returns.length === 1 && returns[0] === final ? final.expression : undefined;
}

function ownObjectMethod(result: ts.ObjectLiteralExpression): string | undefined {
  let method: string | undefined;
  for (const property of result.properties) {
    if (ts.isSpreadAssignment(property) || ts.isComputedPropertyName(property.name)) return undefined;
    const name = property.name;
    if ((!ts.isIdentifier(name) && !ts.isStringLiteral(name)) || name.text !== 'method') continue;
    if (method !== undefined || !ts.isPropertyAssignment(property) || !ts.isStringLiteral(property.initializer)) return undefined;
    method = property.initializer.text;
  }
  return method;
}

function ownJsonMethod(call: ts.CallExpression): string | undefined {
  if (!ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== 'json') return undefined;
  const result = ownMethodReturn(call);
  return result && ts.isObjectLiteralExpression(result) ? ownObjectMethod(result) : undefined;
}

function queryResult(node: ts.Expression): boolean {
  if (ts.isStringLiteral(node)) return node.text === '' || node.text.startsWith('?');
  if (ts.isTemplateExpression(node)) return node.head.text.startsWith('?');
  if (ts.isConditionalExpression(node)) return queryResult(node.whenTrue) && queryResult(node.whenFalse);
  return false;
}

function ownQuerySuffix(node: ts.Expression): boolean {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== 'query') return false;
  const result = ownMethodReturn(node);
  return result !== undefined && queryResult(result);
}

function terminalQuerySuffix(span: ts.TemplateSpan): boolean {
  return span.literal.kind === ts.SyntaxKind.TemplateTail && span.literal.text === '' && ownQuerySuffix(span.expression);
}

function requestCallMethod(call: ts.CallExpression): string | undefined {
  return call.expression.getText() === 'json' ? requestMethodLiteral(call.arguments[0]) : ownJsonMethod(call);
}

function requestMethod(node: ts.Expression | undefined): string | undefined {
  if (!node) return 'GET';
  if (ts.isObjectLiteralExpression(node)) {
    const property = node.properties.find(
      (property) => ts.isPropertyAssignment(property) && property.name.getText() === 'method',
    );
    return property && ts.isPropertyAssignment(property) && ts.isStringLiteral(property.initializer)
      ? property.initializer.text
      : undefined;
  }
  if (ts.isCallExpression(node)) return requestCallMethod(node);
  if (ts.isConditionalExpression(node)) {
    const yes = requestMethod(node.whenTrue);
    return yes === requestMethod(node.whenFalse) ? yes : undefined;
  }
  return undefined;
}

function requestMethodLiteral(node: ts.Expression | undefined): string | undefined {
  return node && ts.isStringLiteral(node) ? node.text : undefined;
}

function callerPath(node: ts.Expression, source: ts.SourceFile): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text.split('?')[0];
  if (ts.isCallExpression(node)) return helperPath(node, source);
  if (!ts.isTemplateExpression(node)) return undefined;
  let path = node.head.text;
  for (const span of node.templateSpans) {
    if (path.includes('?')) break;
    if (terminalQuerySuffix(span)) return path;
    const prefix = ts.isCallExpression(span.expression) ? helperPath(span.expression, source) : undefined;
    if (path === '' && prefix) path = prefix;
    else if (path.endsWith('/')) path += '{}';
    else {
      const expression = span.expression.getText(source);
      const queryHelper = ts.isCallExpression(span.expression)
        && ts.isPropertyAccessExpression(span.expression.expression)
        && span.expression.expression.expression.kind === ts.SyntaxKind.ThisKeyword
        && span.expression.expression.name.text === 'query'
        && span.expression.arguments.length === 1
        && ts.isIdentifier(span.expression.arguments[0]) && span.expression.arguments[0].text === 'options'
        && span.literal.text === '' && span === node.templateSpans.at(-1);
      if (!/^(query|suffix|modelType)$/.test(expression) && !expression.includes('?') && !queryHelper)
        throw new Error(`Unsupported SDK URL interpolation: ${node.getText(source)}`);
    }
    path += span.literal.text;
  }
  return path.split('?')[0];
}

function helperPath(node: ts.CallExpression, source: ts.SourceFile): string | undefined {
  if (!ts.isPropertyAccessExpression(node.expression) || node.expression.expression.kind !== ts.SyntaxKind.ThisKeyword
    || node.expression.name.text !== 'path') return undefined;

  let owner: ts.Node | undefined = node.parent;
  while (owner && !ts.isClassDeclaration(owner)) owner = owner.parent;
  if (!owner || !ts.isClassDeclaration(owner)) return undefined;

  const method = owner.members.find(member => ts.isMethodDeclaration(member) && member.name.getText(source) === 'path');
  if (!method || !ts.isMethodDeclaration(method) || method.body?.statements.length !== 1) return undefined;

  const statement = method.body.statements[0];
  if (!ts.isReturnStatement(statement) || !statement.expression || !ts.isTemplateExpression(statement.expression)) return undefined;

  return callerPath(statement.expression, source);
}

function requestHelper(expression: ts.PropertyAccessExpression, source: ts.SourceFile): string | undefined {
  const receiver = expression.expression.getText(source);
  const helper = expression.name.text;
  if (receiver === 'this.transport' && helper === 'request') return 'transportRequest';
  if (
    receiver === 'this' &&
    [
      'getJson',
      'read',
      'request',
      'requestJson',
      'requestCredential',
      'mutate',
      'mutateVoid',
      'googleRequest',
      'workspaceRequest'
    ].includes(helper)
  )
    return helper;

  return undefined;
}

/** A string-literal HTTP verb passed as a helper argument; other arguments carry options or bodies. */
function explicitHttpMethod(argument: ts.Expression | undefined): string | undefined {
  const method = requestMethodLiteral(argument);

  return method && /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE)$/.test(method) ? method : undefined;
}

function helperMethod(helper: string, argument: ts.Expression | undefined): string | undefined {
  if (helper === 'getJson') return 'GET';
  if (helper === 'read') return explicitHttpMethod(argument) ?? 'GET';
  if (helper === 'requestCredential') return 'POST';
  if (['mutate', 'mutateVoid'].includes(helper)) return requestMethodLiteral(argument);
  if (helper === 'request' && argument && ts.isStringLiteral(argument)) return explicitHttpMethod(argument);
  return requestMethod(argument);
}

function inspectCall(node: ts.Node, source: ts.SourceFile): SdkHttpCall | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;

  const helper = requestHelper(node.expression, source);
  if (!helper) return undefined;
  if (helper === 'googleRequest' || helper === 'workspaceRequest') return workspaceCall(node, source, helper);

  const first = node.arguments[0];
  // The transparent workspace wrapper is audited at its literal call sites below.
  if (isWorkspaceTransportWrapper(node, first)) return undefined;

  const path = first && callerPath(first, source);
  // Generic helper implementations receive path and init as parameters; their literal call sites
  // are audited above. No endpoint is inferred from a parameter's arbitrary runtime value.
  if (!path?.startsWith('/')) return undefined;

  const method = helperMethod(helper, node.arguments[1]);
  if (!method) throw new Error(`Unsupported SDK request method: ${source.fileName}: ${node.getText(source)}`);

  return { method: method.toLowerCase(), path, source: source.fileName };
}

function workspaceCall(node: ts.CallExpression, source: ts.SourceFile, helper: string): SdkHttpCall | undefined {
  const workspace = helper === 'workspaceRequest';
  const argument = node.arguments[workspace ? 1 : 0];
  const path = argument && callerPath(argument, source);
  if (!path?.startsWith('/')) return undefined;

  const provider = workspace ? node.arguments[0] : undefined;
  const prefix = workspace && provider && ts.isStringLiteral(provider) ? provider.text : workspace ? '{}' : 'google';
  const method = node.arguments[workspace ? 2 : 1];
  const verb = method === undefined ? 'GET' : requestMethodLiteral(method);
  if (!verb) throw new Error(`Unsupported SDK workspace request method: ${node.getText(source)}`);

  return { method: verb.toLowerCase(), path: `/integrations/${prefix}${path}`, source: source.fileName };
}

function isWorkspaceTransportWrapper(node: ts.CallExpression, path: ts.Expression | undefined): boolean {
  if (!path || !ts.isTemplateExpression(path) || path.head.text !== '/integrations/'
    || path.templateSpans.length !== 2 || path.templateSpans[0].expression.getText() !== 'provider'
    || path.templateSpans[0].literal.text !== '' || path.templateSpans[1].expression.getText() !== 'path'
    || path.templateSpans[1].literal.text !== '') return false;

  let owner: ts.Node | undefined = node.parent;

  while (owner && !ts.isMethodDeclaration(owner)) owner = owner.parent;

  return !!owner && ts.isMethodDeclaration(owner) && owner.name.getText() === 'workspaceRequest'
    && owner.parameters.some(parameter => parameter.name.getText() === 'path');
}

export function inventorySdkSource(text: string, fileName = 'ExampleClient.ts'): SdkHttpCall[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const calls: SdkHttpCall[] = [];
  const visit = (node: ts.Node): void => {
    const call = inspectCall(node, source);

    if (call) calls.push(call);

    ts.forEachChild(node, visit);
  };
  visit(source);

  return calls;
}

/** Audit the SDK's static HTTP callers, including its small set of transparent request helpers. */
export function inventorySdkHttpCalls(directory: string): SdkHttpCall[] {
  const calls: SdkHttpCall[] = [];

  for (const name of readdirSync(directory).filter((name) => name.endsWith('Client.ts'))) {
    calls.push(...inventorySdkSource(readFileSync(join(directory, name), 'utf8'), name));
  }

  return calls;
}
