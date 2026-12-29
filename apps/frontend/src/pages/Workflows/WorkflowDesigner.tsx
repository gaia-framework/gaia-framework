import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Alert, Button } from 'react-bootstrap';
import type {
  Workflow,
  WorkflowCapabilities,
  WorkflowDefinition,
  WorkflowResourceBindings,
  WorkflowValidation,
  WorkflowVersion,
} from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import WorkspacePageHeader from '../../components/Layout/WorkspacePageHeader';
import WorkflowBindings from './WorkflowBindings';
import { stepKinds } from './workflowGraph';
import WorkflowRunList from './WorkflowRunList';
import { messageOf, useWorkflowAction } from './useWorkflowAction';

import WorkflowLaunchForm from './WorkflowLaunchForm';
import WorkflowVersions from './WorkflowVersions';
import WorkflowSettings from './WorkflowSettings';
import { downloadTemplate } from './WorkflowTemplates';
import FileDownloadOutlined from '@mui/icons-material/FileDownloadOutlined';
import WorkflowDesignBoard from './WorkflowDesignBoard';
import VersionDifference from './WorkflowVersionDifference';
import { DraftConflict, ValidationNotice } from './WorkflowDraftFeedback';

type Panel = 'Designer' | 'Versions' | 'Triggers' | 'Executions';

function useLibraryLocation() {
  const { state } = useLocation();
  return { pathname: '/workflows', search: typeof state?.librarySearch === 'string' ? state.librarySearch : '' };
}

export default function WorkflowDesigner({ id }: Readonly<{ id: string }>) {
  const library = useLibraryLocation();
  const { workflowsService: api } = useServices();
  const [loaded, setLoaded] = useState<{
    workflow: Workflow;
    caps: WorkflowCapabilities;
    versions: WorkflowVersion[];
  }>();
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    setLoadError('');
    const options = { signal: ctrl.signal };
    Promise.all([api.get(id, options), api.versions(id, options)])
      .then(
        async ([item, history]) =>
          [
            item,
            await api.capabilities(item.projectId ? { projectId: item.projectId } : undefined, options),
            history,
          ] as const,
      )
      .then(([item, capabilities, history]) => {
        if (ctrl.signal.aborted) return;
        setLoaded({ workflow: item, caps: capabilities, versions: history });
      })
      .catch((cause) => {
        if (!ctrl.signal.aborted) setLoadError(messageOf(cause));
      });
    return () => ctrl.abort();
  }, [api, id, reload]);
  if (!loaded || loaded.workflow.id !== id)
    return (
      <div className="workspace-page-body">
        <Link to={library}>← Workflows</Link>
        {loadError ? (
          <Alert variant="danger">
            {loadError}{' '}
            <button className="wf-link-button" onClick={() => setReload((value) => value + 1)}>
              Retry
            </button>
          </Alert>
        ) : (
          <p role="status">Loading designer…</p>
        )}
      </div>
    );
  return <LoadedWorkflowDesigner key={id} initial={loaded.workflow} caps={loaded.caps} initialVersions={loaded.versions} />;
}

