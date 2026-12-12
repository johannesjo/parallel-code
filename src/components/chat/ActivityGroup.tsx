import { For, Index, Match, Show, Switch, createEffect, createMemo, on } from 'solid-js';
import type { ChatItem } from '../../../electron/shared/agent-chat-types';
import { createChatMarkdown } from './chat-markdown';
import { DiffStat, DiffView } from './DiffView';
import { ChevronRightIcon, DiffIcon } from '../icons';
import { Thinking } from './Thinking';
import { callLabel } from './call-label';

const activityLabels = {
  running: 'Running',
  completed: 'Done',
  failed: 'Failed',
  declined: 'Declined',
  interrupted: 'Stopped',
};

const typeLabels = { command: 'Command', files: 'Changes', tool: 'Tool' };

export interface ActivityActions {
  onReview?: (path?: string) => void;
  onOpenFile?: (path: string) => void;
  /** Which files `onOpenFile` can open; omitted where it opens any. The phone opens only images. */
  canOpenFile?: (path: string) => boolean;
  /** Opens the tour the agent published; omitted when this run did not publish it. */
  onOpenTour?: () => void;
  /** The tasks a run of tool calls started, which its group links to. */
  threadsIn?: (items: readonly ChatItem[]) => ChatThread[];
  /**
   * A run of tool calls shows only its outcome (the tasks it started, files it
   * changed, a tour), any failed or declined calls, and a muted count that opens the calls.
   */
  quiet?: boolean;
}

interface GroupProps extends ActivityActions {
  items: ChatItem[];
  /** The agent waits on the user's answer, so a call still marked running is not working. */
  waiting?: boolean;
}

/** A task the agent started, shown as a link where the agent started it. */
export interface ChatThread {
  taskId: string;
  name: string;
  /** Where the task stands, in a word or two. */
  status: string;
  /** It waits for the user, so the link may draw the eye. */
  urgent: boolean;
  open: () => void;
}

/** A command line above its output, as a terminal shows it. */
export function CommandOutput(props: { command: string; output: string; running: boolean }) {
  return (
    <pre class="chat-command">
      <span class="chat-command-line">$ {props.command}</span>
      {'\n'}
      {props.output || (props.running ? 'No output yet.' : 'No output.')}
    </pre>
  );
}

function ActivityRow(props: ActivityActions & { item: ChatItem }) {
  let details: HTMLDetailsElement | undefined;
  const activity = () => props.item.activity;
  const stats = createMemo(() => totalStats([props.item]));
  createEffect(() => {
    if (activity()?.status === 'failed' && details) details.open = true;
  });
  return (
    <div data-chat-id={props.item.id}>
      <details class="chat-tool" ref={details} data-status={activity()?.status}>
        <summary>
          <span class="chat-tool-type">{typeLabels[activity()?.type ?? 'tool']}</span>
          <span class="chat-tool-label" title={callLabel(activity())}>
            {callLabel(activity()) || 'Tool activity'}
          </span>
          <Show when={stats()}>{(total) => <DiffStat {...total()} />}</Show>
          <span class="chat-tool-status">
            {activity() && activityLabels[activity()?.status ?? 'running']}
            {activity()?.exitCode !== undefined ? ` · exit ${activity()?.exitCode}` : ''}
          </span>
        </summary>
        <Switch
          fallback={
            <>
              <For each={activity()?.files}>
                {(path) => (
                  <div class="chat-file">
                    <button
                      onClick={() => props.onOpenFile?.(path)}
                      disabled={!props.onOpenFile || props.canOpenFile?.(path) === false}
                      title={path}
                    >
                      {path}
                    </button>
                    <Show when={activity()?.type === 'files' && props.onReview}>
                      <button class="btn-with-icon" onClick={() => props.onReview?.(path)}>
                        <DiffIcon size={12} />
                        Review diff
                      </button>
                    </Show>
                  </div>
                )}
              </For>
              <pre>{props.item.text || 'No output yet.'}</pre>
            </>
          }
        >
          <Match when={activity()?.command}>
            {(command) => (
              <CommandOutput
                command={command()}
                output={props.item.text}
                running={activity()?.status === 'running'}
              />
            )}
          </Match>
          <Match when={activity()?.diffs?.length}>
            <For each={activity()?.diffs}>
              {(diff) => (
                <DiffView
                  diff={diff}
                  applied={activity()?.status === 'completed'}
                  onReview={props.onReview}
                  onOpenFile={props.onOpenFile}
                  canOpenFile={props.canOpenFile}
                />
              )}
            </For>
            <Show when={props.item.text}>
              <pre>{props.item.text}</pre>
            </Show>
          </Match>
        </Switch>
      </details>
    </div>
  );
}

