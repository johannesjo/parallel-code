import { Match, Switch, createSignal, onCleanup, onMount } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { errMessage } from '../lib/log';
import { createRateLimit } from '../viz/action-gate';
import { readPageHover, readPageSelection, type PageSelection } from './page-selection';

/** Electron wraps every IPC rejection in this; the reason after it is what users need. */
const REMOTE_ERROR_PREFIX = /^Error invoking remote method '[^']+': (?:Error: )?/;

/**
 * Far above what the page's bridge sends (a selection report per 150ms and a hover
 * report per 50ms at most), and far below what stalls the app if a hostile page floods it.
 */
const MESSAGES_PER_SECOND = 50;

type Loaded =
  | { status: 'loading' }
  | { status: 'ready'; url: string }
  | { status: 'error'; message: string };

interface SandboxedPageProps {
  filePath: string;
  /** Escape was pressed inside the page and the page did not keep it. */
  onEscape?: () => void;
  /** The page tried to load something its policy refused, such as internet content. */
  onBlocked?: () => void;
  /** Text was selected in the page (its box in the window), or the selection is gone (null). */
  onSelection?: (selection: PageSelection | null) => void;
  /** The pointer rests on a block of the page (its text and box), or left the blocks (null). */
  onHover?: (hover: PageSelection | null) => void;
}

/**
 * An HTML file shown as itself, scripts running, in a sandboxed frame that can
 * reach only the web files in the page's own folder. It loads once per mount;
 * remount it to show a changed file.
 */
export function SandboxedPage(props: SandboxedPageProps) {
  const [loaded, setLoaded] = createSignal<Loaded>({ status: 'loading' });
  const fileName = () => props.filePath.split(/[\\/]/).pop() ?? props.filePath;
  const url = () => {
    const state = loaded();
    return state.status === 'ready' ? state.url : undefined;
  };
  const failure = () => {
    const state = loaded();
    return state.status === 'error' ? state.message : undefined;
  };
  let frame: HTMLIFrameElement | undefined;

  onMount(() => {
    let current = true;
    onCleanup(() => (current = false));
    invoke<string>(IPC.OpenHtmlPage, { filePath: props.filePath }).then(
      (pageUrl) => current && setLoaded({ status: 'ready', url: pageUrl }),
      (err: unknown) => {
        if (!current) return;
        setLoaded({ status: 'error', message: errMessage(err).replace(REMOTE_ERROR_PREFIX, '') });
      },
    );
    const withinBudget = createRateLimit(MESSAGES_PER_SECOND, 1000);
    const onMessage = (event: MessageEvent) => {
      // Only the page's own frame is heard, and only the things its bridge says.
      if (!frame?.contentWindow || event.source !== frame.contentWindow) return;
      // A flood is dropped, not obeyed; Escape works again once it stops.
      if (!withinBudget()) return;
      const said: unknown = (event.data as { pcPage?: unknown } | null)?.pcPage;
      if (said === 'close') props.onEscape?.();
      else if (said === 'blocked') props.onBlocked?.();
      else if (said === 'selection' && props.onSelection) {
        const selection = readPageSelection(event.data, frame.getBoundingClientRect());
        if (selection !== undefined) props.onSelection(selection);
      } else if (said === 'hover' && props.onHover) {
        const hover = readPageHover(event.data, frame.getBoundingClientRect());
        if (hover !== undefined) props.onHover(hover);
      }
    };
    window.addEventListener('message', onMessage);
    onCleanup(() => window.removeEventListener('message', onMessage));
  });

  return (
    <Switch>
      <Match when={failure()}>
        {(message) => (
          <p class="html-page-error" role="alert">
            Could not show {fileName()}: {message()}
          </p>
        )}
      </Match>
      <Match when={url()}>
        {(src) => (
          <iframe
            ref={frame}
            class="html-page-frame"
            title={fileName()}
            src={src()}
            // No popups, downloads or top navigation. Same-origin keeps storage
            // and data files working: the origin is the page's own folder, never the app's.
            sandbox="allow-scripts allow-same-origin allow-forms"
          />
        )}
      </Match>
    </Switch>
  );
}
