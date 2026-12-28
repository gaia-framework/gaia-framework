import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { createGatewayDocument } from '../../../../../../apps/mcp-gateway/server.openapi.js';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { inventoryExpressRoutes, inventorySource, type RouteEntry } from '../../../support/openapi/routeInventory.js';
import {
  getGaiaContractMounts,
  getGaiaHttpContracts,
  gaiaRouterMounts,
  createGaiaOpenApiDocument,
} from '../../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';
import { joinHttpPaths } from '../../../../src/infrastructure/api/openapi/composeDocument.js';
import { rootHttpContract } from '../../../../src/infrastructure/api/openapi/root.openapi.js';
import { documentationHttpContract } from '../../../../src/infrastructure/api/openapi/documentation.openapi.js';
import type { HttpApiContract } from '../../../../src/shared/http/openapi/HttpApiContract.js';
import { inventorySdkHttpCalls, inventorySdkSource } from '../../../support/openapi/sdkCallerInventory.js';
import { inventoryNodeHttpListeners, inventoryNodeHttpSource } from '../../../support/openapi/rawListenerInventory.js';
import { voiceMediaHostHttpContract } from '../../../../src/infrastructure/workers/voice/VoiceMediaHost.openapi.js';
import { workerHealthHttpContract } from '../../../../src/infrastructure/server/startWorkerHealthServer.openapi.js';
import { fcmPreflightHealthHttpContract } from '../../../../../../apps/backend/src/commands/fcm-preflight-health-server.openapi.js';
import { cliLoopbackHttpContract } from '../../../../../cli-core/src/auth/OAuthBrowserFlow.openapi.js';
import { createBrowserStartupHttpDocument } from '../../../../../../apps/workspace-executor/src/isolated/workload/browser/BrowserStartupPage.openapi.js';
import { createColdRecoveryIssuerHttpDocument } from '../../../../src/modules/workspaces/infrastructure/recovery/operator/authority/RecoveryColdMachineAuthority.openapi.js';
import { createColdRecoveryBlobHttpDocument } from '../../../../src/modules/workspaces/infrastructure/recovery/operator/azure/AzureBlobRecoveryWriter.openapi.js';
import { COLD_CURRENT_NATIVE_QUERY_PATH } from '@gaia-framework/workspace-machine-protocol';

const methods = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace']);

function operations(contract: HttpApiContract): string[] {
  return Object.entries(contract.paths)
    .flatMap(([path, item]) =>
      Object.keys(item ?? {})
        .filter((method) => methods.has(method))
        .map((method) => `${method} ${joinHttpPaths(path)}`),
    )
    .sort();
}

