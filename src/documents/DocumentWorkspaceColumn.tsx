import { createEffect, ErrorBoundary, lazy, on, onCleanup } from 'solid-js';
import { PanelCrash } from '../components/PanelCrash';
import { errMessage } from '../lib/log';
import { isStaleBuildError } from '../lib/stale-build';
import { store } from '../store/core';
import { getProject } from '../store/projects';
import { restartApp } from '../store/updates';
import { releaseDocumentAgentTask } from './agent-task';
import { closeDocumentWorkspace, documentStore } from './store';

// Lazy: the document workspace (CodeMirror, parse5) loads when its panel opens.
const DocumentWorkspacePanel = lazy(() =>
  import('./DocumentWorkspacePanel').then((m) => ({
    default: m.DocumentWorkspacePanel,
  })),
);

function DocumentWorkspaceCrash(props: { err: unknown; reset: () => void }) {
  // Opening another document replaces the crashed one; closing clears both.
  // The layout's project id, as it changes last: a reset before that can crash
  // on the old project again, and this one then follows with the new project.
  createEffect(
    on(
      () => [store.activeDocumentProjectId, documentStore.documentPath],
      ([id, path]) => {
        if (id && path) props.reset();
      },
      { defer: true },
    ),
  );
  const stale = () => isStaleBuildError(props.err);
  return (
    // The class keeps a click on the error from counting as one outside the document.
    <div class="docws-crash" style={{ height: '100%' }}>
      <PanelCrash
        title={stale() ? 'Parallel Code was updated' : undefined}
        message={
          stale()
            ? 'A newer version was installed while the app was running. Restart to load it.'
            : errMessage(props.err)
        }
        retryLabel={stale() ? 'Restart' : undefined}
        onRetry={() => (stale() ? restartApp() : props.reset())}
        closeLabel="Close document"
        onClose={closeDocumentWorkspace}
      />
    </div>
  );
}

/** The document workspace with its own error screen, so a crash leaves the task columns alone. */
export function DocumentWorkspaceColumn() {
  const previousActiveTask = store.activeTaskId;
  // Both here, not in the panel: a crash unmounts the panel, which must not
  // close the workspace (the error screen would go with it) nor stop this check.
  createEffect(() => {
    const id = store.activeDocumentProjectId;
    if (id && !getProject(id)) closeDocumentWorkspace();
  });
  onCleanup(() => {
    if (documentStore.projectId) closeDocumentWorkspace();
    releaseDocumentAgentTask(previousActiveTask);
  });
  return (
    <ErrorBoundary fallback={(err, reset) => <DocumentWorkspaceCrash err={err} reset={reset} />}>
      <DocumentWorkspacePanel />
    </ErrorBoundary>
  );
}
