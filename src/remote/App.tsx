import {
  createSignal,
  createEffect,
  onMount,
  onCleanup,
  lazy,
  Show,
  Switch,
  Match,
} from 'solid-js';
import { initAuth, getPairedToken } from './auth';
import { connect, reconnect, agents, status, needsConnection, canControl } from './ws';
import { AgentList } from './AgentList';
import { AgentDetail } from './AgentDetail';
import type { FinishStep } from './TaskActionsDialog';
import { ConnectScreen } from './ConnectScreen';
import { PairScreen } from './PairScreen';
import { NewTaskScreen } from './NewTaskScreen';
import { ConnectionBanner } from './ConnectionBanner';

// Chat pulls in markdown rendering that terminal-only phones never need.
const ChatDetail = lazy(() => import('./ChatDetail').then((m) => ({ default: m.ChatDetail })));

export function App() {
  const [authed, setAuthed] = createSignal(false);
  const [route, setRoute] = createSignal(window.location.hash.slice(1));
  const [pairing, setPairing] = createSignal(false);
  const [viewOnly, setViewOnly] = createSignal(false);
  const [ready, setReady] = createSignal(false);
  const [createdTaskId, setCreatedTaskId] = createSignal('');
  const [createdName, setCreatedName] = createSignal('');
  // The task a board card's Merge or Close opened, so its screen starts on Finish.
  // Taken once by that screen, so a later remount does not reopen the dialog.
  const [finishOnOpen, setFinishOnOpen] = createSignal<{ id: string; step: FinishStep }>();
  function takeFinishOnOpen(): FinishStep | undefined {
    const pending = finishOnOpen();
    setFinishOnOpen();
    return pending?.id === taskId() ? pending.step : undefined;
  }
  const taskId = () => new URLSearchParams(route()).get('task');
  const agent = () => agents().find((a) => a.taskId === taskId());
  const waitingForCreated = () => taskId() === createdTaskId();
  /** What a task's screen says while no agent of it is listed. */
  const missingTask = () => {
    if (waitingForCreated())
      return {
        title: 'Waiting for the agent',
        text: 'Your task was created. It will open here when its agent starts. If it does not appear, check its status on your computer.',
      };
    // Only the computer's list says whether the task still runs.
    if (status() !== 'connected')
      return {
        title: 'Waiting for your computer',
        text: 'The task opens here once your computer answers.',
      };
    return {
      title: 'Task is not running',
      text: 'It may have finished or been closed on your computer.',
    };
  };
  createEffect(() => {
    if (agent()?.taskId === createdTaskId()) setCreatedTaskId('');
  });

  function navigate(next: string) {
    window.history.pushState(
      {},
      '',
      `${window.location.pathname}${window.location.search}${next ? `#${next}` : ''}`,
    );
    setRoute(next);
  }
  function openTask(id: string, finish?: FinishStep) {
    setFinishOnOpen(finish ? { id, step: finish } : undefined);
    navigate(new URLSearchParams({ task: id }).toString());
  }
  function onConnected() {
    setViewOnly(false);
    setAuthed(true);
    connect();
    if (!getPairedToken()) pairForTask();
  }
  function pairForTask() {
    setReady(false);
    setPairing(true);
  }
  function startNewTask() {
    navigate('new');
    if (!getPairedToken()) pairForTask();
  }

  // A rejected saved pairing can fall back to viewing after the initial connection.
  // Offer pairing then too, unless the user chose viewing only during this visit.
  createEffect(() => {
    if (authed() && status() === 'connected' && !getPairedToken() && !viewOnly()) pairForTask();
  });

  onMount(() => {
    if (initAuth()) onConnected();
    const onHashChange = () => {
      // History moves are not a card's Merge or Close.
      setFinishOnOpen();
      setRoute(window.location.hash.slice(1));
      setPairing(false);
      setReady(false);
    };
    const onResume = () => {
      // Home-screen apps can resume with a socket that still reports OPEN even
      // though the OS discarded its network connection while suspended.
      if (document.visibilityState === 'visible' && authed() && !needsConnection()) reconnect();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) onResume();
    };
    // Keep the composer above phone keyboards, including Safari's visual viewport.
    const fitViewport = () => {
      const viewport = window.visualViewport;
      if (!viewport || viewport.scale !== 1) return;
      document.getElementById('root')?.style.setProperty('height', `${viewport.height}px`);
    };
    fitViewport();
    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('popstate', onHashChange);
    window.addEventListener('online', onResume);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onResume);
    window.visualViewport?.addEventListener('resize', fitViewport);
    onCleanup(() => {
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('popstate', onHashChange);
      window.removeEventListener('online', onResume);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onResume);
      window.visualViewport?.removeEventListener('resize', fitViewport);
      document.getElementById('root')?.style.removeProperty('height');
    });
  });

  return (
    <Show
      when={authed() && !needsConnection()}
      fallback={<ConnectScreen onConnected={onConnected} />}
    >
      <Switch>
        <Match when={pairing()}>
          <PairScreen
            onPaired={() => {
              setViewOnly(false);
              reconnect();
              setPairing(false);
              setReady(true);
            }}
            onCancel={() => {
              setViewOnly(true);
              setPairing(false);
              if (route() === 'new') navigate('');
            }}
          />
        </Match>
        <Match when={ready()}>
          <main class="mobile-screen mobile-setup">
            <div class="mobile-setup-inner">
              <ol class="mobile-steps" aria-label="Phone setup">
                <li>1. Connect</li>
                <li>2. Authorize</li>
                <li class="current" aria-current="step">
                  3. Ready
                </li>
              </ol>
              <div>
                <h1>You’re ready to go</h1>
                <p>
                  Reply to agents and start tasks from this phone. Keep Parallel Code open on your
                  computer.
                </p>
              </div>
              <ConnectionBanner />
              <button
                class="mobile-button primary"
                disabled={status() !== 'connected'}
                onClick={() => (canControl() ? setReady(false) : pairForTask())}
              >
                {canControl()
                  ? 'Continue to your work'
                  : status() === 'connected'
                    ? 'Enable replies again'
                    : 'Connecting…'}
              </button>
            </div>
          </main>
        </Match>
        <Match when={route() === 'new'}>
          <NewTaskScreen
            onCreated={(id, name) => {
              setCreatedTaskId(id);
              setCreatedName(name);
              openTask(id);
            }}
            onCancel={() => navigate('')}
            onNeedsPairing={pairForTask}
          />
        </Match>
        <Match when={taskId()}>
          <Show
            when={agent()?.agentId}
            keyed
            fallback={
              <div class="mobile-screen">
                <header class="mobile-header">
                  <button class="mobile-button quiet" onClick={() => navigate('')}>
                    Back
                  </button>
                  <h1>{waitingForCreated() ? createdName() : 'Task'}</h1>
                </header>
                <ConnectionBanner />
                <div class="mobile-empty" role="status">
                  <h2>{missingTask().title}</h2>
                  <p>{missingTask().text}</p>
                  <button class="mobile-button" onClick={() => navigate('')}>
                    View all tasks
                  </button>
                </div>
              </div>
            }
          >
            {(agentId) => (
              // A task's chat and terminal share one agent, so switching views on
              // the desktop swaps the screen without leaving the task.
              <Show
                when={agent()?.kind === 'chat'}
                fallback={
                  <AgentDetail
                    agentId={agentId}
                    taskName={agent()?.taskName ?? ''}
                    projectChat={agent()?.projectChat}
                    onBack={() => navigate('')}
                    onNeedsPairing={pairForTask}
                    onNextTask={openTask}
                    takeStartOnFinish={takeFinishOnOpen}
                  />
                }
              >
                <ChatDetail
                  agentId={agentId}
                  taskName={agent()?.taskName ?? ''}
                  projectChat={agent()?.projectChat}
                  onBack={() => navigate('')}
                  onNeedsPairing={pairForTask}
                  onOpenTask={openTask}
                />
              </Show>
            )}
          </Show>
        </Match>
        <Match when={true}>
          <AgentList
            onSelect={openTask}
            onFinish={openTask}
            onNewTask={startNewTask}
            onPair={pairForTask}
          />
        </Match>
      </Switch>
    </Show>
  );
}
