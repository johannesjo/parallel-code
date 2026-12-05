import { createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from 'solid-js';
import { VIZ_FRAME_URL } from '../../electron/shared/viz-frame';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { allowVisualizationActions } from '../store/visualizations';
import { createActionGate, createRateLimit, pageDigest } from './action-gate';
import { performVizAction } from './actions';
import { connectVizFrame } from './frame-host';
import { liveVizSnapshot } from './live-snapshot';
import type { VizAction, VizPage, VizSnapshot } from './types';
import { vizUiCss } from './ui-kit';

/**
 * shortcut: fixed budgets for every page the user allowed, so one that
 * misbehaves cannot flood agents; they start afresh when the page is opened
 * again. Upgrade path: a per-page setting.
 */
const ACTIONS_PER_MINUTE = 20;
/** A new task costs a worktree and an agent, and a page that starts one on every update would loop. */
const NEW_TASKS_PER_TEN_MINUTES = 10;

/** The actions that need permission, as the question names them. */
const WANTS: Partial<Record<VizAction['action'], string>> = {
  newTask: 'start a new task',
  sendMessage: 'send a message to an agent',
  stopAgent: 'stop an agent',
};

interface VizFrameProps {
  /** Read once: mount a new frame to show another page. */
  page: VizPage;
  /** The layer for the permission question, above whatever the frame is shown in. */
  dialogLayer: number;
  onClose: () => void;
  /** The page flooded the app with messages and has to be taken down. */
  onFlood: () => void;
}

interface Question {
  action: VizAction;
  answer(allowed: boolean): void;
}

/** One visualization, running in its sandbox and fed the app's live state. */
export function VizFrame(props: VizFrameProps) {
  let frame: HTMLIFrameElement | undefined;
  const page = untrack(() => props.page);
  const [question, setQuestion] = createSignal<Question | null>(null);
  const wants = () => WANTS[question()?.action.action ?? 'newTask'] ?? 'act on your agents';
  let digest: Promise<string> | undefined;
  const digestOnce = () => (digest ??= pageDigest(page.html));

  const actionBudget = createRateLimit(ACTIONS_PER_MINUTE, 60_000);
  const newTaskBudget = createRateLimit(NEW_TASKS_PER_TEN_MINUTES, 600_000);

  const ask = async (action: VizAction) => {
    const allowed = await new Promise<boolean>((answer) => setQuestion({ action, answer }));
    setQuestion(null);
    if (allowed) allowVisualizationActions(page.id, await digestOnce());
    return allowed;
  };
  const runAction = createActionGate({
    trusted: page.builtIn === true,
    // Tied to the page's exact text: an edited page has to be allowed again.
    isAllowed: async () => page.grantedDigest === (await digestOnce()),
    ask,
    perform: performVizAction,
    take: (action) => actionBudget() && (action.action !== 'newTask' || newTaskBudget()),
  });
  // Compared as text so the page is only told when something it can see changed.
  const snapshot = createMemo(() => JSON.stringify(liveVizSnapshot()));

  onMount(() => {
    if (!frame) return;
    const appCss = () => vizUiCss(getComputedStyle(document.documentElement));
    const host = connectVizFrame({
      frame,
      html: page.html,
      css: appCss(),
      onAction: runAction,
      onClose: () => props.onClose(),
      onFlood: () => props.onFlood(),
    });
    createEffect(() => host.sendData(JSON.parse(snapshot()) as VizSnapshot));
    // Settings opens over the view, so the theme can change while a page runs. Watched
    // in the page itself, after the app has applied it, not in the store before it has.
    const themeWatch = new MutationObserver(() => host.sendCss(appCss()));
    themeWatch.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-look', 'data-custom-theme'],
    });
    // A custom theme is a style element in the head, edited in place.
    themeWatch.observe(document.head, { childList: true, subtree: true, characterData: true });
    onCleanup(() => {
      themeWatch.disconnect();
      host.dispose();
      question()?.answer(false);
    });
  });

  return (
    <>
      <iframe
        ref={frame}
        class="viz-frame"
        title={page.name}
        src={VIZ_FRAME_URL}
        // No allow-same-origin: the page gets an origin of its own, apart from the app's.
        sandbox="allow-scripts allow-forms"
        tabIndex={0}
      />
      <ConfirmDialog
        open={question() !== null}
        zIndex={props.dialogLayer}
        title={`Let “${page.name}” act on your agents?`}
        message={`This visualization wants to ${wants()}. If you allow it, it can give agents instructions of its own: start tasks in any project, message agents and stop them, without asking again until its file changes. Agents it starts get your usual permissions. Allow only a visualization you trust.`}
        confirmLabel="Allow"
        cancelLabel="Not now"
        onConfirm={() => question()?.answer(true)}
        onCancel={() => question()?.answer(false)}
      />
    </>
  );
}
