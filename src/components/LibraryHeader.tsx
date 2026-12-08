import { For } from 'solid-js';
import { abbreviateHomePath } from '../lib/path';
import { libraryView, openLibrary, setLibraryView, type LibraryView } from '../store/library-page';
import type { Project } from '../store/types';
import { ArrowLeftIcon } from './icons';
import { ProjectSwatch } from './ProjectSwatch';

/**
 * Memory comes last: its note arrives after the memory is read, and a note that
 * appears there moves no other tab.
 */
const VIEWS: { view: LibraryView; label: string }[] = [
  { view: 'overview', label: 'Overview' },
  { view: 'tasks', label: 'Library' },
  { view: 'schedules', label: 'Schedules' },
  { view: 'memory', label: 'Memory' },
];

/**
 * The project page's header: back to tasks, the project, and its views. Drawn
 * once for every view, so the tabs keep their place; each view keeps its own
 * tools in its own toolbar.
 */
export function LibraryHeader(props: {
  project: Project;
  /** Says how many proposals wait, beside the Memory tab; plain text, no badge. */
  memoryNote?: string;
}) {
  // Missed runs wait here until the user runs or dismisses them.
  const missedNote = () => {
    const missed = props.project.schedules?.filter((s) => s.missedAt).length ?? 0;
    return missed ? `${missed} missed` : undefined;
  };
  const note = (view: LibraryView) => {
    if (view === 'memory') return props.memoryNote;
    return view === 'schedules' ? missedNote() : undefined;
  };
  // Arrow keys move between tabs and show each one, as tabs do; Tab leaves the row.
  const onKeyDown = (event: KeyboardEvent) => {
    // Alt+Left and the like belong to the app and the system, not to the tabs.
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const index = VIEWS.findIndex((v) => v.view === libraryView());
    const step: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 };
    let next: number | undefined;
    if (event.key in step) next = (index + (step[event.key] ?? 0) + VIEWS.length) % VIEWS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = VIEWS.length - 1;
    const target = next === undefined ? undefined : VIEWS[next];
    if (!target) return;
    event.preventDefault();
    setLibraryView(target.view);
    document.getElementById(`library-tab-${target.view}`)?.focus();
  };
  return (
    <header class="library-heading">
      <div class="library-heading-top">
        <button
          type="button"
          class="library-back"
          aria-label="Back to tasks"
          title="Back to tasks"
          onClick={() => openLibrary(null)}
        >
          <ArrowLeftIcon /> Tasks
        </button>
        <h2 id="library-title">
          <ProjectSwatch color={props.project.color} icon={props.project.icon} size={11} />
          <span class="library-name">{props.project.name}</span>
        </h2>
        <small class="library-path" title={props.project.path}>
          {abbreviateHomePath(props.project.path)}
        </small>
      </div>
      <div class="library-views" role="tablist" aria-label="Project views" onKeyDown={onKeyDown}>
        <For each={VIEWS}>
          {(item) => (
            <button
              type="button"
              role="tab"
              id={`library-tab-${item.view}`}
              aria-selected={libraryView() === item.view}
              aria-controls="library-view"
              tabIndex={libraryView() === item.view ? 0 : -1}
              onClick={() => setLibraryView(item.view)}
            >
              {item.label}
              {note(item.view) ? <small> · {note(item.view)}</small> : null}
            </button>
          )}
        </For>
      </div>
    </header>
  );
}
