import { For, Show, createSignal, createUniqueId } from 'solid-js';
import type { RemoteThread, RemoteThreads } from '../../electron/remote/protocol';
import { agents } from './ws';

/**
 * What a project's Project chat follows and proposes: one line under its header, which
 * unfolds the desktop's Threads list over the conversation. To read; a task opens on a tap,
 * and proposals are decided on the computer.
 */
export function ProjectThreads(props: {
  threads: RemoteThreads;
  onOpenTask: (taskId: string) => void;
}) {
  const [open, setOpen] = createSignal(false);
  const listId = createUniqueId();
  let toggle: HTMLButtonElement | undefined;
  const needs = () => {
    const count = props.threads.needYou;
    return count ? `${count} ${count === 1 ? 'needs' : 'need'} you` : '';
  };
  /** Only a task the phone knows can be opened there. */
  const opens = (thread: RemoteThread) =>
    agents().some((agent) => agent.taskId === thread.taskId) ? thread.taskId : undefined;
  const Text = (row: { thread: RemoteThread }) => (
    <>
      <strong>{row.thread.name}</strong>
      <Show when={row.thread.line}>
        <span>{row.thread.line}</span>
      </Show>
    </>
  );
  return (
    <div
      class="mobile-threads"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open()) return;
        setOpen(false);
        toggle?.focus();
      }}
    >
      <button
        ref={toggle}
        type="button"
        class="mobile-thread-count"
        aria-expanded={open()}
        aria-controls={open() ? listId : undefined}
        onClick={() => setOpen(!open())}
      >
        <span>
          <Show when={needs()}>
            <strong>{needs()}</strong>
          </Show>
          {[...(needs() ? [''] : []), ...(props.threads.others ? [props.threads.others] : [])].join(
            ' · ',
          )}
        </span>
        <span class="mobile-lane-chevron" aria-hidden="true">
          ›
        </span>
      </button>
      <Show when={open()}>
        <div id={listId} class="mobile-thread-list">
          <For
            each={props.threads.groups}
            fallback={<p>Tasks Project chat starts show here while they are open.</p>}
          >
            {(group) => (
              <section aria-label={group.name}>
                <h2>
                  {group.name} <span>{group.threads.length}</span>
                </h2>
                <Show when={group.name === 'Proposed'}>
                  <p>Start or dismiss these on your computer, or tell Project chat.</p>
                </Show>
                <ul>
                  <For each={group.threads}>
                    {(thread) => (
                      <li>
                        <Show
                          when={opens(thread)}
                          fallback={
                            <div class="mobile-thread">
                              <Text thread={thread} />
                            </div>
                          }
                        >
                          {(taskId) => (
                            <button
                              type="button"
                              class="mobile-thread"
                              onClick={() => props.onOpenTask(taskId())}
                            >
                              <Text thread={thread} />
                            </button>
                          )}
                        </Show>
                      </li>
                    )}
                  </For>
                </ul>
              </section>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
