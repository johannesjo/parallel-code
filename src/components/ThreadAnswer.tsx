// Answers a waiting task from its row on the project page's Threads view: the
// agent's whole question, its choices and a reply field that writes to that agent.

import { Match, Show, Switch } from 'solid-js';
import { createStore } from 'solid-js/store';
import { isAgentChat } from '../store/agent-chat';
import type { ThreadUpdate } from '../store/project-catch-up';
import { createPromptPeek } from '../store/promptPeek';
import { ChatRequests } from './chat/ChatRequests';
import { createPromptAnswer, PromptChoices, ReplyBox, type Draft } from './prompt-answer';

interface Target {
  taskId: string;
  agentId: string;
}

// Per agent and outside the rows, which a change of group or tab builds anew.
const [drafts, setDrafts] = createStore<Record<string, string>>({});

const replyDraft = (agentId: string): Draft => ({
  text: () => drafts[agentId] ?? '',
  setText: (text) => setDrafts(agentId, text),
});

/** The dialog on a terminal agent's screen, or its last rows when it shows none. */
function ScreenAnswer(props: { target: Target; name: string; detail: string; watching: boolean }) {
  let body: HTMLDivElement | undefined;
  // The caller builds a new one for another agent.
  // eslint-disable-next-line solid/reactivity
  const { target } = props;
  const peek = createPromptPeek(
    () => target.agentId,
    () => props.watching,
  );
  const draft = replyDraft(target.agentId);
  const answer = createPromptAnswer({
    target,
    peek,
    draft,
    focusReply: () => body?.querySelector('textarea')?.focus(),
  });
  return (
    <div ref={body} class="thread-answer-body">
      <Show
        when={peek()}
        fallback={
          <p class="prompt-peek-note">
            {peek() === null ? `${props.detail} · Open the task to answer.` : 'Reading…'}
          </p>
        }
      >
        <pre class="prompt-peek-text" classList={{ 'thread-screen': !answer.menu() }}>
          {(answer.menu()?.body ?? peek()?.tail ?? []).join('\n')}
        </pre>
        <PromptChoices options={answer.choices()} disabled={answer.done()} onPick={answer.pick} />
        <Show when={answer.canReply()}>
          <ReplyBox draft={draft} label={`Reply to ${props.name}`} onSend={answer.send} />
        </Show>
        <p class="prompt-peek-error" role="alert">
          {answer.error()}
        </p>
      </Show>
    </div>
  );
}

/** The question is the last thing the agent said, shown on its row: only the reply is left. */
function MessageAnswer(props: { target: Target; name: string }) {
  // eslint-disable-next-line solid/reactivity
  const { target } = props;
  const draft = replyDraft(target.agentId);
  const answer = createPromptAnswer({ target, peek: () => null, draft });
  return (
    <div class="thread-answer-body">
      <ReplyBox draft={draft} label={`Reply to ${props.name}`} onSend={answer.send} />
      <p class="prompt-peek-error" role="alert">
        {answer.error()}
      </p>
    </div>
  );
}

export function ThreadAnswer(props: { update: ThreadUpdate; watching: boolean }) {
  const task = () => props.update.task;
  const answer = () => props.update.answer;
  return (
    <Show when={answer()?.agentId} keyed>
      {(agentId) => {
        const target = { taskId: task().id, agentId };
        return (
          <div class="thread-answer">
            <Switch
              fallback={
                <ScreenAnswer
                  target={target}
                  name={task().name}
                  detail={props.update.detail}
                  watching={props.watching}
                />
              }
            >
              <Match when={answer()?.question}>
                <MessageAnswer target={target} name={task().name} />
              </Match>
              <Match when={isAgentChat(task(), agentId)}>
                <ChatRequests agentId={agentId} autoFocus={false} />
              </Match>
            </Switch>
          </div>
        );
      }}
    </Show>
  );
}
