import { useState } from 'react';
import { FiShield } from 'react-icons/fi';
import { TurnPopover } from '@gaia-framework/code-preview-client/react';

export type AccessChoice = {
  debugging: 'off' | 'turn' | 'session';
  autoApprove: boolean;
};

type Props = {
  value: AccessChoice;
  onChange: (value: AccessChoice) => void;
  tools: string[];
  debug: boolean;
  supportsSessions: boolean;
  busy: boolean;
  active: boolean;
  revoke?: () => Promise<void>;
};

const toolLabels: Record<string, string> = {
  code_workspace: 'Workspace actions, including edits and checks',
  workspace_debug_start: 'Start the debugger',
  workspace_debug_set_breakpoints: 'Set breakpoints',
  workspace_debug_continue: 'Continue the program',
  workspace_debug_step: 'Step through the program',
  workspace_debug_stack: 'Read the call stack',
  workspace_debug_variables: 'Inspect variables',
  workspace_debug_exceptions: 'Inspect and pause on exceptions',
  workspace_debug_capture: 'Capture browser screenshots',
  workspace_debug_resize: 'Resize the browser',
  workspace_debug_click: 'Click in the browser',
  workspace_debug_stop: 'Stop the program',
};

export function SessionAccess({
  value,
  onChange,
  tools,
  debug,
  supportsSessions,
  busy,
  active,
  revoke,
}: Readonly<Props>) {
  const [saving, setSaving] = useState(false);
  const enabled = value.autoApprove || value.debugging !== 'off';
  const label = [value.autoApprove && 'Auto', value.debugging !== 'off' && 'Debug']
    .filter(Boolean)
    .join(' · ');
  return (
    <TurnPopover
      label={enabled ? 'Turn permissions · ' + label : 'Turn permissions'}
      disabled={busy}
      enabled={enabled}
      trigger={
        <>
          <FiShield aria-hidden="true" />
          {enabled && <span>{label}</span>}
        </>
      }
    >
      {tools.length > 0 && (
        <>
          <div className="code-choice-heading">Tool approvals</div>
          <fieldset className="code-effort-list session-options" aria-label="Tool approvals">
            {[false, true].map((autoApprove) => (
              <button
                type="button"
                key={String(autoApprove)}
                aria-pressed={value.autoApprove === autoApprove}
                disabled={active || saving}
                onClick={() => onChange({ ...value, autoApprove })}
              >
                {autoApprove ? 'Auto for session' : 'Ask when required'}
              </button>
            ))}
          </fieldset>
          <div className="code-effort-hint">
            Auto covers these server-approved actions for this session and its queue.
            <ul className="session-tool-list">
              {tools.map((tool) => (
                <li key={tool} title={tool}>
                  {toolLabels[tool] ?? tool}
                </li>
              ))}
            </ul>
            Mandatory approvals and publishing still ask.
          </div>
        </>
      )}
      {debug && (
        <>
          <div className="code-choice-heading">Isolated debugger</div>
          <fieldset className="code-effort-list" aria-label="Isolated debugger">
            {(['off', 'turn', 'session'] as const).map(
              (debugging) =>
                (debugging !== 'session' || supportsSessions) && (
                  <button
                    key={debugging}
                    type="button"
                    aria-pressed={value.debugging === debugging}
                    disabled={active || saving}
                    onClick={() => onChange({ ...value, debugging })}
                  >
                    {{ off: 'Off', turn: 'This turn', session: 'Session' }[debugging]}
                  </button>
                ),
            )}
          </fieldset>
          <div className="code-effort-hint">
            Allows the model to see variables, output and page text. Captures stay in this review.
          </div>
        </>
      )}
      {!active && <div className="code-effort-hint">Changes take effect when you send.</div>}
      {revoke && (
        <button
          type="button"
          disabled={saving}
          onClick={async () => {
            setSaving(true);
            try {
              await revoke();
            } finally {
              setSaving(false);
            }
          }}
        >
          {saving ? 'Revoking…' : 'Revoke session permissions'}
        </button>
      )}
    </TurnPopover>
  );
}
