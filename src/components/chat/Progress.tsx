import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js';
import type { AgentChatState } from '../../../electron/shared/agent-chat-types';
import { ChevronRightIcon } from '../icons';
import { callLabel } from './call-label';
import { BackgroundTasks } from './BackgroundTasks';

const stepMarks = { completed: '✓', in_progress: '→', pending: '○' };

/**
 * What the agent is doing right now, under the conversation. Above the host's cards, as
 * the row it keeps between turns would read as a gap between them and the prompt box.
 */
export function ChatStatus(props: { state: AgentChatState }) {
  const [now, setNow] = createSignal(Date.now());
  const working = () => props.state.status === 'working';
  createEffect(() => {
    if (!working()) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    onCleanup(() => clearInterval(timer));
  });
  const running = () => props.state.items.findLast((item) => item.activity?.status === 'running');
  const elapsed = () =>
    props.state.startedAt
      ? Math.max(0, Math.floor((now() - props.state.startedAt) / 1000))
      : undefined;
  return (
    <div class="chat-status">
      <div class="chat-progress">
        <Show when={working() || props.state.interrupted}>
          <span class="chat-progress-indicator" aria-hidden="true">
            <Show when={working() && !props.state.requests.length}>
              <span class="inline-spinner" />
            </Show>
          </span>
          {/* The clock stays outside the live region, or it is re-announced every second. */}
          <span role="status" data-waiting={props.state.requests.length ? '' : undefined}>
            {props.state.requests.length
              ? 'Waiting for your input'
              : working()
                ? 'Working…'
                : 'Response stopped'}
            <Show
              when={working() && !props.state.requests.length && callLabel(running()?.activity)}
            >
              {(label) => <span class="chat-progress-detail"> · {label()}</span>}
            </Show>
          </span>
          <Show when={working() && elapsed() !== undefined}>
            <time>
              {Math.floor((elapsed() ?? 0) / 60)}:{String((elapsed() ?? 0) % 60).padStart(2, '0')}
            </time>
          </Show>
        </Show>
      </div>
    </div>
  );
}

/** The agent's plan and what it left running, above the composer. */
export function Progress(props: { state: AgentChatState }) {
  const working = () => props.state.status === 'working';
  const completed = () =>
    props.state.plan?.filter((step) => step.status === 'completed').length ?? 0;
  const activeStep = () =>
    working() ? props.state.plan?.find((step) => step.status === 'in_progress')?.step : undefined;
  return (
    <>
      <Show when={props.state.plan?.length}>
        <details class="chat-plan">
          <summary>
            <ChevronRightIcon size={14} />
            <span class="chat-plan-label" title={activeStep()}>
              {activeStep() || 'Plan'}
            </span>
            <span class="chat-plan-count">
              {' '}
              · {completed()}/{props.state.plan?.length} complete
            </span>
          </summary>
          <ol>
            <For each={props.state.plan}>
              {(step) => (
                <li data-status={step.status}>
                  <span role="img" aria-label={step.status.replace('_', ' ')}>
                    {stepMarks[step.status]}
                  </span>
                  {step.step}
                </li>
              )}
            </For>
          </ol>
        </details>
      </Show>
      <Show when={props.state.background?.length ? props.state.background : undefined}>
        {(tasks) => <BackgroundTasks tasks={tasks()} />}
      </Show>
    </>
  );
}
