import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { connect, checkServerIdentity } from 'node:tls';

// A process-scoped exception for a CA-verified QA leaf. The ordinary browser profile's
// trust store and the independently verified LiveKit connection keep their own settings.
export async function timingTlsArgs(address: URL | string, caFile?: string): Promise<string[]> {
  if (!caFile) return [];
  const url = new URL(address);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    !['localhost', '127.0.0.1', '::1'].includes(host)
  ) {
    throw new Error('A QA certificate authority is supported only for a loopback HTTPS viewer.');
  }
  const socket = connect({
    host: host === 'localhost' ? '127.0.0.1' : host,
    port: Number(url.port || 443),
    servername: isIP(host) ? undefined : host,
    ca: await readFile(caFile),
    rejectUnauthorized: true,
    checkServerIdentity: (_, cert) => checkServerIdentity(host, cert),
  });
  try {
    socket.setTimeout(8000, () => socket.destroy(new Error('Timed out verifying the QA viewer certificate.')));
    await once(socket, 'secureConnect');
    const leaf = socket.getPeerX509Certificate();
    if (!socket.authorized || !leaf) throw new Error('The QA viewer did not present a verified certificate.');
    const pin = createHash('sha256')
      .update(leaf.publicKey.export({ format: 'der', type: 'spki' }))
      .digest('base64');
    return ['--ignore-certificate-errors-spki-list=' + pin];
  } finally {
    socket.destroy();
  }
}
