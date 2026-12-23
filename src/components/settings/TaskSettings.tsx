import { Show, createSignal, onMount } from 'solid-js';
import { IPC } from '../../../electron/ipc/channels';
import { TASK_NAME_MODELS, type TaskNameModelId } from '../../../electron/shared/task-name-model';
import { invoke } from '../../lib/ipc';
import { warn } from '../../lib/log';
import { withReviewEffort } from '../../lib/task-review';
import { theme } from '../../lib/theme';
import {
  saveState,
  setAutoBabysit,
  setFinishReview,
  setKeepCommitTimes,
  setModelTaskNames,
  setReviewGuidance,
  setReviewModel,
  setTaskNameModel,
  store,
} from '../../store/store';
import { ReviewModelFields } from '../ReviewModelFields';
import {
  SettingsCheckboxRow,
  SettingsField,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  modelOptions,
  settingsFieldStyle,
} from './settings-ui';

function KeepCommitTimesSetting() {
  const [unsupported, setUnsupported] = createSignal<string | null>(null);
  onMount(() => {
    invoke<string | null>(IPC.CheckKeepCommitTimes).then(setUnsupported, (err: unknown) =>
      warn('settings', 'Could not check whether git can keep commit times', { err }),
    );
  });

  return (
    <SettingsCheckboxRow
      label="Keep original commit times when merging"
      checked={store.keepCommitTimes}
      disabled={unsupported() !== null && !store.keepCommitTimes}
      onChange={(checked) => {
        setKeepCommitTimes(checked);
        // Merges read the saved setting, and autosave can take seconds.
        void saveState();
      }}
      description={
        <>
          Merging a task, or updating it from its base, keeps each commit's own time instead of the
          time of the merge. History is then not strictly in order of committer date, so filters
          such as git log --since can miss commits.
          <Show when={unsupported()}>
            {(reason) => <span style={{ display: 'block', color: theme.fg }}>{reason()}</span>}
          </Show>
        </>
      }
    />
  );
}

/** A task from its name to its merge, in that order. */
export function TaskSettings() {
  return (
    <>
      <SettingsSection title="Names">
        <SettingsGroup>
          <SettingsCheckboxRow
            label="Name tasks with a model"
            checked={store.modelTaskNames}
            onChange={setModelTaskNames}
            description="Ask a cheap model for a short title when you start a task from a prompt. Sends the prompt to that model's provider. The branch keeps its prompt-based name."
          />
          {/* Disabled rather than hidden, so the switch above doesn't move what follows. */}
          <SettingsSelect
            label="Naming model"
            value={store.taskNameModel}
            options={modelOptions(TASK_NAME_MODELS)}
            disabled={!store.modelTaskNames}
            onChange={(id) => setTaskNameModel(id as TaskNameModelId)}
          />
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection title="Review">
        <SettingsGroup>
          <SettingsCheckboxRow
            label="Offer a review when finishing a task"
            checked={store.finishReview}
            onChange={setFinishReview}
            description="Adds a Review line to the Finish dialog. Run review sends your prompts, the branch diff and the picked checks' results to a separate model, which can read the repository but not change it. Nothing runs until you click it."
          />
          <SettingsRow
            label="Reviewer model"
            description="Runs apart from the task's agent, so no agent rates its own work."
            disabled={!store.finishReview}
          >
            <fieldset
              class="settings-controls"
              aria-label="Reviewer model"
              disabled={!store.finishReview}
            >
              <ReviewModelFields
                value={withReviewEffort(store.reviewModel)}
                onChange={(change) => setReviewModel({ ...store.reviewModel, ...change })}
                style={settingsFieldStyle}
              />
            </fieldset>
          </SettingsRow>
          <SettingsField
            stacked
            label="Review guidance"
            description="Optional notes for the reviewer, such as what matters in your codebase."
            disabled={!store.finishReview}
          >
            {(id, descriptionId) => (
              <textarea
                id={id}
                aria-describedby={descriptionId}
                rows={3}
                value={store.reviewGuidance}
                disabled={!store.finishReview}
                onChange={(e) => setReviewGuidance(e.currentTarget.value)}
                style={{ ...settingsFieldStyle, resize: 'vertical' }}
              />
            )}
          </SettingsField>
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection title="Merging and pull requests">
        <SettingsGroup>
          <KeepCommitTimesSetting />
          <SettingsCheckboxRow
            label="Babysit new pull requests automatically"
            keywords="ci"
            checked={store.autoBabysit}
            onChange={setAutoBabysit}
            description="Sends failing checks, merge conflicts and review comments from people who can push to the repository to the task's agent, for each pull request you open from now on. You can turn it off on a single task. Tasks created by Project chat follow the choice in its menu instead."
          />
        </SettingsGroup>
      </SettingsSection>
    </>
  );
}
