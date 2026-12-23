import { createSignal, onCleanup } from 'solid-js';
import { invoke } from './ipc';
import { IPC } from '../../electron/ipc/channels';
import type { CommitInfo } from '../../electron/ipc/shared-types';
import { store } from '../store/store';
import { errMessage, warn as logWarn } from './log';
import {
  buildChangeTourPrompts,
  changeFollowUpContext,
  parseChangeTour,
  stopToCard,
  withExtras,
  type TourStop,
} from './change-tour';
import type { ChangeIntent } from './change-intent';
import { buildChangeOverviewPrompt, parseChangeOverview } from './change-tour-overview';
import {
  changeTourReadsCode,
  startChangeTourRequest,
  type ChangeTourRequest,
} from './change-tour-request';
import { createTourQuestions } from './create-tour-questions';
import { GO_DEEPER_QUESTION, buildFollowUpPrompt } from './understanding-prompt';
import { parseUnifiedDiff, type FileDiff } from './unified-diff-parser';
import { loadTaskDiff, type TaskDiffInput } from './load-task-diff';
import { diffFingerprint } from './diff-excerpt';
import { isCommitHashSelection, isUncommittedSelection } from '../components/CommitNavBar';
import type { TourBasis } from './finish-reports';

interface ChangeTourInput {
  rawDiff: string;
  files: FileDiff[];
  taskName: string;
  worktreePath: string;
  /** The reader's "Rework tour" request, carried so Retry repeats it. */
  instructions?: string;
  /** Why the change was made, from the task; carried so Rework and Retry keep it. */
  intent?: ChangeIntent;
  /** Codex does not read a Docker task's files, so its tour stays on the diff. */
  dockerMode?: boolean;
}

/** A task's change, plus what the task says about why it was made. */
export interface TaskTourInput extends TaskDiffInput {
  taskName: string;
  /** What the user asked the task to do. */
  request?: string;
  plan?: string;
  dockerMode?: boolean;
}

/** The messages of the commits a tour covers, oldest first; uncommitted work has none. */
async function loadCommitMessages(input: TaskDiffInput): Promise<string[]> {
  const { worktreePath, baseBranch, selectedCommit } = input;
  if (!worktreePath || isUncommittedSelection(selectedCommit)) return [];
  try {
    const commits = await invoke<CommitInfo[]>(IPC.GetBranchCommits, {
      worktreePath,
      baseBranch,
      withBody: true,
    });
    if (!Array.isArray(commits)) return [];
    return commits
      .filter(
        (commit) =>
          !isCommitHashSelection(selectedCommit) || commit.hash.startsWith(selectedCommit),
      )
      .map((commit) => [commit.message, commit.body].filter(Boolean).join('\n\n'));
  } catch (error) {
    // The messages only add the why; the diff alone still makes a tour.
    logWarn('changeTour', 'Could not read commit messages for the tour', {
      error: errMessage(error),
    });
    return [];
  }
}

