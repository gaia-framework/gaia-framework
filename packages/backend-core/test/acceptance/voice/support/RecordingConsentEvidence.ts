import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

export interface ConsentTransition {
    sessionId: string;
    epoch: number;
    enabled: boolean;
    atMs: number;
}

export interface RecordedSegmentBoundary {
    kind: string;
    epoch: number;
    index: number;
    startMs: number;
}

export function verifyVoiceRecordingConsent(segments: readonly RecordedSegmentBoundary[], observations: readonly ConsentTransition[], sessionId: string) {
    const full = segments.filter(segment => segment.kind === 'full_call');
    assert(full.length > 0, 'Full-call segments required');
    for (const segment of full) {
        const transitions = observations.filter(item => item.sessionId === sessionId && item.epoch === segment.epoch);
        const preceding = transitions.filter(item => item.atMs <= segment.startMs).at(-1);
        assert(preceding?.enabled, 'No recording may begin before accepted consent or after revocation');
        if (segment.index === 0)
            assert.equal(segment.startMs, transitions.find(item => item.enabled)?.atMs, 'First recording begins at the accepted consent boundary');
    }
    return { segments: full.length, clock: 'recorder monotonic clock', preConsentBackfill: false };
}

function parseObservations(text: string): ConsentTransition[] {
    const report: unknown = JSON.parse(text);
    assert(report && typeof report === 'object' && 'observations' in report && Array.isArray(report.observations));
    return report.observations.map((item: unknown) => {
        assert(item && typeof item === 'object' && 'sessionId' in item && typeof item.sessionId === 'string'
            && 'epoch' in item && Number.isSafeInteger(item.epoch) && 'enabled' in item && typeof item.enabled === 'boolean'
            && 'atMs' in item && typeof item.atMs === 'number' && Number.isFinite(item.atMs));
        return item as ConsentTransition;
    });
}

export async function readVoiceRecordingConsent(file: string): Promise<ConsentTransition[]> {
    const name = basename(file);
    const files = (await readdir(dirname(file))).filter(item => item === name
        || item.startsWith(name + '.') && /^\d+\.json$/.test(item.slice(name.length + 1)));
    assert(files.length > 0, 'Recorder consent observations required');
    const reports = await Promise.all(files.map(async (item) => parseObservations(await readFile(join(dirname(file), item), 'utf8'))));
    return reports.flat().sort((left, right) => left.epoch - right.epoch || left.atMs - right.atMs);
}
