import { Show, createResource } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { errMessage } from '../lib/log';
import { sf } from '../lib/fontScale';
import { theme } from '../lib/theme';
import { REMOTE_ERROR_PREFIX } from './ImageViewer';

/** Height reserved while the image loads, so the files below don't jump. */
const PREVIEW_HEIGHT = 320;

/**
 * A changed image as it is in the worktree now, in place of its binary diff.
 * Clicking it opens the full-window image viewer.
 */
export function DiffImagePreview(props: { filePath: string; onOpen: (filePath: string) => void }) {
  // shortcut: shows only the new version — read the base blob over git for before/after if wanted.
  // shortcut: every expanded image is read in full — load near the viewport if many large ones lag.
  const [src] = createResource(
    () => props.filePath,
    (filePath) => invoke<string>(IPC.ReadImageFile, { filePath }),
  );
  return (
    <div
      style={{
        display: 'flex',
        'justify-content': 'center',
        'align-items': 'center',
        'min-height': `${PREVIEW_HEIGHT}px`,
        padding: '16px',
        color: theme.fgMuted,
        'font-size': sf(13),
      }}
    >
      <Show when={src.loading}>Loading image…</Show>
      <Show when={src.state === 'errored'}>
        Could not show image: {errMessage(src.error).replace(REMOTE_ERROR_PREFIX, '')}
      </Show>
      <Show when={src.state === 'ready' && src()}>
        {(url) => (
          <button
            type="button"
            title="View full screen"
            onClick={() => props.onOpen(props.filePath)}
            style={{
              padding: '0',
              border: `1px solid ${theme.border}`,
              'border-radius': 'var(--radius-sm)',
              background: 'none',
              cursor: 'zoom-in',
              'max-width': '100%',
            }}
          >
            <img
              src={url()}
              alt={props.filePath}
              style={{
                display: 'block',
                'max-width': '100%',
                'max-height': `${PREVIEW_HEIGHT}px`,
              }}
            />
          </button>
        )}
      </Show>
    </div>
  );
}
