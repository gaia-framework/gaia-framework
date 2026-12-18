import assert from 'node:assert/strict';
import sinon from 'sinon';
import WeatherService from './WeatherService.js';
import { WeatherTool } from './WeatherTool.js';

describe('Voice weather locations', () => {
  const sandbox = sinon.createSandbox();
  const service = new WeatherService({ getString: () => 'test' } as never);
  const tool = new WeatherTool(service).getFunctions()[0];
  const weather = { main: { temp: 31.98 }, weather: [{ main: 'Clouds' }] };
  const city = { name: 'Monroe', state: 'Michigan', country: 'US', lat: 41.91, lon: -83.39 };

  afterEach(() => sandbox.restore());

  it('asks for the missing state instead of using the first city after a truncated caption', async () => {
    const request = sandbox.stub(globalThis, 'fetch').resolves(Response.json([
      city, { ...city, state: 'Louisiana', lat: 32.5, lon: -92.11 }
    ]));
    const value = await tool.handler({ location: 'Monroe, ' }, 'caller', undefined, {
      voiceTaskCoordination: true, userId: 'caller'
    });

    assert.equal(request.callCount, 1);
    assert.equal(new URL(String(request.firstCall.args[0])).pathname, '/geo/1.0/direct');
    assert.match(JSON.parse(value).clarification, /state/);
    assert.equal(tool.voiceAnswer?.(value), undefined);
  });

  it('uses a unique match by coordinates and includes the verified state in the answer', async () => {
    const request = sandbox.stub(globalThis, 'fetch');
    request.onFirstCall().resolves(Response.json([city]));
    request.onSecondCall().resolves(Response.json(weather));

    const value = await service.getCurrentWeather({ location: 'Monroe' }, true);
    const parameters = new URL(String(request.secondCall.args[0])).searchParams;
    assert.equal(parameters.get('lat'), '41.91');
    assert.equal(parameters.get('lon'), '-83.39');
    assert.equal(parameters.has('q'), false);
    assert.equal(tool.voiceAnswer?.(value), 'Clouds, 31.98 degrees Fahrenheit in Monroe, Michigan.');
  });

  it('removes trailing separators without dropping the state or bypassing city disambiguation', async () => {
    const request = sandbox.stub(globalThis, 'fetch');
    request.onFirstCall().resolves(Response.json(weather));
    request.onSecondCall().resolves(Response.json([]));

    await service.getCurrentWeather({ location: '  Monroe, Michigan,, , ' }, true);
    await service.getCurrentWeather({ location: 'Monroe, , ' }, true);

    const urls = request.getCalls().map(call => new URL(String(call.args[0])));
    assert.deepEqual(urls.map(url => url.pathname), ['/data/2.5/weather', '/geo/1.0/direct']);
    assert.deepEqual(urls.map(url => url.searchParams.get('q')), ['Monroe, Michigan,US', 'Monroe,US']);
  });

  it('keeps the single lookup for qualified voice requests and ordinary text calls', async () => {
    const request = sandbox.stub(globalThis, 'fetch');
    request.onFirstCall().resolves(Response.json(weather));
    request.onSecondCall().resolves(Response.json(weather));

    await service.getCurrentWeather({ location: 'Monroe, Michigan', unit: 'celsius' }, true);
    await service.getCurrentWeather({ location: 'Monroe' });
    const urls = request.getCalls().map(call => new URL(String(call.args[0])));
    assert.deepEqual(urls.map(url => url.pathname), ['/data/2.5/weather', '/data/2.5/weather']);
    assert.deepEqual(urls.map(url => url.searchParams.get('q')), ['Monroe, Michigan,US', 'Monroe,US']);
    assert.deepEqual(urls.map(url => url.searchParams.get('units')), ['metric', 'imperial']);
  });

  it('never falls back to a guessed location when the lookup fails', async () => {
    const request = sandbox.stub(globalThis, 'fetch').resolves(new Response(null, { status: 503 }));
    await assert.rejects(service.getCurrentWeather({ location: 'Monroe' }, true), /503/);
    assert.equal(request.callCount, 1);
  });
});
