import { Show, createContext, createResource, createSignal, useContext, type JSX } from 'solid-js';
import { IPC } from '../../../electron/ipc/channels';
import { isImagePath } from '../../../electron/shared/image-file';
import { invoke } from '../../lib/ipc';
import { linkedImagePaths, resolveLinkedFile } from '../../lib/linked-files';
import { errMessage, warn as logWarn } from '../../lib/log';
import { formatRelativeAge } from '../../lib/relativeAge';
import { terminalLinkLine } from '../../lib/terminalLinks';
import { openCanvasBrowserAt, showNotification } from '../../store/store';
import { createCardMenu } from '../board/card-menu';
import type { MenuAction } from '../chat/MoreMenu';
import { copyPath, fileLinkMenu, withoutClickHints, type FileLinkContext } from '../file-link-menu';
import { CloseIcon, CopyIcon, ExternalLinkIcon, EyeIcon } from '../icons';
import { createImageViewer } from '../ImageViewer';
import { imageDestinationForTask } from '../send-image-to-agent';
import { createMarkdownViewer } from '../MarkdownViewerDialog';
import type { TerminalLinkAction } from '../TerminalSelectionMenu';

/** The task's changes dialog and side panel, where a link opens as its terminal link would. */
export type CardLinkPlaces = Pick<FileLinkContext, 'changes' | 'openInSidePanel'>;

/** What a card link points at: a web page, or a file as the item names it. */
export type CardLinkTarget = { url: string } | { file: string };

interface LinkMenu {
  open?: () => void;
  actions: MenuAction[];
}

interface CardLinksContext {
  /** Relative paths in card items are read from here: the task's worktree. */
  root?: string;
  openImage?: (filePath: string, files?: readonly string[]) => void;
  /** Absent outside a task, such as the settings preview: links stay plain text there. */
  menu?: (target: CardLinkTarget, files?: readonly string[]) => LinkMenu;
  showMenu?: (event: MouseEvent, label: string, actions: MenuAction[]) => void;
}

const CardLinks = createContext<CardLinksContext>({});

/** A web link: only http(s), which is all main opens. */
export function cardItemUrl(text: string): string | undefined {
  return /^https?:\/\/\S+$/.test(text) ? text : undefined;
}

function openUrl(url: string): void {
  invoke(IPC.ShellOpenExternal, { url }).catch((error: unknown) =>
    showNotification(`Could not open ${url}: ${errMessage(error)}`, { tone: 'error' }),
  );
}

function copyLink(url: string): void {
  navigator.clipboard
    .writeText(url)
    .then(() => showNotification('Link copied to clipboard'))
    .catch((error: unknown) =>
      showNotification(`Could not copy the link: ${errMessage(error)}`, { tone: 'error' }),
    );
}

/** Runs `first`, then `action`: a link closes the popover it sits in as it opens. */
function thenRun(first: () => void, action: () => void): () => void {
  return () => {
    first();
    action();
  };
}

/** The menu's actions run `then` too, so the popover a link sits in can close. */
function asMenuActions(actions: TerminalLinkAction[], then: () => void): MenuAction[] {
  return actions.map((action) => ({
    label: action.label,
    title: action.title,
    disabled: action.disabled,
    icon: action.icon?.(),
    run: thenRun(then, action.run),
  }));
}

/**
 * Lets card items open their links and show image previews, as the terminal's
 * links do. The viewers and menu live here, outside the popover, so a click in
 * them closing the popover can't take them with it.
 */
export function CardLinkHost(props: {
  root?: string;
  taskId?: string;
  places?: CardLinkPlaces;
  /** Runs as a link opens: a popover closes, so its Escape and outside-click don't fight the viewer's. */
  onOpen?: () => void;
  children: JSX.Element;
}) {
  const images = createImageViewer();
  const markdown = createMarkdownViewer(() => props.taskId);
  const openImage = (path: string, files: readonly string[] = []) =>
    images.show(
      path,
      props.taskId ? imageDestinationForTask(props.taskId) : undefined,
      linkedImagePaths(files, props.root),
    );
  // The changed-files list's right-click menu, with a terminal link's entries.
  const [shownMenu, setShownMenu] = createSignal<{ label: string; actions: MenuAction[] }>();
  const linkMenu = createCardMenu({
    label: () => shownMenu()?.label ?? '',
    items: () => shownMenu()?.actions ?? [],
  });
  const opened = () => props.onOpen?.();
  const withOpen = (open: (() => void) | undefined) => open && thenRun(opened, open);
  const menu = (target: CardLinkTarget, files?: readonly string[]): LinkMenu => {
    const taskId = props.taskId;
    if ('url' in target) {
      const { url } = target;
      return {
        open: withOpen(() => openUrl(url)),
        actions: asMenuActions(
          [
            {
              label: 'Open in browser',
              icon: () => <ExternalLinkIcon size={14} />,
              run: () => openUrl(url),
            },
            // The task's own browser, where a dev server's page can be picked from.
            ...(taskId
              ? [
                  {
                    label: 'Open in browser preview',
                    icon: () => <EyeIcon size={14} />,
                    run: () => openCanvasBrowserAt(taskId, url),
                  },
                ]
              : []),
            { label: 'Copy link', icon: () => <CopyIcon size={14} />, run: () => copyLink(url) },
          ],
          opened,
        ),
      };
    }
    const filePath = resolveLinkedFile(target.file, props.root);
    // Unresolvable (relative with no worktree, or a network path): the path can still be copied.
    if (!filePath)
      return {
        actions: [
          { label: 'Copy path', icon: <CopyIcon size={14} />, run: () => copyPath(target.file) },
        ],
      };
    // A key line (`path:42`) jumps there, as its terminal link does.
    const links = fileLinkMenu(filePath, terminalLinkLine(target.file), {
      worktreePath: props.root ?? '',
      taskId: props.taskId,
      openDialog: markdown.show,
      openImage: (path) => openImage(path, files),
      changes: props.places?.changes,
      openInSidePanel: props.places?.openInSidePanel,
    });
    return {
      open: withOpen(links.open),
      // Card links open on a plain click, so the terminal's Cmd/Ctrl+click hints don't apply.
      actions: asMenuActions(withoutClickHints(links.actions), opened),
    };
  };
  return (
    <CardLinks.Provider
      value={{
        // A getter, so a task whose worktree moves reads the new one.
        get root() {
          return props.root;
        },
        openImage: (filePath, files) => {
          opened();
          openImage(filePath, files);
        },
        menu,
        showMenu: (event, label, actions) => {
          setShownMenu({ label, actions });
          linkMenu.onContextMenu(event);
        },
      }}
    >
      {props.children}
      {images.view()}
      {markdown.view()}
      <linkMenu.Menu />
    </CardLinks.Provider>
  );
}