describe('HTTP route inventory', () => {
  it('resolves simple SDK resource path helpers and explicit read methods', () => {
    const calls = inventorySdkSource(`class ProjectsClient {
      create() { return this.read('/projects', 'POST'); }
      update(id) { return this.read(this.path(id), 'PATCH'); }
      action(id) { return this.request(\`\${this.path(id)}/pause\`, 'POST'); }
      path(id) { return \`/projects/\${encodeURIComponent(id)}\`; }
    }`);
    assert.deepEqual(calls.map(call => [call.method, call.path]), [
      ['post', '/projects'], ['patch', '/projects/{}'], ['post', '/projects/{}/pause'],
    ]);
  });

  it('reads multiline registrations and all conditional branches without executing them', () => {
    const { routes } = inventorySource(`
      import express from 'express';
      class ExampleRouter {
        router = express.Router();
        constructor(enabled: boolean) {
          this.router.get('/items/:id', middleware, handler);
          if (enabled) {
            this.router.post(
              '/items',
              handler,
            );
          }
        }
      }
    `);
    assert.deepEqual(
      routes.map(({ method, path }) => [method, path]),
      [
        ['get', '/items/:id'],
        ['post', '/items'],
      ],
    );
  });

  it('inventories class-identifier DI mounts including the conditional machine router', () => {
    const source = `import express from 'express'; const router = express.Router();
      const computersRouter = container.get(ComputersRouter);
      router.use('/computers', compression(), computersRouter.router);
      if (container.isBound(MachineAdministrationRouter)) {
        router.use('/workspace-machines', container.get(MachineAdministrationRouter).router);
      }`;
    assert.deepEqual(inventorySource(source, '/src/infrastructure/api/v1/router.ts').mounts, [
      { parent: 'GaiaApiRouter', child: 'ComputersRouter', path: '/computers' },
      { parent: 'GaiaApiRouter', child: 'MachineAdministrationRouter', path: '/workspace-machines' },
    ]);
  });

  it('rejects dynamic or foreign DI mount forms instead of omitting them', () => {
    for (const expression of ['container.get(selectRouter())', 'other.get(ComputersRouter)', 'container.get(tokens.ComputersRouter)']) {
      assert.throws(() => inventorySource(`import express from 'express'; const router = express.Router();
        router.use('/computers', ${expression}.router);`), /Cannot resolve mounted HTTP router/);
    }
  });

  it('retains generic DI mount resolution alongside class-identifier mounts', () => {
    const source = `import express from 'express'; const router = express.Router();
      const computers = container.get<ComputersRouter>(Types.Computers);
      router.use('/computers', computers.router);`;
    assert.deepEqual(inventorySource(source).mounts.map(mount => mount.child), ['ComputersRouter']);
  });

  it('rejects dynamic endpoint paths instead of silently ignoring them', () => {
    assert.throws(
      () =>
        inventorySource(
          'import express from "express"; class ExampleRouter { router = express.Router(); initialize() { this.router.get(prefix + "/items", handler); } }',
        ),
      /Unsupported HTTP route path/,
    );
  });

  it('rejects unsupported route chains and router.all', () => {
    const prefix = 'import express from "express"; const endpoints = express.Router();';
    assert.throws(
      () => inventorySource(`${prefix} endpoints.route("/items").get(handler);`),
      /Unsupported HTTP registration/,
    );
    assert.throws(
      () => inventorySource(`${prefix} endpoints.get("/items", handler).post("/items", handler);`),
      /Unsupported HTTP registration/,
    );
    assert.throws(() => inventorySource(`${prefix} endpoints.all("/items", handler);`), /Explicit method contracts/);
  });

  it('discovers renamed factories, receiver properties, typed parameters and CommonJS imports', () => {
    const cases = [
      'import { Router as createRoutes } from "express"; const endpoints = createRoutes(); endpoints.get("/items", handler);',
      'import * as web from "express"; class Alternate { endpoints = web.Router(); initialize() { this.endpoints.get("/items", handler); } }',
      'import type { Router as HttpRoutes } from "express"; function register(endpoints: HttpRoutes) { endpoints.get("/items", handler); }',
      'const web = require("express"); const endpoints = web.Router(); endpoints.get("/items", handler);',
      'const { Router: createRoutes } = require("express"); const endpoints = createRoutes(); endpoints.get("/items", handler);',
    ];
    for (const text of cases)
      assert.deepEqual(
        inventorySource(text).routes.map(({ method, path }) => [method, path]),
        [['get', '/items']],
      );
  });

  it('rejects computed registration methods, router aliases and extracted method aliases', () => {
    const prefix = 'import { Router } from "express"; const endpoints = Router();';
    for (const statement of [
      'endpoints["get"]("/items", handler);',
      'endpoints[method]("/items", handler);',
      'const alias = endpoints; alias.get("/items", handler);',
      'const get = endpoints.get; get("/items", handler);',
      'const { get: register } = endpoints; register("/items", handler);',
      'const register = endpoints.get.bind(endpoints); register("/items", handler);',
    ])
      assert.throws(() => inventorySource(`${prefix} ${statement}`), /Unsupported HTTP registration/);
    assert.throws(
      () =>
        inventorySource(
          'import { Router } from "express"; class Alternate { routes = Router(); init() { this["routes"].get("/items", handler); } }',
        ),
      /Unsupported HTTP registration/,
    );
    assert.throws(
      () =>
        inventorySource(
          'import { Router } from "express"; const object = { routes: Router() }; object.routes.get("/items", handler);',
        ),
      /Unsupported Express receiver/,
    );
  });

  it('distinguishes Express settings and unrelated get methods from registrations', () => {
    const { routes } = inventorySource(`
      import web from "express";
      const server = web();
      server.get('env'); server.get(setting);
      server.get('/items', handler);
      function unrelated(server: Map<string, string>) { server.get('/internal', ignoredArgument); }
      const cache = new Map(); cache.get('/internal');
    `);
    assert.deepEqual(
      routes.map(({ method, path }) => [method, path]),
      [['get', '/items']],
    );
  });

  it('limits the dynamic consumer exclusion to the builder’s documented mount forms', () => {
    const path = '/src/infrastructure/builders/GaiaBackendBuilder.ts';
    const prefix = 'import express from "express"; function mount(app: express.Express) {';
    assert.deepEqual(
      inventorySource(`${prefix} app.use(fullPath, maybeRouter); app.use(apiBasePath, pathOrRouter); }`, path).routes,
      [],
    );
    const { routes } = inventorySource(`${prefix} app.get('/new-built-in', handler); }`, path);
    assert.equal(routes[0]?.path, '/new-built-in');
  });

  it('checks the API mount of a built-in router registered through the backend builder', () => {
    const path = '/src/infrastructure/optional/feature.ts';
    const prefix = 'import express from "express"; const router = express.Router();';
    const inspect = (args: string) => inventorySource(`${prefix} builder.addTool(tool).registerRouter(${args});`, path);

    assert.deepEqual(inspect("'/feature', router").mounts, [
      { parent: 'GaiaHttpServer', child: 'feature', path: '$api/feature' },
    ]);
    assert.deepEqual(inspect('router').mounts, [{ parent: 'GaiaHttpServer', child: 'feature', path: '$api' }]);
    assert.throws(() => inspect('dynamicPath, router'), /Unsupported HTTP route path/);
    assert.throws(() => inspect("'/feature', unresolved"), /Cannot resolve builder router/);
  });

  it('resolves an inline typed container router mount without omitting middleware', () => {
    const prefix = 'import express from "express"; const router = express.Router();';
    const { mounts } = inventorySource(`${prefix}
      router.use('/subagents', authMiddleware.authenticate, container.get<SubagentsRouter>(CoreTypes.SubagentsRouter).router);
    `, '/src/infrastructure/api/v1/router.ts');
    assert.deepEqual(mounts, [{ parent: 'GaiaApiRouter', child: 'SubagentsRouter', path: '/subagents' }]);
    for (const expression of [
      'container.get(CoreTypes.SubagentsRouter).router',
      'container.get<SubagentsRouter>(CoreTypes.OtherRouter).router',
      'container.get<SubagentsRouter>(token).router',
      'resolve<SubagentsRouter>(CoreTypes.SubagentsRouter).router',
    ]) assert.throws(() => inventorySource(`${prefix} router.use('/subagents', ${expression});`), /Cannot resolve mounted HTTP router/);
  });

  it('inventories explicit SDK request methods and the bounded query helper', () => {
    const calls = inventorySdkSource(`class ExampleClient {
      spawn(id, options, params) { return this.request(\`/runs/\${encodeURIComponent(id)}/subagents\`, 'POST', options, params); }
      list(id, options) { return this.request(\`/runs/\${encodeURIComponent(id)}/subagents\${this.query(options)}\`, 'GET', options); }
      get(id, options) { return this.request(\`/subagents/\${encodeURIComponent(id)}\`, 'GET', options); }
      createRun(id, options, params) { return this.request(\`/subagents/\${encodeURIComponent(id)}/runs\`, 'POST', options, params); }
      listRuns(id, options) { return this.request(\`/subagents/\${encodeURIComponent(id)}/runs\${this.query(options)}\`, 'GET', options); }
      close(id, options) { return this.request(\`/subagents/\${encodeURIComponent(id)}/close\`, 'POST', options); }
    }`);
    assert.deepEqual(calls.map(({ method, path }) => [method, path]), [
      ['post', '/runs/{}/subagents'], ['get', '/runs/{}/subagents'], ['get', '/subagents/{}'],
      ['post', '/subagents/{}/runs'], ['get', '/subagents/{}/runs'], ['post', '/subagents/{}/close'],
    ]);
    assert.deepEqual(inventorySdkSource(`this.transport.request('/ordinary', {method:'DELETE'}); this.request('/ordinary', json('PATCH', body));`)
      .map(({ method, path }) => [method, path]), [['delete', '/ordinary'], ['patch', '/ordinary']]);
    for (const method of ['verb', "'UNKNOWN'"])
      assert.throws(() => inventorySdkSource(`this.request('/subagents/id', ${method}, options);`), /Unsupported SDK request method/);
    assert.throws(() => inventorySdkSource(`this.transport.request('/subagents/id', 'POST');`), /Unsupported SDK request method/);
    for (const query of ['this.other(options)', 'this.query(other)', 'this.query(options) + suffix'])
      assert.throws(() => inventorySdkSource('this.request(`/subagents${' + query + '}`, \'GET\');'), /Unsupported SDK URL interpolation/);
    assert.throws(() => inventorySdkSource('this.request(`/subagents${this.query(options)}/hidden`, \'GET\');'), /Unsupported SDK URL interpolation/);
  });

  it('matches every built-in router, conditional operation and alias to its source', function () {
    // Parsing the complete source tree needs the same budget in Docker and the dedicated contract job.
    this.timeout(30_000);

    const inventory = inventoryExpressRoutes(fileURLToPath(new URL('../../../../src/', import.meta.url)));
    const contracts = [...getGaiaHttpContracts(), rootHttpContract, documentationHttpContract];
    const names = new Set(contracts.map((contract) => contract.router));

    for (const route of inventory.routes) {
      assert(names.has(route.router), `Undocumented router ${route.router} (${route.source})`);
    }

    function expand(router: string, ancestry: string[] = []): RouteEntry[] {
      assert(!ancestry.includes(router), `Circular router mount: ${[...ancestry, router].join(' -> ')}`);
      const direct = inventory.routes.filter((route) => route.router === router);
      const nested = inventory.mounts
        .filter((mount) => mount.parent === router)
        .flatMap((mount) =>
          expand(mount.child, [...ancestry, router]).map((route) => ({
            ...route,
            path: joinHttpPaths(mount.path, route.path),
          })),
        );

      return [...direct, ...nested];
    }

    for (const contract of contracts) {
      const expected =
        contract.router === 'GaiaHttpServer'
          ? inventory.routes.filter((route) => route.router === contract.router)
          : expand(contract.router);
      assert.deepEqual(
        operations(contract),
        expected.map((route) => `${route.method} ${joinHttpPaths(route.path)}`).sort(),
        contract.router,
      );
    }

    const sourceMounts = inventory.mounts.filter(
      (mount) =>
        mount.parent === 'GaiaApiRouter' || (mount.parent === 'GaiaHttpServer' && mount.child !== 'GaiaApiRouter'),
    );
    assert.equal(sourceMounts.length, Object.keys(gaiaRouterMounts).length, 'Composition mount count');

    for (const mount of sourceMounts) {
      assert.equal(gaiaRouterMounts[mount.child], mount.path.replace(/^\$api/, ''), `Mount for ${mount.child}`);
    }

    const document = createGaiaOpenApiDocument();
    const generated = Object.entries(document.paths ?? {})
      .flatMap(([path, item]) =>
        Object.keys(item)
          .filter((method) => methods.has(method))
          .map((method) => `${method} ${path}`),
      )
      .sort();
    const expected = getGaiaContractMounts()
      .flatMap(({ contract, mountPath }) =>
        operations(contract).map((operation) => {
          const [method, path] = operation.split(' ');

          return `${method} ${joinHttpPaths(mountPath, path)}`;
        }),
      )
      .sort();
    assert.deepEqual(generated, expected);
  });

  it('covers the SDK’s statically declared HTTP callers and request helpers', function () {
    this.timeout(30_000);

    const document = createGaiaOpenApiDocument();
    const calls = inventorySdkHttpCalls(fileURLToPath(new URL('../../../../../core-sdk/src/clients/', import.meta.url)));
    assert(calls.length >= 190, 'SDK caller inventory unexpectedly shrank');
    const failures = calls.filter(
      (call) =>
        !Object.entries(document.paths ?? {}).some(([path, item]) => {
          if (!Object.hasOwn(item, call.method)) return false;
          const normalized = path.replace(/^\/api\/v1/, '').replace(/\{[^}]+\}/g, '{}');
          const pattern = call.path
            .split('{}')
            .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            .join('[^/]+');
          return new RegExp(`^${pattern}$`).test(normalized);
        }),
    );
    assert.deepEqual(failures, []);
  });

  it('discovers every production Node HTTP/HTTPS listener and keeps raw paths covered', function () {
    this.timeout(30_000);

    const sourceRoots = ['../../../../src/', '../../../../../../apps/backend/src/', '../../../../../cli-core/src/', '../../../../../../apps/workspace-executor/src/'].map((path) =>
      fileURLToPath(new URL(path, import.meta.url)),
    );
    const listeners = inventoryNodeHttpListeners(sourceRoots);
    const gatewaySource = fileURLToPath(new URL('../../../../../../apps/mcp-gateway/server.js', import.meta.url));
    listeners.push(...inventoryNodeHttpSource(readFileSync(gatewaySource, 'utf8'), gatewaySource));
    // The Blob proxy dispatches dynamic enrolled resources through parseOriginalAzureBlobRequest,
    // not literal URL equality. One genuine constructor is invoked for writer and delivery origins.
    const blobDocument = createColdRecoveryBlobHttpDocument();
    assert.deepEqual(Object.keys(blobDocument.paths ?? {}).sort(), [
      '/v1/blob/{enrollmentId}/{generation}/{container}',
      '/v1/blob/{enrollmentId}/{generation}/{container}/',
      '/v1/blob/{enrollmentId}/{generation}/{container}/{blob}',
      '/{container}/{blob}',
    ].sort());
    assert.deepEqual(Object.keys(blobDocument.paths?.['/v1/blob/{enrollmentId}/{generation}/{container}'] ?? {}).sort(), ['get', 'head']);
    assert.deepEqual(Object.keys(blobDocument.paths?.['/v1/blob/{enrollmentId}/{generation}/{container}/{blob}'] ?? {}).sort(), ['delete', 'get', 'head', 'put']);
    assert.deepEqual(Object.keys(blobDocument.paths?.['/{container}/{blob}'] ?? {}).sort(), ['get', 'head', 'options']);
    const workerContract = new URL('../../../../../../docs/proposals/gaia-code-worker.openapi.yaml', import.meta.url);
    const codeWorker = load(readFileSync(workerContract, 'utf8')) as HttpApiContract;
    const expected = new Map<string, { count: number; paths: string[]; variants?: string[][] }>([
      ['/modules/workspaces/infrastructure/recovery/operator/azure/AzureBlobRecoveryWriter.ts', { count: 1, paths: [] }],
      ['/modules/workspaces/infrastructure/recovery/operator/authority/RecoveryColdMachineAuthority.ts', {
        count: 2, paths: [], variants: [
          Object.keys(createColdRecoveryIssuerHttpDocument().paths ?? {}).filter(path => path !== COLD_CURRENT_NATIVE_QUERY_PATH).sort(),
          [COLD_CURRENT_NATIVE_QUERY_PATH],
        ],
      }],
      ['/mcp-gateway/server.js', { count: 1, paths: Object.keys(createGatewayDocument('test').paths) }],
      ['/infrastructure/code/CodeWorker.ts', { count: 1, paths: Object.keys(codeWorker.paths).sort() }],
      ['/infrastructure/server/server.ts', { count: 2, paths: [] }], // These listeners delegate to the fully inventoried Express app.
      [
        '/infrastructure/server/startWorkerHealthServer.ts',
        { count: 1, paths: Object.keys(workerHealthHttpContract.paths).sort() },
      ],
      [
        '/infrastructure/workers/voice/VoiceMediaHost.ts',
        { count: 1, paths: Object.keys(voiceMediaHostHttpContract.paths).sort() },
      ],
      [
        '/commands/fcm-preflight-health-server.ts',
        { count: 1, paths: Object.keys(fcmPreflightHealthHttpContract.paths).sort() },
      ],
      ['/auth/OAuthBrowserFlow.ts', { count: 1, paths: Object.keys(cliLoopbackHttpContract.paths).sort() }],
      ['/isolated/workload/browser/BrowserStartupPage.ts', { count: 1, paths: Object.keys(createBrowserStartupHttpDocument().paths).sort() }],
    ]);
    for (const listener of listeners) {
      const match = [...expected.keys()].find((suffix) => listener.source.replaceAll('\\', '/').endsWith(suffix));
      assert(match, `Undocumented production Node HTTP listener: ${listener.source}`);
      const contract = expected.get(match);
      assert(contract);
      if (contract.variants) assert(contract.variants.some(paths => JSON.stringify(paths) === JSON.stringify(listener.paths)), listener.source);
      else assert.deepEqual(listener.paths, contract.paths, listener.source);
    }
    for (const [suffix, { count, variants }] of expected) {
      if (variants) assert.deepEqual(
        listeners.filter(listener => listener.source.replaceAll('\\', '/').endsWith(suffix)).map(listener => JSON.stringify(listener.paths)).sort(),
        variants.map(paths => JSON.stringify(paths)).sort(),
        suffix,
      );
      assert.equal(
        listeners.filter((listener) => listener.source.replaceAll('\\', '/').endsWith(suffix)).length,
        count,
        suffix,
      );
    }
  });

  it('recognizes renamed/default/namespace/raw constructors and rejects hidden factory/path forms', () => {
    for (const code of [
      'import {createServer as serve} from "node:http"; serve((req,res) => { if(req.url === "/probe") res.end(); });',
      'import * as web from "https"; web.createServer((req,res) => { if(req.url === "/probe") res.end(); });',
      'const {createServer: serve} = require("http"); serve((req,res) => { if(req.url === "/probe") res.end(); });',
      'import {Server as HttpServer} from "node:http"; new HttpServer((req,res) => { if(req.url === "/probe") res.end(); });',
    ])
      assert.deepEqual(inventoryNodeHttpSource(code)[0]?.paths, ['/probe']);
    assert.throws(
      () => inventoryNodeHttpSource('import web from "http"; web["createServer"](handler);'),
      /Unsupported computed/,
    );
    assert.throws(
      () => inventoryNodeHttpSource('import web from "http"; const serve = web.createServer; serve(handler);'),
      /Unsupported Node HTTP factory alias/,
    );
    assert.throws(
      () =>
        inventoryNodeHttpSource(
          'import {createServer} from "http"; createServer((req,res) => { if(req.url === prefix + "/probe") res.end(); });',
        ),
      /Unsupported raw HTTP path/,
    );
  });
});


