import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type ProviderFault = 'before-headers' | 'partial-stream' | 'cancel-headers' | 'cancel-stream';

/** Real HTTP/SSE transport for the production Azure Responses adapter; no upstream calls. */
export async function startProviderFaultServer(directory: string) {
  let fault: ProviderFault = 'before-headers';
  const requests: Array<{ fault: ProviderFault; receivedAt: string; body: string; closedAt?: string }> = [];
  const pending = new Set<ServerResponse>();
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.url, '/openai/v1/responses');
      assert.equal(request.method, 'POST');
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString('utf8');
      assert.equal(JSON.parse(body).model, 'fault-fixture');
      const record = { fault, receivedAt: new Date().toISOString(), body, closedAt: undefined as string | undefined };
      requests.push(record);
      pending.add(response);
      response.on('close', () => { record.closedAt = new Date().toISOString(); pending.delete(response); });
      if (fault === 'before-headers') { response.destroy(); return; }
      if (fault === 'cancel-headers') return;
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      const send = (event: object) => response.write(`data: ${JSON.stringify(event)}\n\n`);
      send({ type: 'response.created', sequence_number: 0, response: {
        id: 'resp_fault', object: 'response', created_at: 1, status: 'in_progress', output: [], model: 'fault-fixture',
      } });
      send({ type: 'response.output_item.added', sequence_number: 1, output_index: 0,
        item: { id: 'msg_fault', type: 'message', role: 'assistant', status: 'in_progress', content: [] } });
      send({ type: 'response.content_part.added', sequence_number: 2, item_id: 'msg_fault', output_index: 0, content_index: 0,
        part: { type: 'output_text', text: '', annotations: [] } });
      send({ type: 'response.output_text.delta', sequence_number: 3, item_id: 'msg_fault', output_index: 0, content_index: 0, delta: 'partial' });
      if (fault === 'partial-stream') setTimeout(() => response.destroy(), 100);
    } catch (error) {
      console.error('Local provider fault server rejected request', error);
      response.destroy();
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    select(selected: ProviderFault) { assert.equal(pending.size, 0); fault = selected; },
    async close() {
      for (const response of pending) response.destroy();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await writeFile(join(directory, 'local-provider-fault-requests.json'), JSON.stringify(requests, null, 2));
    },
  };
}
