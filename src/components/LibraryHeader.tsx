import type { JSX } from 'solid-js';
import { libraryView, openLibrary, setLibraryView, type LibraryView } from '../store/library-page';
import type { Project } from '../store/types';
import { ArrowLeftIcon } from './icons';

/**
 * The Library page's header: back to tasks, the project, and which part shows:
 * finished tasks, the project memory or its schedules. `children` holds the view's own tools.
 */
export function LibraryHeader(props: {
  project: Project;
  subtitle: JSX.Element;
  /** Says how many proposals wait, beside the Memory tab; plain text, no badge. */
  memoryNote?: string;
  children?: JSX.Element;
}) {
  // Missed runs wait here until the user runs or dismisses them.
  const missedNote = () => {
    const missed = props.project.schedules?.filter((s) => s.missedAt).length ?? 0;
    return missed ? `${missed} missed` : undefined;
  };
  const tab = (view: LibraryView, label: string, note?: string) => (
    <button
      type="button"
      role="tab"
      id={`library-tab-${view}`}
      aria-selected={libraryView() === view}
      aria-controls="library-view"
      onClick={(event) => {
        const hadFocus = document.activeElement === event.currentTarget;
        setLibraryView(view);
        // Each view draws its own header, so this tab was just replaced; focus its successor.
        if (hadFocus) document.getElementById(`library-tab-${view}`)?.focus();
      }}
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
        {tab('schedules', 'Schedules', missedNote())}
      </div>
      {props.children}
    </header>
  );
}
