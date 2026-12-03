export function recordBenchmarkEvent(event: {
    sequence?: number;
    type: string;
}, benchmark: {
    lastSequence: number;
    deltaArrivalTimes: number[];
}) {
    if (event.sequence !== undefined) {
        if (event.sequence <= benchmark.lastSequence) {
            throw new Error("benchmark event sequence was duplicated or reordered");
        }
        benchmark.lastSequence = event.sequence;
    }
    if (event.type.endsWith(".delta"))
        benchmark.deltaArrivalTimes.push(performance.now());
    return ["run.completed", "run.failed", "run.cancelled"].includes(event.type)
        ? event.type
        : undefined;
}

export function buildBenchmarkResult(terminalType: string, benchmark: {
    lastSequence: number;
    deltaArrivalTimes: number[];
}, expectedDeltas: number, benchmarkStartedAt: number) {
    if (terminalType !== "run.completed") {
        throw new Error(`benchmark reached unexpected terminal event ${terminalType}`);
    }
    if (benchmark.deltaArrivalTimes.length !== expectedDeltas) {
        throw new Error(`benchmark received ${benchmark.deltaArrivalTimes.length} deltas; expected ${expectedDeltas}`);
    }
    const interArrivalMs = benchmark.deltaArrivalTimes.slice(1).map((time, index) => time - benchmark.deltaArrivalTimes[index]);
    return {
        deltas: benchmark.deltaArrivalTimes.length,
        firstDeltaMs: round(benchmark.deltaArrivalTimes[0] - benchmarkStartedAt),
        totalMs: round(performance.now() - benchmarkStartedAt),
        interArrivalP50Ms: percentile(interArrivalMs, 0.5),
        interArrivalP95Ms: percentile(interArrivalMs, 0.95),
        interArrivalP99Ms: percentile(interArrivalMs, 0.99),
        lastSequence: benchmark.lastSequence,
    };
}

export function parseSseEvent(event: string) {
    let sequence;
    let type = "";
    for (const line of event.split("\n")) {
        if (line.startsWith("id:")) {
            const rawSequence = line.slice(3).trim();
            const parsedSequence = Number(rawSequence);
            if (!/^[1-9]\d*$/.test(rawSequence) || !Number.isSafeInteger(parsedSequence)) {
                throw new Error("benchmark event contained an invalid sequence");
            }
            sequence = parsedSequence;
        }
        if (line.startsWith("event:"))
            type = line.slice(6).trim();
    }
    return { sequence, type };
}

function percentile(values: number[], quantile: number) {
    if (values.length === 0)
        return 0;
    const sorted = [...values].sort((left, right) => left - right);
    const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * quantile) - 1);
    return round(sorted[Math.max(0, index)]);
}

function round(value: number) {
    return Math.round(value * 1000) / 1000;
}
