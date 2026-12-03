import assert from 'node:assert/strict';

export interface RecordingSegment {
    epoch: number;
    kind: string;
    status: string;
    mediaId?: string;
}

export interface UpgradeRecordings {
    status: string;
    recordings: RecordingSegment[];
}

export function requireJsonObject(value: unknown, label: string): Record<string, unknown> {
    assert(value !== null && typeof value === 'object' && !Array.isArray(value), `${label}: expected a JSON object`);
    return value as Record<string, unknown>;
}

export function requireString(value: unknown, label: string): string {
    assert(typeof value === 'string' && value.length > 0, `${label}: expected a nonempty string`);
    return value;
}

export function parseUpgradeRecordings(value: unknown): UpgradeRecordings {
    const result = requireJsonObject(value, 'recordings');
    const status = requireString(result.status, 'recordings.status');
    assert(Array.isArray(result.recordings), 'recordings: expected segments');
    const recordings = result.recordings.map((value: unknown): RecordingSegment => {
        const segment = requireJsonObject(value, 'recording segment');
        assert(typeof segment.epoch === 'number' && Number.isSafeInteger(segment.epoch) && segment.epoch > 0, 'recording epoch must be positive');
        return {
            epoch: segment.epoch,
            kind: requireString(segment.kind, 'recording kind'),
            status: requireString(segment.status, 'recording status'),
            ...(segment.mediaId === undefined ? {} : { mediaId: requireString(segment.mediaId, 'recording mediaId') }),
        };
    });
    return { status, recordings };
}

export function persistentVolumeClaimIds(value: unknown): string[] {
    const list = requireJsonObject(value, 'Kubernetes resources');
    assert(Array.isArray(list.items), 'Kubernetes resources must contain items');
    return list.items.flatMap((value: unknown) => {
        const item = requireJsonObject(value, 'Kubernetes resource');
        if (item.kind !== 'PersistentVolumeClaim')
            return [];
        const metadata = requireJsonObject(item.metadata, 'PVC metadata');
        return [requireString(metadata.uid, 'PVC uid')];
    }).sort();
}

export function verifyUpgradeRecordings(recordings: UpgradeRecordings, epochs: readonly number[]) {
    assert.equal(recordings.status, 'available', 'Upgrade recording finalization must finish');
    for (const epoch of epochs) {
        for (const kind of ['assistant', 'full_call']) {
            assert(recordings.recordings.some(segment => segment.epoch === epoch && segment.kind === kind
                && segment.status === 'available' && segment.mediaId), `Missing saved ${kind} recording for epoch ${epoch}`);
        }
    }
    assert(!recordings.recordings.some(segment => segment.status === 'finalizing'), 'No unfinished recording segment');
    return { epochs: [...epochs], availableSegments: recordings.recordings.filter(segment => segment.status === 'available').length };
}
