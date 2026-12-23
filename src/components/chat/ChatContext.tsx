import { For, Show, batch, createSignal } from 'solid-js';
import { validateChatImages, type ChatImage } from '../../../electron/shared/agent-chat-types';
import type { MarkupShape } from '../../lib/image-markup';
import { errMessage } from '../../lib/log';
import { commentsOf, markupFor } from '../../lib/marked-image';
import { MarkupDialog } from './MarkupDialog';

export async function readChatImages(files: File[]): Promise<ChatImage[]> {
  if (files.length > 4 || files.reduce((size, file) => size + file.size, 0) > 6 * 1024 * 1024)
    throw new Error('Attach up to four images, totaling less than 6 MB.');
  return validateChatImages(
    await Promise.all(
      files.map(async (file) => {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
          reader.readAsDataURL(file);
        });
        return {
          name: file.name,
          mediaType: file.type,
          data: dataUrl.slice(dataUrl.indexOf(',') + 1),
        };
      }),
    ),
  );
}

/** Files and images the next message carries. The worktree file search opens from
 *  the composer (typing `@`), not from a button; images arrive by paste or drop. */
export function ChatContext(props: {
  files: string[];
  images: ChatImage[];
  disabled: boolean;
  onFiles: (files: string[]) => void;
  onRemoveImage: (index: number) => void;
  onCommentImage: (image: ChatImage, shapes: MarkupShape[]) => Promise<void>;
}) {
  const [commenting, setCommenting] = createSignal<ChatImage>();
  const [commentError, setCommentError] = createSignal('');
  const [savingComments, setSavingComments] = createSignal(false);
  const closeComments = () =>
    batch(() => {
      setCommenting(undefined);
      setCommentError('');
    });
  const saveComments = (image: ChatImage, shapes: MarkupShape[]) => {
    // Drawing takes a moment on a large screenshot; a second Done must not redraw it.
    if (savingComments()) return;
    setSavingComments(true);
    props
      .onCommentImage(image, shapes)
      .then(closeComments)
      .catch((err: unknown) => setCommentError(errMessage(err)))
      .finally(() => setSavingComments(false));
  };
  return (
    <div class="chat-context">
      <div class="chat-context-chips">
        <For each={props.files}>
          {(file) => (
            <button
              disabled={props.disabled}
              title={`Remove ${file}`}
              onClick={() => props.onFiles(props.files.filter((entry) => entry !== file))}
            >
              {file} ×
            </button>
          )}
        </For>
        <For each={props.images}>
          {(image, index) => (
            <span class="chat-image-chip">
              <button
                disabled={props.disabled}
                title={`Comment on parts of ${image.name}`}
                onClick={() => {
                  setCommentError('');
                  setCommenting(image);
                }}
              >
                <img src={`data:${image.mediaType};base64,${image.data}`} alt="" />
                {image.name}
                <Show when={commentsOf(image).length}>
                  {(count) => (
                    <small>
                      · {count()} {count() === 1 ? 'comment' : 'comments'}
                    </small>
                  )}
                </Show>
              </button>
              <button
                disabled={props.disabled}
                aria-label={`Remove ${image.name}`}
                title={`Remove ${image.name}`}
                onClick={() => props.onRemoveImage(index())}
              >
                ×
              </button>
            </span>
          )}
        </For>
      </div>
      <Show when={commenting()}>
        {(image) => (
          <MarkupDialog
            image={markupFor(image())?.original ?? image()}
            initialShapes={markupFor(image())?.shapes ?? []}
            error={commentError()}
            saving={savingComments()}
            onSave={(shapes) => saveComments(image(), shapes)}
            onClose={closeComments}
          />
        )}
      </Show>
    </div>
  );
}
