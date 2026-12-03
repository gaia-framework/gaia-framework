import { readFile } from "node:fs/promises";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { type GetObjectCommandOutput, AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListMultipartUploadsCommand, ListObjectsV2Command, PutObjectCommand, S3Client, UploadPartCommand, } from "@aws-sdk/client-s3";
import { NodeHttpHandler } from "@smithy/node-http-handler";
import { BlobServiceClient, StorageSharedKeyCredential } from "@azure/storage-blob";

const provider = required("REALTIME_MEDIA_TEMP_STORAGE_PROVIDER");
const recoveryMode = process.env.REALTIME_MEDIA_TEMP_STORAGE_RECOVERY_MODE?.trim();

try {
    if (recoveryMode)
        await validateRecoveryProbe(provider, recoveryMode);
    else if (provider === "s3")
        await validateS3();
    else if (provider === "azure")
        await validateAzure();
    else
        throw new Error("REALTIME_MEDIA_TEMP_STORAGE_PROVIDER must be s3 or azure");
    console.log(`Realtime-media ${provider} staging ${recoveryMode ? "recovery probe" : "conformance"} passed.`);
}
catch (error) {
    const errorName = error instanceof Error ? error.name : "UnknownError";
    console.error(`Realtime-media staging conformance failed (${errorName}).`);
    process.exitCode = 1;
}

async function validateRecoveryProbe(selectedProvider: string, mode: string) {
    if (!["write", "verify"].includes(mode)) {
        throw new Error("REALTIME_MEDIA_TEMP_STORAGE_RECOVERY_MODE must be write or verify");
    }
    const token = required("REALTIME_MEDIA_TEMP_STORAGE_RECOVERY_TOKEN");
    const digest = createHash("sha256").update(token).digest("hex");
    const key = `realtime/acceptance/recovery-${digest.slice(0, 32)}.bin`;
    const body = Buffer.from(`gaia-realtime-media-recovery-${digest}`, "utf8");
    if (selectedProvider === "s3")
        return validateS3Recovery(mode, key, body);
    if (selectedProvider === "azure")
        return validateAzureRecovery(mode, key, body);
    throw new Error("REALTIME_MEDIA_TEMP_STORAGE_PROVIDER must be s3 or azure");
}

async function validateS3Recovery(mode: string, key: string, body: Buffer) {
    const bucket = required("REALTIME_MEDIA_TEMP_STORAGE_BUCKET");
    const client = new S3Client({
        endpoint: required("REALTIME_MEDIA_TEMP_STORAGE_ENDPOINT"),
        region: process.env.REALTIME_MEDIA_TEMP_STORAGE_REGION || "us-east-1",
        forcePathStyle: process.env.REALTIME_MEDIA_TEMP_STORAGE_FORCE_PATH_STYLE !== "false",
        requestHandler: await createS3RequestHandler(),
        credentials: {
            accessKeyId: required("REALTIME_MEDIA_TEMP_STORAGE_ACCESS_KEY"),
            secretAccessKey: required("REALTIME_MEDIA_TEMP_STORAGE_SECRET_KEY"),
        },
    });
    try {
        if (mode === "write") {
            await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: "application/octet-stream" }));
            return;
        }
        const downloaded = await streamToBuffer((await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))).Body);
        assert(equalHash(body, downloaded), "S3 recovery probe returned different bytes");
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    }
    finally {
        client.destroy();
    }
}

async function validateAzureRecovery(mode: string, key: string, body: Buffer) {
    const accountName = required("REALTIME_MEDIA_TEMP_STORAGE_ACCOUNT_NAME");
    const service = new BlobServiceClient(`https://${accountName}.blob.core.windows.net`, new StorageSharedKeyCredential(accountName, required("REALTIME_MEDIA_TEMP_STORAGE_ACCOUNT_KEY")));
    const blob = service.getContainerClient(required("REALTIME_MEDIA_TEMP_STORAGE_BUCKET")).getBlockBlobClient(key);
    if (mode === "write") {
        await blob.uploadData(body, { blobHTTPHeaders: { blobContentType: "application/octet-stream" } });
        return;
    }
    try {
        assert(equalHash(body, await blob.downloadToBuffer()), "Azure recovery probe returned different bytes");
    }
    finally {
        await blob.deleteIfExists();
    }
}

