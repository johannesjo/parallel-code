import '../documents.css';
import './doc-tour.css';
import { Show, createSignal, createUniqueId, type JSX } from 'solid-js';
import { Dialog } from '../../components/Dialog';
import { CloseIcon } from '../../components/icons';
import { TourFocusToggle } from '../../components/understanding/TourFocusToggle';
import { DocumentViewer } from '../DocumentViewer';
import { DocTourLayer } from './DocTourLayer';
import type { TaskDocTour } from './create-task-doc-tour';

interface TaskTourDialogProps {
  /** A plan or document tour, or an agent's tour on its own page: the page and the tour on it. */
  host: Pick<TaskDocTour, 'tour' | 'toured' | 'blocks' | 'scroller' | 'setScroller'>;
  /** Hands the notes to the task's agent, as a request that names the document; absent for a tour that takes no notes. */
  onImprove?: (request: string) => void;
  /** Shows the same tour as cards instead; absent where cards are not offered. */
  onCardView?: () => void;
  zIndex?: number;
  /** Folder the toured document's own images load from; absent where the page has none to load. */
  projectRoot?: string;
}

/**
 * A task's document or plan on its own, read-only, for its tour to play on.
 * Open for as long as the tour is: ending the tour closes it.
 */
export function TaskTourDialog(props: TaskTourDialogProps): JSX.Element {
  const titleId = createUniqueId();
  const [layerHost, setLayerHost] = createSignal<HTMLElement>();
  let page: HTMLDivElement | undefined;
  const tour = () => props.host.tour;
  const subject = () => props.host.toured()?.subject ?? '';
  // The task's prompt lies behind this view, so the view steps aside for it.
  // A document workspace knows which document is meant; a task's agent has to be told.
  function improve(brief: string): void {
    const request = `Document: ${subject()}\n\n${brief}`;
    tour().stop();
    props.onImprove?.(request);
  }

  return (
    <Dialog
      open={tour().active()}
      // Escape steps out as it does in the balloon: the pick, the notes, then the tour.
      onClose={() => tour().back()}
      // What the reader asked and noted goes with the tour; a stray click must not end it.
      closeOnBackdrop={false}
      zIndex={props.zIndex}
      width="min(960px, 94vw)"
      labelledBy={titleId}
      panelStyle={{
        height: '88vh',
        'max-height': '88vh',
        overflow: 'hidden',
        padding: '0',
        gap: '0',
      }}
    >
      <header class="task-tour-head">
        <span id={titleId} class="task-tour-title">
          Tour of {subject()}
        </span>
        <Show when={props.onCardView}>
          {(toCards) => <TourFocusToggle focus onToggle={toCards()} stage="the text" />}
        </Show>
        <button
          type="button"
          class="doc-tour-round is-quiet"
          aria-label="Close tour"
          title="Close tour"
          onClick={() => tour().stop()}
        >
          <CloseIcon size={12} />
        </button>
      </header>
      <div class="task-tour-page">
        <div class="docws-scroll" ref={props.host.setScroller}>
          <div class="docws-doc" ref={page}>
            <DocumentViewer
              blocks={props.host.blocks()}
              renderKey="task-tour"
              projectRoot={props.projectRoot}
              // A plan's subject may be only its file name, not a worktree path, so only documents load images.
              documentPath={props.host.toured()?.kind === 'document' ? subject() : undefined}
            />
          </div>
        </div>
      </div>
      {/* Inside the dialog, so its focus trap lets Tab reach the balloon. */}
      <div ref={setLayerHost} />
      <Show when={layerHost()}>
        {(mount) => (
          <DocTourLayer
            tour={tour()}
            scroller={props.host.scroller}
            blockElement={(index) =>
              page?.querySelector<HTMLElement>(`[data-block-index="${index}"]`) ?? null
            }
            onImprove={improve}
            mount={mount()}
          />
        )}
      </Show>
    </Dialog>
  );
}
