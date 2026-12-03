import assert from 'node:assert/strict';
import express from 'express';
import helmet from 'helmet';
import request from 'supertest';
import { load } from 'js-yaml';
import { z } from 'zod';
import {
  configureOpenApiDocumentation,
  registerOpenApiExtension,
} from '../../../src/infrastructure/api/openapi/OpenApiDocumentation.js';
import { createGaiaOpenApiDocument } from '../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';
import type { GaiaOpenApiExtension } from '../../../src/shared/http/openapi/HttpApiContract.js';

function application(enabled: boolean, apiBasePath = '/custom/v2') {
  const app = express();
  app.use(helmet());
  configureOpenApiDocumentation(app, { enabled, apiBasePath });
  app.get(`${apiBasePath}/private`, (_request, response) => response.status(401).json({ error: 'Unauthorized' }));
  return app;
}

const widgets: GaiaOpenApiExtension = {
  id: 'example-widgets',
  mountPath: '/widgets',
  contract: {
    router: 'Widgets',
    paths: {
      '/': {
        get: {
          operationId: 'listExampleWidgets',
          summary: 'List application widgets',
          tags: ['Widgets'],
          security: [],
          responses: {
            '200': {
              description: 'Widgets',
              content: {
                'application/json': { schema: z.array(z.object({ id: z.string() })), example: [{ id: 'widget-1' }] },
              },
            },
          },
        },
      },
    },
  },
};

describe('opt-in HTTP documentation', () => {
  it('uses the same application metadata offline and live, including after cache invalidation', async () => {
    const app = express();
    const metadata = {
      info: { title: 'Widgets <API>', version: '2.1.0', description: 'Application reference.' },
      servers: [{ url: '/gateway', description: 'Application gateway' }],
    };
    configureOpenApiDocumentation(app, { enabled: true, apiBasePath: '/custom/v2', ...metadata });
    const before = await request(app).get('/custom/v2/openapi.json').expect(200);
    assert.deepEqual(before.body, JSON.parse(JSON.stringify(createGaiaOpenApiDocument({ apiBasePath: '/custom/v2', ...metadata }))));

    registerOpenApiExtension(app, widgets);
    const after = await request(app).get('/custom/v2/openapi.json').set('X-Forwarded-Host', 'untrusted.example').expect(200);
    const offline = createGaiaOpenApiDocument({ apiBasePath: '/custom/v2', ...metadata, extensions: [widgets] });
    assert.deepEqual(after.body, JSON.parse(JSON.stringify(offline)));
    const yaml = await request(app).get('/custom/v2/openapi.yaml').expect(200);
    assert.deepEqual(load(yaml.text), after.body);
    const page = await request(app).get('/custom/v2/docs').expect(200);
    assert(page.text.includes('<title>Widgets &lt;API&gt;</title>'));
  });

  it('does not expose documentation or change authentication when disabled', async () => {
    const app = application(false);

    for (const path of ['/docs', '/openapi.json', '/openapi.yaml', '/docs/scalar.js', '/docs/config.js']) {
      await request(app).get(`/custom/v2${path}`).expect(404);
    }

    await request(app).get('/custom/v2/private').expect(401);
  });

  it('serves equivalent public JSON and YAML with the configured prefix and stable cache', async () => {
    const app = application(true);
    const first = await request(app).get('/custom/v2/openapi.json').expect(200);
    const repeated = await request(app)
      .get('/custom/v2/openapi.json')
      .set('X-Forwarded-Host', 'untrusted.example')
      .expect(200);
    const yaml = await request(app).get('/custom/v2/openapi.yaml').expect(200);

    assert.deepEqual(load(yaml.text), first.body);
    for (const path of ['/custom/v2/runs/{runId}/subagents', '/custom/v2/subagents/{subagentId}/runs']) {
      assert.deepEqual(first.body.paths[path].post.responses['201'].headers.Location.schema, { type: 'string' });
    }
    assert.equal(first.text, repeated.text);
    assert.deepEqual(first.body.servers, [{ url: '/' }]);
    assert(first.body.paths['/custom/v2/models']);
    await request(app).get('/custom/v2/private').expect(401);
  });

  it('serves local assets at both trailing-slash forms without weakening API CSP', async () => {
    const app = application(true);

    for (const suffix of ['', '/']) {
      const page = await request(app).get(`/custom/v2/docs${suffix}`).expect(200);
      assert(page.text.includes('src="/custom/v2/docs/scalar.js"'));
      assert(page.text.includes('src="/custom/v2/docs/config.js"'));
      assert(!page.text.includes('https://'));
      assert(page.headers['content-security-policy'].includes("script-src 'self'"));
    }

    const asset = await request(app).get('/custom/v2/docs/scalar.js').expect(200);
    assert(asset.text.length > 100_000);
    const configuration = await request(app).get('/custom/v2/docs/config.js').expect(200);
    assert(configuration.text.includes('"persistAuth":false'));
    assert(configuration.text.includes('"telemetry":false'));
    assert(configuration.text.includes('"agent":{"disabled":true}'));
    assert(configuration.text.includes('"proxyUrl":""'));
    assert(configuration.text.includes('"url":"/custom/v2/openapi.json"'));
    const privateResponse = await request(app).get('/custom/v2/private').expect(401);
    assert(!privateResponse.headers['content-security-policy'].includes("connect-src 'self'"));
  });

  it('refreshes cached contracts after static consumer contributions and rejects collisions atomically', async () => {
    const app = application(true);
    const before = await request(app).get('/custom/v2/openapi.json').expect(200);
    assert(!before.body.paths['/custom/v2/widgets']);

    registerOpenApiExtension(app, widgets);
    const after = await request(app).get('/custom/v2/openapi.json').expect(200);
    assert.equal(after.body.paths['/custom/v2/widgets'].get.operationId, 'listExampleWidgets');
    assert.throws(() => registerOpenApiExtension(app, widgets), /extension id/);
    const unchanged = await request(app).get('/custom/v2/openapi.json').expect(200);
    assert.equal(unchanged.text, after.text);
  });
});