async function validateS3() {
    const bucket = required("REALTIME_MEDIA_TEMP_STORAGE_BUCKET");
    const endpoint = required("REALTIME_MEDIA_TEMP_STORAGE_ENDPOINT");
    const region = process.env.REALTIME_MEDIA_TEMP_STORAGE_REGION || "us-east-1";
    const accessKeyId = required("REALTIME_MEDIA_TEMP_STORAGE_ACCESS_KEY");
    const secretAccessKey = required("REALTIME_MEDIA_TEMP_STORAGE_SECRET_KEY");
    const requestHandler = await createS3RequestHandler();
    const clientOptions = {
        endpoint,
        region,
        forcePathStyle: process.env.REALTIME_MEDIA_TEMP_STORAGE_FORCE_PATH_STYLE !== "false",
        requestHandler,
    };
    const client = new S3Client({ ...clientOptions, credentials: { accessKeyId, secretAccessKey } });
    const prefix = `realtime/acceptance/${randomUUID()}`;
    const objectKey = `${prefix}/object.bin`;
    const multipartKey = `${prefix}/multipart.bin`;
    const abortedKey = `${prefix}/aborted.bin`;
    const body = randomBytes(65537);
    let multipartUploadId: string | undefined;
    let abortedUploadId: string | undefined;
    try {
        await client.send(new PutObjectCommand({ Bucket: bucket, Key: objectKey, Body: body, ContentType: "application/octet-stream" }));
        const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: objectKey }));
        assert(head.ContentLength === body.length, "S3 HEAD returned an unexpected object size");
        const downloaded = await streamToBuffer((await client.send(new GetObjectCommand({ Bucket: bucket, Key: objectKey }))).Body);
        assert(equalHash(body, downloaded), "S3 GET returned different bytes");
        const multipart = await client.send(new CreateMultipartUploadCommand({ Bucket: bucket, Key: multipartKey }));
        multipartUploadId = multipart.UploadId;
        assert(multipartUploadId, "S3 multipart initiation did not return an upload ID");
        const firstPart = randomBytes(5 * 1024 * 1024);
        const secondPart = randomBytes(1024 * 1024 + 17);
        const first = await client.send(new UploadPartCommand({ Bucket: bucket, Key: multipartKey, UploadId: multipartUploadId, PartNumber: 1, Body: firstPart }));
        const second = await client.send(new UploadPartCommand({ Bucket: bucket, Key: multipartKey, UploadId: multipartUploadId, PartNumber: 2, Body: secondPart }));
        await client.send(new CompleteMultipartUploadCommand({
            Bucket: bucket,
            Key: multipartKey,
            UploadId: multipartUploadId,
            MultipartUpload: { Parts: [{ ETag: first.ETag, PartNumber: 1 }, { ETag: second.ETag, PartNumber: 2 }] },
        }));
        multipartUploadId = undefined;
        const multipartHead = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: multipartKey }));
        assert(multipartHead.ContentLength === firstPart.length + secondPart.length, "S3 multipart object has an unexpected size");
        const multipartBody = await streamToBuffer((await client.send(new GetObjectCommand({ Bucket: bucket, Key: multipartKey }))).Body);
        assert(equalHash(Buffer.concat([firstPart, secondPart]), multipartBody), "S3 multipart GET returned different bytes");
        const aborted = await client.send(new CreateMultipartUploadCommand({ Bucket: bucket, Key: abortedKey }));
        abortedUploadId = aborted.UploadId;
        assert(abortedUploadId, "S3 abort test did not return an upload ID");
        await client.send(new UploadPartCommand({ Bucket: bucket, Key: abortedKey, UploadId: abortedUploadId, PartNumber: 1, Body: randomBytes(1024) }));
        await client.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: abortedKey, UploadId: abortedUploadId }));
        abortedUploadId = undefined;
        await expectS3Denied(new S3Client({
            ...clientOptions,
            credentials: { accessKeyId: `invalid-${randomUUID()}`, secretAccessKey: randomBytes(32).toString("hex") },
        }), bucket, objectKey);
        const anonymousStatus = await requestStatus(`${endpoint.replace(/\/$/, "")}/${encodeURIComponent(bucket)}/${objectKey.split("/").map(encodeURIComponent).join("/")}`, process.env.REALTIME_MEDIA_TEMP_STORAGE_TLS_CA_PATH?.trim());
        assert(anonymousStatus === 403, "Anonymous S3 access did not return an authorization denial");
    }
    finally {
        if (multipartUploadId)
            await ignore(() => client.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: multipartKey, UploadId: multipartUploadId })));
        if (abortedUploadId)
            await ignore(() => client.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: abortedKey, UploadId: abortedUploadId })));
        await ignore(() => client.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey })));
        await ignore(() => client.send(new DeleteObjectCommand({ Bucket: bucket, Key: multipartKey })));
        await ignore(() => client.send(new DeleteObjectCommand({ Bucket: bucket, Key: abortedKey })));
    }
    const remainingObjects = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: `${prefix}/` }));
    assert((remainingObjects.KeyCount ?? remainingObjects.Contents?.length ?? 0) === 0, "S3 acceptance objects were not cleaned up");
    const remainingUploads = await client.send(new ListMultipartUploadsCommand({ Bucket: bucket, Prefix: `${prefix}/` }));
    assert((remainingUploads.Uploads?.length ?? 0) === 0, "S3 multipart uploads were not cleaned up");
    if (process.env.REALTIME_MEDIA_TEMP_STORAGE_ASSERT_EMPTY === "true") {
        const bucketObjects = await client.send(new ListObjectsV2Command({ Bucket: bucket }));
        const bucketUploads = await client.send(new ListMultipartUploadsCommand({ Bucket: bucket }));
        assert((bucketObjects.KeyCount ?? bucketObjects.Contents?.length ?? 0) === 0, "S3 staging bucket still contains objects");
        assert((bucketUploads.Uploads?.length ?? 0) === 0, "S3 staging bucket still contains multipart uploads");
    }
    client.destroy();
}

