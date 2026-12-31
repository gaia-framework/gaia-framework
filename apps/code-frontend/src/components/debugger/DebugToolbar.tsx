import type { DebugActions } from './DebugInspector';
import { point, viewportOf } from '../../browser/session';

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
        }).map(([action, label]) => {
          const availableAction = () => {
            if (action === 'pause') return debug.state !== 'running';
            if (action === 'stop') return false;
            return !paused;
          };

          return (
          <button
            type="button"
            key={action}
            disabled={
              busy || availableAction()
            }
            onClick={() => send({ action })}
          >
            {label}
          </button>
        );
        })}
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
            const location = point(rect, e.clientX, e.clientY, viewportOf(debug));
            if (e.detail && location) send({ action: 'click', ...location });
          }}
        >
          <img src={'data:image/jpeg;base64,' + debug.screenshot} alt="Isolated Chromium page" />
        </button>
      )}
    </>
  );
}
