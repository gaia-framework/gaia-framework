import { trimTrailingSlashes } from "../utils/index.js";
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { ActionContext } from '@gaia-framework/action-executor-core';

interface PublishArtifactRequest { path: string; displayName?: string }

const MIME_BY_EXTENSION: Record<string, string> = {
  '.zip': 'application/zip', '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown',
  '.json': 'application/json', '.csv': 'text/csv',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.gif': 'image/gif', '.avif': 'image/avif', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.ogg': 'audio/ogg', '.aac': 'audio/aac', '.m4a': 'audio/mp4', '.mp4': 'video/mp4',
  '.webm': 'video/webm', '.mov': 'video/quicktime',
};

export async function publishArtifacts(payload: unknown, context: ActionContext): Promise<void> {
  try {
    const requests = parseRequests(payload);
    const artifacts = [];
    for (const request of requests) artifacts.push(await publishOne(request, context));
    context.sendResp({ id: context.messageId, action: context.action, success: true, payload: { artifacts } });
  } catch (error) {
    context.sendResp({
      id: context.messageId,
      action: context.action,
      success: false,
      error: error instanceof Error ? error.message : 'Artifact publication failed',
    });
  }
}

async function publishOne(request: PublishArtifactRequest, context: ActionContext): Promise<unknown> {
  const root = await realpath(path.resolve(context.env.rootDir));
  const artifactsRoot = await realpath(path.join(root, 'artifacts'));
  const normalized = request.path.replaceAll('\\', '/');
  if (!normalized.startsWith('artifacts/') || path.posix.normalize(normalized) !== normalized) {
    throw new Error('Artifact paths must be relative to artifacts/');
  }
  const target = path.resolve(root, ...normalized.split('/'));
  const targetStat = await lstat(target);
  if (!targetStat.isFile() || targetStat.isSymbolicLink()) throw new Error('Artifact must be a regular file');
  const actual = await realpath(target);
  const relative = path.relative(artifactsRoot, actual);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('Artifact path escapes the artifacts directory');
  }
  const extension = path.extname(target).toLowerCase();
  const mimeType = MIME_BY_EXTENSION[extension];
  if (!mimeType) throw new Error('Artifact format is not supported');
  const contentHash = await hashFile(target);
  const endpoint = `${trimTrailingSlashes(String(context.env.backendHttpUrl))}/workspaces/runs/${encodeURIComponent(context.env.runId)}/artifacts`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${context.env.runToken}`,
      'Content-Type': 'application/vnd.gaia.workspace-artifact',
      'X-GAIA-Artifact-Path': encodeURIComponent(normalized),
      ...(request.displayName ? { 'X-GAIA-Artifact-Display-Name': encodeURIComponent(request.displayName) } : {}),
      'X-GAIA-Artifact-Mime': mimeType,
      'X-GAIA-Artifact-Length': String(targetStat.size),
      'X-GAIA-Artifact-SHA256': contentHash,
    },
    body: createReadStream(target) as unknown as BodyInit,
    duplex: 'half',
  } as RequestInit & { duplex: 'half' });
  if (!response.ok) {
    throw new Error(`Artifact publication was rejected (${response.status})`);
  }
  return response.json();
}

function parseRequests(payload: unknown): PublishArtifactRequest[] {
  const artifacts = typeof payload === 'object' && payload !== null && Array.isArray((payload as any).artifacts)
    ? (payload as any).artifacts
    : undefined;
  if (!artifacts || artifacts.length === 0 || artifacts.length > 20) throw new Error('Between 1 and 20 artifacts are required');
  const seen = new Set<string>();
  return artifacts.map((value: unknown) => {
    if (typeof value !== 'object' || value === null || typeof (value as any).path !== 'string') {
      throw new Error('Artifact entries require a path');
    }
    const artifactPath = (value as any).path;
    if (seen.has(artifactPath)) throw new Error('Duplicate artifact paths are not allowed');
    seen.add(artifactPath);
    const displayName = (value as any).displayName;
    if (displayName !== undefined && (typeof displayName !== 'string' || displayName.length > 180)) {
      throw new Error('Artifact display names must be 180 characters or fewer');
    }
    return { path: artifactPath, displayName };
  });
}

async function hashFile(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}
