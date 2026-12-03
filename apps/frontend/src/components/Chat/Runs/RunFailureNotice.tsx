import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlineOutlined';
import ReplayIcon from '@mui/icons-material/Replay';
import type { RunFailureNotice as RunFailureNoticeModel } from '../../../types';

interface RunFailureNoticeProps {
  failure: RunFailureNoticeModel;
  onRetry?: (failure: RunFailureNoticeModel) => void;
}

const RunFailureNotice = ({ failure, onRetry }: RunFailureNoticeProps) => (
  <div className="run-failure-notice" role="status" aria-live="polite">
    <ErrorOutlineIcon className="run-failure-notice__icon" aria-hidden="true" />
    <div className="run-failure-notice__content">
      <strong>{failure.code === 'execution_deadline_exceeded' ? 'Run time limit reached' : 'Response not completed'}</strong>
      <span>{failure.message}</span>
    </div>
    {failure.retryable && failure.retryDraft && onRetry && (
      <button
        type="button"
        className="run-failure-notice__retry"
        onClick={() => onRetry(failure)}
        title="Restore this request"
      >
        <ReplayIcon aria-hidden="true" />
        <span>Try again</span>
      </button>
    )}
  </div>
);

export default RunFailureNotice;
