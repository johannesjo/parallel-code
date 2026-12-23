import { Show, createEffect, createMemo, createSignal, on, type JSX } from 'solid-js';
import { store } from '../store/core';
import { documentFocused } from '../store/project-pages';
import { setDocumentFullWidth, workspaceViewTransitionTypes } from '../store/ui';
import type { Project } from '../store/types';
import { withViewTransition } from '../lib/viewTransition';
import { openInEditor, revealItemInDir } from '../lib/shell';
import { errMessage } from '../lib/log';
import { showNotification } from '../store/notification';
import {
  activeDocumentPath,
  closeDocumentWorkspace,
  documentStore,
  runsAwaitingReview,
  switchOutOfDocumentFocus,
  toggleDocumentFocus,
} from './store';
import { isHtmlDocument } from './html-document';
import { HTML_PAGE_PATH } from './LivePage';
import { isDocumentTaskWaiting } from './document-task';
import { openComments } from './comment-list';
import { isRailOpen, toggleRailTab, workspaceUi, type RailTab } from './workspace-ui';
import { ToolbarPopover } from './ToolbarPopover';
import type { DocTour } from './tour/create-doc-tour';
import { TourEffortSelect, TourModelSelect } from './tour/TourModelSelect';
import { TourCodeCheck } from './tour/TourCodeCheck';
import { openWithDefaultApp } from '../components/file-link-menu';
import {
  DocumentIcon,
  ExternalLinkIcon,
  FolderOpenIcon,
  GearIcon,
  GitGraphIcon,
  HistoryIcon,
  KebabIcon,
  MinimizeBarIcon,
  NoteIcon,
  SparkleIcon,
  TourIcon,
} from '../components/icons';

/** What the open document pane lets the header's menu do; absent while it is not shown. */
export interface PaneControls {
  tour: DocTour;
  noteSaving: () => boolean;
  /** Opens the composer to compare agents' proposals for the passage or the document. */
  compare: () => void;
  /** An HTML document can show its markup instead of the page; absent for other documents. */
  source?: { shown: () => boolean; toggle: () => void };
}

/** A muted count after a toggle's label; space is kept so the group does not shift. */
function ToggleCount(props: { count: number }) {
  return (
    <span class="docws-toggle-count" aria-hidden="true">
      {props.count > 0 ? props.count : ''}
    </span>
  );
}

interface RailToggleProps {
  tab: RailTab;
  label: string;
  icon: JSX.Element;
  count?: number;
  hint?: string;
}

function RailToggle(props: RailToggleProps) {
  const pressed = () => isRailOpen() && workspaceUi.railTab === props.tab;
  const name = () =>
    [props.label, props.hint, props.count ? `${props.count}` : null].filter(Boolean).join(', ');
  return (
    <button
      type="button"
      class="docws-btn docws-btn-sm docws-segment"
      data-rail-toggle={props.tab}
      aria-pressed={pressed()}
      aria-label={name()}
      title={name()}
      onClick={() => toggleRailTab(props.tab)}
    >
      {props.icon}
      <span class="docws-segment-label">{props.label}</span>
      <Show when={props.count !== undefined}>
        <ToggleCount count={props.count ?? 0} />
      </Show>
    </button>
  );
}

/** Comments, Agent and History: the only switch for the side panel. Agent shows the
 *  document task's terminal; named for who is in it, since writers need not know terminals. */
function PanelToggles(props: { project: Project | undefined }) {
  const waiting = () => !!props.project && isDocumentTaskWaiting(props.project.id);
  const decisions = createMemo(() => runsAwaitingReview().length);
  return (
    <div class="docws-segments" role="group" aria-label="Side panel">
      <RailToggle
        tab="comments"
        label="Comments"
        icon={<NoteIcon size={13} />}
        count={openComments().length}
      />
      <RailToggle
        tab="terminal"
        label="Agent"
        icon={<SparkleIcon size={13} />}
        hint={waiting() ? 'waiting for you' : undefined}
      />
      <RailToggle
        tab="history"
        label="History"
        icon={<HistoryIcon size={13} />}
        count={decisions()}
      />
    </div>
  );
}

function FullPageItem(props: { taskId: string | null; active: boolean }) {
  return (
    <label class="docws-toggle">
      <input
        type="checkbox"
        aria-label="Full page"
        checked={documentFocused() && props.active}
        onChange={() => {
          const id = props.taskId;
          if (!id) return;
          if (documentFocused()) return switchOutOfDocumentFocus();
          withViewTransition(
            () => toggleDocumentFocus(id),
            workspaceViewTransitionTypes(store.focusMode ? 'tiles' : 'focus'),
          );
        }}
      />
      Full page
    </label>
  );
}

