import ChevronRightOutlined from '@mui/icons-material/ChevronRightOutlined';
import type { InsightPreferences, InsightStatus } from '@gaia-framework/browser-sdk';
import { deliveryLabel, focusSection } from './setup';

type Props = {
  draft: InsightPreferences;
  status: InsightStatus;
  sourceCount: number;
};

export default function SetupSummary({ draft, status, sourceCount }: Readonly<Props>) {
  const links = [
    [
      'sources',
      'Automatic checks',
      sourceCount ? sourceCount + (sourceCount === 1 ? ' source' : ' sources') : 'Choose sources',
    ],
    ['topics', 'Topics', draft.categories.length ? draft.categories.length + ' selected' : 'Choose topics'],
    ['channels', 'Delivery', deliveryLabel(draft, status)],
  ];
  return (
    <div className="insight-setup" role="group" aria-label="Review your setup">
      {links.map(([section, title, value]) => (
        <button
          key={section}
          type="button"
          onClick={({ currentTarget }) => {
            focusSection(currentTarget.form, section);
          }}
        >
          <span>
            <small>{title}</small>
            <strong>{value}</strong>
          </span>
          <ChevronRightOutlined fontSize="small" aria-hidden />
        </button>
      ))}
    </div>
  );
}