async function validateAzure() {
    const accountName = required("REALTIME_MEDIA_TEMP_STORAGE_ACCOUNT_NAME");
    const accountKey = required("REALTIME_MEDIA_TEMP_STORAGE_ACCOUNT_KEY");
    const containerName = required("REALTIME_MEDIA_TEMP_STORAGE_BUCKET");
    const service = new BlobServiceClient(`https://${accountName}.blob.core.windows.net`, new StorageSharedKeyCredential(accountName, accountKey));
    const container = service.getContainerClient(containerName);
    assert(await container.exists(), "Azure staging container does not exist");
    const blob = container.getBlockBlobClient(`realtime/acceptance/${randomUUID()}/object.bin`);
    const body = randomBytes(65537);
    try {
        await blob.uploadData(body, { blobHTTPHeaders: { blobContentType: "application/octet-stream" } });
        const properties = await blob.getProperties();
        assert(properties.contentLength === body.length, "Azure HEAD returned an unexpected object size");
        const downloaded = await blob.downloadToBuffer();
        assert(equalHash(body, downloaded), "Azure GET returned different bytes");
        const anonymous = await fetch(blob.url);
        await anonymous.body?.cancel();
        assert([401, 403, 404, 409].includes(anonymous.status), "Anonymous Azure access did not return a private-container denial");
        const invalidService = new BlobServiceClient(`https://${accountName}.blob.core.windows.net`, new StorageSharedKeyCredential(accountName, randomBytes(64).toString("base64")));
        try {
            await invalidService.getContainerClient(containerName).getBlobClient(blob.name).getProperties();
            throw new Error("Incorrect Azure credentials were unexpectedly accepted");
        }
        catch (error) {
            assert(error !== null && typeof error === "object" && "statusCode" in error && error.statusCode === 403, "Incorrect Azure credentials did not return an authorization denial");
        }
    }
    finally {
        await ignore(() => blob.deleteIfExists());
    }
    assert(!await blob.exists(), "Azure acceptance object was not cleaned up");
}

async function createS3RequestHandler() {
    const caPath = process.env.REALTIME_MEDIA_TEMP_STORAGE_TLS_CA_PATH?.trim();
    if (!caPath)
        return undefined;
    return new NodeHttpHandler({ httpsAgent: new HttpsAgent({ ca: await readFile(caPath, "utf8"), rejectUnauthorized: true }) });
}

async function requestStatus(url: string, caPath: string | undefined): Promise<number> {
    const parsed = new URL(url);
    const request = parsed.protocol === "https:" ? httpsRequest : httpRequest;
    const ca = caPath ? await readFile(caPath, "utf8") : undefined;
    return await new Promise<number>((resolve, reject) => {
        const outgoing = request(parsed, { ca, rejectUnauthorized: true }, (response) => {
            response.resume();
            resolve(response.statusCode ?? 0);
        });
        outgoing.once("error", reject);
        outgoing.end();
    });
}

async function expectS3Denied(client: S3Client, bucket: string, key: string) {
    try {
        await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    }
    catch (error) {
        assert(error !== null && typeof error === "object" && "$metadata" in error && error.$metadata !== null && typeof error.$metadata === "object" && "httpStatusCode" in error.$metadata && error.$metadata.httpStatusCode === 403, "Incorrect S3 credentials did not return an authorization denial");
        return;
    }
    finally {
        client.destroy();
    }
    throw new Error("Incorrect S3 credentials were unexpectedly accepted");
}

async function streamToBuffer(body: GetObjectCommandOutput["Body"]): Promise<Buffer> {
    if (!body)
        throw new Error("Storage response did not include an object body");
    return Buffer.from(await body.transformToByteArray());
}

function equalHash(left: Uint8Array, right: Uint8Array) {
    const digest = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
    return digest(left) === digest(right);
}

function required(name: string): string {
    const value = process.env[name]?.trim();
    if (!value)
        throw new Error(`${name} is required`);
    return value;
}

function assert(condition: unknown, message: string): asserts condition {
    if (!condition)
        throw new Error(message);
}

async function ignore(operation: () => Promise<unknown>) {
    try {
        await operation();
    }
    catch { /* best-effort cleanup */
    }
}
