import { createEffect, createSignal, For, on, Show } from 'solid-js';
import {
  applySuggestedSpTags,
  createSuggestedSpTags,
  listSpTags,
  setSpCategoryTag,
  setSpGrouping,
  setSpPickBlock,
  setSpUnplannedTag,
  setTaskNameModel,
  spConnection,
  store,
} from '../store/store';
import {
  isSpGrouping,
  missingSpBlockTags,
  type SpGrouping,
  type SpTag,
} from '../../electron/shared/super-productivity-blocks';
import { TASK_NAME_MODELS, type TaskNameModelId } from '../../electron/shared/task-name-model';
import {
  SettingsButton,
  SettingsCheckboxRow,
  SettingsRow,
  SettingsSelect,
  modelOptions,
} from './settings/settings-ui';
import { theme } from '../lib/theme';

const GROUPINGS: { value: SpGrouping; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'project', label: 'By project' },
  { value: 'block', label: 'By block' },
];

const GROUPING_HINT: Record<SpGrouping, string> = {
  off: 'Each task gets its own row in Super Productivity.',
  project:
    "New tasks become subtasks of one task named after the project, so Super Productivity's Today shows one row per project.",
  block:
    'New tasks become subtasks of a block: a task you planned for today in the linked Super Productivity project. Everything else goes to one Unplanned task per project, so you see what you planned and what just happened.',
};

/** How new tasks are grouped in Super Productivity. Blocks work without any tags. */
export function SpGroupingSettings() {
  // null until loaded, so an unreachable app isn't shown as one without tags.
  const [tags, setTags] = createSignal<SpTag[] | null>(null);

  createEffect(
    on(
      () => store.superProductivityGrouping === 'block' && spConnection() === 'connected',
      (needsTags) => {
        if (needsTags) void listSpTags().then((list) => list && setTags(list));
      },
    ),
  );

  const [creating, setCreating] = createSignal(false);
  const [createError, setCreateError] = createSignal<string | null>(null);

  async function createTags() {
    if (creating()) return;
    setCreating(true);
    setCreateError(null);
    const res = await createSuggestedSpTags();
    setCreating(false);
    if (res.ok) {
      setTags(res.value);
      return;
    }
    setCreateError(
      res.reason === 'unsupported'
        ? 'This version of Super Productivity can’t create tags from here. Update it, or create them there.'
        : 'Could not create the tags in Super Productivity',
    );
    // Some may have been created before it failed.
    const list = await listSpTags();
    if (list) setTags(list);
  }

  function changeGrouping(value: string) {
    if (!isSpGrouping(value)) return;
    setSpGrouping(value);
    if (value === 'block') {
      void listSpTags().then((list) => {
        if (!list) return;
        setTags(list);
        applySuggestedSpTags(list);
      });
    }
  }

  const unplannedId = () => store.superProductivityUnplannedTag?.id ?? '';
  const isCategory = (tag: SpTag) =>
    store.superProductivityCategoryTags.some((t) => t.id === tag.id);

  return (
    <>
      <SettingsSelect
        label="Group tasks"
        value={store.superProductivityGrouping}
        options={GROUPINGS}
        onChange={changeGrouping}
        description={GROUPING_HINT[store.superProductivityGrouping]}
      />
      <Show when={store.superProductivityGrouping === 'block'}>
        <SettingsCheckboxRow
          label="Pick the block with a model"
          checked={store.superProductivityPickBlock}
          onChange={setSpPickBlock}
          description="Ask the task-naming model which block a new task belongs to. Sends the prompt, the titles of today's blocks in that project and your category names to its provider. When off, a task goes to Unplanned unless you pick a block in the New task form."
        />
        <Show when={store.superProductivityPickBlock}>
          <SettingsSelect
            label="Model"
            value={store.taskNameModel}
            options={modelOptions(TASK_NAME_MODELS)}
            onChange={(id) => setTaskNameModel(id as TaskNameModelId)}
            description="The same choice as the naming model under Tasks. Project settings can turn picking off for a project."
          />
        </Show>
        <Show when={tags()}>
          {(list) => (
            <>
              <Show when={missingSpBlockTags(list()).length > 0}>
                <SettingsRow
                  label="Suggested tags"
                  error={createError()}
                  description={`Optional. Adds ${missingSpBlockTags(list()).join(', ')} to Super Productivity, to show there where your time went.`}
                >
                  <SettingsButton
                    disabled={creating()}
                    busy={creating()}
                    busyLabel="Creating…"
                    onClick={() => void createTags()}
                  >
                    Create suggested tags
                  </SettingsButton>
                </SettingsRow>
              </Show>
              <SettingsRow
                label="Category tags"
                description="Optional. With categories picked, only tasks carrying one of them count as blocks, and the model tags unplanned work with the one that fits."
              >
                <fieldset class="settings-controls" aria-label="Categories">
                  <For each={list().filter((tag) => tag.id !== unplannedId())}>
                    {(tag) => (
                      <label class="settings-tag">
                        <input
                          type="checkbox"
                          checked={isCategory(tag)}
                          onChange={(e) => setSpCategoryTag(tag, e.currentTarget.checked)}
                          style={{ 'accent-color': theme.accent, cursor: 'inherit' }}
                        />
                        {tag.title}
                      </label>
                    )}
                  </For>
                </fieldset>
              </SettingsRow>
              <SettingsSelect
                label="Unplanned tag"
                description="Optional. Marks the Unplanned tasks in Super Productivity."
                value={unplannedId()}
                options={[
                  { value: '', label: 'No tag' },
                  ...list().map((tag) => ({ value: tag.id, label: tag.title })),
                ]}
                onChange={(id) => setSpUnplannedTag(list().find((tag) => tag.id === id))}
              />
            </>
          )}
        </Show>
      </Show>
    </>
  );
}