/**
 * Starts or ends the tour; in the header rather than the menu so it can be found.
 * Greyed out but still clickable when no tour can start, so a click can say why:
 * a disabled button only explains itself in a hover tooltip.
 */
function TourButton(props: { controls: PaneControls | undefined }) {
  const tour = () => props.controls?.tour;
  const active = () => tour()?.active() ?? false;
  const reason = () => (active() ? '' : (tour()?.unavailable() ?? ''));
  const off = () => !tour() || reason() !== '';
  const [asked, setAsked] = createSignal(false);
  // A note asked for one reason must not reappear later showing another.
  createEffect(on(reason, () => setAsked(false), { defer: true }));
  return (
    <div class="docws-tour-entry">
      <div class="docws-segments">
        <button
          type="button"
          class="docws-btn docws-btn-sm docws-segment"
          aria-pressed={active()}
          aria-label={active() ? 'End the tour' : 'Take a tour'}
          aria-disabled={off()}
          title={
            active()
              ? 'End the tour'
              : reason() || 'Walk through this document, one passage at a time'
          }
          onClick={() => {
            const t = tour();
            if (off()) setAsked(true);
            else if (t?.active()) t.stop();
            else t?.start();
          }}
          onBlur={() => setAsked(false)}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || !asked()) return;
            // Escape closes only the note, not whatever holds the header.
            e.preventDefault();
            e.stopPropagation();
            setAsked(false);
          }}
        >
          <TourIcon size={13} />
          <span class="docws-segment-label">Tour</span>
        </button>
      </div>
      {/* Always mounted so screen readers announce the reason when it appears. */}
      <span
        class="docws-tour-why"
        classList={{ 'is-shown': asked() && reason() !== '' }}
        role="status"
      >
        {asked() ? reason() : ''}
      </span>
    </div>
  );
}

function TourSettings(props: { controls: PaneControls | undefined }) {
  return (
    <details class="docws-tour-options">
      <summary>Tour settings</summary>
      <TourModelSelect />
      <TourEffortSelect />
      <Show when={props.controls?.tour}>{(t) => <TourCodeCheck tour={t()} />}</Show>
    </details>
  );
}

function ZoomRow(props: { zoom: number; setZoom: (value: number) => void }) {
  return (
    <div class="docws-zoom-row">
      <span>Zoom</span>
      <div class="docws-zoom" role="group" aria-label="Document zoom">
        <button
          type="button"
          aria-label="Zoom out document"
          disabled={props.zoom <= 0.5}
          onClick={() => props.setZoom(props.zoom - 0.1)}
        >
          −
        </button>
        <button type="button" aria-label="Reset document zoom" onClick={() => props.setZoom(1)}>
          {Math.round(props.zoom * 100)}%
        </button>
        <button
          type="button"
          aria-label="Zoom in document"
          disabled={props.zoom >= 2}
          onClick={() => props.setZoom(props.zoom + 0.1)}
        >
          +
        </button>
      </div>
    </div>
  );
}

interface MenuProps {
  project: Project | undefined;
  taskId: string | null;
  isActive: boolean;
  zoom: number;
  setZoom: (value: number) => void;
  controls: PaneControls | undefined;
  onProjectSettings: (project: Project) => void;
  menuRef: (trigger: HTMLButtonElement) => void;
}

