import assert from 'node:assert/strict';

/** Authenticated fixture requests must stay inside the disposable loopback API. */
export function subagentFixtureApiUrl(base: string, route: string): URL {
  const owner = new URL(base);

  assert(owner.protocol === 'http:' && owner.hostname === '127.0.0.1' && owner.port,
    'Fixture API requires its owned loopback origin');
  assert(!owner.username && !owner.password && owner.pathname === '/' && !owner.search && !owner.hash,
    'Fixture base must contain only its owned origin');
  assert(route.startsWith('/') && !route.startsWith('//') && !/[\\#]/.test(route)
    && ![...route].some(character => character <= ' '),
    'Fixture route must be an API-relative path');
  const destination = new URL(`/api/v1${route}`, owner);

  assert(destination.origin === owner.origin && destination.pathname.startsWith('/api/v1/'),
    'Fixture route must stay within the owned API');

  return destination;
}
