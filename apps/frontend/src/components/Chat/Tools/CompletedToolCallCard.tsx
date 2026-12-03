import type { PendingRunApproval, RunApprovalJsonValue } from '@gaia-framework/browser-sdk';
import ApprovalArguments, { type DisplayArguments } from './ApprovalArguments';

type CompletedToolCall = NonNullable<PendingRunApproval['completedToolCalls']>[number];

type CompletedToolCallCardProps = {
  toolCall: CompletedToolCall;
  openByDefault: boolean;
};

const formatStatusLabel = (status: CompletedToolCall['executionStatus']) => {
  switch (status) {
    case 'succeeded':
      return 'Completed';
    case 'failed':
      return 'Failed';
    case 'skipped':
      return 'Skipped';
  }
};

const getCompletedToolSummary = (status: CompletedToolCall['executionStatus']) => {
  switch (status) {
    case 'failed':
      return 'This tool call failed before approval. The assistant will receive the stored error after your decision.';
    case 'skipped':
      return 'This call was skipped and its terminal status is stored.';
    case 'succeeded':
      return 'This tool call already completed. The assistant will use its stored result after your decision.';
  }
};

const getDisplayArguments = (toolCall: CompletedToolCall): DisplayArguments | null => {
  if (toolCall.displayArguments) {
    return toolCall.displayArguments;
  }

  if (toolCall.requestedPayloadPreview !== undefined) {
    return {
      value: toolCall.requestedPayloadPreview,
      redactions: [],
      collapsed: [],
    };
  }

  return null;
};

const getArgumentCount = (displayArguments: DisplayArguments | null) => {
  if (!displayArguments) {
    return 0;
  }

  if (
    typeof displayArguments.value === 'object'
    && displayArguments.value !== null
    && !Array.isArray(displayArguments.value)
  ) {
    return Object.keys(displayArguments.value).length;
  }

  return 1;
};

const formatPreview = (value: RunApprovalJsonValue) => JSON.stringify(value, null, 2);

const ResultPreview: React.FC<{
  title: string;
  value: RunApprovalJsonValue;
}> = ({ title, value }) => (
  <details className="approval-message__result-preview">
    <summary>{title}</summary>
    <pre>{formatPreview(value)}</pre>
  </details>
);

const CompletedToolCallCard: React.FC<CompletedToolCallCardProps> = ({ toolCall, openByDefault }) => {
  const displayArguments = getDisplayArguments(toolCall);
  const argumentCount = getArgumentCount(displayArguments);
  const resultValue = toolCall.errorPreview ?? toolCall.outputPreview;
  const resultTitle = toolCall.errorPreview !== undefined ? 'Error preview' : 'Result preview';

  return (
    <details className="approval-message__tool approval-message__tool--collapsible approval-message__tool--completed" open={openByDefault}>
      <summary className="approval-message__tool-summary-toggle">
        <span className="approval-message__tool-chevron" aria-hidden="true" />
        <span className="approval-message__tool-summary-content">
          <span className="approval-message__meta">{toolCall.toolName}</span>
          <span className="approval-message__tool-summary-inline">{getCompletedToolSummary(toolCall.executionStatus)}</span>
        </span>
        <span className="approval-message__tool-summary-badges">
          {argumentCount > 0 && (
            <span className="approval-message__tool-argument-count">
              {argumentCount} arg{argumentCount === 1 ? '' : 's'}
            </span>
          )}
          <span className={`approval-message__status approval-message__status--${toolCall.executionStatus}`}>
            {formatStatusLabel(toolCall.executionStatus)}
          </span>
        </span>
      </summary>

      {displayArguments && (
        <ApprovalArguments
          displayArguments={displayArguments}
          maxVisibleRows={5}
        />
      )}

      {resultValue !== undefined && (
        <ResultPreview title={resultTitle} value={resultValue} />
      )}
    </details>
  );
};

export default CompletedToolCallCard;
