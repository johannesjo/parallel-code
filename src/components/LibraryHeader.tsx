import type { JSX } from 'solid-js';
import { libraryView, openLibrary, setLibraryView, type LibraryView } from '../store/library-page';
import type { Project } from '../store/types';
import { ArrowLeftIcon } from './icons';

/**
 * The Library page's header: back to tasks, the project, and which half shows,
 * finished tasks or the project memory. `children` holds the view's own tools.
 */
export function LibraryHeader(props: {
  project: Project;
  subtitle: JSX.Element;
  /** Says how many proposals wait, beside the Memory tab; plain text, no badge. */
  memoryNote?: string;
  children?: JSX.Element;
}) {
  const tab = (view: LibraryView, label: string, note?: string) => (
    <button
      type="button"
      role="tab"
      id={`library-tab-${view}`}
      aria-selected={libraryView() === view}
      aria-controls="library-view"
      onClick={() => setLibraryView(view)}
    >
      {label}
      {note ? <small> · {note}</small> : null}
    </button>
  );
  return (
    <header class="library-heading">
      <button
        type="button"
        aria-label="Back to tasks"
        title="Back to tasks"
        onClick={() => openLibrary(null)}
      >
        <ArrowLeftIcon /> Tasks
      </button>
      <div class="library-title">
        <h2 id="library-title">
          Library <span>· {props.project.name}</span>
        </h2>
        <small>{props.subtitle}</small>
      </div>
      <div class="library-views" role="tablist" aria-label="Library views">
        {tab('tasks', 'Finished tasks')}
        {tab('memory', 'Memory', props.memoryNote)}
      </div>
      {props.children}
    </header>
  );
}
