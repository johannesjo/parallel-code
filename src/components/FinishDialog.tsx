import { Show, createEffect, createSignal, on } from 'solid-js';
import type { ChangeTourController } from '../lib/create-change-tour';
import type { Task } from '../store/types';
import type { ChangedFile } from '../ipc/types';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { ChangeTourButton } from './ChangeTourButton';
import { CompletionReport } from './CompletionReport';
import { ConfirmDialog } from './ConfirmDialog';
import { CreatePrDialog } from './CreatePrDialog';
import { createPrInOneClick, oneClickPrStep } from './one-click-pr';
import { DiffViewerDialog } from './DiffViewerDialog';
import { FeatureHint } from './FeatureHint';
import { MergeImpactLine } from './MergeImpactLine';
import { FinishMemoryProposals } from './FinishMemoryProposals';
import { MergeReadinessPanel } from './MergeReadinessPanel';
import { CreatePrEntry } from './CreatePrEntry';
import { FinishPrSection, PrMergeRoute, PrSearchFailed } from './FinishPrSection';
import { agentRunning, askAgentToRebase } from './ask-rebase';
import { buttonStyle } from './MergeConflictBanner';
import { CleanupOption, MergeBlockers, MergeChanges, MergeOptions } from './MergeSection';
import { closeIfMergedClean } from './close-after-pr-merge';
import { PushSection } from './PushSection';
import { ReadinessSection } from './ReadinessSection';
import { FinishItems } from './FinishItems';
import { FinishCards, FinishLeadCards } from './cards/FinishCards';
import { FollowUps } from './FollowUps';
import { ReviewSection } from './ReviewSection';
import { RetroButton } from './RetroButton';
import { ScreensFollowUp } from './ScreensSection';
import { createMergeState, EMPTY_TITLE_NOTE } from './merge-state';
import { PR_MERGE_ACTIONS, createFinishPr } from './pr-actions';
import { createPushRun } from './push-run';
import {
  backgroundVerifyEnabled,
  closesTaskOnMerge,
  getProject,
  getTaskChecks,
} from '../store/store';
import { markFeatureHintSeen } from '../store/onboarding';
import { acceptProposals } from '../store/memory';
import { showNotification } from '../store/notification';
import { store } from '../store/core';
import { keepTaskAfterMerge } from '../store/tasks';
import { taskPrUrl } from '../store/task-prs';
import { canCaptureScreens, taskScreens } from '../store/task-screens';
import { bannerStyle, linkButtonStyle, sectionLabelStyle, theme } from '../lib/theme';
import { sf } from '../lib/fontScale';
import { isVerificationStale, summarizeVerificationRun } from '../lib/verification-run';
import { isTourOutdated } from '../lib/finish-reports';
import { errMessage, warn as logWarn } from '../lib/log';
import { parseGitHubUrl } from '../lib/github-url';
import { refreshCodeFingerprint } from '../store/task-diff';
import { AlertIcon, GitMergeIcon, SparkleIcon, SyncIcon, UploadIcon } from './icons';
import { StableLabel } from './StableLabel';

export type FinishAction = 'merge' | 'push' | 'create-pr';

interface FinishDialogProps {
  open: boolean;
  task: Task;
  initialCleanup: boolean;
  /** Opens Create pull request alone, as Write pull request… in the task menu does; closing it closes both. */
  initialCreatePr: boolean;
  tour: ChangeTourController;
  /** Opens a ready tour, or starts generating one, like the Changed files button. */
  onTourClick: () => void;
  onRegenerateTour: () => void;
  onOpenPullRequest: (url: string) => void;
  /** Starts closing the task, once its PR merged on GitHub. */
  onCloseTask: () => void;
  onPushStart: () => void;
  /** `keepOpen`: the push was the first step of creating a PR, which continues here. */
  onPushDone: (success: boolean, keepOpen: boolean) => void;
  onDiffFileClick: (file: ChangedFile) => void;
  /** Opens the project settings at the verify command and evidence checks. */
  onConfigureChecks: () => void;
  /** Closing never stops a running push; it finishes in the background. */
  onClose: () => void;
}

const SHOWN_ELSEWHERE = new Set(['Merge safety', 'Verify command', 'PR checks']);
/** Says what merging a draft PR also does; nothing to fix first. */
const DRAFT_NOTE = 'Marks the draft ready for review first.';

