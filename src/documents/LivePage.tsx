import { Show, createEffect, createSignal, on, onCleanup, untrack } from 'solid-js';
import { SandboxedPage } from '../components/SandboxedPage';
import type { PageSelection } from '../components/page-selection';
import '../components/html-page-viewer.css';

/**
 * A quick edit's copy reaches the original, which is what the page is served
 * from, on main's next sync poll (700ms); reloading sooner would show the old page.
 * shortcut: a fixed wait — serve the copy's content from the original's folder if it lags.
 */
const QUICK_EDIT_SYNC_MS = 900;

/** The files the page server serves. */
export const HTML_PAGE_PATH = /\.html?$/i;

/** Whether a page runs scripts, so only the real page shows what it builds. */
export function runsScripts(content: string | null | undefined): boolean {
  return !!content && /<script\b/i.test(content);
}

interface LivePageProps {
  /** The page's file on disk; for a quick edit, the original beside its own files. */
  filePath: string;
  /** The document's current text: a change reloads the page. */
  content: string;
  quickEdit: boolean;
  /** Hidden while a tour or review shows the text layer; unloaded meanwhile, so its scripts pause. */
  hidden: boolean;
  /** Text was selected in the page, or the selection is gone (null). */
  onSelection?: (selection: PageSelection | null) => void;
  /** The pointer rests on a block of the page, or left the blocks (null). */
  onHover?: (hover: PageSelection | null) => void;
}

/**
 * The page as a browser shows it, scripts running in the page viewer's
 * sandbox, for reading. A changed file reloads it.
 */
export function LivePage(props: LivePageProps) {
  // The first text is read once: later ones arrive through the effect below.
  const [shown, setShown] = createSignal(untrack(() => props.content));
  createEffect(
    on(
      () => props.content,
      (content) => {
        if (!props.quickEdit) return setShown(content);
        const timer = setTimeout(() => setShown(content), QUICK_EDIT_SYNC_MS);
        onCleanup(() => clearTimeout(timer));
      },
      { defer: true },
    ),
  );
  return (
    <div class="docws-live-page" classList={{ 'is-hidden': props.hidden }}>
      <Show when={!props.hidden && shown()} keyed>
        {(_content) => {
          // A reload or hiding takes the page's selection and hovered block with it;
          // their toolbar must not stay.
          onCleanup(() => {
            props.onSelection?.(null);
            props.onHover?.(null);
          });
          return (
            <SandboxedPage
              filePath={props.filePath}
              onSelection={(s) => props.onSelection?.(s)}
              onHover={(h) => props.onHover?.(h)}
            />
          );
        }}
      </Show>
    </div>
  );
}
