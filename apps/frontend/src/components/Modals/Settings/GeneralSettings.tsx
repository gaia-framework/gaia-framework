import React from 'react';
import { Form } from 'react-bootstrap';
import type { Theme } from '../../../contexts/ThemeContext';
import { useTheme } from '../../../hooks/useTheme';
import { useSettings } from '../../../hooks/useSettings';

const GeneralSettings: React.FC = () => {
  const { setSettings, settings } = useSettings();
  const { theme, toggleTheme } = useTheme();

  const handleThemeChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const selectedTheme = event.target.value as Theme;
    toggleTheme(selectedTheme);
    setSettings(prev => ({ ...prev, theme: selectedTheme }));
  };

  const handleStreamingChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setSettings(prev => ({ ...prev, streamingEnabled: event.target.checked }));
  };

  const handleIntermediateMessagesChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setSettings(prev => ({ ...prev, showIntermediateMessages: event.target.checked }));
  };

  const handleReasoningTextChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setSettings(prev => ({ ...prev, showReasoningText: event.target.checked }));
  };

  const handleRunStatusAndDurationChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setSettings(prev => ({ ...prev, showRunStatusAndDuration: event.target.checked }));
  };

  return (
    <Form.Group className="general-settings mb-3">
      <h2 className="settings-panel-title">General</h2>
      <Form.Label htmlFor="settings-theme">Theme</Form.Label>
      <Form.Select id="settings-theme" aria-label="Theme select" onChange={handleThemeChange} value={theme}>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </Form.Select>

      <div className="general-settings__row">
        <Form.Check
          type="switch"
          id="streaming-switch"
          label="Stream Model Responses"
          checked={settings?.streamingEnabled ?? false}
          onChange={handleStreamingChange}
          aria-describedby="streaming-switch-help"
        />
        <Form.Text id="streaming-switch-help" className="settings-help-text">
          GAIA always uses run events for frontend delivery. This toggle controls provider-level token streaming inside those runs.
        </Form.Text>
      </div>

      <div className="general-settings__row">
        <Form.Check
          type="switch"
          id="intermediate-messages-switch"
          label="Show Intermediate Messages"
          checked={settings?.showIntermediateMessages ?? false}
          onChange={handleIntermediateMessagesChange}
          aria-describedby="intermediate-messages-switch-help"
        />
        <Form.Text id="intermediate-messages-switch-help" className="settings-help-text">
          Shows assistant progress messages that appear before the final reply. These are not sent back to the model in later turns.
        </Form.Text>
      </div>

      <div className="general-settings__row">
        <Form.Check
          type="switch"
          id="reasoning-text-switch"
          label="Show Reasoning Summaries"
          checked={settings?.showReasoningText ?? true}
          onChange={handleReasoningTextChange}
          aria-describedby="reasoning-text-switch-help"
        />
        <Form.Text id="reasoning-text-switch-help" className="settings-help-text">
          Shows provider-supplied reasoning summaries as collapsible context in assistant messages. These are display-only and are not sent back to the model in later turns.
        </Form.Text>
      </div>

      <div className="general-settings__row">
        <Form.Check
          type="switch"
          id="run-status-and-duration-switch"
          label="Show run status and duration"
          checked={settings?.showRunStatusAndDuration ?? true}
          onChange={handleRunStatusAndDurationChange}
          aria-describedby="run-status-and-duration-switch-help"
        />
        <Form.Text id="run-status-and-duration-switch-help" className="settings-help-text">
          Shows a compact status and elapsed time above each assistant turn.
        </Form.Text>
      </div>

    </Form.Group>
  );
};

export default GeneralSettings;
