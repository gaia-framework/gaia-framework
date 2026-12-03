import { describe, expect, it } from 'vitest';
import { getAdminEnvironment } from './adminEnvironment';

describe('Admin environment identification', () => {
  it.each(['development', 'staging', 'production'])('uses an explicit %s label', environment => {
    expect(getAdminEnvironment(environment, 'https://api.example.test').label.toLowerCase()).toBe(environment);
  });
  it('does not infer production from the frontend build or remote hostname', () => {
    expect(getAdminEnvironment('', 'https://prod.example.test').label).toBe('Unknown');
    expect(getAdminEnvironment('constructor', 'https://api.example.test').label).toBe('Unknown');
    expect(getAdminEnvironment('prod', 'https://api.example.test').label).toBe('Unknown');
    expect(getAdminEnvironment('', 'http://localhost:3001').label).toBe('Development');
  });
  it('displays only the host and port, excluding credentials, path, query and fragments', () => {
    expect(getAdminEnvironment('staging', 'https://private:secret@api.example.test:8443/private?token=secret#data')).toEqual({ label: 'Staging', host: 'api.example.test:8443' });
  });
});
