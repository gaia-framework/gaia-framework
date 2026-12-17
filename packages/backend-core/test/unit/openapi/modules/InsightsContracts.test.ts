import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { createDocument } from 'zod-openapi';
import { command } from '../../../../src/modules/proactive-intelligence/application/continuity/Contract.js';
import { voice } from '../../../../src/modules/proactive-intelligence/application/Inputs.js';
import { insightsHttpContract } from '../../../../src/modules/proactive-intelligence/infrastructure/api/InsightsRouter.openapi.js';

describe('Insights request compatibility', () => {
  const document = createDocument({
    openapi: '3.1.0',
    info: { title: 'Insights', version: '1' },
    paths: insightsHttpContract.paths,
  });
  const ajv = new Ajv2020({ strict: false });
  (addFormats as unknown as FormatsPlugin)(ajv);
  ajv.addSchema(document, 'insights');

  function accepts(path: 'continuity' | 'voice', body: object, expected = true) {
    const schema = ajv.getSchema(
      `insights#/paths/~1${path}/post/requestBody/content/application~1json/schema`,
    );
    assert(schema);
    assert.equal(schema(body), expected, JSON.stringify(body));
    const validator = path === 'voice' ? voice : command;
    assert.equal(validator.safeParse(body).success, expected, JSON.stringify(body));
  }

  it('accepts legacy settings and each extension independently', () => {
    const settings = { revision: 1, action: 'settings', smartCatchUp: true };
    accepts('continuity', settings);
    accepts('continuity', { ...settings, timeZone: 'Asia/Tokyo' });
    accepts('continuity', { ...settings, workSchedule: [{ day: 7, start: '22:00', end: '06:00' }] });
    accepts('continuity', { ...settings, spokenBriefings: false });
    accepts('continuity', { ...settings, briefingLength: 'detailed' });
    accepts('continuity', { ...settings, briefingLength: 'unknown' }, false);
  });

  it('accepts goals with or without a target, partial estimates and explicit clears', () => {
    const step = { label: 'Build', done: false };
    const goal = { revision: 1, action: 'save_goal', title: 'Release', state: 'active', steps: [step] };
    accepts('continuity', goal);
    accepts('continuity', { ...goal, targetAt: null });
    accepts('continuity', { ...goal, targetAt: '2027-01-01T12:00:00Z' });
    accepts('continuity', { ...goal, steps: [step, { label: 'Test', done: false, minutes: 20 }] });
    accepts('continuity', { ...goal, steps: [{ ...step, minutes: null }] });
    accepts('continuity', { ...goal, steps: [{ ...step, minutes: 0 }] }, false);
    accepts('continuity', { ...goal, spokenBriefings: true }, false);
  });

  it('keeps legacy link decisions separate from revision-bound labels', () => {
    const link = {
      action: 'situation_link',
      revision: 3,
      id: 'd130b865-7083-4567-9a9c-6959c3105b76',
      itemId: '07e0d572-5c3d-4129-a355-8d130e94e778',
      decision: 'confirm',
    };
    accepts('continuity', link);
    accepts('continuity', { ...link, decision: 'restore', itemRevision: 4 });
    accepts('continuity', { ...link, relation: 'dependsOn', itemRevision: 4 });
    accepts('continuity', { ...link, relation: 'blocks' }, false);
    accepts('continuity', { ...link, relation: 'blocks', decision: 'exclude', itemRevision: 4 }, false);
    accepts('continuity', { ...link, relation: 'unknown', itemRevision: 4 }, false);
    accepts('continuity', { ...link, relation: 'fulfills', itemRevision: 0 }, false);
  });

  it('keeps call identifiers mandatory and separates opt-in offers from replies', () => {
    const call = { conversationId: 'conversation', sessionId: 'session' };
    const reply = { offerId: 'd130b865-7083-4567-9a9c-6959c3105b76', answer: 'accept' };
    accepts('voice', call);
    accepts('voice', { ...call, briefing: true });
    accepts('voice', { ...call, ...reply });
    accepts('voice', { ...call, ...reply, briefing: false }, false);
    accepts('voice', { ...call, answer: 'decline' }, false);
    accepts('voice', { sessionId: 'session', ...reply }, false);
    accepts('voice', { conversationId: 'conversation' }, false);
  });
});
