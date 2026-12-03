import { it as test } from 'mocha';
import assert from 'node:assert/strict';
import { verifyVoiceRecordingConsent } from '../../../acceptance/voice/support/RecordingConsentEvidence.js';

const consent = [{ sessionId: 'owned', epoch: 1, enabled: true, atMs: 25 }, { sessionId: 'owned', epoch: 1, enabled: false, atMs: 500 }];
const segment = { kind: 'full_call', epoch: 1, index: 0, startMs: 25 };

test('uses actual recorder consent even when its clock began after browser readiness', () => assert.equal(verifyVoiceRecordingConsent([segment], consent, 'owned').segments, 1));

test('rejects pre-consent samples', () => assert.throws(() => verifyVoiceRecordingConsent([{ ...segment, startMs: 24 }], consent, 'owned')));

test('rejects wrong-session evidence', () => assert.throws(() => verifyVoiceRecordingConsent([segment], consent, 'foreign')));

test('rejects segments beginning after revocation', () => assert.throws(() => verifyVoiceRecordingConsent([{ ...segment, index: 1, startMs: 501 }], consent, 'owned')));

test('accepts a new epoch only with its own accepted consent', () => {
    const next = { ...segment, epoch: 2, startMs: 0 };
    assert.throws(() => verifyVoiceRecordingConsent([next], consent, 'owned'));
    assert.equal(verifyVoiceRecordingConsent([next], [...consent, { sessionId: 'owned', epoch: 2, enabled: true, atMs: 0 }], 'owned').segments, 1);
});
