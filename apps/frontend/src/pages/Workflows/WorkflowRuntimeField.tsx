import type { WorkflowCapabilities } from '@gaia-framework/browser-sdk';
import { Field } from './WorkflowFields';

type Profiles = Pick<WorkflowCapabilities, 'runtimeProfiles' | 'defaultProfile'>;

export function runtimeAcceptsWork(caps: Profiles, selection: string) {
  const profile = caps.runtimeProfiles.find(item => item.id === (selection || caps.defaultProfile));
  return !!profile && profile.acceptingNewExecutions !== false;
}

export function WorkflowRuntimeField({ caps, value, change }: Readonly<{
  caps: Profiles;
  value: string;
  change: (id: string) => void;
}>) {
  if (caps.runtimeProfiles.length <= 1) {
    const profile = caps.runtimeProfiles[0];
    return (
      <Field label="Runtime">
        <output>{profile?.id || 'Unavailable'}{profile?.acceptingNewExecutions === false && ' · draining'}</output>
      </Field>
    );
  }

  return (
    <Field label="Runtime">
      <select value={value || caps.defaultProfile} onChange={event => change(event.target.value)}>
        {caps.runtimeProfiles.map(profile => (
          <option key={profile.id} value={profile.id} disabled={profile.acceptingNewExecutions === false}>
            {profile.id}{profile.id === caps.defaultProfile && ' · default'}
            {profile.acceptingNewExecutions === false && ' · draining'}
          </option>
        ))}
      </select>
    </Field>
  );
}
