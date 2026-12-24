import type { DebugActions } from './DebugInspector';

export function DebugToolbar({ debug, busy, send, feature, advanced }: DebugActions & { advanced: boolean }) {
  const exceptions = !!debug.breakOnExceptions;
  const paused = debug.state === 'paused';
  return (
    <>
      <div className="ops">
        {Object.entries({
          continue: 'Continue',
          next: 'Step over',
          stepIn: 'Step in',
          stepOut: 'Step out',
          pause: 'Pause',
          stop: 'Stop',
        }).map(([action, label]) => (
          <button
            type="button"
            key={action}
            disabled={
              busy || (action === 'pause' ? debug.state !== 'running' : action === 'stop' ? false : !paused)
            }
            onClick={() => send({ action })}
          >
            {label}
          </button>
        ))}
      </div>
      {advanced && (
        <div className="ops">
          <button type="button" disabled={busy} onClick={() => send({ action: 'restart' })}>
            Restart
          </button>
          {feature('exceptions') && (
            <button
              type="button"
              disabled={busy}
              aria-pressed={exceptions}
              onClick={() => {
                send({ action: 'exceptions', enabled: !exceptions });
              }}
            >
              Break on exceptions {exceptions ? '✓' : ''}
            </button>
          )}
          {feature('browser') && (
            <button
              type="button"
              disabled={busy || debug.state !== 'running'}
              onClick={() => send({ action: 'capture' })}
            >
              Capture page
            </button>
          )}
        </div>
      )}
      {debug.exception && <div role="alert">{debug.exception}</div>}
      {debug.screenshot && (
        <button
          type="button"
          className="debug-preview"
          title="Click to interact with the guest page"
          disabled={busy || debug.state !== 'running'}
          onClick={(e) => {
            const rect = e.currentTarget.querySelector('img')!.getBoundingClientRect();
            if (
              e.detail &&
              e.clientX >= rect.left &&
              e.clientX < rect.right &&
              e.clientY >= rect.top &&
              e.clientY < rect.bottom
            )
              send({
                action: 'click',
                x: Math.floor(((e.clientX - rect.left) * 1280) / rect.width),
                y: Math.floor(((e.clientY - rect.top) * 720) / rect.height),
              });
          }}
        >
          <img src={'data:image/jpeg;base64,' + debug.screenshot} alt="Isolated Chromium page" />
        </button>
      )}
    </>
  );
}
