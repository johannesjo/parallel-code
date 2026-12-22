import { For, Show, createSignal, createUniqueId } from 'solid-js';
import { linkButtonStyle, theme } from '../lib/theme';
import { clearTimedNotifications, recentNotifications, usableAction } from '../store/notification';
import { NoticeIcon } from './AppNotice';
import { messageTime } from './chat/chat-time';
import { Dialog } from './Dialog';
import { DialogCloseButton } from './DialogCloseButton';

/** Above every dialog a notice can point here from, and under the next notice. */
const LAYER = 1900;

const [open, setOpen] = createSignal(false);

/** Opens the list of the last messages in place of the notice, which it includes. */
export function showRecentMessages(): void {
  clearTimedNotifications();
  setOpen(true);
}

/** The app's last short notices, for one that went by too fast or while the user was away. */
export function RecentMessages() {
  const titleId = createUniqueId();
  const close = () => setOpen(false);

  return (
    <Dialog open={open()} onClose={close} labelledBy={titleId} width="560px" zIndex={LAYER}>
      <div class="recent-messages-header">
        <h2 id={titleId}>Recent messages</h2>
        <DialogCloseButton label="Close recent messages" onClick={close} />
      </div>
      <Show
        when={recentNotifications().length}
        fallback={<p class="recent-messages-empty">No messages yet.</p>}
      >
        <ol class="recent-messages">
          <For each={recentNotifications()}>
            {(entry) => (
              <li>
                <span class="recent-messages-icon">
                  <NoticeIcon tone={entry.tone} />
                </span>
                <div class="recent-messages-body">
                  <p>{entry.message}</p>
                  <Show when={usableAction(entry.action)}>
                    {(action) => (
                      <button
                        type="button"
                        style={{ ...linkButtonStyle, color: theme.fg, 'font-size': 'inherit' }}
                        onClick={() => {
                          const { run } = action();
                          close();
                          // A frame later, so the dialog has first put the focus back
                          // where the action would find it from the notice.
                          requestAnimationFrame(() => run());
                        }}
                      >
                        {action().label}
                      </button>
                    )}
                  </Show>
                </div>
                <time
                  dateTime={new Date(entry.shownAt).toISOString()}
                  title={new Date(entry.shownAt).toLocaleString()}
                >
                  {messageTime(entry.shownAt)}
                </time>
              </li>
            )}
          </For>
        </ol>
      </Show>
    </Dialog>
  );
}
