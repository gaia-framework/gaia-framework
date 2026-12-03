import 'reflect-metadata';
import { createHash } from "node:crypto";
import path from "node:path";
import process from "node:process";
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { StoreMediaUploadInput } from '../../../../src/core/application/services/media/MediaUploadService.js';
import type { ObjectStorageService } from '../../../../src/core/domain/ports/services/storage/ObjectStorageService.js';
import createKnex from "knex";
import { MediaUploadServiceImpl } from "../../../../src/core/application/services/media/MediaUploadServiceImpl.js";
import { KnexMediaDao } from "../../../../src/core/infrastructure/persistence/dao/knex/KnexMediaDao.js";
import { up as createMedia } from "../../../../src/core/infrastructure/persistence/db/knex/migrations/media/20250623010922_create_media_table.js";
import { MediaRepositoryImpl } from "../../../../src/core/infrastructure/persistence/repositories/media/MediaRepositoryImpl.js";
import { FilesystemBlobStorageService } from "../../../../src/core/infrastructure/services/storage/filesystem/FilesystemBlobStorageService.js";
import { ObjectStorageServiceAdapter } from "../../../../src/core/infrastructure/services/storage/ObjectStorageServiceAdapter.js";
import { up as createUsers } from "../../../../src/modules/user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js";
import { ownedCrashDirectory } from './OwnedCrashDirectory.ts';

const mode = process.argv[2];
const directoryArgument = process.argv[3];

if (!mode || !['before-intent', 'after-intent', 'after-object', 'after-ready', 'recover'].includes(mode)
    || !directoryArgument || !path.isAbsolute(directoryArgument)) {
    throw new Error('Crash worker requires a supported mode and absolute private work directory');
}

const workDirectory = await ownedCrashDirectory(directoryArgument);

const database = createKnex({
    client: "better-sqlite3",
    connection: { filename: path.join(workDirectory, "gaia.sqlite") },
    useNullAsDefault: true,
});

await database.raw("PRAGMA foreign_keys = ON");

if (!await database.schema.hasTable("users"))
    await createUsers(database);

if (!await database.schema.hasTable("media"))
    await createMedia(database);

await database("users").insert({ id: "crash-user", status: "active" }).onConflict("id").ignore();

const repository = new MediaRepositoryImpl(new KnexMediaDao(database));
const config = configuration(workDirectory);
const filesystem = new FilesystemBlobStorageService(config, repository);

await filesystem.ensureTargetExists();

const storage = new ObjectStorageServiceAdapter(filesystem);
const buffer = Buffer.from("GAIA durable upload intent crash acceptance", "utf8");
const input: StoreMediaUploadInput = {
    userId: "crash-user",
    type: "document",
    mimeType: "text/plain",
    buffer,
    contentHash: createHash("sha256").update(buffer).digest("hex"),
    extension: "txt",
    path: "acceptance/upload-intent",
    fileName: "deterministic",
    contentDisposition: "attachment",
    origin: "conversation_attachment",
    referenceState: "pending_reference",
    listedAt: null,
};

if (mode === "before-intent") {
    boundary("before-intent");
    await waitForever();
}

const controlledStorage: ObjectStorageService = {
    resolveObjectLocation: options => storage.resolveObjectLocation(options),
    ensureFile: (...args) => storage.ensureFile(...args),
    getObject: (...args) => storage.getObject(...args),
    objectExists: (...args) => storage.objectExists(...args),
    appendObject: (...args) => storage.appendObject(...args),
    deleteObject: (...args) => storage.deleteObject(...args),
    createSignedReadUrl: (...args) => storage.createSignedReadUrl(...args),
    ensureObject: async (location, data, options) => {
        if (mode === "after-intent") {
            boundary("after-intent");
            await waitForever();
        }
        await storage.ensureObject(location, data, options);
        if (mode === "after-object") {
            boundary("after-object");
            await waitForever();
        }
    },
};
const service = new MediaUploadServiceImpl(repository, controlledStorage, config, { info() {
    }, warn() {
    }, error() {
    }, debug() {
    } });
const result = await service.store(input);

if (mode === "after-ready") {
    boundary("after-ready");
    await waitForever();
}

process.stdout.write(`GAIA_RESULT:${JSON.stringify({
    id: result.id,
    status: result.status,
    uploadAttempts: result.uploadAttempts,
    bucket: result.bucket,
    key: result.key,
})}\n`);

await database.destroy();

function configuration(rootDirectory: string): sinon.SinonStubbedInstance<ConfigService> {
    const values = new Map<string, string | number>([
        ["objectStorage.filesystem.rootDirectory", path.join(rootDirectory, "blobs")],
        ["objectStorage.filesystem.bucketName", "private"],
        ["objectStorage.delivery.signingKey", "crash-acceptance-signing-key-with-sufficient-length"],
        ["objectStorage.delivery.signedUrlTtlSeconds", 60],
        ["objectStorage.upload.leaseDurationMs", 500],
        ["objectStorage.upload.contentionWaitMs", 5000],
        ["objectStorage.upload.pollIntervalMs", 20],
        ["publicApiBaseUrl", "http://127.0.0.1:3101/api/v1"],
        ["apiBaseUrl", "http://127.0.0.1:3101"],
        ["apiBasePath", "/api/v1"],
    ]);
    const config = sinon.createStubInstance(ConfigService);
    config.getString.callsFake(configPath => {
        const key = typeof configPath === 'string' ? configPath : configPath.join('.');

        return String(required(values, key));
    });
    config.getNumber.callsFake(configPath => {
        const key = typeof configPath === 'string' ? configPath : configPath.join('.');

        return Number(required(values, key));
    });
    config.getOptionalString.callsFake(configPath => {
        const key = typeof configPath === 'string' ? configPath : configPath.join('.');

        return values.has(key) ? String(values.get(key)) : undefined;
    });
    config.getOptionalNumber.callsFake(configPath => {
        const key = typeof configPath === 'string' ? configPath : configPath.join('.');

        return values.has(key) ? Number(values.get(key)) : undefined;
    });
    return config;
}

function required(values: ReadonlyMap<string, string | number>, key: string): string | number {
    if (!values.has(key))
        throw new Error(`Missing crash-worker configuration: ${key}`);
    const value = values.get(key);
    if (value === undefined)
        throw new Error(`Missing crash-worker configuration: ${key}`);
    return value;
}

function boundary(name: string): void {
    process.stdout.write(`GAIA_BOUNDARY:${name}\n`);
}

async function waitForever(): Promise<never> {
    return new Promise<never>(() => {
        setInterval(() => undefined, 60000);
    });
}