/** Lines added and removed across the applied and running edits in `items`, if any. */
function totalStats(items: ChatItem[]) {
  const diffs = items.flatMap((item) =>
    item.activity?.status === 'completed' || item.activity?.status === 'running'
      ? (item.activity.diffs ?? [])
      : [],
  );
  if (!diffs.length) return undefined;
  return diffs.reduce(
    (total, diff) => ({ added: total.added + diff.added, removed: total.removed + diff.removed }),
    { added: 0, removed: 0 },
  );
}

/** Files the completed edits in `items` changed. */
function changedFiles(items: ChatItem[]) {
  return new Set(
    items.flatMap((item) =>
      item.activity?.type === 'files' && item.activity.status === 'completed'
        ? (item.activity.files ?? [])
        : [],
    ),
  );
}

/** What the agent said between calls, formatted like its answers but muted. */
function Narration(props: { item: ChatItem }) {
  const html = createChatMarkdown(
    () => props.item.text,
    () => false,
  );
  return (
    <div
      data-chat-id={props.item.id}
      class="chat-markdown chat-activity-narration"
      // eslint-disable-next-line solid/no-innerhtml -- sanitized by renderChatMarkdown
      innerHTML={html()}
    />
  );
}

/** The run's calls, and the agent's thinking and narration between them. */
function ActivityItems(props: ActivityActions & { items: ChatItem[] }) {
  return (
    <For each={props.items}>
      {(item) => (
        <Switch fallback={<Narration item={item} />}>
          <Match when={item.kind === 'tool'}>
            <ActivityRow
              item={item}
              onReview={props.onReview}
              onOpenFile={props.onOpenFile}
              canOpenFile={props.canOpenFile}
            />
          </Match>
          <Match when={item.kind === 'thinking'}>
            <Thinking item={item} />
          </Match>
        </Switch>
      )}
    </For>
  );
}

function OutcomeLinks(props: ActivityActions & { changed: number }) {
  return (
    <>
      <Show when={props.changed > 0 && props.onReview}>
        <button class="chat-review btn-with-icon" onClick={() => props.onReview?.()}>
          <DiffIcon size={12} />
          Review changes ↗
        </button>
      </Show>
      <Show when={props.onOpenTour}>
        <button class="chat-review" onClick={() => props.onOpenTour?.()}>
          Open tour ↗
        </button>
      </Show>
    </>
  );
}

/** One run of consecutive tool calls, folded into a summary line. A quiet chat's
 *  run also holds the narration that led into its calls. Thinking with no call to
 *  count needs no summary: it is folded already. */
