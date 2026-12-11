import { useEffect, useState } from 'react';
import type { AdaptiveIdentitySettings } from '@gaia-framework/browser-sdk';
import { useServices } from '../../../hooks/useServices';
import { IdentityPageLink } from './IdentityPageLink';

export default function IdentitySummary() {
  const { memoryService } = useServices();
  const [settings, setSettings] = useState<AdaptiveIdentitySettings>();
  useEffect(() => {
    const controller = new AbortController();
    memoryService
      .identity()
      .settings({ signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setSettings(value);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [memoryService]);
  return (
    <section aria-label="GAIA Identity">
      <h2 className="settings-panel-title">GAIA Identity</h2>
      <p>Review GAIA’s experiences, reflections, and the tendencies that shape how it responds.</p>
      {settings && (
        <p>
          <strong>Mode</strong> ·{' '}
          {settings.mode === 'learn'
            ? 'Recall and form new memories'
            : settings.mode === 'use'
              ? 'Recall only'
              : 'Off'}
        </p>
      )}
      <IdentityPageLink>Open identity page</IdentityPageLink>
    </section>
  );
}
