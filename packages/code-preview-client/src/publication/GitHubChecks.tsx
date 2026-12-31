import { useRef, useState } from 'react';
import type { CodeClient, CodeSession, HostedChecks } from '../CodeClient';
import { occurrenceKeys } from '../occurrenceKeys';
import './publication.css';

const status = { failed: 'Failed', pending: 'Pending', passed: 'Passed', unknown: 'Unknown' };

function reportLabel(report: HostedChecks) {
  if (report.truncated) return 'Incomplete results';
  if (!report.checks.length) return 'No GitHub checks reported for this commit.';
  return status[report.state] + ' · ' + report.checks.length + (report.checks.length === 1 ? ' check' : ' checks');
}

type Props = Readonly<{ api: CodeClient; session: CodeSession; embedded?: boolean }>;

export function Checks({ api, session, embedded }: Props) {
  const [report, setReport] = useState<HostedChecks>();
  const [state, setState] = useState('');
  const busy = useRef(false);
  const sha = session.pushed;
  if (!sha) return null;

  async function check() {
    if (!sha || busy.current) return;
    busy.current = true;
    setState('Checking…');
    setReport(undefined);
    try {
      setReport(await api.hostedChecks(session.id, sha));
      setState('');
    } catch {
      setState('Couldn’t verify this commit. Refresh the task and retry.');
    } finally {
      busy.current = false;
    }
  }

  const checkKey = occurrenceKeys();
  const previous = session.commitSha !== sha;
  const message = report ? reportLabel(report) : state;
  return (
    <div className="gaia-hosted-checks">
      <div className="gaia-publication-row">
        <div>
          <span>GitHub checks</span>
          {(!embedded || previous) && <span className="gaia-publication-meta"> · {previous && 'Last push '}{sha.slice(0, 8)}</span>}
          <output className="gaia-publication-meta" data-result={report?.truncated ? undefined : report?.state}>
            {message}
          </output>
        </div>
        <button disabled={state === 'Checking…'} type="button" onClick={check}>
          {report ? 'Refresh' : 'Check status'}
        </button>
      </div>
      {!!report?.checks.length && (
        <details>
          <summary>
            Check details
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M6 3l5 5-5 5" />
            </svg>
          </summary>
          {report.checks.map((item) => (
            <div key={checkKey(item.name)} className="gaia-publication-row">
              <span>{item.name}</span>
              <span data-result={item.status}>{item.status === 'skipped' ? 'Skipped' : status[item.status]}</span>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
