import assert from 'node:assert/strict';
import { describe, it } from 'mocha';
import { decodeRecordingReceipts, verifyRecordingReceipts } from '../../acceptance/voice/support/RecordingReceipt.js';

const receipt = () => ({ id: 'segment', sessionId: 'session', epoch: 1, kind: 'full_call', status: 'available', mediaId: 'media', media: { type: 'audio', mediaId: 'media' }, gaps: [] });
const verify = (row: unknown) => verifyRecordingReceipts(decodeRecordingReceipts({ status: 'available', recordings: [row] }), 'session');

describe('Voice terminal recording receipt evidence', () => {
    it('rejects another session even when stored audio exists', () => assert.throws(() => verify({ ...receipt(), sessionId: 'other' }), /session identity/));
    it('requires finalization before retaining receipt evidence', () => assert.throws(() => verify({ ...receipt(), status: 'finalizing' }), /finalizing/));
    it('rejects an available label that conceals missing audio', () => assert.throws(() => verify({ ...receipt(), gaps: [{ startMs: 0, endMs: 20, track: 'output', reason: 'missing_output' }] }), /conceal gaps/));
    it('retains partial coverage and its exact gaps without claiming audible completion', () => {
        const gaps = [{ startMs: 0, endMs: 20, track: 'output', reason: 'missing_output' }];
        assert.deepEqual(verify({ ...receipt(), status: 'partial', gaps }), { recordings: 1, coverage: 'partial', gaps, audibleCompletion: 'unverified' });
    });
    it('requires matching stored audio media identities', () => {
        assert.throws(() => verify({ ...receipt(), media: undefined }), /media receipt/);
        assert.throws(() => verify({ ...receipt(), media: { type: 'audio', mediaId: 'other' } }), /media receipt/);
        assert.equal(verify(receipt()).coverage, 'available');
    });
    it('refuses a failed envelope or failed assistant receipt despite retained full-call media', () => {
        assert.throws(() => verifyRecordingReceipts(decodeRecordingReceipts({ status: 'failed', recordings: [receipt()] }), 'session'), /report failed/);
        assert.throws(() => verifyRecordingReceipts(decodeRecordingReceipts({ status: 'available', recordings: [receipt(), { ...receipt(), id: 'assistant', kind: 'assistant', status: 'failed' }] }), 'session'), /storage failed/);
    });
    it('keeps a partial envelope partial even when all full-call segments are available', () => {
        const result = verifyRecordingReceipts(decodeRecordingReceipts({ status: 'partial', recordings: [receipt()] }), 'session');
        assert.equal(result.coverage, 'partial');
        assert.equal(result.audibleCompletion, 'unverified');
    });
});