describe('Private browser nonce listener contract coverage', () => {
  it('derives exactly both canonical single-span nonce paths from imported crypto binding', () => {
    const source = [
      'import {createServer} from "node:http"; import {randomBytes as entropy} from "node:crypto";',
      'function start() { const nonce=entropy(18).toString("hex"), page=`/session/${nonce}`, ready=`/ready/${nonce}`;',
      'createServer((req,res)=>{if(req.url===page)res.end();if(req.url===ready)res.end();}); }',
    ].join('\n');
    assert.deepEqual(inventoryNodeHttpSource(source)[0]?.paths, ['/ready/{nonce}', '/session/{nonce}']);
    const document = createBrowserStartupHttpDocument();
    assert.deepEqual(Object.keys(document.paths).sort(), ['/ready/{nonce}', '/session/{nonce}']);
    assert(document.paths['/session/{nonce}'].get);
    assert(document.paths['/ready/{nonce}'].post);
  });

  it('refuses noncanonical entropy, mutable/caller/shadowed nonce and dynamic template tails', () => {
    const prefix = 'import {createServer} from "node:http"; import {randomBytes} from "node:crypto";';
    const cases = [
      'let nonce=randomBytes(18).toString("hex");const path=`/session/${nonce}`;',
      'await using nonce=randomBytes(18).toString("hex");const path=`/session/${nonce}`;',
      'const nonce=randomBytes(8).toString("hex"),path=`/session/${nonce}`;',
      'const nonce=randomBytes(18).toString("base64"),path=`/session/${nonce}`;',
      'const nonce="a".repeat(36),path=`/session/${nonce}`;',
      'const nonce=randomBytes(18).toString("hex"),path=`/session/${nonce}?query`;',
      'const nonce=randomBytes(18).toString("hex"),path=`/session/${nonce}/${nonce}`;',
      'const nonce=randomBytes(18).toString("hex"),path=choosePath(nonce);',
      'const path=other,other=path;',
    ];
    for (const body of cases) assert.throws(() => inventoryNodeHttpSource(prefix + body
      + 'createServer((req,res)=>{if(req.url===path)res.end();});'), /raw HTTP/);
    assert.throws(() => inventoryNodeHttpSource(prefix + 'function start(randomBytes){const nonce=randomBytes(18).toString("hex"),path=`/session/${nonce}`;createServer((req,res)=>{if(req.url===path)res.end();});}'), /Ambiguous raw HTTP/);
    assert.throws(() => inventoryNodeHttpSource(prefix + 'function unrelated(){const nonce=randomBytes(18).toString("hex");}const path=`/session/${nonce}`;createServer((req,res)=>{if(req.url===path)res.end();});'), /Out-of-scope raw HTTP/);
    assert.throws(() => inventoryNodeHttpSource(prefix + 'const start=function randomBytes(){const nonce=randomBytes(18).toString("hex"),path=`/session/${nonce}`;createServer((req,res)=>{if(req.url===path)res.end();});};'), /Ambiguous raw HTTP/);
    assert.throws(() => inventoryNodeHttpSource(prefix + 'const nonce=randomBytes(18).toString("hex");createServer((req,res)=>{const nonce="shadow";if(req.url===`/session/${nonce}`)res.end();});'), /Ambiguous raw HTTP/);
  });

  it('reaches same-class route methods and refuses unresolved, computed and cyclic delegation', () => {
    const prefix = 'import {createServer} from "node:http";';
    assert.deepEqual(inventoryNodeHttpSource(prefix + 'class Listener{start(){createServer((req,res)=>this.route(req,res));}route(req,res){if(req.url==="/owned")res.end();}}')[0]?.paths, ['/owned']);
    for (const body of [
      'class Listener{start(){createServer((req,res)=>this.missing(req,res));}}',
      'class Listener{start(){createServer((req,res)=>this["route"](req,res));}route(req,res){}}',
      'class Listener{start(){createServer((req,res)=>this.a(req,res));}a(req,res){this.b(req,res);}b(req,res){this.a(req,res);}}',
    ]) assert.throws(() => inventoryNodeHttpSource(prefix + body), /raw HTTP delegate/);
    assert.throws(() => inventoryNodeHttpSource(prefix + 'const a=b,b=a;createServer((req,res)=>{if(a==="/owned")res.end();});'), /Cyclic raw HTTP/);
  });
});


