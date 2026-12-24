import { For, Show, createMemo } from 'solid-js';
import { abbreviateHomePath } from '../lib/path';
import {
  chatIsTab,
  chatTabShown,
  libraryView,
  openLibrary,
  setLibraryView,
  showChatTab,
  type LibraryView,
} from '../store/library-page';
import { openProjectChat, setProjectChatOpenOnPage } from '../store/project-chat';
import { hasProjectChat, projectChatOpenOnPage } from '../store/project-page-chat';
import { isPlannableProject } from '../store/projects';
import type { Project } from '../store/types';
import { createWaitingThreads, needYouLabel } from '../store/waiting-threads';
import { shortcutHint } from '../store/keybindings';
import { ArrowLeftIcon, SparkleIcon } from './icons';
import { ProjectSwatch } from './ProjectSwatch';

/** A view of the page or, in a narrow window, the Project chat that has no room beside it. */
type HeaderTab = LibraryView | 'chat';

/**
 * A code project opens on its open tasks and calls the overview Context. Memory comes last: its note
 * arrives after the memory is read, and a note that appears there moves no other tab.
 */
function projectViews(projectId: string): { view: HeaderTab; label: string }[] {
  const plannable = isPlannableProject(projectId);
  return [
    ...(plannable && chatIsTab() ? [{ view: 'chat' as const, label: 'Project chat' }] : []),
    ...(plannable ? [{ view: 'threads' as const, label: 'Open tasks' }] : []),
    { view: 'overview', label: plannable ? 'Context' : 'Overview' },
    { view: 'tasks', label: 'History' },
    { view: 'schedules', label: 'Schedules' },
    { view: 'memory', label: 'Memory' },
  ];
}

/** The view shown: a document project lists no open tasks, so its page falls back to the overview. */
export function shownLibraryView(projectId: string): LibraryView {
  const view = libraryView();
  return view === 'threads' && !isPlannableProject(projectId) ? 'overview' : view;
}

/**
 * The project page's header: back to tasks, the project, and its views. Drawn
 * once for every view, so the tabs keep their place; each view keeps its own
 * tools in its own toolbar.
 */
export function LibraryHeader(props: {
  project: Project;
  /** Says how many proposals wait, beside the Memory tab; plain text, no badge. */
  memoryNote?: string;
  memoryUnreadable?: boolean;
}) {
  const viewList = createMemo(() => projectViews(props.project.id));
  const current = (): HeaderTab => (chatTabShown() ? 'chat' : shownLibraryView(props.project.id));
  const show = (view: HeaderTab) => (view === 'chat' ? showChatTab() : setLibraryView(view));
  // Beside the chat there is room for the list itself; as a tab it can be out of sight.
  const { needYou } = createWaitingThreads(
    () => (chatIsTab() ? props.project.id : null),
    () => ({ proposed: 0, unreadable: props.memoryUnreadable === true }),
  );
  // Missed runs wait here until the user runs or dismisses them.
  const missedNote = () => {
    const missed = props.project.schedules?.filter((s) => s.missedAt).length ?? 0;
    return missed ? `${missed} missed` : undefined;
  };
  const note = (view: HeaderTab) => {
    if (view === 'threads') return needYou() ? needYouLabel(needYou()) : undefined;
    if (view === 'memory') return props.memoryNote;
    return view === 'schedules' ? missedNote() : undefined;
  };
  // Arrow keys move between tabs and show each one, as tabs do; Tab leaves the row.
  const onKeyDown = (event: KeyboardEvent) => {
    // Alt+Left and the like belong to the app and the system, not to the tabs.
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const views = viewList();
    const index = views.findIndex((v) => v.view === current());
    const step: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 };
    let next: number | undefined;
    if (event.key in step) next = (index + (step[event.key] ?? 0) + views.length) % views.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = views.length - 1;
    const target = next === undefined ? undefined : views[next];
    if (!target) return;
    event.preventDefault();
    show(target.view);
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
        <Show when={isPlannableProject(props.project.id)}>
          <ProjectChatToggle projectId={props.project.id} />
        </Show>
      </div>
      <div class="library-views" role="tablist" aria-label="Project views" onKeyDown={onKeyDown}>
        <For each={viewList()}>
          {(item) => (
            <button
              type="button"
              role="tab"
              id={`library-tab-${item.view}`}
              aria-selected={current() === item.view}
              aria-controls={item.view === 'chat' ? undefined : 'library-view'}
              tabIndex={current() === item.view ? 0 : -1}
              onClick={() => show(item.view)}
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

/** Project chat is optional: this starts it, and from then on shows or hides it. */
function ProjectChatToggle(props: { projectId: string }) {
  const open = () => projectChatOpenOnPage(props.projectId);
  const started = () => hasProjectChat(props.projectId);
  return (
    <button
      type="button"
      class="library-chat-toggle"
      aria-pressed={started() ? open() : undefined}
      title={`${
        started()
          ? `${open() ? 'Hide' : 'Show'} Project chat`
          : "Start this project's own agent: it plans with you, starts tasks and follows up on them"
      }${shortcutHint('app.toggle-project-chat')}`}
      onClick={() => {
        if (open()) setProjectChatOpenOnPage(props.projectId, false);
        else openProjectChat(props.projectId);
      }}
    >
      <SparkleIcon /> {started() ? 'Project chat' : 'Start Project chat'}
    </button>
  );
}
