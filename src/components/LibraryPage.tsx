// A project's page: the tasks Project chat follows; its overview; the Library, one snapshot of every task that
// left it, newest first, searchable by prompt and summary text, not only by
// name; the project memory, which new tasks carry in their first prompt; and
// its schedules.

import {
  For,
  Match,
  Show,
  Switch,
  createMemo,
  createResource,
  createSignal,
  type JSX,
} from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import {
  outcomeLabel,
  searchLibrary,
  type LibraryIndexEntry,
  type LibraryItem,
} from '../../electron/shared/library';
import { invoke } from '../lib/ipc';
import { errMessage } from '../lib/log';
import { createHighlightedMarkdown } from '../lib/marked-shiki';
import { parseAgentTour, type UnderstandingTour } from '../lib/understanding-tour';
import type { AgentTourPayload } from '../../electron/shared/agent-tour';
import { store } from '../store/core';
import { isPlannableProject } from '../store/projects';
import {
  libraryEntryId as selectedId,
  libraryRevision,
  libraryView,
  setLibraryEntryId as setSelectedId,
} from '../store/library-page';
import type { Project } from '../store/types';
import { SyncIcon } from './icons';
import { LibraryHeader, shownLibraryView } from './LibraryHeader';
import { MemoryPanel, createProjectMemory } from './MemoryPanel';
import { ProjectOverview } from './ProjectOverview';
import { ProjectPageSplit } from './ProjectPageSplit';
import { ProjectThreads } from './ProjectThreads';
import { SchedulesPanel } from './SchedulesPanel';
import './library.css';

