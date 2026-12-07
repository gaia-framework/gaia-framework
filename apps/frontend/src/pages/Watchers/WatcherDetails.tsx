import { useCallback } from 'react';
import { Alert, Button, Modal, Spinner } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import type { Watcher } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { useTheme } from '../../hooks/useTheme';
import { useWatcherList } from './useWatcherList';
import { checkLabel, deliveryLabel, describeSchedule, describeSource, displayTime, ruleEditorUrl, statusLabel } from './watcherPresentation';

export default function WatcherDetails({ watcher, onClose, onEdit, onWatchAgain }: Readonly<{
  watcher: Watcher; onClose: () => void; onEdit: () => void; onWatchAgain: () => void;
}>) {
  const { theme } = useTheme();
  const { watchersService } = useServices();
  const read = useCallback((signal: AbortSignal) =>
    watchersService.listChecks(watcher.id, { signal }), [watchersService, watcher.id]);
  const { items, loading, error, refresh } = useWatcherList(read);

  return (
    <Modal show centered size="lg" fullscreen="sm-down" scrollable onHide={onClose} data-bs-theme={theme}
      aria-labelledby="watcher-history-title">
      <Modal.Header closeButton>
        <Modal.Title id="watcher-history-title">{watcher.name || 'Watcher details'}</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <p>{watcher.instruction}</p>
        <dl className="watcher-facts">
          <dt>Source</dt><dd>{describeSource(watcher)}</dd>
          {watcher.observe.kind !== 'tool' && (
            <><dt>Device</dt><dd>{watcher.observe.deviceId || 'All devices'}</dd></>
          )}
          <dt>Schedule</dt><dd>{describeSchedule(watcher.schedule)}</dd>
          <dt>Status</dt><dd>{statusLabel(watcher.status)}</dd>
          <dt>Repeat</dt><dd>{watcher.repeat === 'ongoing' ? 'Keep watching' : 'Once'}</dd>
          {watcher.nextCheckAt && <><dt>Next check</dt><dd>{displayTime(watcher.nextCheckAt)}</dd></>}
          <dt>On match</dt><dd>{watcher.observe.kind === 'device_rule'
            ? (watcher.observe.effects || []).map(effect => statusLabel(effect.type)).join(', ')
            : watcher.onMatch === 'run' ? 'Start a GAIA Run' : 'Notify me'}</dd>
          {watcher.comparison && (
            <><dt>Comparison</dt><dd>{watcher.comparison.field} {watcher.comparison.operator} {String(watcher.comparison.value)} {watcher.comparison.unit}</dd></>
          )}
          {watcher.conversationId && (
            <><dt>Conversation</dt><dd><Link to={`/conversations/${encodeURIComponent(watcher.conversationId)}`}>Open conversation</Link></dd></>
          )}
        </dl>
        {watcher.observe.kind === 'tool' && (
          <details><summary>Function arguments</summary><pre className="watcher-arguments-preview mt-2">{JSON.stringify(watcher.observe.arguments, null, 2)}</pre></details>
        )}
        {watcher.lastError && <Alert variant="warning">{watcher.lastError}</Alert>}
        <div className="d-flex align-items-center justify-content-between mt-4 mb-2">
          <h3 className="h6 mb-0">Check history</h3>
          <Button variant="outline-secondary" size="sm" aria-label="Refresh check history" onClick={() => void refresh()}>Refresh</Button>
        </div>
        {loading && <Spinner size="sm" role="status" aria-label="Loading checks" />}
        {error && <Alert variant="danger">{error} <Button variant="link" onClick={() => void refresh()}>Retry</Button></Alert>}
        {!loading && !error && !items.length && <p className="text-body-secondary">No checks recorded yet.</p>}
        <ol className="watcher-history">
          {items.map(check => (
            <li key={check.id} data-decision={check.decision || check.status}>
              <div className="d-flex flex-wrap justify-content-between gap-2">
                <strong>{checkLabel(check.decision || check.status)}</strong>
                <time dateTime={check.scheduledAt}>{displayTime(check.scheduledAt)}</time>
              </div>
              {check.summary && <p>{check.summary}</p>}
              {check.observedAt && <small className="d-block">Observed {displayTime(check.observedAt)}</small>}
              {watcher.lastGoodCheckId === check.id && <small className="d-block">Latest complete observation</small>}
              {check.gapStartedAt && check.gapEndedAt && (
                <small className="d-block">Observation gap from {displayTime(check.gapStartedAt)} to {displayTime(check.gapEndedAt)}</small>
              )}
              {check.deliveryStatus && <small>{deliveryLabel(check.deliveryStatus)}</small>}
            </li>
          ))}
        </ol>
      </Modal.Body>
      <Modal.Footer>
        {watcher.status === 'completed' && watcher.observe.kind !== 'device_rule' && (
          <Button onClick={onWatchAgain}>Watch again</Button>
        )}
        {watcher.observe.kind !== 'device_rule' && (
          <Button variant={watcher.status === 'completed' ? 'secondary' : 'primary'} onClick={onEdit}>Edit watcher</Button>
        )}
        {watcher.observe.kind === 'device_rule' && <Link className="btn btn-outline-secondary"
          to={ruleEditorUrl(watcher.id)}>Open device rule</Link>}
        <Button variant="secondary" onClick={onClose}>Close</Button>
      </Modal.Footer>
    </Modal>
  );
}
