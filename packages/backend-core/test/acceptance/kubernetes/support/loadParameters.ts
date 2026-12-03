import { normalizeHttpBaseUrl } from './acceptanceHttp.ts';
/** Keep a disposable release-gate load run finite and within the intended origin. */
export function acceptanceLoadParameters(environment: NodeJS.ProcessEnv) {
    const baseUrl = normalizeHttpBaseUrl(environment.GAIA_ACCEPTANCE_BASE_URL, 'GAIA_ACCEPTANCE_BASE_URL');
    const durationMs = boundedInteger(environment.GAIA_ACCEPTANCE_LOAD_DURATION_MS, 90000, 300000, 'load duration');
    const concurrency = boundedInteger(environment.GAIA_ACCEPTANCE_LOAD_CONCURRENCY, 40, 200, 'load concurrency');
    return { baseUrl, durationMs, concurrency };
}

function boundedInteger(value: string | undefined, fallback: number, maximum: number, label: string): number {
    const parsed = value === undefined ? fallback : Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum)
        throw new RangeError(`${label} must be an integer from 1 to ${maximum}`);
    return parsed;
}
