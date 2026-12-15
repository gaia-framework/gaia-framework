import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { InsightContinuity, InsightContinuityChange } from '@gaia-framework/browser-sdk';
import './SituationDetails.css';
import { Forecast } from './Horizon';

type Situation = NonNullable<InsightContinuity['situations']>[number];
type RecordLink = Situation['links'][number];
type Decision = Extract<InsightContinuityChange, { action: 'situation_link' }>['decision'];
interface Props {
  situation: Situation;
  onChange: (action: InsightContinuityChange) => Promise<boolean>;
  busy: boolean;
}

function Evidence({ link, situation, onChange, busy }: Readonly<Props & { link: RecordLink }>) {
  const [params] = useSearchParams();
  const { itemId, title, relationship, reason } = link;
  const excluded = relationship === 'excluded';
  const choose = (decision: Decision) =>
    void onChange({ action: 'situation_link', id: situation.id, itemId, decision });
  return (
    <div className="situation-link">
      <Link
        data-insight-detail={itemId}
        to={{ pathname: '/insights/' + encodeURIComponent(itemId), search: params.toString() }}
      >
        {title}
      </Link>
      <small>{reason}</small>
      <div className="insight-actions">
        {(relationship === 'suggested' || relationship === 'available') && (
          <button disabled={busy} onClick={() => choose('confirm')}>
            Link to goal
          </button>
        )}
        {relationship !== 'available' && (
          <button disabled={busy} onClick={() => choose(excluded ? 'restore' : 'exclude')}>
            {excluded ? 'Restore matching' : 'Exclude from goal'}
          </button>
        )}
      </div>
    </div>
  );
}

export function SituationDetails(props: Readonly<Props & { timeZone: string }>) {
  const { situation } = props;
  const [query, setQuery] = useState('');
  const linked = situation.links.filter(
    (l) => l.relationship === 'verified' || l.relationship === 'confirmed',
  );
  const options = situation.links.filter(
    (l) => l.relationship !== 'verified' && l.relationship !== 'confirmed',
  );
  const visible = options.filter((l) => l.title.toLowerCase().includes(query.trim().toLowerCase()));
  const suggested = options.filter((l) => l.relationship === 'suggested').length;
  const render = (link: RecordLink) => <Evidence key={link.itemId} {...props} link={link} />;
  return (
    <section className="situation-details" aria-label={'Situation for ' + situation.title}>
      <div className="situation-status">
        <strong>Situation</strong>
        <small>Updated {new Date(situation.updatedAt).toLocaleString()}</small>
      </div>
      <p>{situation.summary}</p>
      {situation.outlook && <Forecast plan={situation.outlook} timeZone={props.timeZone} />}
      {!situation.outlook && situation.plan && <p className="situation-plan">{situation.plan}</p>}
      {situation.investigation && (
        <details>
          <summary>Investigation findings</summary>
          <p>{situation.investigation}</p>
        </details>
      )}
      {linked.length > 0 && (
        <details>
          <summary>Linked updates ({linked.length})</summary>
          {linked.map(render)}
        </details>
      )}
      {options.length > 0 && (
        <details>
          <summary>Manage links{suggested > 0 ? ' · ' + suggested + ' suggested' : ''}</summary>
          <small>
            Only confirmed or verified links inform this situation. Exclusions stay in place until you restore
            matching.
          </small>
          {(options.length > 5 || query.length > 0) && (
            <input
              type="search"
              aria-label="Search available updates"
              placeholder="Search updates"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          )}
          {visible.map(render)}
          {!visible.length && <p>No matching updates.</p>}
        </details>
      )}
      <details>
        <summary>History</summary>
        <ol>
          {situation.history.map((event, i) => (
            <li key={event.at + event.detail + i}>
              <small>
                <time dateTime={event.at}>{new Date(event.at).toLocaleString()}</time>
              </small>
              {event.detail}
            </li>
          ))}
        </ol>
      </details>
    </section>
  );
}
