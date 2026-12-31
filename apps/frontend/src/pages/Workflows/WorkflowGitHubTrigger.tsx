import { useEffect, useState } from 'react';
import type { WorkflowBindingInput } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { WorkflowAccountField } from './WorkflowAccountField';
import { Field } from './WorkflowFields';
import { messageOf } from './useWorkflowAction';

type GitHubSource = Extract<WorkflowBindingInput['source'], { kind: 'github_webhook' }>;

export function WorkflowGitHubTrigger({
  source,
  change,
}: Readonly<{
  source: GitHubSource;
  change: (value: GitHubSource) => void;
}>) {
  const { integrationsService } = useServices();
  const [repositories, setRepositories] = useState<{ id: string; fullName: string }[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    setError('');
    setRepositories([]);
    setLoading(Boolean(source.installationId));
    if (source.installationId) {
      integrationsService
        .getGithubAppRepositories(source.installationId, { signal: ctrl.signal })
        .then((items) => {
          if (!ctrl.signal.aborted) setRepositories(items);
        })
        .catch((cause) => {
          if (!ctrl.signal.aborted) setError(messageOf(cause));
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setLoading(false);
        });
    }
    return () => ctrl.abort();
  }, [integrationsService, source.installationId, attempt]);

  return (
    <>
      <WorkflowAccountField
        source="github-installation"
        label="GitHub App installation"
        required
        value={source.installationId}
        change={(installationId) => change({ ...source, installationId, repository: '', repositoryId: '' })}
      />
      <Field label="Repository">
        <select
          required
          value={source.repositoryId}
          disabled={!source.installationId || loading}
          onChange={(e) => {
            const repository = repositories.find((item) => item.id === e.target.value);
            if (repository) change({ ...source, repositoryId: repository.id, repository: repository.fullName });
          }}
        >
          <option value="">{source.installationId ? 'Choose a repository' : 'Choose an installation first'}</option>
          {repositories.map((item) => (
            <option key={item.id} value={item.id}>
              {item.fullName}
            </option>
          ))}
        </select>
      </Field>
      {loading && <small role="status">Loading repositories…</small>}
      {error && (
        <p role="alert">
          {error}{' '}
          <button className="wf-link-button" type="button" onClick={() => setAttempt((v) => v + 1)}>
            Retry repositories
          </button>
        </p>
      )}
      {source.installationId && !loading && !error && !repositories.length && (
        <small>No readable repositories in this installation.</small>
      )}
      <Field label="Pull request action (optional)">
        <input
          value={source.action ?? ''}
          placeholder="Any action"
          list="wf-pr-actions"
          onChange={(e) => change({ ...source, action: e.target.value || undefined })}
        />
      </Field>
      <datalist id="wf-pr-actions">
        {['opened', 'reopened', 'synchronize', 'closed', 'ready_for_review'].map((a) => (
          <option key={a} value={a} />
        ))}
      </datalist>
    </>
  );
}
