import { For, Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { store } from '../store/store';
import { MoreMenu } from './chat/MoreMenu';
import {
  CheckCircleIcon,
  ClockIcon,
  GitPullRequestIcon,
  ImageIcon,
  ReviewIcon,
  TourIcon,
} from './icons';
import {
  finishReports,
  finishReportsTitle,
  type FinishReportKind,
  type FinishReportsInput,
} from '../lib/finish-reports';
import { taskScreens } from '../store/task-screens';
import { taskConfidence } from '../store/confidence';
import type { Task } from '../store/types';
import { isLandedTaskState } from '../store/landing';
import { laterMenuItems } from './task-later-menu';
import { taskPrs } from '../store/task-prs';
import { shortcutHint } from '../store/keybindings';
import { oneClickPrStep } from './one-click-pr';
import { StableLabel } from './StableLabel';

export interface TaskActionsProps {
  task: Task;
  /** Opens the finish dialog: evidence, tour, then merge or push. */
  onFinish: () => void;
  /** Creates a draft PR in one click. */
  onCreatePr: () => void;
  pushing: boolean;
  pushSuccess: boolean;
  /** The ready change tour, if one was generated for the whole task. */
  tour?: FinishReportsInput['tour'];
}

const REPORT_ICONS: Record<FinishReportKind, typeof ReviewIcon> = {
  review: ReviewIcon,
  tour: TourIcon,
  screens: ImageIcon,
};

/** The task's decisions: Create PR, Finish and Later. */
export function TaskActions(props: TaskActionsProps) {
  const canFinish = () =>
    props.task.gitIsolation === 'worktree' && !isLandedTaskState(props.task.landingState);
  // Only once there are commits to propose: uncommitted work alone would open
  // an empty PR, though the menu and shortcut still offer it. Any open PR,
  // including one in a nested repository, takes its place; the branch bar
  // links it. It stays put during a push so the header never jumps.
  const canCreatePr = () =>
    canFinish() &&
    taskPrs(props.task).length === 0 &&
    !!store.taskGitStatus[props.task.id]?.has_committed_changes;
  const prStep = () => oneClickPrStep(props.task.id);
  const createPrTitle = () => {
    const step = prStep();
    if (step === 'pushing') return 'Pushing the branch and drafting the description…';
    if (step === 'creating') return 'Creating the pull request…';
    if (step) return 'Checking GitHub…';
    return `Push, draft a description and open a draft pull request into ${props.task.baseBranch ?? 'base'}${shortcutHint('app.task.createPr')}`;
  };
  // Reports for older code still show, dimmed and named as out of date, so they are not mistaken for current ones.
  const reports = () => {
    const screens = taskScreens(props.task.id);
    return finishReports({
      confidence: taskConfidence(props.task),
      tour: props.tour,
      codeFingerprint: props.task.codeFingerprint,
      ...(screens?.state === 'done' && {
        screens: {
          headSha: screens.headSha,
          capturedAt: screens.capturedAt,
          fingerprint: screens.fingerprint,
          count: screens.shots.length,
        },
      }),
      headSha: store.taskGitStatus[props.task.id]?.head_sha,
    });
  };
  // Reports run in the background after Finish closes; the button shows they are still coming.
  const generating = () =>
    [
      props.task.reviewStatus?.state === 'running' && 'Review',
      taskScreens(props.task.id)?.state === 'running' && 'Before & after',
    ].filter((label): label is string => !!label);
  const finishTitle = () => {
    const base = props.task.baseBranch ?? 'base';
    return props.pushing
      ? 'Pushing… (open to see output)'
      : finishReportsTitle(
          `Finish: merge into ${base} (locally or via PR) or push`,
          reports(),
          generating(),
        );
  };
  const finishLabel = () => {
    const named = (outdated: boolean) =>
      reports()
        .filter((report) => report.outdated === outdated)
        .map((report) => report.label)
        .join(', ');
    const parts = [
      named(false) && `current: ${named(false)}`,
      named(true) && `out of date: ${named(true)}`,
      generating().length && `generating: ${generating().join(', ')}`,
    ].filter(Boolean);
    return !props.pushing && parts.length ? `Finish, ${parts.join('; ')}` : undefined;
  };

  return (
    <div class="task-action-group" role="group" aria-label="Task actions">
      <Show when={canCreatePr()}>
        <button
          type="button"
          class="task-finish-btn task-create-pr-btn"
          title={createPrTitle()}
          // Narrow columns drop the visible label; the name stays.
          aria-label="Create PR"
          aria-busy={!!prStep()}
          // Not `disabled`: that would drop keyboard focus from the button just pressed.
          aria-disabled={!!prStep()}
          onClick={(e) => {
            e.stopPropagation();
            if (!prStep()) props.onCreatePr();
          }}
        >
          {/* Sized like the icon, so the button keeps its width while it works. */}
          <Show when={prStep()} fallback={<GitPullRequestIcon size={14} />}>
            <span
              class="inline-spinner"
              aria-hidden="true"
              style={{ width: '14px', height: '14px' }}
            />
          </Show>
          <span class="task-create-pr-label">Create PR</span>
        </button>
      </Show>
      <Show when={canFinish()}>
        <button
          type="button"
          class="task-finish-btn"
          data-state={props.pushing ? 'pushing' : props.pushSuccess ? 'pushed' : undefined}
          title={finishTitle()}
          // The report icons are hidden from screen readers; their names are here instead.
          aria-label={finishLabel()}
          onClick={(e) => {
            e.stopPropagation();
            props.onFinish();
          }}
        >
          <Show
            when={!props.pushing}
            fallback={
              <span
                class="inline-spinner"
                aria-hidden="true"
                style={{ width: '14px', height: '14px' }}
              />
            }
          >
            <CheckCircleIcon size={14} />
          </Show>
          {/* Spinner, label and hidden reports keep their room, so a push moves nothing beside Finish. */}
          <StableLabel
            text={props.pushing ? 'Pushing…' : props.pushSuccess ? 'Pushed' : 'Finish'}
            reserve="Pushing…"
          />
          <Show when={reports().length > 0 || generating().length > 0}>
            <span
              class="task-finish-reports"
              aria-hidden="true"
              style={{ visibility: props.pushing ? 'hidden' : 'visible' }}
            >
              <For each={reports()}>
                {(report) => (
                  <Dynamic
                    component={REPORT_ICONS[report.kind]}
                    size={11}
                    class={report.outdated ? 'task-finish-report-outdated' : undefined}
                  />
                )}
              </For>
              <Show when={generating().length > 0}>
                <span class="inline-spinner task-finish-generating" />
              </Show>
            </span>
          </Show>
        </button>
      </Show>
      <MoreMenu
        label="Later"
        icon={<ClockIcon size={14} />}
        class="task-finish-btn"
        items={laterMenuItems(props.task)}
      />
    </div>
  );
}
