import { render, screen } from '@testing-library/react';
import type { WorkflowDefinition } from '@gaia-framework/browser-sdk';
import { expect, it } from 'vitest';
import VersionDifference from './WorkflowVersionDifference';

it('reports changes confined to a step group or its connected resource', () => {
  const graph: WorkflowDefinition = {
    schemaVersion: 1,
    entry: 'result',
    nodes: [{ id: 'result', kind: 'output' }],
    edges: [],
  };
  const draft = { ...graph, groups: [{ id: 'g', label: 'Review', nodeIds: ['result'] }] };
  render(
    <VersionDifference
      previous={graph}
      draft={draft}
      publishedResources={{ source: { kind: 'account', resourceId: 'old' } }}
      resources={{ source: { kind: 'account', resourceId: 'new' } }}
    />,
  );
  expect(screen.getByText('Step groups')).toBeInTheDocument();
  expect(screen.getByText('Connected resource · source')).toBeInTheDocument();
  expect(screen.queryByText('The draft matches this version.')).toBeNull();
});
