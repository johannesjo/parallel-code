import { For, Show, createResource, createSignal } from 'solid-js';
import { formatRelativeAge } from '../lib/relativeAge';
import { fetchTaskImages } from './api';
import { TaskImagePreview, TaskImageViewer } from './TaskImage';

/**
 * The newest images in the task folder, for any agent: screenshots in ignored
 * folders and images no link or diff names show up here too. A row expands
 * into a preview, as the diff's files do, so only the chosen image downloads.
 */
export function TaskImagesView(props: { taskId: string; reloadToken: number }) {
  const [openPath, setOpenPath] = createSignal<string>();
  const [viewedImage, setViewedImage] = createSignal<string>();
  const [images] = createResource(
    () => ({ taskId: props.taskId, token: props.reloadToken }),
    (source) => fetchTaskImages(source.taskId),
  );
  return (
    <div class="mobile-diff">
      <Show when={images.loading}>
        <p class="mobile-diff-status">Looking for images…</p>
      </Show>
      <Show when={images.error}>
        {(err) => (
          <div class="mobile-diff-status">
            <p>Could not list images.</p>
            <p class="mobile-diff-error">
              {err() instanceof Error ? err().message : String(err())}
            </p>
          </div>
        )}
      </Show>
      <Show when={images.state === 'ready' && images()?.length === 0}>
        <p class="mobile-diff-status">No images in this task's folder yet.</p>
      </Show>
      <ul class="mobile-diff-files">
        <For each={images.state === 'ready' ? images() : []}>
          {(image) => {
            const expanded = () => openPath() === image.path;
            return (
              <li class="mobile-diff-file">
                <button
                  class="mobile-diff-file-head"
                  aria-expanded={expanded()}
                  onClick={() => setOpenPath(expanded() ? undefined : image.path)}
                >
                  <span class="mobile-diff-path">{image.path}</span>
                  <span class="mobile-diff-stat">
                    {formatRelativeAge(image.modifiedAt, Date.now())}
                  </span>
                </button>
                <Show when={expanded()}>
                  <TaskImagePreview
                    taskId={props.taskId}
                    path={image.path}
                    onOpen={setViewedImage}
                  />
                </Show>
              </li>
            );
          }}
        </For>
      </ul>
      <Show when={viewedImage()}>
        {(path) => (
          <TaskImageViewer
            taskId={props.taskId}
            path={path()}
            onClose={() => setViewedImage(undefined)}
          />
        )}
      </Show>
    </div>
  );
}