/**
 * Text that opens its link on click and offers the link's other actions on
 * right-click; plain text where the card has no task to open it in.
 */
export function CardLink(props: {
  target: CardLinkTarget;
  /** When the card picked the link up; the hover title says how long ago. */
  pickedUp?: number;
  class?: string;
  files?: readonly string[];
  /** Takes the item out of its card; offered last in the menu. */
  onRemove?: () => void;
  children: JSX.Element;
}) {
  const links = useContext(CardLinks);
  const label = () => ('url' in props.target ? props.target.url : props.target.file);
  return (
    <Show
      when={links.menu}
      fallback={
        <span class={props.class} title={label()}>
          {props.children}
        </span>
      }
    >
      {(menu) => (
        <button
          type="button"
          class={`slot-item-link ${props.class ?? ''}`}
          title={label()}
          // Set as the pointer arrives, so the age is current without a ticking clock.
          onMouseEnter={(event) => (event.currentTarget.title = linkTitle(label(), props.pickedUp))}
          // The terminal link's default action; a script with no editor has none, as there.
          onClick={() => menu()(props.target, props.files).open?.()}
          onContextMenu={(event) =>
            links.showMenu?.(
              event,
              label(),
              withRemove(menu()(props.target, props.files).actions, props.onRemove),
            )
          }
        >
          {props.children}
        </button>
      )}
    </Show>
  );
}

/** A link's menu, with Remove from card at the end where the item can be removed. */
function withRemove(actions: MenuAction[], remove: (() => void) | undefined): MenuAction[] {
  if (!remove) return actions;
  return [...actions, { label: 'Remove from card', icon: <CloseIcon size={14} />, run: remove }];
}

/**
 * Whether a listed file has gone since the card picked it up; false until
 * checked, and where it can't be checked, such as a card with no task.
 */
export function createFileMissing(file: () => string | undefined): () => boolean {
  const links = useContext(CardLinks);
  const path = () => {
    const listed = file();
    return listed && links.menu ? resolveLinkedFile(listed, links.root) : undefined;
  };
  // A check that fails says nothing either way: the row stays as it is.
  const [exists] = createResource(path, async (filePath) => {
    try {
      return await invoke<boolean>(IPC.CheckPathExists, { path: filePath });
    } catch {
      return true;
    }
  });
  return () => exists() === false;
}

/** The link, then how long ago it was picked up, where that is known. */
function linkTitle(label: string, pickedUp: number | undefined): string {
  if (pickedUp === undefined) return label;
  const age = formatRelativeAge(pickedUp, Date.now());
  return `${label}\nPicked up ${age === 'just now' ? age : `${age} ago`}`;
}

function readImage(filePath: string): Promise<string> {
  return invoke<string>(IPC.ReadImageFile, { filePath }).catch((error: unknown) => {
    // A path the agent named but never wrote is common; the row still shows it.
    logWarn('cards', 'No preview for a linked image', { error: errMessage(error) });
    throw error;
  });
}

/**
 * A small preview of the image a card item names; nothing for other files.
 * Its box holds its height while the image loads, so rows below don't jump;
 * an unreadable image drops the box and leaves the path.
 */
export function CardImagePreview(props: {
  path: string;
  files?: readonly string[];
  onRemove?: () => void;
}) {
  const links = useContext(CardLinks);
  const file = () =>
    isImagePath(props.path) ? resolveLinkedFile(props.path, links.root) : undefined;
  const [src] = createResource(file, readImage);
  // shortcut: each mount reads the whole image again — a thumbnail IPC if large screenshots lag
  return (
    <Show when={file() && src.state !== 'errored'}>
      <button
        type="button"
        class="slot-item-preview"
        title="Open image"
        disabled={!links.openImage || src.state !== 'ready'}
        onClick={() => {
          const target = file();
          if (target) links.openImage?.(target, props.files);
        }}
        onContextMenu={(event) => {
          const actions = links.menu?.({ file: props.path }, props.files).actions;
          if (actions) links.showMenu?.(event, props.path, withRemove(actions, props.onRemove));
        }}
      >
        <Show when={src.state === 'ready' && src()}>{(url) => <img src={url()} alt="" />}</Show>
      </button>
    </Show>
  );
}
