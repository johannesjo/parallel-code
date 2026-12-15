import { For, Show, createMemo, createResource, createSignal, onCleanup } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { confirm } from '../lib/dialog';
import { errMessage } from '../lib/log';
import { formatRelativeAge } from '../lib/relativeAge';
import { activeDocumentPath, documentStore, revertDocumentCommit } from './store';
import { getProject } from '../store/projects';
import type { DocumentHistoryEntry } from './types';
import { DocumentViewer } from './DocumentViewer';
import { imageRoot } from './local-images';
import { SourceDiff } from './SourceDiff';
import { createRenderedBlocks } from './use-blocks';
import { UndoIcon } from '../components/icons';

function project() {
  return documentStore.projectId ? getProject(documentStore.projectId) : undefined;
}

function EntryDetail(props: {
  entry: DocumentHistoryEntry;
  documentPath: string;
  onReverted: () => void;
}) {
  const [mode, setMode] = createSignal<'diff' | 'version'>('diff');
  const root = () => project()?.path ?? '';
  const imageRootOf = () => {
    const p = project();
    return p ? imageRoot(p) : '';
  };
  // Revert undoes the commit in every file it touched, so the preview offers
  // each of them, not only the open document.
  const [files] = createResource(
    () => ({ projectRoot: root(), sha: props.entry.sha }),
    (args) => invoke<string[]>(IPC.GetDocumentCommitFiles, args),
  );
  const fileList = () => (files.state === 'ready' ? files() : []);
  const [picked, setPicked] = createSignal<string | null>(null);
  // A memo, so the diff below is not fetched again when the list arrives and
  // still starts with the document already shown.
  const shownFile = createMemo(() => {
    const list = fileList();
    return (
      picked() ??
      (list.length === 0 || list.includes(props.documentPath) ? props.documentPath : list[0])
    );
  });
  const otherFiles = () => fileList().some((f) => f !== props.documentPath);
  const [diff] = createResource(
    () => ({
      projectRoot: root(),
      from: `${props.entry.sha}^`,
      to: props.entry.sha,
      documentPath: shownFile(),
    }),
    (args) => invoke<string>(IPC.GetDocumentDiff, args),
  );
  const [content] = createResource(
    () =>
      mode() === 'version'
        ? { projectRoot: root(), sha: props.entry.sha, documentPath: props.documentPath }
        : null,
    (args) => invoke<string | null>(IPC.GetDocumentAtCommit, args),
  );
  // Reading a resource that failed throws; the error line below reports it.
  const rendered = createRenderedBlocks(() => (content.error ? null : (content() ?? null)));
  const trailerEntries = () => Object.entries(props.entry.trailers);

  async function revert() {
    const ok = await confirm(revertQuestion(props.entry.subject, fileList()), {
      okLabel: 'Undo change',
      kind: 'warning',
    });
    if (!ok) return;
    if (await revertDocumentCommit(props.entry.sha)) props.onReverted();
  }

  return (
    <div class="docws-history-detail">
      <div class="docws-history-detail-head">
        <div class="docws-column-title">
          <span>{props.entry.subject}</span>
          <span style={{ 'margin-left': 'auto' }} class="docws-tabs">
            <button
              type="button"
              class="docws-tab"
              aria-selected={mode() === 'diff'}
              onClick={() => setMode('diff')}
            >
              Diff
            </button>
            <button
              type="button"
              class="docws-tab"
              aria-selected={mode() === 'version'}
              onClick={() => setMode('version')}
            >
              Version
            </button>
          </span>
        </div>
        <div class="docws-history-meta">
          <span>{props.entry.shortSha}</span>
          <span>{props.entry.author}</span>
          <span>
            {new Date(props.entry.timestamp * 1000).toLocaleString(undefined, {
              dateStyle: 'medium',
              timeStyle: 'short',
            })}
          </span>
          <span class="docws-badge">
            {props.entry.manual ? 'manual' : props.entry.trailers.Agent}
          </span>
        </div>
        <Show when={props.entry.body}>
          <div class="docws-history-body">{props.entry.body}</div>
        </Show>
        <Show when={trailerEntries().length > 0}>
          <dl class="docws-trailers">
            <For each={trailerEntries()}>
              {([key, value]) => (
                <>
                  <dt>{key}</dt>
                  <dd>{value}</dd>
                </>
              )}
            </For>
          </dl>
        </Show>
        <Show when={otherFiles()}>
          <div class="docws-history-files">
            <span>
              {fileList().length === 1
                ? 'Changed 1 file'
                : `Changed ${fileList().length} files; Undo reverses all of them`}
            </span>
            <span class="docws-tabs" role="tablist" aria-label="Changed files">
              <For each={fileList()}>
                {(file) => (
                  <button
                    type="button"
                    role="tab"
                    class="docws-tab"
                    aria-selected={mode() === 'diff' && shownFile() === file}
                    onClick={() => {
                      setPicked(file);
                      setMode('diff');
                    }}
                  >
                    {file}
                  </button>
                )}
              </For>
            </span>
          </div>
        </Show>
        <Show when={files.error}>
          <div class="docws-error">{errMessage(files.error)}</div>
        </Show>
        <div class="docws-run-actions">
          <button
            type="button"
            class="docws-btn docws-btn-sm docws-btn-quiet-danger"
            // The confirmation names the files it changes, so it waits for the
            // list; a list that cannot be read leaves the plain question.
            disabled={files.loading}
            onClick={() => void revert()}
          >
            <UndoIcon size={12} />
            Undo this change
          </button>
        </div>
      </div>
      <Show when={mode() === 'version'}>
        <div class="docws-older-banner">
          Older version at {props.entry.shortSha}. The current document is on the Document tab.
        </div>
      </Show>
      <div class="docws-column-body">
        <Show
          when={mode() === 'diff'}
          fallback={
            <>
              <Show when={content.error}>
                <div class="docws-error">{errMessage(content.error)}</div>
              </Show>
              <DocumentViewer
                blocks={rendered.blocks()}
                renderKey={`hist-${props.entry.shortSha}`}
                page={rendered.page()}
                documentPath={props.documentPath}
                projectRoot={imageRootOf()}
              />
            </>
          }
        >
          <Show when={!diff.loading} fallback={<div class="docws-empty">Loading diff…</div>}>
            <Show
              when={!diff.error}
              fallback={<div class="docws-error">{errMessage(diff.error)}</div>}
            >
              <SourceDiff raw={diff() ?? ''} />
            </Show>
          </Show>
        </Show>
      </div>
    </div>
  );
}

