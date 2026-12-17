import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { createDocument } from 'zod-openapi';
import { change } from '../../../../src/modules/delegation/application/continuity/Contract.js';
import { delegationHttpContract } from '../../../../src/modules/delegation/infrastructure/api/DelegationRouter.openapi.js';

describe('Activity continuity request compatibility', () => {
  const document = createDocument({
    openapi: '3.1.0',
    info: { title: 'Activity', version: '1' },
    paths: delegationHttpContract.paths,
  });
  const ajv = new Ajv2020({ strict: false });
  (addFormats as unknown as FormatsPlugin)(ajv);
  ajv.addSchema(document, 'activity');
  const id = '902fdc92-a50c-4baf-aed7-8cd7b9a018a8';

  function accepts(body: object, expected = true) {
    const schema = ajv.getSchema(
      'activity#/paths/~1activity~1continuity/post/requestBody/content/application~1json/schema',
    );
    assert(schema);
    assert.equal(schema(body), expected, JSON.stringify(body));
    assert.equal(change.safeParse(body).success, expected, JSON.stringify(body));
  }

  it('accepts standalone and linked objectives without weakening strict validation', () => {
    const goal = { action: 'objective', revision: 1, title: 'Release', milestones: ['Build'] };
    accepts(goal);
    accepts({ ...goal, targetAt: '2027-01-01T12:00:00Z' });
    accepts({ ...goal, insightGoalId: id });
    accepts({ ...goal, insightGoalId: 'unknown' }, false);
    accepts({ ...goal, routineId: id }, false);
  });

  it('accepts a routine alone, saved defaults or explicit bindings', () => {
    const plan = { action: 'plan', revision: 1, routineId: id };
    accepts(plan);
    accepts({ ...plan, inputs: {} });
    accepts({ ...plan, inputs: { p1: 'example' } });
    accepts({ ...plan, inputs: null }, false);
    accepts({ ...plan, goalId: id }, false);
  });
});
