import { Show, createContext, createResource, createSignal, useContext, type JSX } from 'solid-js';
import { IPC } from '../../../electron/ipc/channels';
import { isImagePath } from '../../../electron/shared/image-file';
import { invoke } from '../../lib/ipc';
import { fileLinkKind } from '../../lib/file-kind';
import { resolveLinkedFile } from '../../lib/linked-files';
import { errMessage, warn as logWarn } from '../../lib/log';
import { terminalLinkLine } from '../../lib/terminalLinks';
import { showNotification, store } from '../../store/store';
import { createCardMenu } from '../board/card-menu';
import type { MenuAction } from '../chat/MoreMenu';
import {
  copyPath,
  fileLinkMenu,
  worktreeRelativePath,
  type FileLinkContext,
} from '../file-link-menu';
import { CopyIcon, ExternalLinkIcon } from '../icons';
import { createImageViewer } from '../ImageViewer';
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
  openImage?: (filePath: string) => void;
  /** Absent outside a task, such as the settings preview: links stay plain text there. */
  menu?: (target: CardLinkTarget) => LinkMenu;
  showMenu?: (event: MouseEvent, label: string, actions: MenuAction[]) => void;
}

const CardLinks = createContext<CardLinksContext>({});

/** A web link: only http(s), which is all main opens. */
export function cardItemUrl(text: string): string | undefined {
  return /^https?:\/\/\S+$/.test(text) ? text : undefined;
}

function openUrl(url: string): void {
  invoke(IPC.ShellOpenExternal, { url }).catch((error: unknown) =>
    showNotification(`Could not open ${url}: ${errMessage(error)}`),
  );
}

function copyLink(url: string): void {
  navigator.clipboard
    .writeText(url)
    .then(() => showNotification('Link copied to clipboard'))
    .catch((error: unknown) => showNotification(`Could not copy the link: ${errMessage(error)}`));
}

/**
 * Whether one click may open a file: in the app's own viewers, or the editor.
 * Card items can come from an agent, and the default app would run an installer
 * or script the executable list doesn't know; those open from the menu only.
 */
function opensInPlace(filePath: string): boolean {
  const kind = fileLinkKind(filePath);
  if (kind === 'markdown') return true;
  if (kind === 'binary') return isImagePath(filePath);
  return kind === 'text' && !!store.editorCommand && /^~?\//.test(filePath);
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
  places?: CardLinkPlaces;
  /** Runs as a link opens: a popover closes, so its Escape and outside-click don't fight the viewer's. */
  onOpen?: () => void;
  children: JSX.Element;
}) {
  const images = createImageViewer();
  const markdown = createMarkdownViewer();
  // The changed-files list's right-click menu, with a terminal link's entries.
  const [shownMenu, setShownMenu] = createSignal<{ label: string; actions: MenuAction[] }>();
  const linkMenu = createCardMenu({
    label: () => shownMenu()?.label ?? '',
    items: () => shownMenu()?.actions ?? [],
  });
  const opened = () => props.onOpen?.();
  const withOpen = (open: (() => void) | undefined) => open && thenRun(opened, open);
  const menu = (target: CardLinkTarget): LinkMenu => {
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
      openDialog: markdown.show,
      openImage: images.show,
      changes: props.places?.changes,
      openInSidePanel: props.places?.openInSidePanel,
    });
    const relative = props.root ? worktreeRelativePath(props.root, filePath) : undefined;
    // A changed file opens its diff, as a terminal link does; an image still opens in the viewer.
    const showsDiff =
      !!relative && fileLinkKind(filePath) !== 'binary' && !!props.places?.changes?.has(relative);
    return {
      open: showsDiff || opensInPlace(filePath) ? withOpen(links.open) : undefined,
      actions: asMenuActions(links.actions, opened),
    };
  };
  return (
    <CardLinks.Provider
      value={{
        // A getter, so a task whose worktree moves reads the new one.
        get root() {
          return props.root;
        },
        openImage: (filePath) => {
          opened();
          images.show(filePath);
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
export function CardLink(props: { target: CardLinkTarget; class?: string; children: JSX.Element }) {
  const links = useContext(CardLinks);
  const label = () => ('url' in props.target ? props.target.url : props.target.file);
  return (
    <Show when={links.menu} fallback={<span class={props.class}>{props.children}</span>}>
      {(menu) => (
        <button
          type="button"
          class={`slot-item-link ${props.class ?? ''}`}
          title={label()}
          onClick={(event) => {
            // A link one click mustn't open shows its menu instead, never nothing.
            const { open, actions } = menu()(props.target);
            if (open) open();
            else links.showMenu?.(event, label(), actions);
          }}
          onContextMenu={(event) => links.showMenu?.(event, label(), menu()(props.target).actions)}
        >
          {props.children}
        </button>
      )}
    </Show>
  );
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
export function CardImagePreview(props: { path: string }) {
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
          if (target) links.openImage?.(target);
        }}
        onContextMenu={(event) => {
          const actions = links.menu?.({ file: props.path }).actions;
          if (actions) links.showMenu?.(event, props.path, actions);
        }}
      >
        <Show when={src.state === 'ready' && src()}>{(url) => <img src={url()} alt="" />}</Show>
      </button>
    </Show>
  );
}
