import React, { useEffect, useState } from 'react';
import { Form, Spinner } from 'react-bootstrap';
import { useTheme } from '../../../hooks/useTheme';
import './ToolSettings.css';
import { useServices } from '../../../hooks/useServices';
import { useSettings } from '../../../hooks/useSettings';
import type { ToolInfo } from "@gaia-framework/browser-sdk";
import logger from '../../../utils/logger';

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

  useEffect(() => {
    const fetchTools = async () => {
      try {
        const tools: ToolInfo[] = await toolService.listTools();
        setTools(tools);

        setSettings(prevSettings => {
          const currentEnabledTools = prevSettings.enabledTools || {};
          const updatedEnabledTools = { ...currentEnabledTools };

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
        setLoading(false);
      }
    };

    void fetchTools();
  }, [toolService, setSettings]);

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
              setSettings(prevSettings => ({
                ...prevSettings,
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