/** The revert confirmation, naming every file the revert changes. */
function revertQuestion(subject: string, files: string[]): string {
  const ask = `Undo "${subject}"? This saves a new version that undoes`;
  if (files.length === 0) return `${ask} it.`;
  if (files.length === 1) return `${ask} its change to ${files[0]}.`;
  return `${ask} its changes to all ${files.length} files:\n\n${files.join('\n')}`;
}

/** `git log` for the document with the Parallel trailers parsed into prose. */
export function HistoryView() {
  const [wholeProject, setWholeProject] = createSignal(false);
  const [selectedSha, setSelectedSha] = createSignal<string | null>(null);
  const [version, setVersion] = createSignal(0);
  const documentPath = () => activeDocumentPath() ?? project()?.documentPath ?? '';
  const [entries] = createResource(
    () => ({
      root: project()?.path,
      documentPath: documentPath(),
      whole: wholeProject(),
      head: documentStore.snapshot?.headSha,
      version: version(),
    }),
    async ({ root, documentPath: docPath, whole }) => {
      if (!root || !docPath) return [] as DocumentHistoryEntry[];
      return invoke<DocumentHistoryEntry[]>(IPC.GetDocumentHistory, {
        projectRoot: root,
        documentPath: docPath,
        wholeProject: whole,
      });
    },
  );
  // Reading a resource that failed throws; the error line in the list reports it.
  const list = () => (entries.error ? [] : (entries() ?? []));
  const selected = () => list().find((e) => e.sha === selectedSha()) ?? list()[0] ?? null;
  const count = () => list().length;
  const [nowMs, setNowMs] = createSignal(Date.now());
  const clock = setInterval(() => setNowMs(Date.now()), 30_000);
  onCleanup(() => clearInterval(clock));

  return (
    <div class="docws-history">
      <div class="docws-history-list" role="listbox" aria-label="History">
        <div class="docws-compare-bar">
          <label
            class="docws-toggle"
            title="Include versions that changed only other files of the project"
          >
            <input
              type="checkbox"
              checked={wholeProject()}
              onChange={(e) => setWholeProject(e.currentTarget.checked)}
            />
            All files
          </label>
          <span style={{ 'margin-left': 'auto' }}>
            {count()} {count() === 1 ? 'version' : 'versions'}
          </span>
        </div>
        <Show when={entries.error}>
          <div class="docws-error" style={{ padding: '12px 14px', 'font-size': '12px' }}>
            {errMessage(entries.error)}
          </div>
        </Show>
        <Show when={!entries.error && entries()?.length === 0}>
          <div class="docws-empty" style={{ padding: '12px 14px' }}>
            No saved versions of this document yet.
          </div>
        </Show>
        <For each={list()}>
          {(entry) => (
            <button
              type="button"
              role="option"
              class="docws-history-entry"
              aria-selected={selected()?.sha === entry.sha}
              onClick={() => setSelectedSha(entry.sha)}
            >
              <span class="docws-history-subject">{entry.subject}</span>
              <span class="docws-history-meta">
                <span>{formatRelativeAge(entry.timestamp * 1000, nowMs())}</span>
                <span class="docws-badge">{entry.manual ? 'manual' : entry.trailers.Agent}</span>
                <Show when={entry.trailers.Candidate}>
                  <span>candidate {entry.trailers.Candidate}</span>
                </Show>
              </span>
            </button>
          )}
        </For>
      </div>
      <Show when={selected()} keyed>
        {(entry) => (
          <EntryDetail
            entry={entry}
            documentPath={documentPath()}
            // The version is one of the resource's own inputs, so bumping it
            // is the refetch; asking for one as well runs `git log` twice.
            onReverted={() => setVersion((v) => v + 1)}
          />
        )}
      </Show>
    </div>
  );
}