function ProjectItems(
  props: Pick<MenuProps, 'project' | 'onProjectSettings'> & { close: () => void },
) {
  const editorCommand = () => store.editorCommand.trim();
  const openPath = () => activeDocumentPath() ?? props.project?.documentPath;
  const editorLabel = () => {
    const path = openPath() ?? 'document';
    return editorCommand()
      ? `Open ${path} in ${editorCommand()}`
      : `Configure an editor command in Settings to open ${path}`;
  };
  const folderTarget = () => props.project?.quickEditSource ?? props.project?.path ?? '';
  const folderLabel = () => {
    const source = props.project?.quickEditSource;
    return source
      ? `Show ${source} in the file manager`
      : `Open the folder ${props.project?.path ?? ''} in the file manager`;
  };
  // A quick edit's copy is private; other apps get the file the user knows.
  const documentFile = () => {
    const path = openPath();
    if (!props.project || !path) return undefined;
    return props.project.quickEditSource ?? `${props.project.path.replace(/\/$/, '')}/${path}`;
  };
  // Only a .html/.htm file opens in the browser; markup in another file opens its own app.
  const browserFile = () => {
    const file = documentFile();
    return file && HTML_PAGE_PATH.test(file) ? file : undefined;
  };
  function openDocumentInEditor() {
    const file = documentFile();
    if (!file || !editorCommand()) return;
    openInEditor(editorCommand(), file).catch((err) =>
      showNotification(`Editor failed: ${errMessage(err)}`, { tone: 'error' }),
    );
  }
  return (
    <>
      <Show when={browserFile()}>
        {(file) => (
          <button
            type="button"
            title={`Open ${file()} in the browser`}
            onClick={() => {
              const path = file();
              props.close();
              openWithDefaultApp(path);
            }}
          >
            <ExternalLinkIcon size={14} /> Open in browser
          </button>
        )}
      </Show>
      {/* The visible text is the accessible name, so voice control can say it;
          the title adds the path, or why the action is unavailable. */}
      <button
        type="button"
        title={editorLabel()}
        disabled={!editorCommand() || !openPath()}
        onClick={() => {
          props.close();
          openDocumentInEditor();
        }}
      >
        <ExternalLinkIcon size={14} /> Open in external editor
      </button>
      <button
        type="button"
        title={folderLabel()}
        disabled={!props.project}
        onClick={() => {
          props.close();
          revealItemInDir(folderTarget()).catch((err) =>
            showNotification(`Could not open folder: ${errMessage(err)}`, { tone: 'error' }),
          );
        }}
      >
        <FolderOpenIcon size={14} />{' '}
        {props.project?.quickEditSource ? 'Show file in folder' : 'Open project folder'}
      </button>
      <button
        type="button"
        title={props.project?.name}
        disabled={!props.project}
        onClick={() => {
          props.close();
          if (props.project) props.onProjectSettings(props.project);
        }}
      >
        <GearIcon size={14} /> Project settings
      </button>
    </>
  );
}

function DocumentMenu(props: MenuProps) {
  return (
    <ToolbarPopover label="More" icon={<KebabIcon size={16} />} triggerRef={props.menuRef}>
      {(close) => (
        <>
          <button
            type="button"
            title="Suggest changes to the selected passage or whole document"
            disabled={!props.controls || props.controls.noteSaving()}
            onClick={() => {
              close();
              props.controls?.compare();
            }}
          >
            <GitGraphIcon size={14} /> Compare agents' proposals…
          </button>
          <Show when={props.controls?.source}>
            {(source) => (
              <button
                type="button"
                onClick={() => {
                  close();
                  source().toggle();
                }}
              >
                <DocumentIcon size={14} /> {source().shown() ? 'View page' : 'View source'}
              </button>
            )}
          </Show>
          <TourSettings controls={props.controls} />
          <hr class="docws-options-sep" />
          <ProjectItems
            project={props.project}
            onProjectSettings={props.onProjectSettings}
            close={close}
          />
          <hr class="docws-options-sep" />
          <FullPageItem taskId={props.taskId} active={props.isActive} />
          <Show when={documentStore.view === 'document'}>
            <Show when={!isHtmlDocument(documentStore.snapshot?.content)}>
              <label class="docws-toggle">
                <input
                  type="checkbox"
                  aria-label="Full width"
                  checked={store.documentFullWidth}
                  onChange={(e) => setDocumentFullWidth(e.currentTarget.checked)}
                />
                Full width
              </label>
            </Show>
            <ZoomRow zoom={props.zoom} setZoom={props.setZoom} />
          </Show>
        </>
      )}
    </ToolbarPopover>
  );
}

/** The header's right side: the tour, the three panel toggles, the menu and minimize. */
export function DocumentHeaderActions(props: MenuProps) {
  return (
    <div class="docws-header-actions">
      <TourButton controls={props.controls} />
      <PanelToggles project={props.project} />
      <DocumentMenu {...props} />
      {/* Minimize, not close: the project stays in the sidebar (a kept quick edit
          under Documents) and the workspace reopens from there, while an X on a task means closing it
          for good. Comment drafts survive; the view and an unsent proposal request
          or Ask do not. */}
      <button
        type="button"
        class="docws-btn docws-open-editor"
        aria-label="Minimize document workspace"
        title={
          props.project?.quickEditTransient
            ? 'Minimize'
            : props.project?.quickEditSource
              ? 'Minimize · reopen from Documents in the sidebar'
              : 'Minimize · reopen from the sidebar'
        }
        onClick={() => closeDocumentWorkspace()}
      >
        <MinimizeBarIcon />
      </button>
    </div>
  );
}