export function ActivityGroup(props: GroupProps) {
  let details: HTMLDetailsElement | undefined;
  const calls = createMemo(() => props.items.filter((item) => item.kind === 'tool'));
  const failures = createMemo(
    () =>
      new Set(
        calls()
          .filter((item) => item.activity?.status === 'failed')
          .map((item) => item.id),
      ),
  );
  const declined = () => calls().filter((item) => item.activity?.status === 'declined').length;
  const stopped = () => calls().filter((item) => item.activity?.status === 'interrupted').length;
  const running = () => calls().findLast((item) => item.activity?.status === 'running');
  const summary = createMemo(() => {
    const readFiles = new Set(
      calls().flatMap((item) =>
        item.activity?.type === 'tool' && item.activity.status === 'completed'
          ? (item.activity.files ?? [])
          : [],
      ),
    );
    const commands = calls().filter((item) => item.activity?.type === 'command').length;
    const changed = changedFiles(calls());
    const count = calls().length;
    const parts = [
      readFiles.size
        ? `${readFiles.size} ${readFiles.size === 1 ? 'file' : 'files'} inspected`
        : '',
      commands ? `${commands} ${commands === 1 ? 'command' : 'commands'}` : '',
      changed.size ? `${changed.size} ${changed.size === 1 ? 'file' : 'files'} changed` : '',
    ].filter(Boolean);
    const other = calls().filter((item) => {
      const activity = item.activity;
      return (
        activity?.type !== 'command' &&
        !(activity?.status === 'completed' && activity.files?.length)
      );
    }).length;
    if (parts.length && other)
      parts.push(`${other} other ${other === 1 ? 'operation' : 'operations'}`);
    return {
      changed: changed.size,
      text: parts.join(' · ') || `${count} ${count === 1 ? 'operation' : 'operations'}`,
    };
  });
  const stats = createMemo(() => totalStats(props.items));
  createEffect(
    on(failures, (ids, previous) => {
      if (details && [...ids].some((id) => !previous?.has(id))) details.open = true;
    }),
  );
  const threads = () => props.threadsIn?.(props.items) ?? [];
  // Keep successful work compact; the reader opens details or uses Review changes.
  // Failures open automatically so actionable errors cannot disappear. A quiet
  // chat names them beside its call count instead: agents retry failed calls routinely.
  return (
    <Show when={calls().length} fallback={<ActivityItems {...props} />}>
      <Show when={!props.quiet} fallback={<QuietGroup {...props} threads={threads()} />}>
        <div class="chat-activity-group">
          <details ref={details}>
            <summary
              class="chat-activity-summary"
              data-status={failures().size ? 'failed' : running() ? 'running' : 'completed'}
            >
              <span class="chat-activity-chevron" aria-hidden="true">
                <ChevronRightIcon size={14} />
              </span>
              <span class="chat-activity-label">{summary().text}</span>
              <Show when={stats()}>{(total) => <DiffStat {...total()} />}</Show>
              <Show when={failures().size}>
                <strong>{failures().size} failed</strong>
              </Show>
              <Show when={declined()}>
                <span class="chat-activity-outcome">{declined()} declined</span>
              </Show>
              <Show when={stopped()}>
                <span class="chat-activity-outcome">{stopped()} stopped</span>
              </Show>
              <Show when={running()}>
                {(item) => (
                  <span class="chat-current-operation" title={callLabel(item().activity)}>
                    {props.waiting ? 'Waiting for you' : 'Running'} ·{' '}
                    {callLabel(item().activity) || 'Tool activity'}
                  </span>
                )}
              </Show>
            </summary>
            <ActivityItems {...props} />
          </details>
          <OutcomeLinks {...props} changed={summary().changed} />
          <ThreadLinks threads={threads()} />
        </div>
      </Show>
    </Show>
  );
}

function ThreadLinks(props: { threads: ChatThread[] }) {
  return (
    // Index: a status change rebuilds the list's objects, but keeps each button.
    <Index each={props.threads}>
      {(thread) => (
        <button
          class="chat-review chat-thread"
          data-urgent={thread().urgent ? '' : undefined}
          title={`Open the task ${thread().name}`}
          onClick={() => thread().open()}
        >
          ↳ <span class="chat-thread-name">{thread().name}</span>
          <span class="chat-thread-status">· {thread().status}</span>
        </button>
      )}
    </Index>
  );
}

/**
 * A run of tool calls in a quiet conversation: what it produced, and a muted call
 * count that opens the calls for whoever wants to see how the agent got there.
 */
function QuietGroup(props: GroupProps & { threads: ChatThread[] }) {
  const calls = createMemo(() => props.items.filter((item) => item.kind === 'tool'));
  const count = () => calls().length;
  const running = () => calls().findLast((item) => item.activity?.status === 'running');
  const changed = createMemo(() => changedFiles(calls()).size);
  const outcomes = createMemo(() =>
    (['failed', 'declined', 'interrupted'] as const)
      .map((status) => {
        const n = calls().filter((item) => item.activity?.status === status).length;
        return n ? `${n} ${status === 'interrupted' ? 'stopped' : status}` : '';
      })
      .filter(Boolean),
  );
  const stats = createMemo(() => totalStats(calls()));
  return (
    <div class="chat-activity-group chat-activity-quiet">
      <ThreadLinks threads={props.threads} />
      <Show when={changed()}>
        <span class="chat-activity-changed">
          {changed()} {changed() === 1 ? 'file' : 'files'} changed
          <Show when={stats()}>{(total) => <DiffStat {...total()} />}</Show>
        </span>
      </Show>
      <For each={outcomes()}>{(text) => <span class="chat-activity-outcome">{text}</span>}</For>
      <OutcomeLinks {...props} changed={changed()} />
      {/* Real ongoing work says so, muted; the call's name is on hover. A call
          held for the user's approval is not work, so it gets no spinner. */}
      <Show when={running()}>
        {(item) => (
          <span class="chat-activity-working" title={callLabel(item().activity)}>
            <Show when={!props.waiting} fallback="Waiting for you">
              <span class="inline-spinner" aria-hidden="true" />
              Working…
            </Show>
          </span>
        )}
      </Show>
      <details>
        <summary class="chat-activity-more">
          {count()} {count() === 1 ? 'tool call' : 'tool calls'}
        </summary>
        <ActivityItems {...props} />
      </details>
    </div>
  );
}
