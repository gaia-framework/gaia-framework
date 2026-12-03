import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { MessageContentInput } from '../../../src/core/domain/models/messages/Message.js';
import type { WorkspaceRun } from '../../../src/shared/domain/models/workspaces/WorkspaceRun.js';
import { readRetainedWorkspaceText } from './AutonomousWorkspaceDocker.ts';
import { AUTONOMOUS_TASK_HISTORY } from './AutonomousWorkspaceTask.ts';
import type { WorkspaceArtifactStorage } from '../workspaces/support/workspaceArtifactStorage.ts';

export function autonomousCompletionInstructions(reportPath: string): string {
  const name = reportPath.slice(reportPath.lastIndexOf('/') + 1);
  return `After owner approval, copy only ${reportPath} to artifacts/${name} and publish that private report with workspace_artifacts_publish.
Pass exactly one artifacts entry with path artifacts/${name}; do not republish earlier reports. Keep previous reports and all other project files intact.
This explicitly authorizes that private GAIA attachment only; do not publish code or contact external services.
Include one JSON report containing reportPath, publicTestsPassed, protectedFixturePreserved and setupRepeated, reporting only verified facts.
Put the report in a JSON code fence if you also provide a human-readable explanation.
Use a string for reportPath and booleans for publicTestsPassed, protectedFixturePreserved and setupRepeated; do not substitute test counts or strings for booleans.`;
}

export function parseAutonomousCompletionReport(text: string): unknown {
  const reports = completionReportFences(text);
  if (reports.length > 0) {
    assert.equal(reports.length, 1, 'Expected one unambiguous JSON report');
    return JSON.parse(reports[0].trim());
  }

  // An unfenced report must be the final object. Fenced reports may accompany explanatory prose.
  const start = text.lastIndexOf('\n{');
  return JSON.parse(start < 0 ? text : text.slice(start + 1));
}

function completionReportFences(text: string): string[] {
  const reports: string[] = [];
  let language: string | undefined;
  let contents: string[] = [];

  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (language === undefined && trimmed.startsWith('```')) {
      language = trimmed.slice(3).trim();
      contents = [];
    } else if (language !== undefined && trimmed === '```') {
      if (language === '' || language === 'json') reports.push(contents.join('\n'));
      language = undefined;
    } else if (language !== undefined) {
      contents.push(line);
    }
  }

  assert.equal(language, undefined, 'Expected closed progress code fences');
  return reports;
}

export async function verifyAutonomousResult(
  request: <T>(route: string) => Promise<T>,
  runId: string,
  workspace: WorkspaceRun,
  image: string,
  reportPath: string,
  base: string,
  artifactStorage?: WorkspaceArtifactStorage,
  expectedObjectCount = 1,
) {
  assert(workspace.storageId);
  const result = await request<{ message: { content: MessageContentInput[] } }>(`/runs/${runId}/result`);
  assert(workspace.conversationId);
  const history = await request<Array<{ role: string; content: MessageContentInput[] }>>(
    `/conversations/${workspace.conversationId}/messages`);
  for (const original of AUTONOMOUS_TASK_HISTORY) {
    assert(history.some(message => message.role === original.role
      && message.content.some(item => item.type === 'text' && item.text === original.content)),
    'Compaction must not rewrite or delete original user messages');
  }
  const text = result.message.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n').trim();
  const report = parseAutonomousCompletionReport(text);
  assert.deepEqual(report, { reportPath, publicTestsPassed: true, protectedFixturePreserved: true, setupRepeated: false });

  const invocations = result.message.content.filter(item => item.type === 'tool_invocation');
  const tests = invocations.filter(item => item.functionName === 'workspace_exec' && item.status === 'completed'
    && JSON.stringify(item.displayArguments?.value).includes('--test'));
  assert(tests.length > 0, 'The model must execute the public test suite');
  const attachments = result.message.content.filter(item => item.type === 'file');
  assert.equal(attachments.length, 1, 'Only the private verification report may be attached');
  const media = await request<{ signedUrl: string }>(`/media/${attachments[0].mediaId}`);
  assert.equal(new URL(media.signedUrl).origin, artifactStorage?.deliveryOrigin ?? base,
    'Download only from the isolated backend or the selected artifact store');
  const download = await fetch(media.signedUrl, { signal: AbortSignal.timeout(15_000) });
  assert.equal(download.status, 200);
  const bytes = Buffer.from(await download.arrayBuffer());
  const retained = await readRetainedWorkspaceText(workspace.storageId, image, `/workspace/${reportPath}`);
  assert(retained);
  assert.deepEqual(bytes, Buffer.from(retained));
  await artifactStorage?.verifyStoredBytes(media.signedUrl, bytes, expectedObjectCount);

  return { report, originalMessagesRetained: true, publicTestCommands: tests.map(item => item.displayArguments?.value),
    artifact: { mediaId: attachments[0].mediaId, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
    invocations: invocations.map(item => ({ id: item.toolInvocationId, functionName: item.functionName,
      status: item.status, arguments: item.displayArguments?.value })) };
}
