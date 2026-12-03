import { useEffect, useRef, useState } from 'react';
import SyncIcon from '@mui/icons-material/Sync';

const RunRecoveryNotice = ({ onRecover }: { onRecover: () => Promise<void> }) => {
  const requestRef = useRef<object | null>(null);
  const [recovering, setRecovering] = useState(false);
  useEffect(() => () => { requestRef.current = null; }, []);

  const recover = async () => {
    if (requestRef.current) return;
    const request = {};
    requestRef.current = request;
    setRecovering(true);
    try {
      await onRecover();
    } finally {
      if (requestRef.current === request) {
        requestRef.current = null;
        setRecovering(false);
      }
    }
  };

  return (
    <div className="run-failure-notice" role="status">
      <div className="run-failure-notice__content"><span>Run connection interrupted.</span></div>
      <button type="button" className="run-failure-notice__retry" title="Recover run status"
        disabled={recovering} onClick={() => { void recover().catch(() => undefined); }}>
        <SyncIcon aria-hidden="true" /><span>{recovering ? 'Reconnecting...' : 'Reconnect'}</span>
      </button>
    </div>
  );
};
export default RunRecoveryNotice;
