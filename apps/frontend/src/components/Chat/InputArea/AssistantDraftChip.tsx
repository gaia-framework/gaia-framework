import type { Assistant } from '@gaia-framework/browser-sdk';
import PsychologyAltOutlinedIcon from '@mui/icons-material/PsychologyAltOutlined';
import CloseIcon from '@mui/icons-material/Close';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import { Tooltip } from '@mui/material';

type AssistantDraftChipProps = Readonly<{
  assistant: Assistant | null;
  hasConversation: boolean;
  onClear: () => void;
}>;

export default function AssistantDraftChip({ assistant, hasConversation, onClear }: AssistantDraftChipProps) {
  if (!assistant) return null;

  return (
    <div className="assistant-draft-chip-row">
      <div className="assistant-draft-chip">
        <div className="assistant-draft-chip-main">
          <span className="assistant-draft-chip-icon-shell">
            <PsychologyAltOutlinedIcon className="assistant-draft-chip-icon" />
          </span>
          <div className="assistant-draft-chip-text">
            <span className="assistant-draft-chip-label">
              {hasConversation ? 'Assistant conversation' : 'Using assistant'}
            </span>
            <span className="assistant-draft-chip-name">{assistant.name}</span>
          </div>
        </div>

        <div className="assistant-draft-chip-actions">
          <Tooltip
            arrow
            placement="top"
            title={(
              <div className="assistant-draft-tooltip">
                <div className="assistant-draft-tooltip-row">
                  <span className="assistant-draft-tooltip-label">Assistant</span>
                  <span className="assistant-draft-tooltip-value">{assistant.name}</span>
                </div>
                <div className="assistant-draft-tooltip-row">
                  <span className="assistant-draft-tooltip-label">Model</span>
                  <span className="assistant-draft-tooltip-value">{assistant.model}</span>
                </div>
                {assistant.description && (
                  <div className="assistant-draft-tooltip-description">{assistant.description}</div>
                )}
              </div>
            )}
          >
            <button
              type="button"
              className="assistant-draft-chip-info"
              aria-label={`View details for ${assistant.name}`}
            >
              <InfoOutlinedIcon fontSize="small" />
            </button>
          </Tooltip>

          {!hasConversation && (
            <button
              type="button"
              className="assistant-draft-chip-clear"
              onClick={onClear}
              aria-label={`Clear ${assistant.name} assistant selection`}
            >
              <CloseIcon fontSize="small" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