/**
 * One place to wrap up a task. Reads top to bottom: what blocks the merge,
 * the changed files, then "Before you merge" (whether the checks back it,
 * then the optional tour and review), then how to merge. The footer is always
 * Cancel, Push, Merge (or Close task), so a typed Tab sequence lands on the same
 * button however far loading has got; pushing does not exclude merging later.
 * Cancel stops a local merge or an update of the branch while one runs; leaving
 * the dialog another way lets it finish.
 */
/** The memory proposals ticked when the main action ran, and their project. */
interface Remembered {
  projectId: string;
  ids: readonly string[];
}
const noneRemembered: Remembered = { projectId: '', ids: [] };

export function FinishDialog(props: FinishDialogProps) {
  const merge = createMergeState(props);
  let readinessAnchor: HTMLDivElement | undefined;
  const hasChecks = () => getTaskChecks(props.task.id).length > 0;
  // Nothing configured, run or reported leaves readiness only "No verify command";
  // the review line below covers that case.
  const showReadiness = () =>
    hasChecks() ||
    !!props.task.verificationRun ||
    !!props.task.evidence ||
    !!props.task.verification?.checks.length;
  const [reviewLocation, setReviewLocation] = createSignal<{
    file: string;
    line?: number;
    side?: 'old' | 'new';
  }>();
  createEffect(() => {
    if (!props.open) setReviewLocation(undefined);
  });
  // A tour is judged against the code as it is now, edits since the last turn included.
  createEffect(
    on(
      () => props.open && !!props.tour.basis(),
      (check) => {
        if (!check) return;
        refreshCodeFingerprint(props.task.id).catch((error: unknown) =>
          logWarn('changeTour', 'Reading the code failed', { error: errMessage(error) }),
        );
      },
    ),
  );
  const push = createPushRun({
    get task() {
      return props.task;
    },
    onStart: () => props.onPushStart(),
    onDone: (success) => {
      // Both heads may have moved; the push-first blocker compares them.
      if (success) {
        merge.refetchAll();
        void pr.refetch();
      }
      props.onPushDone(success, createPrOpen());
    },
  });
  const [createPrOpen, setCreatePrOpen] = createSignal(false);
  // Opened straight to Create PR: Finish stays hidden, so there is nothing to return to.
  // Derived, not set on open, so Finish never mounts for a render before hiding.
  const prOnly = () => props.initialCreatePr;
  const finishShown = () => props.open && !prOnly();
  // Reset even when closing everything, or the next plain Finish open would mount Create PR for a render.
  const closeCreatePr = () => {
    setCreatePrOpen(false);
    if (prOnly()) props.onClose();
  };
  const pr = createFinishPr({
    get open() {
      return props.open;
    },
    get task() {
      return props.task;
    },
    // Reading an errored resource throws; treat it as an unreadable HEAD.
    headSha: () => (merge.worktreeStatus.error ? null : merge.worktreeStatus()?.head_sha),
  });
  const prMerging = () => pr.busy() === 'merge';
  // The commits reached the base another way, such as a cherry-pick, or the
  // branch holds no work, such as when it went out on another branch.
  const nothingLeft = () => merge.alreadyLanded() || merge.nothingToMerge();
  // Merged on GitHub, or nothing left to merge locally: either way closing the
  // task is all that is left.
  const landed = () => pr.mode() === 'merged' || (pr.mode() === 'local' && nothingLeft());
  // A PR merges on GitHub, so a base that moved on locally matters only where
  // GitHub reports a conflict or asks for the branch to be updated. Local
  // conflicts count only until GitHub has decided: the local base may hold
  // commits GitHub never saw.
  const showBaseSync = () => {
    const mode = pr.mode();
    if (mode !== 'pr') return mode === 'local';
    const details = pr.pr();
    return (
      details?.mergeStateStatus === 'BEHIND' ||
      details?.mergeable === 'CONFLICTING' ||
      (details?.mergeable === 'UNKNOWN' && merge.hasConflicts())
    );
  };
  // Only a failure on the current commit counts; an older run is said in readiness below.
  const verifyFailed = () => {
    const run = props.task.verificationRun;
    if (!run || merge.worktreeStatus.error) return false;
    const head = merge.worktreeStatus()?.head_sha;
    return summarizeVerificationRun(run, head).kind === 'failed' && !isVerificationStale(run, head);
  };
  // Starts ticked when the project closes tasks on merge, or when the dialog was opened to
  // finish and close. Whether the branch goes too is up to closeTask (deleteBranchOnClose).
  const [closeAfterPrMerge, setCloseAfterPrMerge] = createSignal(true);
  // Memory proposals the user ticked; accepted when the main action runs.
  const [remember, setRemember] = createSignal<string[]>([]);
  /**
   * Accepts the ticked proposals. Called only once the work landed: memory about
   * a merge that failed would describe code the base branch does not have.
   */
  const acceptRemembered = ({ projectId, ids }: Remembered) => {
    if (!ids.length) return;
    setRemember([]);
    void acceptProposals(projectId, ids).catch((error: unknown) =>
      showNotification(`Could not add to the project memory: ${errMessage(error)}`, {
        tone: 'error',
      }),
    );
  };

  // Tracks only `open`: reset reads `pushing`, and re-running when a push ends
  // would wipe the error it just reported.
  createEffect(
    on(
      () => props.open,
      (open) => {
        if (!open) return;
        push.reset();
        setCloseAfterPrMerge(props.initialCleanup || closesTaskOnMerge(props.task.projectId));
        setRemember([]);
        setCreatePrOpen(props.initialCreatePr);
      },
    ),
  );

  // Reading an errored resource throws; an unknown remote offers no push.
  const remote = () => (merge.mergeStatus.error ? undefined : merge.mergeStatus()?.remote);
  // Merging a PR is pinned to its head, so it leaves out local commits not in it.
  const prMissesCommits = () => pr.mode() === 'pr' && pr.headDiffers();
  // Push updates only the task's branch, so it cannot fix another branch's PR.
  const pushFirst = () => prMissesCommits() && !pr.otherBranch();
  // A local merge uses local commits, so pushing is only on offer, never required;
  // so is pushing beside another branch's PR, which the push leaves as it is.
  const offerPush = () =>
    (pr.mode() === 'local' || (pr.mode() === 'pr' && pr.otherBranch())) &&
    !nothingLeft() &&
    (remote() === 'unpushed' || remote() === 'differs');
  // Undefined while loading; a loaded status without a remote means there is no origin.
  const createPrRemote = () =>
    merge.mergeStatus.loading || merge.mergeStatus.error || !merge.mergeStatus()
      ? undefined
      : (remote() ?? 'none');
  const prCreated = (created: { url: string; existed: boolean; draft: boolean }) => {
    closeCreatePr();
    const number = parseGitHubUrl(created.url)?.number;
    const what = created.existed ? 'Linked' : created.draft ? 'Created draft' : 'Created';
    showNotification(`${what} pull request #${number}`, {
      tone: 'success',
      action: {
        label: 'Open on GitHub',
        run: () => void invoke(IPC.ShellOpenExternal, { url: created.url }),
      },
    });
    void pr.refetch();
  };

  // Always a merge (or Close task once landed), never Push: the footer keeps one
  // shape from the first frame so a typed Tab sequence always lands on the same action.
  const idleLabel = () => {
    if (landed()) return 'Close task';
    const method = pr.method();
    if (pr.mode() === 'pr') {
      // The PR number heads its section; the button names the action and where it runs.
      const action = `${method ? PR_MERGE_ACTIONS[method] : 'Merge'} on GitHub`;
      return pr.bypassing() ? `${action} as admin` : action;
    }
    // The target lives on the button, so the dialog needs no sentence restating it.
    // "local" because nothing is fetched before or pushed after this merge.
    // A sub-task based on its parent targets the parent's long task branch, too wide for the button.
    const intoParent = merge.basedOnParent() && merge.targetBranch() === props.task.baseBranch;
    const target = intoParent ? 'parent task' : `local ${merge.baseBranchName()}`;
    return `${merge.squash() ? 'Squash merge' : 'Merge'} into ${target}`;
  };
  const confirmLabel = () => {
    if (merge.merging()) return merge.cancelling() ? 'Cancelling…' : 'Merging...';
    return prMerging() && !landed() ? 'Merging...' : idleLabel();
  };
  // Said elsewhere in this dialog: merge safety by the notices on top, the
  // verify command by the readiness line, PR checks by the PR section.
  const readinessRows = () =>
    merge.mergeReadiness().checks.filter((check) => !SHOWN_ELSEWHERE.has(check.label));
  // A one-click create pushes and opens the PR; a push or merge beside it would race it.
  const creatingPr = () => !!oneClickPrStep(props.task.id);
  // Whatever starts beside one of these takes the branch as it was: a push during a commit
  // leaves that commit behind.
  const branchBusy = () => push.pushing() || merge.merging() || merge.worktreeBusy();
  const confirmDisabled = () => {
    if (branchBusy() || creatingPr()) return true;
    if (landed()) return false;
    if (pr.mode() === 'pr') return !!pr.busy() || !!pr.blocker();
    return !!pr.busy() || !merge.canMerge() || !!pr.localBlocker();
  };
  const confirmNote = () => {
    if (merge.merging() || prMerging() || landed()) return undefined;
    if (pushFirst()) return pushBlocker() ?? 'The PR is missing your latest commits. Push first.';
    if (pr.mode() !== 'pr') return merge.mergeBlocker() ?? pr.localBlocker();
    return pr.blocker() ?? (pr.pr()?.isDraft ? DRAFT_NOTE : undefined);
  };
  const footerNote = () => confirmNote() ?? merge.cancelled();
  /**
   * Every note on the main button but the draft one says why it is disabled;
   * it names something to fix unless a check is still running or the user is
   * typing the title it asks for.
   */
  const footerNoteBlocks = () => {
    const note = confirmNote();
    // shortcut: waits are told apart by their trailing ellipsis; have each
    // blocker return its kind if a wait ever reads otherwise.
    return Boolean(note && note !== DRAFT_NOTE && note !== EMPTY_TITLE_NOTE && !note.endsWith('…'));
  };
  // Only beside the conflict note itself; other blockers can hide it while conflicts exist.
  const canAskToResolve = () =>
    !!merge.conflictBlocker() &&
    footerNote() === merge.conflictBlocker() &&
    agentRunning(props.task, merge);
  const pushDisabled = () => branchBusy() || creatingPr() || prMerging();
  /** Why Push does nothing right now; it stays in the footer so the Tab order never shifts. */
  const pushUnavailable = (): string | undefined => {
    if (push.pushing()) return undefined;
    if (merge.worktreeBusy()) return 'Git is still working on this branch.';
    const blocker = pushBlocker();
    if (blocker) return blocker;
    if (pushFirst() || offerPush()) return undefined;
    // An empty branch counts as landed, but it was never merged: it holds nothing.
    if (pr.mode() === 'local' && merge.nothingToMerge()) return 'Nothing to push.';
    if (landed()) return 'Already merged.';
    if (pr.mode() === 'pr' && !pr.pr()) return pr.blocker();
    // .error first: reading an errored resource throws.
    if (!merge.mergeStatus.error && !merge.mergeStatus()) return 'Checking the branch…';
    return remote() ? 'Already pushed.' : 'No origin to push to.';
  };
  /**
   * Why pushing would send the wrong thing. Merge-only blockers such as
   * conflicts stay out: pushing is how a PR gets them resolved. An unreadable
   * status blocks nothing; the push reports its own error.
   */
  const pushBlocker = (): string | undefined => {
    if (merge.worktreeStatus.error) return undefined;
    if (!merge.worktreeStatus()) return 'Checking the branch…';
    if (merge.hasBranchMismatch()) return "The worktree is not on this task's branch.";
    return undefined;
  };
  const mergeAndClose = async (remembered: Remembered = noneRemembered) => {
    if (!(await merge.merge())) return;
    acceptRemembered(remembered);
    props.onClose();
  };
  /** `asIs` merges the PR without the unpushed commits, so the task stays open for them. */
  const mergePr = async (asIs = false, remembered: Remembered = noneRemembered) => {
    const number = pr.number();
    const mergedHead = pr.pr()?.headRefOid;
    const outcome = await pr.merge();
    if (outcome === 'failed') return;
    if (!closeAfterPrMerge()) keepTaskAfterMerge(props.task.id);
    if (outcome === 'queued') {
      const waiting = remembered.ids.length
        ? " The ticked memory entries wait on the project's Memory tab."
        : '';
      showNotification(
        `Merge requested for PR #${number}; GitHub has not merged it yet.${waiting}`,
      );
      props.onClose();
      return;
    }
    acceptRemembered(remembered);
    showNotification(`Merged PR #${number}`, { tone: 'success' });
    if (!asIs && !merge.requiresSeparateClose() && closeAfterPrMerge()) {
      const { id, worktreePath, branchName, baseBranch } = props.task;
      props.onClose();
      if (!(await closeIfMergedClean({ id, worktreePath, branchName, baseBranch }, mergedHead)))
        props.onCloseTask();
      return;
    }
    // Stay open: the refetched PR flips the footer to Close task.
    void pr.refetch();
  };
  const confirm = () => {
    // Read now: closing the dialog clears the ticks, and a merge's cleanup removes the task.
    const remembered = { projectId: props.task.projectId, ids: remember() };
    if (landed()) {
      acceptRemembered(remembered);
      props.onClose();
      props.onCloseTask();
    } else if (pr.mode() === 'pr') void mergePr(false, remembered);
    else void mergeAndClose(remembered);
  };

  // Judged from the dialog's own status: the panel's file list may not be mounted.
  // Until the status arrives the tour counts as possible, so the row does not jump.
  const tourDisabled = () => {
    const status = merge.worktreeStatus();
    return !!status && !status.has_committed_changes && !status.has_uncommitted_changes;
  };
  const tourOutdated = () => {
    const basis = props.tour.basis();
    return !!basis && isTourOutdated(basis, props.task);
  };
  // A disabled tour with nothing to show or cancel would be an empty box.
  const tourShown = () => !tourDisabled() || props.tour.loading() || props.tour.stops().length > 0;
  const tourBox = () => (
    <div class="finish-followup">
      <ChangeTourButton
        tour={props.tour}
        onClick={props.onTourClick}
        disabled={tourDisabled()}
        outdated={tourOutdated()}
      >
        <Show when={props.tour.stops().length > 0 && !props.tour.loading()}>
          <button
            type="button"
            class="change-tour-action change-tour-segment"
            onClick={() => props.onRegenerateTour()}
            title="Discard this tour and generate a new one"
          >
            <SyncIcon size={12} />
            Regenerate
          </button>
        </Show>
      </ChangeTourButton>
    </div>
  );

  // Screens of a change with no commits would show nothing; a past capture stays reachable.
  const screensShown = () =>
    (canCaptureScreens(props.task) && !tourDisabled()) || !!taskScreens(props.task.id);
  const retroBox = () => (
    <RetroButton
      task={props.task}
      // The retro happens in the agent's session, so Finish steps aside.
      onSent={() => props.onClose()}
    />
  );

  // The verify result, which leads "Before you merge". Opening its details or
  // running a check there is taking the tip.
  const readiness = () => (
    <Show when={showReadiness()}>
      <div ref={readinessAnchor} onClick={() => markFeatureHintSeen('finish-review')}>
        <ReadinessSection
          task={props.task}
          headSha={merge.worktreeStatus()?.head_sha}
          // Reading an errored resource throws; the line then omits "N commits ago".
          branchCommits={
            merge.branchCommits.error
              ? undefined
              : merge.branchCommits()?.map((commit) => commit.hash)
          }
          onConfigure={() => props.onConfigureChecks()}
          onStaged={() => {
            showNotification('Fix prompt staged in the task input. Review it, then send.');
            props.onClose();
          }}
          hasDetails={readinessRows().length > 0}
        >
          <MergeReadinessPanel checks={readinessRows()} />
        </ReadinessSection>
      </div>
    </Show>
  );

  return (
    <>
      <ConfirmDialog
        open={finishShown()}
        title="Finish task"
        width="560px"
        autoFocusCancel
        message={
          <div>
            <FinishLeadCards task={props.task} />
            <MergeBlockers
              task={props.task}
              state={merge}
              mode={pr.mode()}
              showBaseSync={showBaseSync()}
              open={finishShown()}
              onDone={() => props.onClose()}
              onDiffFileClick={props.onDiffFileClick}
            />
            <MergeChanges
              task={props.task}
              state={merge}
              open={finishShown()}
              onDone={() => props.onClose()}
              onDiffFileClick={props.onDiffFileClick}
            />
            {/* Through a PR the merge lands on GitHub's copy of the PR's base. */}
            <Show when={!landed()}>
              <MergeImpactLine
                task={props.task}
                open={finishShown()}
                base={
                  pr.mode() === 'pr'
                    ? (pr.pr()?.baseRefName ?? merge.targetBranch())
                    : merge.targetBranch()
                }
                viaPullRequest={pr.mode() === 'pr'}
              />
            </Show>
            {/* A sub-task's own report is context for the review, so it starts folded. */}
            <Show when={props.task.coordinatedBy && props.task.completion}>
              <details style={{ 'margin-bottom': '20px', 'font-size': '13px' }}>
                <summary style={{ ...sectionLabelStyle, 'font-size': sf(11), cursor: 'pointer' }}>
                  Agent completion report
                </summary>
                <CompletionReport
                  task={props.task}
                  headSha={merge.worktreeStatus()?.head_sha ?? undefined}
                />
              </details>
            </Show>
            <FeatureHint
              id="finish-review"
              when={finishShown() && showReadiness()}
              anchor={() => readinessAnchor}
              title="Check what backs this change"
              actions={
                hasChecks()
                  ? undefined
                  : // It leaves this dialog for the project settings.
                    [{ label: 'Configure checks', run: props.onConfigureChecks, quiet: true }]
              }
            >
              Readiness says whether the verify command passed on this commit; Details holds the
              other checks, such as coverage.
              <Show when={backgroundVerifyEnabled(props.task.id)}>
                {' '}
                It runs in the background after agent turns.
              </Show>
              <Show when={!hasChecks()}> Add a verify command to have your tests run.</Show>
            </FeatureHint>
            {/* The verify result leads; each optional step's result opens right below it. The
                review comes first: with the verify result, it says whether the work is right.
                Open loose ends go before it, since handling them changes the code it reviews. */}
            <FollowUps lead={readiness()}>
              {/* Handling them happens in the agent's session, so Finish steps aside. */}
              <FinishItems task={props.task} onSent={() => props.onClose()} />
              <Show when={store.finishReview}>
                <ReviewSection
                  task={props.task}
                  verifyFailed={verifyFailed()}
                  onReworkStaged={() => {
                    showNotification(
                      'Rework prompt staged in the task input. Review it, then send.',
                    );
                    props.onClose();
                  }}
                  onOpenFile={(file, line) => setReviewLocation({ file, line, side: 'new' })}
                />
              </Show>
              <FinishCards task={props.task} />
              <Show when={tourShown()}>{tourBox()}</Show>
              <Show when={screensShown()}>
                <ScreensFollowUp
                  taskId={props.task.id}
                  disabled={tourDisabled()}
                  headSha={merge.worktreeStatus()?.head_sha}
                />
              </Show>
              {retroBox()}
            </FollowUps>
            {/* Without a PR the section only offers one, where the PR shows once it exists;
                without an origin, or with nothing left to merge, it needs no word on PRs. */}
            <Show
              when={taskPrUrl(props.task)}
              fallback={
                <Show when={remote() && !nothingLeft()}>
                  <CreatePrEntry
                    disabled={branchBusy()}
                    creating={creatingPr()}
                    onCreate={() => void createPrInOneClick(props.task.id)}
                    onWrite={() => setCreatePrOpen(true)}
                  />
                </Show>
              }
            >
              <FinishPrSection
                task={props.task}
                pr={pr}
                disabled={branchBusy()}
                onOpenPullRequest={(url) => props.onOpenPullRequest(url)}
                onStaged={() => {
                  showNotification('Prompt staged in the task input. Review it, then send.');
                  props.onClose();
                }}
              >
                {/* Merging now would leave work out of the PR, so this warns rather than hints.
                    Merge as is is rare and leaves local commits behind, so it sits apart from
                    the footer's Merge. */}
                <Show when={prMissesCommits()}>
                  <p
                    style={{
                      ...bannerStyle(theme.warning),
                      'font-size': '13px',
                      margin: '0 0 8px',
                    }}
                  >
                    <AlertIcon size={13} style={{ 'vertical-align': '-2px' }} />{' '}
                    <strong>PR #{pr.number()} is missing your latest commits.</strong>{' '}
                    {pushFirst()
                      ? 'Push them before merging, or merge without them; the task stays open for them.'
                      : "Push updates only this task's branch, not the PR's. Merge without them, and the task stays open for them, or merge locally instead."}{' '}
                    <button
                      type="button"
                      style={linkButtonStyle}
                      disabled={pushDisabled() || !!pr.busy() || !!pr.blocker(true)}
                      title={
                        pr.pr()?.isDraft ? 'Marks the draft ready for review first.' : undefined
                      }
                      onClick={() => void mergePr(true)}
                    >
                      Merge as is
                    </button>
                  </p>
                </Show>
                <PrMergeRoute taskId={props.task.id} pr={pr} disabled={branchBusy()} />
              </FinishPrSection>
            </Show>
            <Show when={!landed()}>
              <PrSearchFailed taskId={props.task.id} pr={pr} disabled={branchBusy()} />
            </Show>
            {/* Cleanup and squash mean nothing without commits; while that is unknown they stay, so nothing jumps. */}
            <Show
              when={
                pr.mode() === 'local' &&
                !nothingLeft() &&
                !(merge.worktreeStatus() && !merge.hasCommittedChangesToMerge())
              }
            >
              <div style={{ 'margin-top': '12px' }}>
                <MergeOptions task={props.task} state={merge} />
              </div>
            </Show>
            {/* Parents close separately to detach their children, so they get no opt-out. */}
            <Show when={pr.mode() === 'pr' && pr.pr() && !merge.requiresSeparateClose()}>
              <div style={{ 'margin-top': '12px' }}>
                <CleanupOption
                  task={props.task}
                  checked={closeAfterPrMerge()}
                  onChange={setCloseAfterPrMerge}
                >
                  Close task after merge
                </CleanupOption>
              </div>
            </Show>
            {/* Last before the push output: it arrives after a read, so nothing above moves. */}
            <FinishMemoryProposals
              task={props.task}
              open={finishShown()}
              selected={remember()}
              onChange={setRemember}
            />
            <Show when={push.pushing() || push.output() || push.error()}>
              <div style={{ 'margin-top': '12px' }}>
                <PushSection run={push} />
              </div>
            </Show>
          </div>
        }
        confirmDisabled={confirmDisabled()}
        confirmFocusable
        footerNote={footerNote()}
        footerNoteBlocks={footerNoteBlocks()}
        footerNoteAction={
          <Show when={canAskToResolve()}>
            <button
              type="button"
              class="btn-with-icon"
              disabled={branchBusy()}
              title="Close the dialog and ask the agent to rebase and resolve the conflicts"
              style={buttonStyle(true, branchBusy())}
              onClick={() => void askAgentToRebase(props.task, merge, props.onClose)}
            >
              <SparkleIcon size={12} />
              Rebase with AI
            </button>
          </Show>
        }
        confirmLoading={merge.merging() || prMerging()}
        confirmLabel={confirmLabel()}
        // A second click on Cancel must not land on Push once the merge has ended.
        confirmReserve={idleLabel()}
        confirmIcon={landed() ? undefined : <GitMergeIcon size={14} />}
        extraActions={
          <button
            type="button"
            class="btn-secondary btn-with-icon"
            aria-disabled={pushDisabled() || !!pushUnavailable()}
            title={pushUnavailable() ?? `Push ${props.task.branchName} to origin without merging`}
            onClick={() => {
              if (!pushDisabled() && !pushUnavailable()) void push.start();
            }}
          >
            <UploadIcon size={12} />
            <StableLabel text={push.pushing() ? 'Pushing…' : 'Push'} reserve="Pushing…" />
          </button>
        }
        // Both labels keep their widths, so starting a push moves no footer button.
        cancelLabel={
          <StableLabel
            text={push.pushing() && !merge.cancellable() ? 'Close' : 'Cancel'}
            reserve="Cancel"
          />
        }
        onConfirm={confirm}
        onCancel={() => (merge.cancellable() ? merge.cancel() : props.onClose())}
        onDismiss={() => props.onClose()}
      />
      <CreatePrDialog
        open={props.open && createPrOpen()}
        task={props.task}
        base={merge.baseBranchName()}
        remote={createPrRemote()}
        commits={merge.branchCommits.error ? undefined : merge.branchCommits()}
        push={push}
        onCreated={prCreated}
        backLabel={prOnly() ? 'Cancel' : 'Back to Finish'}
        onClose={closeCreatePr}
      />
      {/* Keep the review provider alive so returning to Finish preserves draft comments. */}
      <DiffViewerDialog
        scrollToFile={props.open ? (reviewLocation()?.file ?? null) : null}
        scrollToLine={reviewLocation()?.line}
        scrollToSide={reviewLocation()?.side}
        closeLabel="Back to Finish"
        taskName={props.task.name}
        worktreePath={props.task.worktreePath}
        baseBranch={merge.targetBranch()}
        branchName={props.task.branchName}
        projectRoot={getProject(props.task.projectId)?.path}
        coverageReportPath={getProject(props.task.projectId)?.coverageReportPath}
        taskId={props.task.id}
        agentId={merge.selectedAgentId()}
        gitIsolation={props.task.gitIsolation}
        onClose={() => setReviewLocation(undefined)}
      />
    </>
  );
}
