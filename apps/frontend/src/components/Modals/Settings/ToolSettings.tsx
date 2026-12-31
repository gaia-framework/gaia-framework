import React, { useEffect, useState } from 'react';
import { Form, Spinner } from 'react-bootstrap';
import { useTheme } from '../../../hooks/useTheme';
import './ToolSettings.css';
import { useServices } from '../../../hooks/useServices';
import { useSettings } from '../../../hooks/useSettings';
import type { ToolInfo } from "@gaia-framework/browser-sdk";
import logger from '../../../utils/logger';
import { useInteractivePreference, type InteractiveMode } from '../../../hooks/useInteractivePreference';
import { isPersonalChatTool, offersInteractiveAnswers, regularTools } from '../../../utils/toolPresentation';

const descriptions: Record<InteractiveMode, string> = {
  off: 'New replies won’t use interactive controls. You can still open previous interactive answers.',
  'on-request': 'Select Interactive in the message box to allow controls or charts for just that reply.',
  automatic: 'Let the model choose controls or charts when they help. Simple questions can still get a text reply.',
};

export function filterToolsByQuery(tools: readonly ToolInfo[], searchQuery: string): ToolInfo[] {
  const normalizedQuery = searchQuery.trim().toLowerCase();

  if (!normalizedQuery) {
    return [...tools];
  }

  return tools.flatMap(tool => {
    const toolMatches = tool.id.toLowerCase().includes(normalizedQuery)
      || tool.description.toLowerCase().includes(normalizedQuery);

    if (toolMatches) {
      return [{ ...tool, functions: [...tool.functions] }];
    }

    const matchingFunctions = tool.functions.filter(func =>
      func.name.toLowerCase().includes(normalizedQuery)
      || func.description?.toLowerCase().includes(normalizedQuery)
    );

    return matchingFunctions.length > 0
      ? [{ ...tool, functions: matchingFunctions }]
      : [];
  });
}

