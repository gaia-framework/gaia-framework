import assert from 'node:assert/strict';
import { GoogleGenAI, MediaProcessing, type Content } from '@google/genai';
import { GoogleAuth, OAuth2Client } from 'google-auth-library';
import sinon from 'sinon';
import { getGoogleModelProfile } from '../GoogleConfig.js';
import { googleChatRoute } from '../GoogleChatRoute.js';
import { vertexChatProfiles } from '../VertexChatProfiles.js';
import { VertexChatVideo, VertexVideoStaging, boundedVertexChatFetch } from './VertexChatVideo.js';
import { buildGoogleTokenCountRequest } from '../GoogleTokenCountRequest.js';
import { GoogleAIService } from '../GoogleAIService.js';

describe('Vertex chat and private video transport', () => {
  const connection = { kind: 'vertex', project: 'fixture', location: 'global' } as const;
  const video = { mimeType: 'video/mp4', data: 'AAEC', displayName: 'owned-media' };
  const contents: Content[] = [{ role: 'user', parts: [{ text: 'Describe' }, { inlineData: video }] }];
  const profile = vertexChatProfiles('global').find(p => p.info.providerModel === 'gemini-3.7-flash')!;
  const identity = async (messages: Content[]) => messages;

  it('lists only supported model/region pairs and keeps Developer aliases isolated', () => {
    assert.equal(profile.info.id, 'vertex/gemini-3.7-flash');
    assert.equal(profile.info.supportsAgenticVideo, true);
    assert.equal(getGoogleModelProfile('gemini-3.7-flash')?.info.supportsAgenticVideo, undefined);
    assert.equal(getGoogleModelProfile(profile.info.id), undefined);
    assert(!vertexChatProfiles('us').some(p => p.info.providerModel === 'gemini-3-flash-preview'));
    assert.deepEqual(vertexChatProfiles('unavailable-region'), []);
    assert.notDeepEqual(googleChatRoute(connection), googleChatRoute({ ...connection, location: 'eu' }));
    assert.deepEqual(vertexChatProfiles('global').filter(p => p.info.supportsAgenticVideo).map(p => p.info.providerModel).sort(), [
      'gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.7-flash', 'gemini-3.8-flash', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-4-neon',
      'gemini-helium',
    ]);
  });

  it('offers Helium only on supported Vertex endpoints and leaves video processing automatic', async () => {
    const helium = (location: string) => vertexChatProfiles(location).find(p => p.info.id === 'vertex/gemini-helium');
    const selected = helium('global')!;
    assert.equal(selected.info.providerModel, 'gemini-helium');
    assert.deepEqual(selected.info.supportedReasoningEfforts, ['minimal', 'low', 'medium', 'high', 'xhigh']);
    assert.deepEqual(helium('us'), selected);
    assert.equal(helium('eu'), undefined);
    assert.equal(helium('us-central1'), undefined);

    const staging = sinon.createStubInstance(VertexVideoStaging);
    const inline = new VertexChatVideo(connection, staging);
    const staged = new VertexChatVideo({ ...connection, stagingBucket: 'isolated-bucket' }, staging);
    const direct = await inline.dispatch(contents, selected, undefined, identity);
    const uploaded = await staged.dispatch(contents, selected, undefined, identity);

    assert.deepEqual(direct[0].parts?.[1], { inlineData: { mimeType: 'video/mp4', data: video.data } });
    assert.match(uploaded[0].parts?.[1]?.fileData?.fileUri ?? '', /^gs:\/\/isolated-bucket\//);
    assert.equal(Object.hasOwn(uploaded[0].parts![1], 'mediaProcessing'), false);
  });

  it('counts complete UTF-8 wire bodies including tools, schema and instructions before dispatch', async () => {
    const good = JSON.stringify({ contents });
    const limit = Buffer.byteLength(good);
    const recording = sinon.stub().resolves(Response.json({ totalTokens: 3, candidates: [] }));
    const fetch = boundedVertexChatFetch(recording, limit);

    await fetch('https://example.test', { body: good });
    const client = new GoogleGenAI({ enterprise: true, apiKey: 'fixture', httpOptions: { fetch } });
    const model = 'gemini-3.5-flash-lite';
    const instructions = '録画'.repeat(20);
    const tools = [{ functionDeclarations: [{ name: 'read_resource' }] }];
    const responseJsonSchema = { type: 'object', properties: { name: { type: 'string' } } };

    await assert.rejects(
      client.models.generateContent({ model, contents, config: { systemInstruction: instructions, tools, responseJsonSchema } }),
      /payload limit/
    );
    await assert.rejects(
      client.models.countTokens(buildGoogleTokenCountRequest(
        model,
        contents,
        { instructions, tools, responseJsonSchema },
        undefined,
        'vertex'
      )),
      /payload limit/
    );
    sinon.assert.calledOnce(recording);
  });

  it('routes US and EU through their regionalized endpoints and never retries a denied request on the Developer API', async () => {
    const sandbox = sinon.createSandbox();
    const requests: URL[] = [];

    try {
      const authClient = new OAuth2Client();
      authClient.setCredentials({ access_token: 'fixture', expiry_date: Date.now() + 3600_000 });
      sandbox.stub(globalThis, 'fetch').callsFake(async input => {
        requests.push(new URL(String(input)));
        return Response.json({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'Fixture denial' } }, { status: 403 });
      });

      for (const location of ['us', 'eu']) {
        const fields: Record<string, string> = { 'ai.vertex.project': 'test-project', 'ai.vertex.location': location };
        const service = new GoogleAIService({ error() {} } as never, { getSchemasForTools: () => [] } as never,
          { getOptionalString: (key: string) => fields[key] } as never, undefined, 'vertex');
        // The SDK bundles its own auth-library version. Provide credentials directly to keep this test offline.
        Reflect.set(service, 'client', new GoogleGenAI({ enterprise: true, project: 'test-project', location,
          googleAuthOptions: { authClient: authClient as never } }));

        assert(await service.isValidModel('vertex/gemini-3.1-flash-lite'));
        assert.equal(await service.isValidModel('google/gemini-3.1-flash-lite'), false);
        assert.equal(await service.isValidModel('gemini-3.1-flash-lite'), false);

        await assert.rejects(service.getModelResponse(
          [{ role: 'user', parts: [{ text: 'Hello' }] }],
          'vertex/gemini-3.1-flash-lite',
          { tools: [], disableRetries: true }
        ));
      }

      assert.deepEqual(requests.map(url => url.host), ['aiplatform.us.rep.googleapis.com', 'aiplatform.eu.rep.googleapis.com']);
      assert(requests.every(url => url.pathname.includes('/projects/test-project/locations/')));
    } finally {
      sandbox.restore();
    }
  });

  it('preserves explicit static and agentic processing for both inline and staged clips', async () => {
    const staticProfile = vertexChatProfiles('global').find(p => p.info.providerModel === 'gemini-3.1-flash-lite')!;

    for (const [selected, processing] of [[profile, MediaProcessing.AGENTIC], [staticProfile, MediaProcessing.STATIC]] as const) {
      const staging = sinon.createStubInstance(VertexVideoStaging);
      const inline = new VertexChatVideo(connection, staging);
      const staged = new VertexChatVideo({ ...connection, stagingBucket: 'isolated-bucket' }, staging);
      const prepared = await inline.dispatch(contents, selected, undefined, identity);

      assert.deepEqual(prepared[0].parts?.[1], { inlineData: { mimeType: 'video/mp4', data: video.data }, mediaProcessing: processing });
      sinon.assert.notCalled(staging.stage);

      const uploaded = await staged.dispatch(contents, selected, undefined, identity);

      assert.equal(uploaded[0].parts?.[1]?.mediaProcessing, processing);
      assert.match(uploaded[0].parts?.[1]?.fileData?.fileUri ?? '', /^gs:\/\/isolated-bucket\//);
      sinon.assert.calledOnce(staging.stage);
      assert.deepEqual(contents[0].parts?.[1], { inlineData: video });
    }
  });

  it('derives the same immutable object across workers and scopes its URI to the deployment and media', async () => {
    const staging = sinon.createStubInstance(VertexVideoStaging);
    const configured = { ...connection, stagingBucket: 'isolated-bucket' };
    const run = (location: string, input: Content[] = contents) => new VertexChatVideo({ ...configured, location }, staging)
      .dispatch(input, profile, undefined, identity).then(messages => messages[0].parts?.[1]?.fileData?.fileUri);

    const first = await run('global');

    assert.match(first!, /^gs:\/\/isolated-bucket\/gaia\/video\/[a-f0-9]{64}\.mp4$/);
    assert.equal(first, await run('global'));
    assert.notEqual(first, await run('eu'));
    assert.notEqual(
      first,
      await run('global', [{ ...contents[0], parts: [{ text: 'Describe' }, { inlineData: { ...video, displayName: 'another-media' } }] }])
    );
  });

  it('reuses existing objects, creates conditionally, and accepts a concurrent create only', async () => {
    const stub = sinon.stub(GoogleAuth.prototype, 'request');
    const staging = new VertexVideoStaging();

    try {
      const stage = () => staging.stage('fixture-bucket', 'gaia/video/fixture.mp4', video.data, AbortSignal.timeout(5000));
      stub.resolves({ data: { generation: '1' } } as never);

      await stage();

      sinon.assert.calledOnce(stub);
      stub.reset();
      stub.onFirstCall().rejects({ response: { status: 404 } });
      stub.onSecondCall().rejects({ response: { status: 412 } });

      await stage();

      assert.deepEqual(
        stub.secondCall.args[0].params,
        { uploadType: 'media', name: 'gaia/video/fixture.mp4', ifGenerationMatch: '0', fields: 'generation' }
      );
      stub.reset();
      stub.rejects({ response: { status: 403 } });

      await assert.rejects(stage);
      sinon.assert.calledOnce(stub);
    } finally {
      stub.restore();
    }
  });
});