export function LibraryPage() {
  const project = createMemo(() => store.projects.find((p) => p.id === store.libraryProjectId));
  return (
    <Show when={project()} keyed>
      {(p) => (
        <Show when={isPlannableProject(p.id)} fallback={<LibraryLayout project={p} />}>
          <ProjectPageSplit project={p} page={() => <LibraryLayout project={p} />} />
        </Show>
      )}
    </Show>
  );
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

function LibraryLayout(props: { project: Project }) {
  // Read here, not in the Memory view, so the tab can say how many proposals wait.
  const memory = createProjectMemory(() => props.project);
  const waiting = () => {
    const view = memory.current();
    const count = view?.entries.filter((entry) => entry.status === 'proposed').length ?? 0;
    return count ? `${count} to review` : undefined;
  };
  return (
    <section class="library-page" aria-labelledby="library-title">
      <LibraryHeader
        project={props.project}
        memoryNote={waiting()}
        memoryUnreadable={!!memory.view.error}
      />
      <Switch fallback={<FinishedTasks project={props.project} />}>
        <Match when={shownLibraryView(props.project.id) === 'threads'}>
          <ProjectThreads project={props.project} memory={memory} />
        </Match>
        <Match when={shownLibraryView(props.project.id) === 'overview'}>
          <ProjectOverview project={props.project} memory={memory} />
        </Match>
        <Match when={libraryView() === 'memory'}>
          <MemoryPanel project={props.project} memory={memory} />
        </Match>
        <Match when={libraryView() === 'schedules'}>
          <SchedulesPanel project={props.project} />
        </Match>
      </Switch>
    </section>
  );
}

function FinishedTasks(props: { project: Project }) {
  const [query, setQuery] = createSignal('');
  const [entries, { refetch }] = createResource(
    () => ({ projectId: props.project.id, revision: libraryRevision() }),
    ({ projectId }) => invoke<LibraryIndexEntry[]>(IPC.LibraryList, { projectId }),
  );
  // Reading an errored resource throws, so every read goes through this.
  const loaded = () => (entries.error ? undefined : entries.latest);
  const shown = createMemo(() => searchLibrary(loaded() ?? [], query()));
  // The first match stays selected while typing narrows the list.
  const selected = createMemo(() => {
    const list = shown();
    return list.find((e) => e.id === selectedId()) ?? list[0];
  });

  return (
    <div
      class="library-tasks"
      id="library-view"
      role="tabpanel"
      aria-labelledby="library-tab-tasks"
    >
      <div class="library-toolbar">
        <small class="library-count">
          {entries.loading && !loaded()
            ? 'Loading…'
            : `${loaded()?.length ?? 0} finished task${loaded()?.length === 1 ? '' : 's'}`}
        </small>
        <input
          type="search"
          name="search"
          aria-label="Search History"
          placeholder="Search prompts, summaries and names"
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
        <button
          type="button"
          class="library-icon-button"
          aria-label="Refresh"
          title="Refresh"
          disabled={entries.loading}
          onClick={() => void refetch()}
        >
          <SyncIcon />
        </button>
      </div>
      <Show
        when={!entries.error}
        fallback={<p class="library-empty">Could not read History: {errMessage(entries.error)}</p>}
      >
        {/* With nothing in the Library there is nothing to show beside the list. */}
        <div class="library-body" classList={{ 'library-body-empty': loaded()?.length === 0 }}>
          <ul class="library-list" aria-label="Finished tasks">
            <For each={shown()}>
              {(entry) => (
                <li>
                  <button
                    type="button"
                    aria-current={selected()?.id === entry.id || undefined}
                    onClick={() => setSelectedId(entry.id)}
                  >
                    <b>{entry.name}</b>
                    <small>
                      {outcomeLabel(entry.outcome)} · {dateFormat.format(entry.closedAt)}
                      {entry.agent ? ` · ${entry.agent}` : ''}
                    </small>
                    <Show when={entry.summary ?? entry.prompts[0]}>
                      {(line) => <span class="library-snippet">{line()}</span>}
                    </Show>
                  </button>
                </li>
              )}
            </For>
            <Show when={loaded() && shown().length === 0}>
              <li class="library-empty">
                {query().trim()
                  ? 'Nothing matches.'
                  : 'Tasks you close or merge in this project appear here.'}
              </li>
            </Show>
          </ul>
          <div class="library-detail">
            {/* Keyed on the id: a reload brings new objects for the same entry, and
                rebuilding would drop an open confirmation and read the entry again. */}
            <Show when={selected()?.id} keyed>
              <Show when={selected()}>
                {(entry) => (
                  <LibraryDetail
                    projectId={props.project.id}
                    entry={entry()}
                    onDeleted={() => {
                      setSelectedId(null);
                      void refetch();
                    }}
                  />
                )}
              </Show>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  );
}

function Section(props: { title: string; children: JSX.Element }) {
  return (
    <section class="library-section">
      <h3>{props.title}</h3>
      {props.children}
    </section>
  );
}

function readTour(tour: Record<string, unknown> | undefined): UnderstandingTour | null {
  if (!tour) return null;
  try {
    return parseAgentTour(tour as unknown as AgentTourPayload);
  } catch {
    return null;
  }
}

function LibraryDetail(props: {
  projectId: string;
  entry: LibraryIndexEntry;
  onDeleted: () => void;
}) {
  // Through a memo of the id: the same entry from a reloaded list reads nothing again.
  const itemId = createMemo(() => props.entry.id);
  const [item] = createResource(
    () => ({ projectId: props.projectId, itemId: itemId() }),
    (args) => invoke<LibraryItem | null>(IPC.LibraryRead, args),
  );
  const loaded = () => (item.error ? undefined : item.latest);
  const planHtml = createHighlightedMarkdown(() => loaded()?.plan?.content);
  const tour = createMemo(() => readTour(loaded()?.tour));
  const [confirming, setConfirming] = createSignal(false);
  const [deleteError, setDeleteError] = createSignal('');

  async function remove() {
    try {
      await invoke(IPC.LibraryDelete, { projectId: props.projectId, itemId: props.entry.id });
      props.onDeleted();
    } catch (err) {
      setDeleteError(errMessage(err));
    }
  }

  return (
    <article class="library-item" aria-labelledby="library-item-title">
      <header>
        <h2 id="library-item-title">{props.entry.name}</h2>
        <p class="library-meta">
          {outcomeLabel(props.entry.outcome)} · {dateFormat.format(props.entry.closedAt)}
          <Show when={props.entry.agent}> · {props.entry.agent}</Show>
          <Show when={props.entry.branch}>
            {' '}
            · <code>{props.entry.branch}</code>
          </Show>
          <Show when={props.entry.prUrl}>
            {(url) => (
              <>
                {' · '}
                <button
                  type="button"
                  class="library-link"
                  onClick={() => void invoke(IPC.ShellOpenExternal, { url: url() })}
                >
                  Pull request
                </button>
              </>
            )}
          </Show>
        </p>
        <div class="library-actions">
          <Show
            when={confirming()}
            fallback={
              <button type="button" onClick={() => setConfirming(true)}>
                Delete…
              </button>
            }
          >
            <span>Delete this entry from History?</span>
            <button type="button" class="strong" onClick={() => void remove()}>
              Delete
            </button>
            <button type="button" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </Show>
          <span class="library-error" role="alert">
            {deleteError()}
          </span>
        </div>
      </header>
      <Show when={item.loading}>
        <p class="library-empty">Loading…</p>
      </Show>
      <Show when={item.error}>
        <p class="library-empty">Could not read this entry: {errMessage(item.error)}</p>
      </Show>
      <Show when={loaded()}>
        {(it) => (
          <>
            <Show when={it().report}>
              {(report) => (
                <Section title="Summary">
                  <p class="library-text">{report().summary}</p>
                  <Show when={report().unresolvedIssues?.length}>
                    <h4>Unresolved</h4>
                    <ul>
                      <For each={report().unresolvedIssues}>{(issue) => <li>{issue}</li>}</For>
                    </ul>
                  </Show>
                </Section>
              )}
            </Show>
            <Show when={it().looseEnds?.length}>
              <Section title="Loose ends">
                <ul>
                  <For each={it().looseEnds}>{(end) => <li>{end}</li>}</For>
                </ul>
              </Section>
            </Show>
            <Show when={it().lastOutput?.length}>
              <Section title="Last output">
                <pre class="library-output">{it().lastOutput?.join('\n')}</pre>
              </Section>
            </Show>
            <Show when={it().confidence?.length}>
              <Section title="Confidence">
                <ul class="library-scores">
                  <For each={it().confidence}>
                    {(score) => (
                      <li>
                        {score.label} <b>{score.score}</b>
                      </li>
                    )}
                  </For>
                </ul>
              </Section>
            </Show>
            <Section title={it().prompts.length === 1 ? 'Prompt' : 'Prompts'}>
              <Show when={it().prompts.length} fallback={<p class="library-empty">None sent.</p>}>
                <ol class="library-prompts">
                  <For each={it().prompts}>
                    {(prompt) => <li class="library-text">{prompt}</li>}
                  </For>
                </ol>
              </Show>
            </Section>
            <Show when={it().plan}>
              {(plan) => (
                <Section title={plan().fileName ? `Plan · ${plan().fileName}` : 'Plan'}>
                  <div
                    class="plan-markdown"
                    // eslint-disable-next-line solid/no-innerhtml -- sanitized by marked-shiki
                    innerHTML={planHtml()}
                  />
                </Section>
              )}
            </Show>
            <Show when={tour()}>
              {(t) => (
                <Section title={`Tour · ${t().subject}`}>
                  <ol class="library-tour">
                    <For each={t().cards}>
                      {(card) => (
                        <li>
                          <small>{card.label}</small>
                          <b>{card.title}</b>
                          <Show when={card.body}>
                            <p class="library-text">{card.body}</p>
                          </Show>
                          <Show when={card.points?.length}>
                            <ul>
                              <For each={card.points}>{(point) => <li>{point}</li>}</For>
                            </ul>
                          </Show>
                        </li>
                      )}
                    </For>
                  </ol>
                </Section>
              )}
            </Show>
          </>
        )}
      </Show>
    </article>
  );
}