const ToolSettings: React.FC = () => {
  const [tools, setTools] = useState<ToolInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');

  const { theme } = useTheme();
  const { toolService } = useServices();
  const { settings, setSettings } = useSettings();
  const { scope, mode, setMode } = useInteractivePreference();
  const [failedScope, setFailedScope] = useState<string>();
  const [offeredScope, setOfferedScope] = useState<string>();
  const changeMode = (next: InteractiveMode) => {
    setFailedScope(setMode(next) ? undefined : scope);
  };

  useEffect(() => {
    let active = true;
    const fetchTools = async () => {
      try {
        const catalog = await toolService.listTools();
        if (!active) return;
        const tools = regularTools(catalog);
        setTools(tools);
        setOfferedScope(offersInteractiveAnswers(catalog) ? scope : undefined);

        setSettings(prevSettings => {
          const currentEnabledTools = prevSettings.enabledTools || {};
          const updatedEnabledTools = { ...currentEnabledTools };
          for (const name of Object.keys(updatedEnabledTools)) {
            if (isPersonalChatTool(name)) delete updatedEnabledTools[name];
          }

          for (const tool of tools) {
            for (const func of tool.functions) {
              if (updatedEnabledTools[func.name] === undefined) {
                updatedEnabledTools[func.name] = false;
              }
            }
          }

          return {
            ...prevSettings,
            enabledTools: updatedEnabledTools
          };
        });
      } catch (error) {
        logger.error('Error fetching tools:', error);
      } finally {
        if (active) setLoading(false);
      }
    };

    void fetchTools();
    return () => { active = false; };
  }, [scope, toolService, setSettings]);

  const hasInteractiveAnswers = scope && offeredScope === scope;
  const filteredTools = filterToolsByQuery(tools, searchQuery);

  const handleToggle = (functionName: string) => {
    setSettings(prevSettings => ({
      ...prevSettings,
      enabledTools: {
        ...prevSettings.enabledTools,
        [functionName]: !prevSettings.enabledTools?.[functionName]
      }
    }));
  };

  return (
    <div className={`tool-settings-modal ${theme}`}>
      <div className="tools-container">
        <h2 className="settings-panel-title">Tools</h2>
        {hasInteractiveAnswers && (
          <div className="interactive-preference">
            <div className="interactive-preference-heading">
              <label htmlFor="interactive-answers">Interactive answers</label>
              <Form.Select id="interactive-answers" value={mode} aria-describedby="interactive-description"
                onChange={event => changeMode(event.target.value as InteractiveMode)}>
                <option value="off">Off</option>
                <option value="on-request">On request</option>
                <option value="automatic">Automatic</option>
              </Form.Select>
            </div>
            <small id="interactive-description" aria-live="polite">
              {descriptions[mode]} {mode !== 'off' && 'Only in supported personal chats. This may use an extra model turn.'}
            </small>
            {failedScope === scope && <small role="alert">Couldn’t save this setting. Check browser storage and try again.</small>}
          </div>
        )}
        <div className="search-bar">
          <input
            type="text"
            aria-label="Search tools or functions"
            placeholder="Search tools or functions..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="form-control"
          />
        </div>

        <div className="tool-actions mb-3">
          <Form.Check
            type="switch"
            id="show-tool-invocations-toggle"
            className="mb-3"
            label="Show tool activity in chat"
            checked={settings.showToolInvocations !== false}
            onChange={(event) => {
              setSettings(prevSettings => ({
                ...prevSettings,
                showToolInvocations: event.target.checked,
              }));
            }}
          />
          <Form.Check
            type="switch"
            id="realtime-selected-tools-toggle"
            className="mb-3"
            label="Use enabled tools in realtime voice sessions"
            checked={settings.realtimeUseSelectedTools ?? false}
            onChange={(event) => {
              setSettings(prevSettings => ({
                ...prevSettings,
                realtimeUseSelectedTools: event.target.checked,
              }));
            }}
          />
          <button
            className="btn btn-sm btn-primary me-2"
            onClick={() => {
              setSettings(prevSettings => ({
                ...prevSettings,
                enabledTools: Object.fromEntries(
                  tools.flatMap(tool => tool.functions.map(func => [func.name, true]))
                )
              }));
            }}
          >
            Enable All
          </button>
          <button
            className="btn btn-sm btn-secondary"
            onClick={() => {
              if (scope) changeMode('off');
              setSettings(prevSettings => ({
                ...prevSettings,
                codeChat: scope && prevSettings.codeChat?.scope === scope ? undefined : prevSettings.codeChat,
                codeSuggestionsFor: scope && prevSettings.codeSuggestionsFor === scope ? undefined : prevSettings.codeSuggestionsFor,
                enabledTools: Object.fromEntries(
                  tools.flatMap(tool => tool.functions.map(func => [func.name, false]))
                )
              }));
            }}
          >
            Disable All
          </button>
        </div>

        {loading ? (
          <div className="d-flex justify-content-center align-items-center">
            <Spinner animation="border" role="status">
              <span className="visually-hidden">Loading...</span>
            </Spinner>
          </div>
        ) : (
          <div className="tool-list">
            {filteredTools.map((tool) => (
              <div className="settings-card tool-item" key={tool.id}>
                <div className="tool-header">
                  <h5 className="tool-name">{tool.id}</h5>
                  <p className="tool-description">{tool.description}</p>
                </div>
                <div className="tool-functions-list">
                  {tool.functions.map((func) => (
                    <div className="tool-function-item" key={func.name}>
                      <div className="tool-function-text">
                        <div className="function-name-row">
                          <span className="function-name">{func.name}</span>
                        </div>

                        {func.description && (
                          <div className="function-description" title={func.description}>
                            {func.description}
                          </div>
                        )}
                      </div>

                      <Form.Check
                        type="switch"
                        className="tool-function-toggle"
                        id={`enabled-switch-${func.name}`}
                        checked={settings.enabledTools?.[func.name] ?? false}
                        onChange={() => handleToggle(func.name)}
                        aria-label={`Toggle enabled for ${func.name}`}
                      />
                    </div>
                  ))}
                </div>
                <div className="tool-provider-section">
                  <span className="section-label">Provider:</span>
                  <div className="tool-provider-badge">{tool.provider}</div>
                </div>
              </div>
            ))}
            {filteredTools.length === 0 && (
              <p className="no-tools-message">No tools or functions match your search query.</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default ToolSettings;