export function createChangeTour() {
  const [stops, setStops] = createSignal<TourStop[]>([]);
  const [files, setFiles] = createSignal<FileDiff[]>([]);
  const [step, setStep] = createSignal(0);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal('');
  const [progress, setProgress] = createSignal('');
  const [elapsedSeconds, setElapsedSeconds] = createSignal(0);
  const [receiving, setReceiving] = createSignal(false);
  let cancelRequest: (() => void) | undefined;
  const questions = createTourQuestions();
  /** What the tour on screen was generated from; follow-ups and rework reuse it. */
  let lastInput: ChangeTourInput | undefined;
  const [taskName, setTaskName] = createSignal('');

  const [sourceDiff, setSourceDiff] = createSignal('');
  /** Set only for a tour of the whole task, the diff its outdated check compares against. */
  const [basis, setBasis] = createSignal<TourBasis>();
  function cancel() {
    cancelRequest?.();
    setLoading(false);
    setProgress('');
  }
  function reset() {
    cancel();
    questions.reset();
    setStops([]);
    setFiles([]);
    setStep(0);
    setError('');
    setSourceDiff('');
    setBasis(undefined);
    setTaskName('');
    lastInput = undefined;
  }
  function reconcile(rawDiff: string) {
    if (sourceDiff() !== rawDiff) reset();
  }
  onCleanup(cancel);

  function navigate(index: number) {
    const last = stops().length - 1;
    setStep(last < 0 ? 0 : Math.min(Math.max(index, 0), last));
  }

  /** Asks about the stop on screen; the answer joins the thread under it. */
  function ask(question: string) {
    const input = lastInput;
    const current = stops();
    const fromIndex = step();
    const stop = current[fromIndex];
    if (!input || !stop) return;
    void questions.ask({
      question,
      fromIndex,
      cwd: input.worktreePath,
      buildPrompt: () =>
        buildFollowUpPrompt({
          tour: { subject: input.taskName, kind: 'change', cards: current.map(stopToCard) },
          currentIndex: fromIndex,
          question,
          ...changeFollowUpContext(input.rawDiff, stop),
          earlier: questions.threadsFor(fromIndex),
        }),
    });
  }

  /** Regenerates the tour from the same diff with the reader's request. */
  function rework(instructions: string) {
    if (lastInput && instructions.trim()) generate({ ...lastInput, instructions });
  }

  function retry() {
    if (lastInput) generate(lastInput);
  }

  async function generateForTask(input: TaskTourInput) {
    reset();
    setLoading(true);
    setProgress('Reading changes…');
    setElapsedSeconds(0);
    setReceiving(false);
    let active = true;
    // A cancelled read must not start generation after IPC resolves.
    cancelRequest = () => {
      active = false;
    };
    try {
      const readAt = Date.now();
      const [{ rawDiff, cwd }, commits] = await Promise.all([
        loadTaskDiff(input),
        loadCommitMessages(input),
      ]);
      if (!active) return;
      if (!input.selectedCommit) {
        setBasis({ generatedAt: readAt, fingerprint: diffFingerprint(rawDiff) });
      }
      generate({
        rawDiff,
        files: parseUnifiedDiff(rawDiff),
        taskName: input.taskName,
        worktreePath: cwd,
        intent: { request: input.request, plan: input.plan, commits },
        dockerMode: input.dockerMode,
      });
    } catch (error) {
      if (!active) return;
      setLoading(false);
      setProgress('');
      setError(errMessage(error));
    }
  }

  function generate(input: ChangeTourInput) {
    setSourceDiff(input.rawDiff);
    cancel();
    questions.reset();
    lastInput = input;
    setTaskName(input.taskName);
    setFiles(input.files);
    setError('');
    setStops([]);
    const options = {
      instructions: input.instructions,
      // Narration costs output, so only a reader who turned voice tours on pays for it.
      narrated: store.voiceToursEnabled,
      intent: input.intent,
      readsCode: changeTourReadsCode(store.askCodeProvider, input.dockerMode),
    };
    let prompts: string[];
    try {
      prompts = buildChangeTourPrompts(input.taskName, input.rawDiff, options);
    } catch (error) {
      setError(errMessage(error));
      return;
    }
    const files = input.files;
    const verb = input.instructions ? 'Reworking' : 'Generating';
    const collected: TourStop[] = [];
    function finish(tour: TourStop[]) {
      setStops(tour);
      setLoading(false);
      setProgress('');
      navigate(0);
    }
    function request<T>(
      prompt: string,
      part: number,
      handlers: Pick<ChangeTourRequest<T>, 'parse' | 'onResult' | 'onFail'>,
    ) {
      setLoading(true);
      setReceiving(false);
      cancelRequest = startChangeTourRequest({
        prompt,
        cwd: input.worktreePath,
        readsCode: options.readsCode,
        part,
        parts: prompts.length,
        onElapsed: setElapsedSeconds,
        onReceiving: () => setReceiving(true),
        onProviderError: setError,
        ...handlers,
      });
    }
    function failTour(message: string) {
      setLoading(false);
      setError(message);
    }
    function generatePart(index: number) {
      setProgress(
        prompts.length > 1 ? `${verb} part ${index + 1} of ${prompts.length}…` : `${verb} tour…`,
      );
      request(prompts[index], index + 1, {
        parse: (response) => parseChangeTour(response, files, prompts.length === 1),
        onResult: (stops) => {
          collected.push(...stops);
          setError('');
          if (index + 1 < prompts.length) generatePart(index + 1);
          else if (prompts.length > 1) generateOverview();
          else finish(collected);
        },
        onFail: failTour,
      });
    }
    // Each part saw only its own files, so one more request maps the whole change.
    function generateOverview() {
      setProgress('Writing the overview…');
      let prompt: string;
      try {
        prompt = buildChangeOverviewPrompt({
          taskName: input.taskName,
          stops: collected,
          files,
          options,
        });
      } catch (error) {
        skipOverview(errMessage(error));
        return;
      }
      request(prompt, prompts.length + 1, {
        parse: (response) => parseChangeOverview(response, files),
        onResult: (extras) => finish(withExtras(collected, extras)),
        onFail: skipOverview,
      });
    }
    // The stops are already paid for and read fine without the opening card.
    function skipOverview(reason: string) {
      logWarn('changeTour', 'Tour overview failed; showing the stops alone', { reason });
      setError('');
      finish(withExtras(collected, {}));
    }
    generatePart(0);
  }

  return {
    omittedFileCount: () =>
      files().filter(
        (file) =>
          !stops().some((stop) =>
            stop.locations.some((location) => location.filePath === file.path),
          ),
      ).length,
    stops,
    files,
    taskName,
    step,
    threads: questions.threads,
    threadsFor: questions.threadsFor,
    pendingQuestion: () => questions.pendingFor(step()),
    asking: questions.asking,
    askError: () => questions.errorFor(step()),
    ask,
    goDeeper: () => ask(GO_DEEPER_QUESTION),
    cancelAsk: questions.cancel,
    rework,
    retry,
    loading,
    error,
    progress,
    elapsedSeconds,
    receiving,
    sourceDiff,
    basis,
    generateForTask,
    generate,
    cancel,
    reset,
    reconcile,
    navigate,
  };
}
export type ChangeTourController = ReturnType<typeof createChangeTour>;
