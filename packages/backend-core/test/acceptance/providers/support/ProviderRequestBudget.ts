import {
    mkdir,
    readFile,
    writeFile,
    unlink,
    type FileHandle,
} from 'node:fs/promises';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

interface AcceptanceBudgetOptions {
    lockTimeoutMs?: number;
    requestLimit?: number;
    imageLimit?: number;
}

interface Reservation {
    model?: string;
    images: number;
    label?: string;
    at?: string;
}

interface AcceptanceBudget {
    requestLimit: number;
    imageLimit: number;
    requests: Reservation[];
}

function hasCode(error: unknown, code: string): boolean {
    return error instanceof Error && 'code' in error && error.code === code;
}

export function isAcceptanceLockContention(
    error: unknown,
    platform: NodeJS.Platform = process.platform,
): boolean {
    // Windows may deny exclusive creation briefly while the previous lock is being deleted.
    // The caller's acquisition deadline still bounds permanent access failures.
    return (
        hasCode(error, 'EEXIST') ||
        (platform === 'win32' && hasCode(error, 'EPERM'))
    );
}

function assertBudget(
    value: unknown,
    requestLimit: number,
    imageLimit: number,
): asserts value is AcceptanceBudget {
    if (
        typeof value !== 'object' ||
        value === null ||
        !('requestLimit' in value) ||
        !isBoundedCount(value.requestLimit, requestLimit) ||
        !('imageLimit' in value) ||
        !isBoundedCount(value.imageLimit, imageLimit) ||
        !('requests' in value) ||
        !Array.isArray(value.requests)
    ) {
        throw new Error('Invalid image editing acceptance budget');
    }

    for (const request of value.requests as unknown[]) {
        assertReservation(request, value.imageLimit);
    }
}

function isBoundedCount(value: unknown, maximum: number): value is number {
    return (
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= 0 &&
        value <= maximum
    );
}

function assertReservation(request: unknown, imageLimit: number): void {
    if (
        typeof request !== 'object' ||
        request === null ||
        !('images' in request) ||
        !isBoundedCount(request.images, imageLimit)
    ) {
        throw new Error('Invalid image editing acceptance budget');
    }

    for (const field of ['model', 'label', 'at'] as const) {
        const metadata: unknown = Reflect.get(request, field);

        if (field in request && typeof metadata !== 'string') {
            throw new Error('Invalid image editing acceptance budget');
        }
    }
}

// Separate ledgers allow tests to exercise concurrency without consuming the real provider budget.
export function createAcceptanceBudget(
    outputDirectory: string,
    {
        lockTimeoutMs = 10000,
        requestLimit = 200,
        imageLimit = 40,
    }: AcceptanceBudgetOptions = {},
) {
    if (
        !Number.isSafeInteger(requestLimit) ||
        requestLimit < 1 ||
        requestLimit > 200
    ) {
        throw new Error('Invalid acceptance request ceiling');
    }

    if (
        !Number.isSafeInteger(imageLimit) ||
        imageLimit < 0 ||
        imageLimit > 40
    ) {
        throw new Error('Invalid acceptance image ceiling');
    }

    if (!Number.isSafeInteger(lockTimeoutMs) || lockTimeoutMs < 0) {
        throw new Error('Invalid acceptance lock timeout');
    }

    return async function reserve(
        model: string,
        images = 0,
        label = '',
    ): Promise<void> {
        if (!Number.isSafeInteger(images) || images < 0) {
            throw new Error('Invalid acceptance image reservation');
        }

        await mkdir(outputDirectory, { recursive: true });
        const lockPath = path.join(outputDirectory, 'budget.lock');
        const lock = await acquireLock(lockPath, lockTimeoutMs);

        try {
            const budgetPath = path.join(outputDirectory, 'budget.json');
            const budget: unknown = await readFile(budgetPath, 'utf8')
                .then((text) => JSON.parse(text) as unknown)
                .catch((error) => {
                    if (!hasCode(error, 'ENOENT')) {
                        throw error;
                    }

                    return { requestLimit, imageLimit, requests: [] };
                });

            assertBudget(budget, requestLimit, imageLimit);
            const reservedImages = budget.requests.reduce(
                (sum, request) => sum + request.images,
                0,
            );

            if (
                budget.requests.length >= budget.requestLimit ||
                reservedImages + images > budget.imageLimit
            ) {
                throw new Error('Image editing acceptance budget exhausted');
            }

            budget.requests.push({
                model,
                images,
                label,
                at: new Date().toISOString(),
            });

            await writeFile(budgetPath, JSON.stringify(budget, null, 2));
        } finally {
            await lock.close();
            await unlink(lockPath);
        }
    };
}

async function acquireLock(
    lockPath: string,
    timeoutMs: number,
): Promise<FileHandle> {
    const deadline = Date.now() + timeoutMs;

    while (true) {
        try {
            return await fs.open(lockPath, 'wx'); // NOSONAR: Exclusive lock attempts must be sequential so contention is caught before retrying.
        } catch (error) {
            if (!isAcceptanceLockContention(error)) {
                throw error;
            }

            if (Date.now() >= deadline) {
                throw new Error(
                    'Timed out waiting for the image editing acceptance budget lock',
                    { cause: error },
                );
            }

            await delay(25);
        }
    }
}
