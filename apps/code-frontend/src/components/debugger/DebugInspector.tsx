import { occurrenceKeys } from '@gaia-framework/code-preview-client/react';
import { useState } from 'react';
import type { DebugState, DebugVariable } from '@gaia-framework/code-preview-client';
import type { DebugRequest } from './DebugControls';

export type DebugActions = {
  debug: DebugState;
  busy: boolean;
  send: (value: DebugRequest) => void;
  feature: (name: string) => boolean | undefined;
};

export function DebugInspector({
  debug,
  busy,
  send,
  feature,
  openSource,
}: Readonly<DebugActions & { openSource: (path: string) => Promise<void> }>) {
  const [watch, setWatch] = useState('');
  function variables(values: DebugVariable[]) {
    const variableKey = occurrenceKeys();
    return values.map((v) => (
      <div key={variableKey(v.name)}>
        {v.reference ? (
          <button
            type="button"
            disabled={busy}
            title="Inspect object"
            onClick={() => send({ action: 'expand', reference: v.reference })}
          >
            ▸ {v.name}
          </button>
        ) : (
          <b>{v.name}</b>
        )}{' '}
        {v.value}
      </div>
    ));
  }

  const frameKey = occurrenceKeys();
  return (
    <div className="debug-data">
      <details open>
        <summary>Locals ({debug.variables.length})</summary>
        {debug.variables.length ? (
          variables(debug.variables)
        ) : (
          <small>
            {debug.runtime === 'dotnet-release'
              ? 'Release builds can omit locals. Try .NET · Debug.'
              : 'No local variables reported for this frame.'}
          </small>
        )}
        {debug.expanded?.length ? (
          <>
            <hr />
            {variables(debug.expanded)}
          </>
        ) : null}
      </details>
      <details>
        <summary>Stack ({debug.frames.length})</summary>
        {debug.frames.map((f) => (
          <div key={f.id ?? frameKey([f.path, f.line, f.name].join(':'))}>
            <button
              type="button"
              disabled={busy || f.id === undefined}
              aria-pressed={debug.frameId === f.id}
              onClick={() => {
                send({ action: 'frame', frameId: f.id });
                void openSource(f.path);
              }}
            >
              {f.name} · {f.path}:{f.line}
            </button>
          </div>
        ))}
      </details>
      {feature('watches') && (
        <details>
          <summary>Watches ({debug.watches?.length ?? 0})</summary>
          <div className="ops">
            <input
              placeholder="user.name"
              aria-label="Watch variable"
              value={watch}
              onChange={(e) => setWatch(e.target.value)}
            />
            <button
              type="button"
              disabled={busy || !watch}
              onClick={() => {
                send({ action: 'watch', expression: watch });
                setWatch('');
              }}
            >
              Watch
            </button>
          </div>
          {debug.watches?.map((v) => (
            <button
              key={v.name}
              type="button"
              title="Remove watch"
              onClick={() => send({ action: 'watch', expression: v.name })}
            >
              {v.name} = {v.value} ×
            </button>
          ))}
        </details>
      )}
      {feature('threads') && (
        <details>
          <summary>Threads ({debug.threads?.length ?? 0})</summary>
          {debug.threads?.map((t) => (
            <button
              type="button"
              key={t.id}
              aria-pressed={debug.threadId === t.id}
              disabled={busy}
              onClick={() => send({ action: 'thread', threadId: t.id })}
            >
              {t.name}
            </button>
          ))}
        </details>
      )}
    </div>
  );
}
