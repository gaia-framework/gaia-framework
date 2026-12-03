import assert from 'node:assert/strict';

export interface RecordingGap {
    startMs: number;
    endMs: number;
    track: 'input' | 'output';
    reason: string;
}

export interface RecordingReceipt {
    id: string;
    sessionId: string;
    epoch: number;
    kind: 'assistant' | 'full_call';
    status: 'finalizing' | 'available' | 'partial' | 'failed';
    mediaId?: string;
    media?: {
        type: 'audio';
        mediaId: string;
    };
    gaps: RecordingGap[];
}

function object(value: unknown): Record<string, unknown> {
    assert(value !== null && typeof value === 'object' && !Array.isArray(value), 'Recording receipt object required');
    return value as Record<string, unknown>;
}

function text(value: unknown): string {
    assert(typeof value === 'string' && value.length > 0);
    return value;
}

function time(value: unknown): number {
    assert(typeof value === 'number' && Number.isFinite(value) && value >= 0);
    return value;
}
/** Decode only receipt identity, storage disposition and truthful gaps; no private audio payload. */
export function decodeRecordingReceipts(value: unknown): {
    status: 'off' | 'active' | 'finalizing' | 'available' | 'partial' | 'failed';
    recordings: RecordingReceipt[];
} {
    const report = object(value);
    assert(report.status === 'off' || report.status === 'active' || report.status === 'finalizing' || report.status === 'available' || report.status === 'partial' || report.status === 'failed');
    assert(Array.isArray(report.recordings), 'Recordings response must be an array');
    const recordings = report.recordings.map((item: unknown): RecordingReceipt => {
        const row = object(item);
        assert(typeof row.epoch === 'number' && Number.isSafeInteger(row.epoch) && row.epoch > 0);
        assert(row.kind === 'assistant' || row.kind === 'full_call');
        assert(row.status === 'finalizing' || row.status === 'available' || row.status === 'partial' || row.status === 'failed');
        assert(Array.isArray(row.gaps));
        const gaps = row.gaps.map((item: unknown): RecordingGap => {
            const gap = object(item);
            assert(gap.track === 'input' || gap.track === 'output');
            const startMs = time(gap.startMs), endMs = time(gap.endMs);
            assert(endMs >= startMs);
            return { startMs, endMs, track: gap.track, reason: text(gap.reason) };
        });
        const media = row.media === undefined ? undefined : object(row.media);
        if (media)
            assert(media.type === 'audio');
        return { id: text(row.id), sessionId: text(row.sessionId), epoch: row.epoch, kind: row.kind, status: row.status, gaps,
            ...(row.mediaId === undefined ? {} : { mediaId: text(row.mediaId) }),
            ...(media ? { media: { type: 'audio' as const, mediaId: text(media.mediaId) } } : {}) };
    });
    return { status: report.status, recordings };
}

export function verifyRecordingReceipts(report: ReturnType<typeof decodeRecordingReceipts>, sessionId: string) {
    assert(report.status !== 'finalizing' && report.status !== 'active', 'Recordings are still finalizing');
    assert(report.status !== 'failed', 'Recording report failed');
    const receipts = report.recordings;
    assert(receipts.length > 0, 'Recording receipts required');
    assert(receipts.every(row => row.sessionId === sessionId), 'Recording session identity changed');
    assert(receipts.every(row => row.status !== 'finalizing'), 'Recordings are still finalizing');
    assert(receipts.every(row => row.status !== 'failed'), 'Recording storage failed');
    const full = receipts.filter(row => row.kind === 'full_call');
    assert(full.length > 0, 'Full-call recording receipt required');
    for (const row of full) {
        assert(row.status === 'available' || row.status === 'partial', 'Full-call storage failed');
        assert(row.mediaId && row.media?.type === 'audio' && row.media.mediaId === row.mediaId, 'Stored audio media receipt required');
        assert(row.status !== 'available' || row.gaps.length === 0, 'Available recording must not conceal gaps');
    }
    return { recordings: full.length, coverage: report.status === 'partial' || receipts.some(row => row.status === 'partial' || row.gaps.length > 0) ? 'partial' : 'available',
        gaps: full.flatMap(row => row.gaps), audibleCompletion: 'unverified' as const };
}
