import { Show, batch, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import {
  applyChatStatePatch,
  isChatStatePatch,
  type ChatStateMessage,
  type ChatStatePatch,
} from '../../electron/shared/chat-patch';
import { frontDeskFor } from '../store/project-chat-models';
import { effortInArgs, modelInArgs } from '../lib/agent-args';
import { projectChatInvitation } from '../lib/project-chat';
import { isAskCodeEffort, isChatModelId } from '../../electron/shared/ask-code-models';
import { isHiddenAgentTaskId, isKanbanAgentTaskId } from '../documents/task-id';
import { editAsDocument } from '../documents/store';
import { isEditableDocumentPath } from '../lib/document-path';
import { reconcile, unwrap } from 'solid-js/store';
import { Channel, invoke } from '../lib/ipc';
import { IPC } from '../../electron/ipc/channels';
import {
  type AgentChatState,
  type ChatPermissionMode,
  type SideExchange,
} from '../../electron/shared/agent-chat-types';
import { store, setStore } from '../store/core';
import { setShowChatToolCalls } from '../store/ui';
import { noteAgentPrUrl } from '../store/printed-pr-links';
import { agentChatProvider } from '../store/agent-chat';
import { saveState } from '../store/persistence';
import { rememberFromPrompt } from '../store/memory';
import { sendPrompt, clearPrefillPrompt, clearInitialPrompt } from '../store/tasks';
import { setTaskPromptDraft, setTaskPromptDraftActive } from '../store/task-input';
import { settleChildUpdate } from '../store/child-updates';
import { registerAction, unregisterAction } from '../store/focus';
import { createFocusWhenReady } from '../lib/focus-when-ready';
import { registerFocusFn, unregisterFocusFn, setTaskFocusedPanel } from '../store/focused-panel';
import type { Task } from '../store/types';
import { isLandedTaskState } from '../store/landing';
import { openFileInEditor, revealItemInDir } from '../lib/shell';
import { terminalLinkFilePath, terminalLinkLine } from '../lib/terminalLinks';
import { openCanvasDocument } from '../store/canvas';
import { isMarkdownPath } from '../lib/canvas-tabs';
import { isImagePath } from '../../electron/shared/image-file';
import { ChatView, type ChatActions, type ChatProps } from './chat/ChatView';
import { chatThreadsIn } from './agent-chat-threads';
import { agentThreads } from '../store/agent-threads';
import { projectChatQueue } from '../store/project-chat-send';
import { projectSetupWaits, setUpProject } from '../store/project-setup';
import { TerminalSelectionMenu, type TerminalLinkAction } from './TerminalSelectionMenu';
import { createResumeWithFlags } from './resume-with-flags';
import { setAgentExtraArgs } from '../store/agents';
import { createImageViewer } from './ImageViewer';
import { imageDestinationForTask } from './send-image-to-agent';
import { createMarkdownViewer } from './MarkdownViewerDialog';
import { errMessage, warn as logWarn } from '../lib/log';
import { copyPath, fileLinkMenu, withoutClickHints, type ChangesLink } from './file-link-menu';
import { linkedFile } from './chat/chat-markdown';
import { imageLinksInText, type LinkedImageSource } from './chat/LinkedImages';
import { linkedImagePaths, resolveLinkedFile } from '../lib/linked-files';
import { CopyIcon, SyncIcon } from './icons';
import type { ChangedFile } from '../ipc/types';
import { getTaskDiffBaseBranch } from '../lib/load-task-diff';
import { createChatFileLookup } from '../lib/chat-file-lookup';
import './AgentChatView.css';

// Reopening a pane reattaches to its agent, including a first prompt still in flight.
const initialPromptReceipts = new Map<string, Promise<void>>();

/** Most streaming patches keep the same items in the same order. Check raw IDs,
 *  then reconcile just the changes and reuse the store's array for the rest. */
function applyStreamPatch(agentId: string, patch: ChatStatePatch) {
  const current = store.agents[agentId]?.chatState;
  if (!current) return;
  const items = current.items;
  if (
    items.length !== patch.itemIds.length ||
    unwrap(items).some((item, index) => item.id !== patch.itemIds[index])
  )
    return applyChatStatePatch(current, patch);
  const changed = new Map(patch.items.map((item) => [item.id, item]));
  patch.itemIds.forEach((id, index) => {
    const item = changed.get(id);
    if (item) setStore('agents', agentId, 'chatState', 'items', index, reconcile(item));
  });
  return { ...patch.state, items };
}

function projectChatWelcome(task: Task) {
  if (!isKanbanAgentTaskId(task.id)) return undefined;
  const count = agentThreads(task.id).length;
  const invitation = projectChatInvitation(task.name);
  if (count)
    return {
      title: invitation.title,
      text: `I’m following ${count} open ${count === 1 ? 'task' : 'tasks'}. Ask for an update, add a follow-up or describe a new goal.`,
    };
  return {
    ...invitation,
    action: {
      label: 'Set up this project',
      // Not "until you confirm it": where created tasks start at once, a reply is a go-ahead too.
      hint: 'I read the repository, then propose a goal, rules, first tasks and schedules. Nothing starts before you answer.',
      disabled: projectSetupWaits(task.projectId),
      run: () => setUpProject(task.projectId),
    },
  };
}

export function AgentChatView(props: {
  task: Task;
  agentId: string;
  /** Every tiled task keeps its chat mounted, so only the focused pane may take focus. */
  active: boolean;
  /** Nobody sees this chat now; see ChatProps. */
  offScreen?: boolean;
  onReady?: (focus: () => void) => void;
  onReview?: (path?: string, line?: number) => void;
  onOpenTour?: () => void;
  /** The task's side panel; without one, files open in this task's canvas. */
  onOpenInSidePanel?: (relativePath: string) => void;
  /** The task's changed files, whose links offer their diff as the terminal's do. */
  changes?: ChangesLink;
  onCardsPlace?: (place: HTMLElement | undefined) => void;
}) {
  const provider = () => agentChatProvider(props.agentId);
  const agentName = () => (provider() === 'claude' ? 'Claude' : 'Codex');
  const sessionKey = () =>
    provider() === 'claude' ? ('claudeChatSessionId' as const) : ('codexChatThreadId' as const);
  // Each frame is reconciled into the store by item id, so the view keeps its DOM
  // (and every open disclosure) while only the changed items re-render. The store
  // is also where a remount picks the conversation back up.
  const state = () => store.agents[props.agentId]?.chatState;
  // Only a lost or failed connection offers Reconnect. A failed action, such as opening
  // a deleted file, leaves the chat working, so its error clears as the user moves on.
  const [connectError, setConnectError] = createSignal('');
  const [actionError, setActionError] = createSignal('');
  const disconnected = () => !!connectError() || state()?.status === 'closed';
  const chatError = () =>
    connectError() || state()?.error || (disconnected() ? 'Disconnected.' : '');
  let actions: ChatActions | undefined;
  let root: HTMLDivElement | undefined;
  let disposed = false;
  const [connecting, setConnecting] = createSignal<'starting' | 'sending-initial'>();
  const composerDisabled = () =>
    connecting() === 'starting' ||
    (connecting() === 'sending-initial' && state()?.status !== 'working') ||
    isLandedTaskState(props.task.landingState);
  const channel = new Channel<ChatStateMessage>();
  channel.onmessage = (message) => {
    if (disposed || !store.agents[props.agentId]) return;
    batch(() => {
      const next = isChatStatePatch(message) ? applyStreamPatch(props.agentId, message) : message;
      // A patch on a state this view no longer has: the backend's next full state repairs it.
      if (!next) return;
      if (next.printedPrUrl) noteAgentPrUrl(props.agentId, props.task.id, next.printedPrUrl);
      // A `!` command starts a conversation as surely as a message does.
      const firstPrompt = next.items.find((item) => item.kind === 'user' || item.kind === 'shell');
      if (
        next.threadId &&
        firstPrompt &&
        !props.task.chatSessions?.some(
          (session) => session.threadId === next.threadId && session.provider === provider(),
        )
      ) {
        setStore('tasks', props.task.id, 'chatSessions', [
          ...(props.task.chatSessions ?? []),
          {
            threadId: next.threadId,
            provider: provider() ?? 'codex',
            title:
              (firstPrompt.kind === 'shell'
                ? `!${firstPrompt.activity?.command ?? ''}`
                : firstPrompt.text
              ).slice(0, 100) || 'Image conversation',
            updatedAt: Date.now(),
          },
        ]);
        void saveState();
      }
      setStore('agents', props.agentId, 'chatState', reconcile(next));
      if (
        next.threadId &&
        next.threadId !== props.task[sessionKey()] &&
        (provider() === 'codex' || firstPrompt)
      ) {
        setStore('tasks', props.task.id, sessionKey(), next.threadId);
        void saveState();
      }
    });
  };
  async function connect(fresh = false, threadId?: string) {
    if (connecting()) return;
    if (
      fresh &&
      state()?.items.length &&
      !threadId &&
      !window.confirm(
        `Start a new ${agentName()} chat? You can reopen this conversation from the ⋯ menu.`,
      )
    )
      return;
    setConnecting('starting');
    setConnectError('');
    setActionError('');
    // What waits was not written for another conversation. The same one goes on with it, but
    // for commands: one may have run already, or would run long after the user asked for it.
    savedQueue()?.hold(!fresh);
    try {
      if (fresh) {
        await invoke(IPC.AgentChat, { action: 'stop', agentId: props.agentId });
        if (disposed) return;
        setStore('tasks', props.task.id, sessionKey(), threadId);
        const cleared = { status: 'starting', items: [], requests: [] } satisfies AgentChatState;
        setStore('agents', props.agentId, 'chatState', reconcile(cleared));
        // A new chat keeps the agent's generation, so forget the guidance the old one received.
        setStore('agents', props.agentId, 'canvasGuidanceGeneration', undefined);
        void saveState();
      }
      const agent = store.agents[props.agentId];
      if (!agent) return;
      // Project chat's front desk, else the model and level in the agent's args (the New task
      // picker writes them there): neither app-server nor the Claude SDK read those args, and a
      // resumed Codex thread reports the CLI's configured default, not what it last ran with.
      // Values the main process would reject are dropped so a custom agent's chat still starts.
      const frontDesk = frontDeskFor(props.task, agent.def);
      const ownModel = modelInArgs(agent.def.args);
      const ownEffort = effortInArgs(agent.def.args);
      const chatProvider = provider();
      const validEffort = chatProvider && isAskCodeEffort(chatProvider, ownEffort);
      const result = await invoke<{ canvasTools?: boolean } | undefined>(IPC.AgentChat, {
        action: 'start',
        provider: provider(),
        agentId: props.agentId,
        taskId: props.task.id,
        command: agent.def.command,
        cwd: props.task.worktreePath,
        envFile: store.agentEnvFiles[agent.def.id],
        projectId: props.task.projectId,
        threadId: props.task[sessionKey()],
        skipPermissions: props.task.skipPermissions,
        permissionMode: props.task.chatPermissionMode,
        model: frontDesk?.model || (isChatModelId(ownModel) ? ownModel : undefined),
        effort: frontDesk?.effort || (validEffort ? ownEffort : undefined),
        // Flags such as --chrome from "Resume with flags…"; Codex's app-server takes none.
        extraArgs: provider() === 'claude' ? agent.def.extra_args : undefined,
        extraFolders: props.task.extraFolders,
        autoReview: props.task.codexAutoReview,
        channelId: channel.id,
        // As for the terminal: lists the tools; each consult checks the setting when it starts.
        consultTools: store.consultEnabled || isKanbanAgentTaskId(props.task.id),
      });
      if (disposed || !store.agents[props.agentId]) return;
      setStore('agents', props.agentId, 'canvasTools', result?.canvasTools === true);
      // Chat tasks have no terminal composer to deliver the queued first prompt.
      // Start the chat before sending so the backend has a session to receive it.
      const initialPrompt = !fresh ? props.task.initialPrompt : undefined;
      const draft = props.task.promptDraft?.trim();
      const agentId = props.agentId;
      let receipt = initialPromptReceipts.get(agentId);
      if (initialPrompt && (receipt || !draft || draft === initialPrompt.trim())) {
        setConnecting('sending-initial');
        try {
          if (!receipt) {
            if (draft) setTaskPromptDraft(props.task.id, '');
            receipt = sendPrompt(props.task.id, agentId, initialPrompt).finally(() => {
              initialPromptReceipts.delete(agentId);
            });
            initialPromptReceipts.set(agentId, receipt);
          }
          await receipt;
        } catch (error) {
          // Keep the queue for a manual reconnect, and surface the text in an
          // empty composer so a failed first send can also be retried by hand.
          if (!disposed && store.tasks[props.task.id] && !props.task.promptDraft?.trim())
            setTaskPromptDraft(props.task.id, initialPrompt);
          throw error;
        }
      }
    } catch (error) {
      if (!disposed) setConnectError(errMessage(error));
    } finally {
      setConnecting(undefined);
    }
  }
  // Flags only apply when the CLI starts, so restart the session on the same thread.
  const resumeWithFlags = createResumeWithFlags(
    () => props.agentId,
    (agentId, flags) => {
      setAgentExtraArgs(agentId, flags);
      void saveState();
      void connect(true, state()?.threadId ?? props.task[sessionKey()]);
    },
  );
  const paneActions = (): TerminalLinkAction[] =>
    provider() === 'claude'
      ? [
          {
            label: 'Resume with flags…',
            icon: () => <SyncIcon size={14} />,
            title: 'Restart this chat and continue its conversation with extra CLI flags.',
            disabled: !!connecting(),
            run: resumeWithFlags.open,
          },
        ]
      : [];
  const [menu, setMenu] = createSignal<{
    x: number;
    y: number;
    text: string;
    linkActions?: TerminalLinkAction[];
  }>();
  /** What a right-clicked file link offers: the same places as the terminal's link menu. */
  function fileActions(cited: string): TerminalLinkAction[] {
    const root = props.task.worktreePath;
    const filePath = resolveLinkedFile(cited, root);
    if (!filePath)
      return [
        { label: 'Copy path', icon: () => <CopyIcon size={14} />, run: () => copyPath(cited) },
      ];
    const { actions } = fileLinkMenu(filePath, terminalLinkLine(cited), {
      worktreePath: root,
      taskId: props.task.id,
      openDialog: markdownViewer.show,
      openInSidePanel: props.onOpenInSidePanel ?? openInCanvas,
      changes: props.changes,
      openImage,
    });
    // Chat links ignore Cmd/Ctrl, so the terminal's shortcut hints don't apply.
    return withoutClickHints(actions);
  }
  /** The file a right-clicked chat link names, or undefined off a file link. */
  function fileLinkAt(target: Element): string | undefined {
    const href = target.closest('a')?.getAttribute('href');
    try {
      return href ? linkedFile(href) : undefined;
    } catch (error) {
      // A malformed escape in an agent's link: offer the ordinary menu instead.
      logWarn('chat.links', 'Could not read a link target', { error: errMessage(error) });
      return undefined;
    }
  }
  function openMenu(event: MouseEvent) {
    const target = event.target as Element;
    // Text fields keep the platform's own editing menu.
    if (target.closest('textarea, input, [contenteditable="true"]')) return;
    const file = fileLinkAt(target);
    if (file) {
      event.preventDefault();
      setMenu({ x: event.clientX, y: event.clientY, text: '', linkActions: fileActions(file) });
      return;
    }
    const text = window.getSelection()?.toString() ?? '';
    if (!text && !paneActions().length) return;
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, text });
  }
  async function selectPermissionMode(mode: ChatPermissionMode) {
    setActionError('');
    try {
      await invoke(IPC.AgentChat, {
        action: 'setPermissionMode',
        agentId: props.agentId,
        permissionMode: mode,
      });
      // Remember it for this task, so the next session starts the way it ended.
      setStore('tasks', props.task.id, 'chatPermissionMode', mode);
      void saveState();
    } catch (error) {
      setActionError(errMessage(error));
      throw error;
    }
  }
  function askSideQuestion(question: string, history: SideExchange[]) {
    return invoke<string>(IPC.AgentChat, {
      action: 'sideQuestion',
      agentId: props.agentId,
      question,
      history,
    });
  }
  async function runShell(command: string) {
    await invoke(IPC.AgentChat, { action: 'shell', agentId: props.agentId, command });
  }
  const windowsWorktree = () => /^(?:[a-z]:[\\/]|\\\\)/i.test(props.task.worktreePath);
  function relativePath(path: string): string {
    const root = props.task.worktreePath;
    if (windowsWorktree()) {
      const normalized = path.replaceAll('\\', '/');
      const prefix = root.replaceAll('\\', '/').replace(/\/$/, '') + '/';
      return normalized.toLowerCase().startsWith(prefix.toLowerCase())
        ? normalized.slice(prefix.length)
        : normalized;
    }
    const prefix = root.endsWith('/') ? root : root + '/';
    return path.startsWith(prefix) ? path.slice(prefix.length) : path;
  }
  let fileOpenRequest = 0;
  const imageViewer = createImageViewer();
  const openImage = (path: string) => {
    // Read from the text, as a long chat has only the entries the reader looked for in the page.
    const images = (state()?.items ?? []).flatMap((item) =>
      item.kind === 'assistant' || item.kind === 'thinking'
        ? imageLinksInText(item.text, files)
        : [],
    );
    imageViewer.show(
      path,
      imageDestinationForTask(props.task.id, props.agentId),
      linkedImagePaths(images, props.task.worktreePath),
    );
  };
  const markdownViewer = createMarkdownViewer(() => props.task.id);
  function openInCanvas(relative: string) {
    const taskId = props.task.id;
    openCanvasDocument(taskId, relative);
    // The enclosing agent pane selects itself as this click bubbles. Reveal
    // the destination afterwards, so a wide task cannot hide it off-screen.
    queueMicrotask(() => {
      if (!disposed && store.activeTaskId === taskId) setTaskFocusedPanel(taskId, 'canvas');
    });
  }
  /** With document workspaces on, Markdown and HTML open there, as the Links card's do. */
  function asDocument(path: string): boolean {
    // A hidden agent already works in a document project; its links stay in place.
    return (
      store.documentWorkspacesEnabled &&
      isEditableDocumentPath(path) &&
      !isHiddenAgentTaskId(props.task.id)
    );
  }
  async function isMissing(path: string): Promise<boolean> {
    const file = resolveLinkedFile(path, props.task.worktreePath);
    return (
      !!file && !(await invoke<boolean>(IPC.CheckPathExists, { path: file }).catch(() => true))
    );
  }
  function reviewFile(path?: string) {
    props.onReview?.(path ? relativePath(path) : undefined);
  }
  const files = createChatFileLookup(() => props.task);
  const linkedImages: LinkedImageSource = {
    locate: async (link) => {
      const filePath = resolveLinkedFile(link, props.task.worktreePath);
      if (!filePath) return undefined;
      return (await invoke<boolean>(IPC.ImageFileExists, { filePath })) ? filePath : undefined;
    },
    read: (filePath) => invoke<string>(IPC.ReadImageFile, { filePath }),
  };
  const callbacks: Pick<
    ChatProps,
    | 'onDraft'
    | 'onSubmit'
    | 'onSend'
    | 'onStop'
    | 'onRespond'
    | 'onActions'
    | 'onSelectModel'
    | 'onReloadModels'
    | 'onOpenFile'
    | 'onListFiles'
    | 'dropPathFor'
  > = {
    onListFiles: () =>
      invoke<string[]>(IPC.ListDocumentFiles, { projectRoot: props.task.worktreePath }),
    dropPathFor: (file) => {
      const path = window.electron.getPathForFile?.(file) ?? '';
      return path ? relativePath(path) : undefined;
    },
    onOpenFile: async (path) => {
      const request = ++fileOpenRequest;
      // Cleared once a file opens, not on the click, so a repeated failure does not flicker.
      const opened = () => {
        if (request === fileOpenRequest) setActionError('');
      };
      const failed = (error: unknown) => setActionError(errMessage(error));
      const relative = relativePath(terminalLinkFilePath(path)).replace(/^\.\//, '');
      const line = terminalLinkLine(path);
      const editorCommand = store.editorCommand.trim();
      const absolute = /^(?:\/|[a-z]:[\\/])/i.test(relative);
      // An edit that only adds lines may be about to create the file it names.
      const mayBeNew = state()?.requests.some((waiting) =>
        waiting.diffs?.some((diff) => diff.path === path && !diff.removed),
      );
      if (mayBeNew && (await isMissing(path))) {
        if (!disposed && request === fileOpenRequest)
          setActionError(
            `${relative} does not exist yet. The edit waiting for approval would create it.`,
          );
        return;
      }
      if (disposed || request !== fileOpenRequest) return;
      const docFile = asDocument(relative) && resolveLinkedFile(path, props.task.worktreePath);
      // Opening as a document only reads a copy, so a file outside the worktree may open too.
      if (docFile) {
        editAsDocument(docFile, props.task.id);
        opened();
      } else if (isMarkdownPath(relative) && !absolute && !relative.split('/').includes('..')) {
        openInCanvas(relative);
        opened();
      }
      // Showing an image runs nothing, so one outside the worktree may open too.
      else if (isImagePath(relative)) {
        const file = resolveLinkedFile(path, props.task.worktreePath);
        if (file) {
          openImage(file);
          opened();
        }
      }
      // Outside the worktree (a dropped download, say) the editor channel refuses the
      // path, and opening it with its default app would run whatever an agent cites.
      else if (absolute) {
        await revealItemInDir(relative).then(opened, failed);
      } else {
        if (
          line &&
          !editorCommand &&
          props.onReview &&
          !isLandedTaskState(props.task.landingState)
        ) {
          // A citation refers to the worktree even while the changes panel shows an older commit.
          const files = await invoke<ChangedFile[]>(IPC.GetChangedFiles, {
            worktreePath: props.task.worktreePath,
            baseBranch: getTaskDiffBaseBranch(props.task.gitIsolation, props.task.baseBranch),
          }).catch(() => []);
          if (disposed || request !== fileOpenRequest) return;
          const current = files.filter((file) => file.status !== 'D');
          let match = current.find((file) => file.path === relative);
          if (!match && windowsWorktree()) {
            const folded = relative.toLowerCase();
            const candidates = current.filter((file) => file.path.toLowerCase() === folded);
            if (candidates.length === 1) match = candidates[0];
          }
          if (match) {
            props.onReview(match.path, line);
            opened();
            return;
          }
        }
        await openFileInEditor(props.task.worktreePath, relative, { line, editorCommand }).then(
          opened,
          failed,
        );
      }
    },
    onSelectModel: (model, reasoningEffort) =>
      invoke(IPC.AgentChat, {
        action: 'selectModel',
        agentId: props.agentId,
        model,
        reasoningEffort,
      }),
    onReloadModels: () => invoke(IPC.AgentChat, { action: 'models', agentId: props.agentId }),
    onDraft: (text) => setTaskPromptDraft(props.task.id, text),
    onSubmit: () => setActionError(''),
    onSend: async (text, images) => {
      await sendPrompt(props.task.id, props.agentId, text, { images });
      // Left unsent in the terminal, this child update moved here as the composer's draft.
      const update = props.task.pastedChildUpdate;
      if (update && update.text.trim() === text.trim()) settleChildUpdate(props.task.id, update);
      // A delivered prompt proves the chat is connected, as after a failed first prompt.
      setConnectError('');
      if (props.task.initialPrompt) clearInitialPrompt(props.task.id);
      // Sent by hand from the composer: "remember that…" also saves a note.
      void rememberFromPrompt(props.task.id, text);
    },
    onStop: () => invoke(IPC.AgentChat, { action: 'interrupt', agentId: props.agentId }),
    onRespond: (request, reply) => {
      setActionError('');
      return invoke(IPC.AgentChat, {
        action: 'respond',
        agentId: props.agentId,
        requestId: request.id,
        ...reply,
      });
    },
    onActions: (next) => {
      actions = next;
    },
  };
  // The composer mounts with the chat's first state and is disabled while connecting; a
  // chat that was just opened is asked for focus before that.
  const focusComposer = createFocusWhenReady(
    () => !!state() && !composerDisabled(),
    () => {
      if (!actions?.focusRequest()) actions?.focus();
    },
  );
  onMount(() => {
    props.onReady?.(() => focusUnlessBusy());
    const focusKey = `${props.task.id}:prompt`;
    const actionKey = `${props.task.id}:send-prompt`;
    // Chat mode hides the prompt row, so reaching it lands on this pane, where a pending
    // request answers first unless the composer holds unsent text.
    const focus = () => {
      if (!actions?.focusRequest()) focusComposer();
    };
    const send = () => actions?.send();
    registerFocusFn(focusKey, focus);
    registerAction(actionKey, send);
    onCleanup(() => {
      unregisterFocusFn(focusKey, focus);
      unregisterAction(actionKey, send);
    });
    void connect();
  });
  onCleanup(() => {
    disposed = true;
    channel.dispose();
  });
  const history = () =>
    [...(props.task.chatSessions ?? [])]
      .filter(
        (session) => session.provider === provider() && session.threadId !== state()?.threadId,
      )
      .reverse()
      .map((session) => ({
        title: session.title,
        open: () => void connect(true, session.threadId),
      }));
  function hasSelection() {
    const selection = window.getSelection();
    return !!selection && !selection.isCollapsed && !!root?.contains(selection.anchorNode);
  }
  /** Any click in the pane re-focuses it, which lands on a pending request, the way a
   *  terminal shows the agent's prompt, or else on the composer, which also wins while it
   *  holds an unsent draft. Leave focus where the user put it inside the chat (the search,
   *  a button, but not one of the host's cards) and leave a text selection alone, since
   *  focusing the composer would drop it before it is copied. */
  function focusUnlessBusy(clickedRequest?: Element | null) {
    const focused = document.activeElement;
    const inChat = root?.contains(focused) && !focused?.closest('.chat-cards');
    if (focused && focused !== document.body && inChat) return;
    // The agent is blocked on the answer, and copy-on-select copied the selection on mouseup.
    if (actions?.focusRequest(clickedRequest)) return;
    if (hasSelection()) return;
    actions?.focus();
  }
  /** The answer or side question the user was typing in before the click. Sent from elsewhere,
   *  what they type next would approve a request or message the agent. Finding the unsent
   *  text is not enough: the composer may hold a draft too, and then the last one used wins. */
  let typedIn: HTMLInputElement | HTMLTextAreaElement | undefined;
  /** Runs before the pane's own pointerdown focus. With focus on the page, as after selecting
   *  text, the field from the click before still counts. */
  function rememberField() {
    const focused = document.activeElement;
    if (focused === document.body) return;
    const isField = focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement;
    typedIn =
      isField && root?.contains(focused) && focused.closest('.chat-request, .chat-aside')
        ? focused
        : undefined;
  }
  function fieldForClick(target: Element | null, request: Element | null | undefined) {
    const aside = target?.closest('.chat-aside');
    if (aside) return aside.querySelector('textarea');
    // A click on a request is about that request, not a side question or another one.
    if (!typedIn?.value.trim() || (request && !request.contains(typedIn))) return null;
    return typedIn;
  }
  /** The pane also focuses on pointerdown, but the browser's mousedown then moves focus off
   *  plain text to the page. Waits for the click to finish: Chromium clears a selection that
   *  was clicked on only afterwards, and what the click opened may have taken the keyboard. */
  function focusAfterClick(event: MouseEvent) {
    const target = event.target instanceof Element ? event.target : null;
    // The host's cards behave as they do outside the chat.
    if (target?.closest('.chat-cards')) return;
    const request = target?.closest('.chat-request');
    const field = fieldForClick(target, request);
    setTimeout(() => {
      // Focus in a text field, a request's included, would drop the selection.
      if (!root || !document.activeElement?.contains(root) || hasSelection()) return;
      field?.focus();
      // Also covers a field that is gone or disabled by now.
      focusUnlessBusy(request);
    });
  }
  // Project chat's messages wait with the project, so none is lost with this view or the app.
  const savedQueue = createMemo(() =>
    isKanbanAgentTaskId(props.task.id) ? projectChatQueue(props.task.projectId) : undefined,
  );
  let composerBusy = false;
  function reportComposerBusy(busy: boolean) {
    composerBusy = busy;
    setTaskPromptDraftActive(props.task.id, busy);
  }
  createEffect(() => {
    const prefill = props.task.prefillPrompt;
    if (prefill !== undefined) {
      setTaskPromptDraft(props.task.id, prefill);
      clearPrefillPrompt(props.task.id);
      // Clear any terminal prefill hold without releasing the native composer's
      // attachments or queued messages when the user clears the prefilled text.
      if (!composerBusy) setTaskPromptDraftActive(props.task.id, false);
    }
  });
  return (
    <div
      ref={root}
      class="codex-chat"
      role="region"
      aria-label={`${agentName()} conversation`}
      onContextMenu={openMenu}
      // Native: delegated events would also arrive from this view's dialogs and menus,
      // which are elsewhere in the document.
      on:pointerdown={rememberField}
      on:click={focusAfterClick}
    >
      <Show when={state()?.permissionNote}>
        <p class="codex-chat-note">{state()?.permissionNote}</p>
      </Show>
      <Show when={state()?.flagsNote}>
        <p class="codex-chat-note">{state()?.flagsNote}</p>
      </Show>
      <div class="codex-chat-island">
        <Show when={state()}>
          {(current) => (
            <ChatView
              {...callbacks}
              files={files}
              linkedImages={linkedImages}
              offScreen={props.offScreen}
              hideToolbar
              empty={projectChatWelcome(props.task)}
              onNewChat={() => void connect(true)}
              history={history()}
              onReview={props.onReview ? reviewFile : undefined}
              // The published tour is runtime state; after a restart there is none to open.
              onOpenTour={props.task.agentTour ? props.onOpenTour : undefined}
              onCardsPlace={props.onCardsPlace}
              threadsIn={(items) => chatThreadsIn(props.task.id, items)}
              // Tool calls are how the agent got there; most readers want the outcome.
              quiet={!store.showChatToolCalls}
              onQuiet={(quiet) => setShowChatToolCalls(!quiet)}
              permissionMode={current().permissionMode ?? props.task.chatPermissionMode}
              permissionsDisabled={props.task.skipPermissions}
              onPermissionMode={provider() === 'claude' ? selectPermissionMode : undefined}
              onShell={runShell}
              onSideQuestion={provider() === 'claude' ? askSideQuestion : undefined}
              agentName={agentName()}
              state={current()}
              memoryScope={props.task}
              draft={props.task.promptDraft ?? ''}
              savedQueue={savedQueue()}
              onComposerBusy={savedQueue() ? reportComposerBusy : undefined}
              disabled={composerDisabled()}
              // Only a focused panel with something to answer may take the keyboard;
              // every tiled task keeps its chat mounted.
              active={current().requests.length > 0 && props.active}
            />
          )}
        </Show>
      </div>
      <Show when={actionError() || chatError()}>
        <div role="alert" class="codex-chat-error">
          <Show when={actionError()}>
            <div>{actionError()}</div>
          </Show>
          {chatError()}
          <Show when={disconnected()}>
            <div class="codex-chat-reconnect">
              <button
                class="btn-with-icon"
                disabled={!!connecting()}
                onClick={() => void connect()}
              >
                <SyncIcon size={12} />
                Reconnect
              </button>
              <p>
                If sign-in is needed, use {agentName()}’s login flow in Terminal, then reconnect.
              </p>
            </div>
          </Show>
        </div>
      </Show>
      {imageViewer.view()}
      {markdownViewer.view()}
      <Show when={menu()}>
        {(at) => (
          <TerminalSelectionMenu
            x={at().x}
            y={at().y}
            text={at().text}
            label="Chat actions"
            recipients={[]}
            actions={at().linkActions}
            paneActions={at().linkActions ? undefined : paneActions()}
            onClose={(restoreFocus) => {
              setMenu(undefined);
              if (restoreFocus !== false) focusUnlessBusy();
            }}
          />
        )}
      </Show>
      <resumeWithFlags.Dialog />
    </div>
  );
}
