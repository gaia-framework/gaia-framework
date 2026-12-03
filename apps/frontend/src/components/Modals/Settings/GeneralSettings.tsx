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

      <Form.Check
        type="switch"
        id="streaming-switch"
        label="Stream Model Responses"
        checked={settings?.streamingEnabled ?? false}
        onChange={handleStreamingChange}
        className="mt-3"
      />

      <Form.Text className="settings-help-text d-block mt-1">
        GAIA always uses run events for frontend delivery. This toggle controls provider-level token streaming inside those runs.
      </Form.Text>

      <Form.Check
        type="switch"
        id="intermediate-messages-switch"
        label="Show Intermediate Messages"
        checked={settings?.showIntermediateMessages ?? false}
        onChange={handleIntermediateMessagesChange}
        className="mt-3"
      />

      <Form.Text className="settings-help-text d-block mt-1">
        Shows assistant progress messages that appear before the final reply. These are not sent back to the model in later turns.
      </Form.Text>

      <Form.Check
        type="switch"
        id="reasoning-text-switch"
        label="Show Reasoning Summaries"
        checked={settings?.showReasoningText ?? true}
        onChange={handleReasoningTextChange}
        className="mt-3"
      />

      <Form.Text className="settings-help-text d-block mt-1">
        Shows provider-supplied reasoning summaries as collapsible context in assistant messages. These are display-only and are not sent back to the model in later turns.
      </Form.Text>

      <Form.Check
        type="switch"
        id="run-status-and-duration-switch"
        label="Show run status and duration"
        checked={settings?.showRunStatusAndDuration ?? true}
        onChange={handleRunStatusAndDurationChange}
        className="mt-3"
      />

      <Form.Text className="settings-help-text d-block mt-1">
        Shows a compact status and elapsed time above each assistant turn.
      </Form.Text>

    </Form.Group>
  );
};

export default GeneralSettings;