describe('Recovery listener imported route inventory', () => {
  const listener = 'import {createServer} from "node:https"; createServer((request,response)=>{if(request.url===route)response.end();});';
  it('uses the actual pure protocol constant through a named alias', () => {
    const code = 'import { COLD_CURRENT_NATIVE_QUERY_PATH as route } from "@gaia-framework/workspace-machine-protocol";' + listener;
    assert.deepEqual(inventoryNodeHttpSource(code).map(value => value.paths), [[COLD_CURRENT_NATIVE_QUERY_PATH]]);
  });
  it('refuses foreign, type-only and shadowed route imports', () => {
    for (const declaration of [
      'import { COLD_CURRENT_NATIVE_QUERY_PATH as route } from "foreign";',
      'import type { COLD_CURRENT_NATIVE_QUERY_PATH as route } from "@gaia-framework/workspace-machine-protocol";',
      'import { type COLD_CURRENT_NATIVE_QUERY_PATH as route } from "@gaia-framework/workspace-machine-protocol";',
      'import { COLD_CURRENT_NATIVE_QUERY_PATH as route } from "@gaia-framework/workspace-machine-protocol"; const route="/foreign";',
    ]) assert.throws(() => inventoryNodeHttpSource(declaration + listener), /raw HTTP/);
  });
});


describe('Recovery Blob proxy listener inventory', () => {
  it('counts the genuine constructor, not outbound requests or ordinary listen methods', () => {
    const code = 'import https from "node:https";'
      + 'https.request({hostname:"example.test"}); const owner={listen(){}}; owner.listen();'
      + 'https.createServer((request,response)=>{const call={request}; if(call.request.url==="/resource")response.end();});';
    const listeners = inventoryNodeHttpSource(code);
    assert.equal(listeners.length, 1);
    assert.equal(listeners[0]?.factory, 'https.createServer');
    assert.deepEqual(listeners[0]?.paths, ['/resource']);
  });
});
