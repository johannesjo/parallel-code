import { Show, createResource, onCleanup, onMount } from 'solid-js';
import { fetchTaskImage } from './api';

/** Rejections cross the fetch boundary, so the reason is not guaranteed to be an Error. */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function loadImage(source: { taskId: string; path: string }): Promise<string> {
  return fetchTaskImage(source.taskId, source.path);
}

/** A changed image from the task folder, in place of its binary diff; tapping it opens it full screen. */
export function TaskImagePreview(props: {
  taskId: string;
  path: string;
  onOpen: (path: string) => void;
}) {
  // shortcut: the full-screen view fetches the image again — share the data URL if phones lag.
  const [src] = createResource(() => ({ taskId: props.taskId, path: props.path }), loadImage);
  return (
    <div class="mobile-image-preview">
      <Show when={src.loading}>
        <p class="mobile-image-status">Loading image…</p>
      </Show>
      <Show when={src.error}>
        {(err) => <p class="mobile-image-status">Could not show image: {errorMessage(err())}</p>}
      </Show>
      <Show when={src.state === 'ready' && src()}>
        {(url) => (
          <button
            type="button"
            class="mobile-image-button"
            aria-label={`View ${props.path} full screen`}
            onClick={() => props.onOpen(props.path)}
          >
            <img src={url()} alt={props.path} />
          </button>
        )}
      </Show>
    </div>
  );
}

/** A task image over the whole screen; the page's own pinch zoom enlarges it. */
export function TaskImageViewer(props: { taskId: string; path: string; onClose: () => void }) {
  const [src] = createResource(() => ({ taskId: props.taskId, path: props.path }), loadImage);
  // The back gesture closes the image rather than leaving the task: the viewer
  // holds a history entry of its own, and every way of closing pops it.
  const close = () => window.history.back();
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') close();
  };
  const onPop = () => props.onClose();
  onMount(() => {
    window.history.pushState({ imageViewer: true }, '');
    window.addEventListener('popstate', onPop);
    document.addEventListener('keydown', onKey);
  });
  onCleanup(() => {
    window.removeEventListener('popstate', onPop);
    document.removeEventListener('keydown', onKey);
  });
  return (
    <div class="mobile-image-viewer" role="dialog" aria-modal="true" aria-label={props.path}>
      <div class="mobile-image-viewer-head">
        <span class="mobile-image-viewer-name">{props.path}</span>
        <button type="button" class="mobile-button" onClick={close}>
          Close
        </button>
      </div>
      <div class="mobile-image-viewer-body">
        <Show when={src.loading}>
          <p class="mobile-image-status">Loading image…</p>
        </Show>
        <Show when={src.error}>
          {(err) => <p class="mobile-image-status">Could not show image: {errorMessage(err())}</p>}
        </Show>
        <Show when={src.state === 'ready' && src()}>{(url) => <img src={url()} alt="" />}</Show>
      </div>
    </div>
  );
}
