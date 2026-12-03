import type { ToolInvocationContentItem } from '../../../types';
import ApprovalArguments, { type DisplayArguments } from './ApprovalArguments';
import ToolResultMedia from './ToolResultMedia';

type ToolInvocationDetailsProps = {
  item: ToolInvocationContentItem;
  hideMedia?: boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
);

const toDisplayArguments = (value: unknown): DisplayArguments | null => {
  if (!isRecord(value) || !('value' in value)) {
    return null;
  }

  const redactions = Array.isArray(value.redactions)
    ? value.redactions.filter((entry): entry is DisplayArguments['redactions'][number] => (
      isRecord(entry)
      && typeof entry.path === 'string'
      && typeof entry.reason === 'string'
    ))
    : [];

  const collapsed = Array.isArray(value.collapsed)
    ? value.collapsed.filter((entry): entry is DisplayArguments['collapsed'][number] => (
      isRecord(entry)
      && typeof entry.path === 'string'
      && typeof entry.reason === 'string'
      && (entry.label === undefined || typeof entry.label === 'string')
    ))
    : [];

  return {
    value: value.value,
    redactions,
    collapsed,
  };
};

const ToolInvocationDetails: React.FC<ToolInvocationDetailsProps> = ({ item, hideMedia = false }) => {
  const displayArguments = toDisplayArguments(item.displayArguments);
  const displayResult = toDisplayArguments(item.displayResult);

  if (!displayArguments && !displayResult) {
    return null;
  }

  return (
    <div className="tool-invocation-details">
      {displayArguments && (
        <ApprovalArguments
          displayArguments={displayArguments}
          title="Arguments"
          copyLabel="Copy sanitized tool arguments as JSON"
          maxVisibleRows={5}
        />
      )}
      {displayResult && (
        <>
          {!hideMedia && <ToolResultMedia value={displayResult.value} />}
          <ApprovalArguments
            displayArguments={displayResult}
            title="Result"
            copyLabel="Copy sanitized tool result as JSON"
            maxVisibleRows={5}
          />
        </>
      )}
    </div>
  );
};

export default ToolInvocationDetails;
