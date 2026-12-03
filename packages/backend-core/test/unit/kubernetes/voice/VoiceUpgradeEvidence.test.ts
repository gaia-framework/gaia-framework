import assert from 'node:assert/strict';
import { parseUpgradeRecordings, persistentVolumeClaimIds, requireJsonObject, requireString, verifyUpgradeRecordings } from '../../../acceptance/kubernetes/voice/VoiceUpgradeEvidence.js';

describe('Voice upgrade recording evidence', () => {
    it('validates API envelopes and required identifiers instead of trusting casts', () => {
        assert.throws(() => requireJsonObject([], 'response'), /JSON object/);
        assert.throws(() => requireJsonObject(null, 'response'), /JSON object/);
        assert.throws(() => requireString(42, 'id'), /nonempty string/);
        assert.throws(() => requireString('', 'id'), /nonempty string/);
        assert.equal(requireString(requireJsonObject({ id: 'current' }, 'response').id, 'id'), 'current');
    });
    it('rejects malformed recordings before accepting upgrade evidence', () => {
        assert.throws(() => parseUpgradeRecordings({ status: 'available', recordings: null }), /segments/);
        assert.throws(() => parseUpgradeRecordings({ status: 'available', recordings: [{ epoch: '2' }] }), /epoch/);
        assert.throws(() => parseUpgradeRecordings({ status: 'available', recordings: [{ epoch: 0 }] }), /epoch/);
        const input = { status: 'available', recordings: [{ epoch: 2, kind: 'assistant', status: 'available', mediaId: 'saved' }] };
        assert.deepEqual(parseUpgradeRecordings(input), input);
    });
    it('compares validated PVC identities without conflating other resources', () => {
        const list = { items: [
                { kind: 'Deployment', metadata: { uid: 'ignored' } },
                { kind: 'PersistentVolumeClaim', metadata: { uid: 'b' } },
                { kind: 'PersistentVolumeClaim', metadata: { uid: 'a' } },
            ] };
        assert.deepEqual(persistentVolumeClaimIds(list), ['a', 'b']);
        assert.throws(() => persistentVolumeClaimIds({ items: [{ kind: 'PersistentVolumeClaim', metadata: {} }] }), /PVC uid/);
        assert.throws(() => persistentVolumeClaimIds({}), /items/);
    });
    it('requires saved assistant and opted-in call recordings on both sides of the upgrade', () => {
        const recordings = [1, 2].flatMap(epoch => ['assistant', 'full_call'].map(kind => ({ epoch, kind, status: 'available', mediaId: 'saved' })));
        assert.equal(verifyUpgradeRecordings({ status: 'available', recordings }, [1, 2]).availableSegments, 4);
        assert.throws(() => verifyUpgradeRecordings({ status: 'available', recordings: recordings.slice(0, 3) }, [1, 2]), /epoch 2/);
        assert.throws(() => verifyUpgradeRecordings({ status: 'finalizing', recordings }, [1, 2]), /finalization/);
        assert.throws(() => verifyUpgradeRecordings({ status: 'available', recordings: recordings.map(segment => ({ ...segment, mediaId: undefined })) }, [1, 2]), /Missing saved/);
    });
});
