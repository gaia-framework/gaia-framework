import { scrollRegion } from '@gaia-framework/code-preview-client/react';
import { useState } from 'react';
import type { CodeClient, CodeExtension, CodeSession } from '@gaia-framework/code-preview-client';

function Report({ output }: Readonly<{ output: string }>) {
  try {
    const r = JSON.parse(output);
    if (
      ['phone', 'tablet', 'desktop'].includes(r.viewport) &&
      Number.isFinite(r.width) &&
      Number.isFinite(r.content) &&
      Number.isFinite(r.missingAlt) &&
      typeof r.title === 'string' &&
      typeof r.url === 'string' &&
      r.url.startsWith('file:///work/')
    ) {
      return (
        <div>
          <strong>
            {r.title} · {r.viewport}
          </strong>
          <p>
            {r.width}px viewport · {r.content}px content · {r.missingAlt} images without alt text
          </p>
          {typeof r.jpeg === 'string' && r.jpeg.startsWith('/9j/') && /^[A-Za-z0-9+/]+=*$/.test(r.jpeg) && (
            <img
              style={{ width: 'auto', maxWidth: '100%', height: 'auto' }}
              src={'data:image/jpeg;base64,' + r.jpeg}
              alt="Isolated guest capture"
            />
          )}
        </div>
      );
    }
  } catch {
    /* Regular command output */
  }
  return (
    <section aria-label="Extension output">
      <pre ref={scrollRegion} aria-label="Extension output">{output}</pre>
    </section>
  );
}

export function Extensions({
  api,
  session,
  options,
  ready,
}: Readonly<{
  api: CodeClient;
  session: CodeSession;
  options: CodeExtension[];
  ready: boolean;
}>) {
  const [id, setId] = useState('');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [result, setResult] = useState<{ exitCode: number; output: string; name: string; revision: string }>();
  const selected = options.find((o) => o.revision === id);
  async function run(extension: CodeExtension) {
    if (!ready || busy || !session.review) return;
    setBusy(true);
    setResult(undefined);
    setError('');
    try {
      const response = await api.command(session.id, {
        version: session.version,
        requestId: crypto.randomUUID(),
        extensionId: extension.id,
        extensionRevision: extension.revision,
        command: extension.command,
      });
      setResult({
        name: extension.name,
        revision: session.review.revision,
        output: response.output,
        exitCode: response.exitCode,
      });
    } catch {
      setError('The extension changed, stopped or could not be confirmed. Refresh before running again.');
    } finally {
      setBusy(false);
    }
  }
  if (!options.length && !result && !error) return null;
  return (
    <details className="guest-tools">
      <summary>Workspace extensions</summary>
      <small>Isolated snapshot · No network · Output is untrusted</small>
      <select
        aria-label="Workspace extension"
        disabled={busy}
        value={id}
        onChange={(e) => {
          setId(e.target.value);
          setResult(undefined);
          setError('');
        }}
      >
        <option value="">Choose an extension</option>
        {options.map((e) => (
          <option key={e.revision} value={e.revision}>
            {e.name}
          </option>
        ))}
      </select>
      {selected && (
        <>
          <details>
            <summary>Review image and command</summary>
            <section aria-label="Extension image and command">
              <pre ref={scrollRegion} aria-label="Extension image and command">{selected.image + '\n' + selected.command}</pre>
            </section>
          </details>
          <button disabled={!ready || busy} onClick={() => run(selected)}>
            {busy ? 'Running…' : 'Run extension'}
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {result && (
        <div>
          <small>
            <output>{result.name} · {result.revision.slice(0, 10)} · Exit {result.exitCode}</output>
          </small>
          <Report output={result.output} />
        </div>
      )}
    </details>
  );
}
