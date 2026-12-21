// The project memory half of the Library: proposals to review first, then the
// active entries new tasks carry, then what was replaced or archived.

import {
  For,
  Show,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  type JSX,
  type Resource,
} from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import {
  MEMORY_KINDS,
  MEMORY_LIMITS,
  activeMemoryBytes,
  type MemoryEntry,
  type MemoryStaleness,
  type MemoryView,
} from '../../electron/shared/memory';
import { isKanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import { invoke } from '../lib/ipc';
import { errMessage } from '../lib/log';
import { store } from '../store/core';
import { changeMemory, memoryInPrompts, memoryRevision, setMemoryInPrompts } from '../store/memory';
import type { Project } from '../store/types';
import { SyncIcon } from './icons';

export interface ProjectMemory {
  view: Resource<MemoryView>;
  /** The last view read, or undefined while the read fails: reading an errored resource throws. */
  current: () => MemoryView | undefined;
  refetch: () => void;
}

/**
 * Entries that did not change keep their object, so `<For>` keeps their cards,
 * and an edit in progress or a "Copied" note survives another entry changing.
 */
export function reuseUnchangedEntries(
  previous: readonly MemoryEntry[] | undefined,
  next: MemoryEntry[],
): MemoryEntry[] {
  if (!previous?.length) return next;
  const byId = new Map(previous.map((entry) => [entry.id, entry]));
  return next.map((entry) => {
    const old = byId.get(entry.id);
    return old && JSON.stringify(old) === JSON.stringify(entry) ? old : entry;
  });
}

/** A project's memory, reloaded whenever the main process reports a change; none once it is gone. */
export function createProjectMemory(project: () => Project | undefined): ProjectMemory {
  const [view, { refetch }] = createResource(
    () => {
      const current = project();
      return (
        current && {
          projectId: current.id,
          projectPath: current.path,
          revision: memoryRevision(),
        }
      );
    },
    async ({ projectId, projectPath }, info: { value: MemoryView | undefined }) => {
      const next = await invoke<MemoryView>(IPC.MemoryRead, { projectId, projectPath });
      return { ...next, entries: reuseUnchangedEntries(info.value?.entries, next.entries) };
    },
  );
  return {
    view,
    current: () => (view.error ? undefined : view.latest),
    refetch: () => void refetch(),
  };
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
export const kindLabel: Record<string, string> = {
  decision: 'Decision',
  constraint: 'Standing instruction',
  goal: 'Current goal',
  'open-decision': 'Open decision',
  fact: 'Fact',
};

export function fromProjectChat(entry: MemoryEntry): boolean {
  return entry.source.kind === 'agent' && isKanbanAgentTaskId(entry.source.taskId);
}

export function sourceLabel(entry: MemoryEntry): string {
  if (entry.source.kind === 'user') return 'Added by you';
  // Project chat's hidden task is named after the project, which says nothing here.
  return fromProjectChat(entry) ? 'From Project chat' : `From ${entry.source.taskName}`;
}

export function MemoryPanel(props: { project: Project; memory: ProjectMemory }) {
  const view = () => props.memory.current();
  const entries = () => view()?.entries ?? [];
  const byStatus = (status: MemoryEntry['status']) =>
    entries().filter((entry) => entry.status === status);
  const history = () =>
    entries().filter((entry) => entry.status === 'superseded' || entry.status === 'archived');
  const [replacing, setReplacing] = createSignal<MemoryEntry | null>(null);
  const base = () => view()?.base ?? 'the base branch';
  const activeBytes = () => activeMemoryBytes(entries());
  const full = () => activeBytes() >= MEMORY_LIMITS.activeBytes * 0.9;
  const kb = (bytes: number) => Math.ceil(bytes / 1024);

  return (
    <>
      <div
        class="memory-body"
        id="library-view"
        role="tabpanel"
        aria-labelledby="library-tab-memory"
      >
        <div class="library-toolbar">
          <small class="library-count">
            {props.memory.view.loading && !view()
              ? 'Loading…'
              : `${byStatus('active').length} active, ${byStatus('proposed').length} to review`}
          </small>
          <label class="memory-toggle">
            <input
              type="checkbox"
              checked={memoryInPrompts(props.project.id)}
              onChange={(e) => setMemoryInPrompts(props.project.id, e.currentTarget.checked)}
            />
            Add to new tasks' first prompt
          </label>
          <button
            type="button"
            class="library-icon-button"
            aria-label="Refresh"
            title="Refresh"
            disabled={props.memory.view.loading}
            onClick={() => props.memory.refetch()}
          >
            <SyncIcon />
          </button>
        </div>
        <Show when={props.memory.view.error}>
          <p class="library-empty">
            Could not read the memory: {errMessage(props.memory.view.error)}
          </p>
        </Show>
        <AddEntry
          projectId={props.project.id}
          replacing={replacing()}
          onDone={() => setReplacing(null)}
        />
        <Show when={full()}>
          <p class="library-empty">
            Active memory is nearly full ({MEMORY_LIMITS.activeBytes / 1024} KB). Archive entries
            that no longer matter.
          </p>
        </Show>
        <Show when={activeBytes() > MEMORY_LIMITS.promptBytes}>
          <p class="library-meta memory-budget">
            {kb(activeBytes())} of {MEMORY_LIMITS.activeBytes / 1024} KB active. Past{' '}
            {MEMORY_LIMITS.promptBytes / 1024} KB, new tasks get the newest constraints first, then
            goals and open decisions as space allows. Agents with memory tools also get an index.
          </p>
        </Show>
        <Show when={byStatus('proposed').length}>
          <MemorySection title="To review">
            <For each={byStatus('proposed')}>
              {(entry) => (
                <MemoryCard
                  projectId={props.project.id}
                  entry={entry}
                  base={base()}
                  replaces={(entry.supersedes ?? []).map((id) =>
                    entries().find((e) => e.id === id),
                  )}
                />
              )}
            </For>
          </MemorySection>
        </Show>
        <MemorySection title="Active">
          <For
            each={byStatus('active')}
            fallback={
              <p class="library-empty">
                Nothing yet. Agents propose entries as they work, and you can add your own above.
              </p>
            }
          >
            {(entry) => (
              <MemoryCard
                projectId={props.project.id}
                entry={entry}
                base={base()}
                staleness={view()?.staleness[entry.id]}
                onReplace={() => setReplacing(entry)}
              />
            )}
          </For>
        </MemorySection>
        <Show when={history().length}>
          <details class="memory-history">
            <summary>History ({history().length})</summary>
            <For each={history()}>
              {(entry) => (
                <MemoryCard
                  projectId={props.project.id}
                  entry={entry}
                  base={base()}
                  replacedBy={entries().find((e) => e.id === entry.supersededBy)}
                />
              )}
            </For>
          </details>
        </Show>
      </div>
    </>
  );
}

function MemorySection(props: { title: string; children: JSX.Element }) {
  return (
    <section class="memory-section">
      <h3>{props.title}</h3>
      {props.children}
    </section>
  );
}

function KindSelect(props: { value: string; onChange: (kind: string) => void }) {
  return (
    <select
      aria-label="Kind"
      value={props.value}
      onChange={(e) => props.onChange(e.currentTarget.value)}
    >
      <For each={MEMORY_KINDS}>{(kind) => <option value={kind}>{kindLabel[kind]}</option>}</For>
    </select>
  );
}

/** A note the user writes is active at once; with `replacing`, it supersedes that entry. */
function AddEntry(props: { projectId: string; replacing: MemoryEntry | null; onDone: () => void }) {
  const [text, setText] = createSignal('');
  const [kind, setKind] = createSignal<string>('decision');
  createEffect(() => setKind(props.replacing?.kind ?? 'decision'));
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!text().trim() || busy()) return;
    setBusy(true);
    setError('');
    try {
      const replacing = props.replacing;
      await changeMemory(props.projectId, {
        action: 'add',
        entry: {
          text: text(),
          kind: kind(),
          ...(replacing && { supersedes: [replacing.id] }),
        },
      });
      setText('');
      props.onDone();
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form class="memory-add" onSubmit={(e) => void submit(e)}>
      <Show when={props.replacing}>
        {(old) => (
          <p class="memory-replacing">
            Replacing <b>{old().summary}</b>; it stays under History.{' '}
            <button type="button" class="library-link" onClick={() => props.onDone()}>
              Cancel
            </button>
          </p>
        )}
      </Show>
      <textarea
        aria-label={props.replacing ? 'Replacement entry' : 'New memory entry'}
        placeholder="A goal, instruction, decision or fact new tasks should know"
        maxLength={MEMORY_LIMITS.text}
        rows={2}
        value={text()}
        onInput={(e) => setText(e.currentTarget.value)}
      />
      <div class="memory-row">
        <KindSelect value={kind()} onChange={setKind} />
        <button type="submit" class="strong" disabled={!text().trim() || busy()}>
          {props.replacing ? 'Replace' : 'Add'}
        </button>
        <span class="library-error" role="alert">
          {error()}
        </span>
      </div>
    </form>
  );
}

function stalenessLine(staleness: MemoryStaleness | undefined, base: string): string | undefined {
  switch (staleness?.state) {
    case 'changed':
      return `Cited code changed since you accepted it: ${staleness.files.join(', ')}.`;
    case 'removed':
      return `Not sent to agents: ${staleness.files.join(', ')} left ${base}.`;
    case 'unmerged':
      return `Not sent to agents until ${staleness.files.join(', ')} reaches ${base}.`;
    case 'unknown':
      return `Citations not checked: ${staleness.reason}. Still sent to agents.`;
    default:
      return undefined;
  }
}

async function guidanceFiles(projectPath: string): Promise<string[]> {
  const names = ['AGENTS.md', 'CLAUDE.md'];
  const found = await Promise.all(
    names.map((name) =>
      invoke<boolean>(IPC.CheckPathExists, { path: `${projectPath}/${name}` }).catch(() => false),
    ),
  );
  return names.filter((_, i) => found[i]);
}

export function replacedLabel(old: MemoryEntry | undefined): string {
  if (!old) return 'an entry no longer in memory';
  return old.status === 'active' ? old.summary : `${old.summary} (no longer active)`;
}

function MemoryCard(props: {
  projectId: string;
  entry: MemoryEntry;
  base: string;
  staleness?: MemoryStaleness;
  replacedBy?: MemoryEntry;
  /** For a proposal: the entries accepting it replaces; undefined where one is gone. */
  replaces?: (MemoryEntry | undefined)[];
  onReplace?: () => void;
}) {
  const [editing, setEditing] = createSignal(false);
  const [text, setText] = createSignal('');
  const [summary, setSummary] = createSignal('');
  const [kind, setKind] = createSignal('');
  const [error, setError] = createSignal('');
  const [copied, setCopied] = createSignal<string | null>(null);
  const proposed = () => props.entry.status === 'proposed';
  const active = () => props.entry.status === 'active';
  const stale = createMemo(() => stalenessLine(props.staleness, props.base));

  function startEdit() {
    setText(props.entry.text);
    setSummary(props.entry.summary);
    setKind(props.entry.kind);
    setEditing(true);
  }

  async function run(change: Parameters<typeof changeMemory>[1]) {
    setError('');
    try {
      await changeMemory(props.projectId, change);
      setEditing(false);
    } catch (err) {
      setError(errMessage(err));
    }
  }

  const edits = () => ({
    ...(text() !== props.entry.text && { text: text() }),
    ...(summary() !== props.entry.summary && { summary: summary() }),
    ...(kind() !== props.entry.kind && { kind: kind() }),
  });

  async function copyAsGuidance() {
    setError('');
    try {
      await navigator.clipboard.writeText(`- ${props.entry.text}`);
      const path = store.projects.find((p) => p.id === props.projectId)?.path;
      const files = path ? await guidanceFiles(path) : [];
      setCopied(files.length ? files.join(' or ') : 'your agent guidance file, such as AGENTS.md');
    } catch (err) {
      setError(errMessage(err));
    }
  }

  return (
    <article class="memory-card" data-status={props.entry.status}>
      <Show
        when={editing()}
        fallback={
          <>
            <header>
              <small>{kindLabel[props.entry.kind] ?? props.entry.kind}</small>
              <b>{props.entry.summary}</b>
            </header>
            <p class="library-text">{props.entry.text}</p>
          </>
        }
      >
        <textarea
          aria-label="Entry text"
          maxLength={MEMORY_LIMITS.text}
          rows={3}
          value={text()}
          onInput={(e) => setText(e.currentTarget.value)}
        />
        <div class="memory-row">
          <input
            aria-label="Summary"
            maxLength={MEMORY_LIMITS.summary}
            value={summary()}
            onInput={(e) => setSummary(e.currentTarget.value)}
          />
          <KindSelect value={kind()} onChange={setKind} />
        </div>
      </Show>
      <p class="library-meta">
        {sourceLabel(props.entry)} · {dateFormat.format(new Date(props.entry.createdAt))}
        <For each={props.entry.citations}>
          {(path) => (
            <>
              {' · '}
              <code>{path}</code>
            </>
          )}
        </For>
      </p>
      <Show when={stale()}>{(line) => <p class="memory-stale">{line()}</p>}</Show>
      <Show when={props.replacedBy}>
        {(next) => <p class="library-meta">Replaced by: {next().summary}</p>}
      </Show>
      <Show when={props.replaces?.length}>
        <p class="library-meta">
          Replaces: {(props.replaces ?? []).map((old) => replacedLabel(old)).join('; ')}
        </p>
      </Show>
      <Show when={proposed() || active()}>
        <div class="library-actions">
          <Show
            when={editing()}
            fallback={
              <>
                <Show when={proposed()}>
                  <button
                    type="button"
                    class="strong"
                    onClick={() => void run({ action: 'accept', id: props.entry.id })}
                  >
                    Accept
                  </button>
                  <Show when={props.replaces?.length}>
                    <button
                      type="button"
                      title="Add it to the memory and keep the entries it would replace"
                      onClick={() =>
                        void run({
                          action: 'accept',
                          id: props.entry.id,
                          edits: { supersedes: [] },
                        })
                      }
                    >
                      Accept without replacing
                    </button>
                  </Show>
                </Show>
                <Show when={props.staleness?.state === 'changed'}>
                  <button
                    type="button"
                    title="Confirm it still holds; the check starts again from the current code"
                    onClick={() => void run({ action: 'reconfirm', id: props.entry.id })}
                  >
                    Still true
                  </button>
                </Show>
                <button type="button" onClick={startEdit}>
                  Edit
                </button>
                <Show when={active()}>
                  <button type="button" onClick={() => props.onReplace?.()}>
                    Replace
                  </button>
                  <button type="button" onClick={() => void copyAsGuidance()}>
                    Copy as guidance
                  </button>
                  <button
                    type="button"
                    onClick={() => void run({ action: 'archive', id: props.entry.id })}
                  >
                    Archive
                  </button>
                </Show>
                <Show when={proposed()}>
                  <button
                    type="button"
                    onClick={() => void run({ action: 'dismiss', id: props.entry.id })}
                  >
                    Dismiss
                  </button>
                </Show>
              </>
            }
          >
            <button
              type="button"
              class="strong"
              onClick={() =>
                void run(
                  proposed()
                    ? { action: 'accept', id: props.entry.id, edits: edits() }
                    : { action: 'edit', id: props.entry.id, edits: edits() },
                )
              }
            >
              {proposed() ? 'Accept' : 'Save'}
            </button>
            <button type="button" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </Show>
          <span class="library-error" role="alert">
            {error()}
          </span>
        </div>
      </Show>
      <Show when={props.entry.status === 'archived'}>
        <div class="library-actions">
          <button
            type="button"
            title="Make it active again; new tasks get it from now on"
            onClick={() => void run({ action: 'restore', id: props.entry.id })}
          >
            Restore
          </button>
          <span class="library-error" role="alert">
            {error()}
          </span>
        </div>
      </Show>
      <Show when={copied()}>
        {(where) => (
          <p class="memory-copied">
            Copied as a Markdown bullet. Paste it into {where()}, then archive this entry so agents
            do not get it twice.{' '}
            <button
              type="button"
              class="library-link"
              onClick={() => void run({ action: 'archive', id: props.entry.id })}
            >
              Archive
            </button>
          </p>
        )}
      </Show>
    </article>
  );
}
