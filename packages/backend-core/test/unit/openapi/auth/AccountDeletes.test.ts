import assert from 'node:assert/strict';
import { createGaiaOpenApiDocument } from '../../../../src/infrastructure/api/openapi/createGaiaOpenApiDocument.js';

describe('Account DELETE contracts', () => {
  const document = createGaiaOpenApiDocument();

  it('identifies the allowlist email in the URL and keeps listing and addition unchanged', () => {
    const collection = document.paths?.['/api/v1/admin/allowed-users'];
    assert(collection?.get && collection.post);
    assert.equal(collection.delete, undefined);

    const removal = document.paths?.['/api/v1/admin/allowed-users/{email}']?.delete;
    assert(removal);
    assert.equal(removal.operationId, 'adminRemoveAllowedUser');
    assert.equal(removal.requestBody, undefined);
    const email = removal.parameters?.find(parameter => !('$ref' in parameter) && parameter.name === 'email');
    assert(email && !('$ref' in email));
    assert.equal(email.in, 'path');
    assert.equal(email.required, true);
    assert(email.schema && typeof email.schema === 'object' && !('$ref' in email.schema));
    assert.deepEqual(email.schema.examples, ['alex+test@example.com']);
  });

  for (const path of ['/api/v1/auth/totp', '/api/v1/users/me/identities/{identityId}']) {
    it(`uses optional header verification without a body for ${path}`, () => {
      const operation = document.paths?.[path]?.delete;
      assert(operation);
      assert.equal(operation.requestBody, undefined);
      const proof = operation.parameters?.find(parameter => !('$ref' in parameter) && parameter.name === 'X-Passkey-Verification-Token');
      assert(proof && !('$ref' in proof));
      assert.equal(proof.in, 'header');
      assert.equal(proof.required, false);
      assert(proof.schema && typeof proof.schema === 'object' && !('$ref' in proof.schema));
      assert.equal(proof.schema.minLength, 1);
      assert(operation.security?.some(requirement => 'browserSession' in requirement && 'csrfToken' in requirement));
    });
  }
});