function LoadedWorkflowDesigner({
  initial,
  caps,
  initialVersions,
}: Readonly<{
  initial: Workflow;
  caps: WorkflowCapabilities;
  initialVersions: WorkflowVersion[];
}>) {
  const { workflowsService: api } = useServices();
  const library = useLibraryLocation();
  const id = initial.id;
  const [record, setRecord] = useState(initial);
  const [graph, setGraph] = useState(initial.draft);
  const [resources, setResources] = useState<WorkflowResourceBindings>(initial.resourceBindings ?? {});
  const [versions, setVersions] = useState(initialVersions);
  const [panel, setPanel] = useState<Panel>('Designer');
  const [selected, setSelected] = useState(initial.draft.entry);
  const [validation, setValidation] = useState<WorkflowValidation>();
  const [notice, setNotice] = useState('');
  const [start, setStart] = useState(false);
  const [version, setVersion] = useState(initial.publishedVersion ?? 0);
  const [reviewPublication, setReviewPublication] = useState(false);
  const { busy, error, status, act } = useWorkflowAction();

  const { dirty, resourcesChanged } = draftChanges(record, graph, resources);
  useEffect(() => {
    if (!dirty) return;
    const prevent = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [dirty]);

  const isSupported = canEdit(record, graph);
  const currentRecord = record;
  const draft = graph;
  function change(next: WorkflowDefinition) {
    setGraph(next);
    setValidation(undefined);
    setNotice('');
    setReviewPublication(false);
  }
  async function save() {
    if (!dirty) return currentRecord;
    const payload = resourcesChanged ? { definition: draft, resourceBindings: resources } : draft;
    const saved = await api.saveDraft(id, payload, currentRecord.revision);
    setRecord(saved);
    setGraph(saved.draft);
    setResources(saved.resourceBindings ?? {});
    return saved;
  }
  function restore(value: WorkflowDefinition, pinned?: WorkflowResourceBindings) {
    if (pinned) setResources(structuredClone(pinned));
    change(structuredClone(value));
    setSelected(value.entry);
    setPanel('Designer');
  }
  const actionsDisabled = busy || !isSupported;
  const { publishedGraph, publishedResources, differentResources } = publicationBase(versions, record, resources);
  function publish() {
    return act('publish:' + JSON.stringify([draft, resources]), async (key) => {
      const result = await api.validate(id, draft, undefined, resourcesChanged ? resources : undefined);
      setValidation(result);
      setReviewPublication(false);
      if (!result.valid) {
        setPanel('Designer');
        return;
      }
      const saved = await save();
      const published = await api.publish(id, saved.revision, key);
      setRecord({ ...saved, publishedVersion: published.version });
      setVersions((history) => [published, ...history.filter((item) => item.version !== published.version)]);
      setVersion(published.version);
      setNotice('Published version ' + published.version + '.');
    });
  }
  return (
    <div className="workspace-page-body">
      <Link
        to={library}
        className="wf-back"
        onClick={(e) => {
          if (dirty && !window.confirm('Leave this draft with unsaved changes?')) e.preventDefault();
        }}
      >
        ← Workflows
      </Link>
      <DesignerHeader
        record={record}
        dirty={dirty}
        busy={busy}
        disabled={actionsDisabled}
        exportDraft={() =>
          void act('template-draft', async () => {
            downloadTemplate(await api.exportTemplate(id));
            setNotice('Template download started. Review names, labels and field names before sharing the file.');
          })
        }
        save={() =>
          void act('save:' + record.revision, async () => {
            await save();
            setNotice('Draft saved.');
          })
        }
        validate={() =>
          void act('validate', async () => {
            setValidation(await api.validate(id, draft, undefined, resourcesChanged ? resources : undefined));
            setNotice('');
          })
        }
        panel={panel}
        publish={() => {
          if (publishedGraph && (differentResources || JSON.stringify(draft) !== JSON.stringify(publishedGraph)))
            setReviewPublication(true);
          else void publish();
        }}
        run={() => {
          setStart(panel !== 'Executions' || !start);
          setPanel('Executions');
        }}
      />
      {reviewPublication && publishedGraph && (
        <PublicationReview
          previous={publishedGraph}
          draft={draft}
          versionNumber={record.publishedVersion}
          publishedResources={publishedResources}
          resources={resources}
          busy={busy}
          publish={() => void publish()}
          dismiss={() => setReviewPublication(false)}
        />
      )}
      {error && (
        <Alert variant="danger" role="alert">
          {error}
        </Alert>
      )}
      {notice && (
        <p role="status" className="wf-notice">
          {notice}
        </p>
      )}
      <DraftConflict
        record={record}
        graph={graph}
        status={status}
        act={act}
        acceptServerDraft={(workflow) => {
          setRecord(workflow);
          setGraph(workflow.draft);
          setResources(workflow.resourceBindings ?? {});
          setSelected(workflow.draft.entry);
          setValidation(undefined);
        }}
        keepLocal={(workflow) => {
          setRecord(workflow);
          setNotice('Your edits are ready to save against the current server revision.');
        }}
      />
      <ValidationNotice
        validation={validation}
        select={(nodeId) => {
          setPanel('Designer');
          setSelected(nodeId);
        }}
      />
      <nav className="wf-tabs" aria-label="Workflow sections">
        {(['Designer', 'Versions', 'Triggers', 'Executions'] as const).map((name) => (
          <button key={name} aria-current={panel === name ? 'page' : undefined} onClick={() => setPanel(name)}>
            {name}
          </button>
        ))}
      </nav>
      {panel === 'Designer' &&
        (!isSupported ? (
          <section className="wf-panel">
            <h3>Read-only definition</h3>
            <p>
              {record.status === 'archived'
                ? 'This workflow has been archived.'
                : 'This version uses a step or schema this editor cannot modify.'}
            </p>
            <pre>{JSON.stringify(graph, null, 2)}</pre>
          </section>
        ) : (
          <>
            <WorkflowDesignBoard
              parent={record}
              graph={graph}
              resources={resources}
              setResources={setResources}
              caps={caps}
              busy={busy}
              selected={selected}
              setSelected={setSelected}
              change={change}
            />
            <WorkflowSettings
              record={record}
              graph={graph}
              dirty={dirty}
              busy={busy}
              act={act}
              setRecord={setRecord}
              restore={restore}
            />
          </>
        ))}
      {panel === 'Versions' && (
        <WorkflowVersions
          record={record}
          graph={graph}
          versions={versions}
          resources={resources}
          publish={() => void publish()}
          dirty={dirty}
          busy={busy}
          isSupported={isSupported}
          act={act}
          restore={restore}
        />
      )}
      {panel === 'Triggers' && (
        <WorkflowBindings id={id} projectId={record.projectId} versions={versions} caps={caps} />
      )}
      {panel === 'Executions' && (
        <>
          {start && (
            <WorkflowLaunchForm
              id={id}
              projectId={record.projectId}
              version={version}
              setVersion={setVersion}
              versions={versions}
              caps={caps}
              busy={busy}
              act={act}
            />
          )}
          <WorkflowRunList workflowId={id} />
        </>
      )}
    </div>
  );
}

function DesignerHeader({
  record,
  panel,
  dirty,
  busy,
  disabled,
  exportDraft,
  save,
  validate,
  publish,
  run,
}: Readonly<{
  record: Workflow;
  panel: Panel;
  dirty: boolean;
  busy: boolean;
  disabled: boolean;
  exportDraft: () => void;
  save: () => void;
  validate: () => void;
  publish: () => void;
  run: () => void;
}>) {
  return (
    <>
      <WorkspacePageHeader title={record.name}>
        <Button variant="outline-secondary" disabled={disabled || !dirty} onClick={save}>
          Save draft
        </Button>
        <Button variant="outline-secondary" disabled={disabled} onClick={validate}>
          Validate
        </Button>
        {(panel !== 'Versions' || record.publishedVersion != null) && (
          <Button variant={record.publishedVersion ? 'outline-secondary' : 'primary'} disabled={disabled} onClick={publish}>
            Publish version
          </Button>
        )}
        <Button
          variant="success"
          disabled={busy || !record.publishedVersion || record.status === 'archived'}
          onClick={run}
        >
          Run workflow
        </Button>
      </WorkspacePageHeader>
      <div className="wf-meta">
        <span className={dirty ? 'wf-unsaved' : undefined}>{dirty ? 'Unsaved changes' : 'Draft revision ' + record.revision}</span>
        <span>{record.publishedVersion ? 'Published v' + record.publishedVersion : 'Unpublished'}</span>
        {panel === 'Designer' && (
          <button
            type="button"
            className="wf-link-button wf-export-draft"
            onClick={exportDraft}
            disabled={dirty || disabled}
            title={dirty ? 'Save your changes before exporting' : 'Download the saved draft as a GAIA JSON template'}
          >
            <FileDownloadOutlined fontSize="inherit" /> Export draft
          </button>
        )}
      </div>
    </>
  );
}

function canEdit(record: Workflow, graph: WorkflowDefinition) {
  return (
    record.status !== 'archived' &&
    graph.schemaVersion === 1 &&
    graph.nodes.every((node) => Object.hasOwn(stepKinds, node.kind))
  );
}

function PublicationReview({
  previous: publishedGraph,
  draft,
  versionNumber,
  publishedResources,
  resources,
  busy,
  publish,
  dismiss,
}: Readonly<{
  previous: WorkflowDefinition;
  draft: WorkflowDefinition;
  versionNumber: number | null;
  publishedResources: WorkflowResourceBindings;
  resources: WorkflowResourceBindings;
  busy: boolean;
  publish: () => void;
  dismiss: () => void;
}>) {
  return (
    <section className="wf-panel" aria-label="Publication review">
      <h3>Changes since version {versionNumber}</h3>
      <VersionDifference
        previous={publishedGraph}
        draft={draft}
        beforeLabel={'Version ' + versionNumber}
        publishedResources={publishedResources}
        resources={resources}
      />
      <div className="wf-row">
        <Button disabled={busy} onClick={() => publish()}>
          Publish changes
        </Button>
        <Button variant="outline-secondary" onClick={dismiss}>
          Keep editing
        </Button>
      </div>
    </section>
  );
}

function publicationBase(versions: WorkflowVersion[], record: Workflow, resources: WorkflowResourceBindings) {
  const version = versions.find((item) => item.version === record.publishedVersion);
  const publishedResources = version?.resourceBindings ?? {};
  return {
    publishedGraph: version?.definition,
    publishedResources,
    differentResources: JSON.stringify(publishedResources) !== JSON.stringify(resources),
  };
}

function draftChanges(record: Workflow, graph: WorkflowDefinition, bindings: WorkflowResourceBindings) {
  const resourcesChanged = JSON.stringify(bindings) !== JSON.stringify(record.resourceBindings ?? {});
  return { dirty: resourcesChanged || JSON.stringify(graph) !== JSON.stringify(record.draft), resourcesChanged };
}
