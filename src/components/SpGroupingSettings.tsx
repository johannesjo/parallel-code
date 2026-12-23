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
  ModelSelect,
  SettingsCard,
  SettingsCheckboxRow,
  settingsFieldStyle,
} from './settings/settings-ui';
import { theme } from '../lib/theme';

const GROUPING_LABEL: Record<SpGrouping, string> = {
  off: 'Off',
  project: 'By project',
  block: 'By block',
};

const GROUPING_HINT: Record<SpGrouping, string> = {
  off: 'Each task gets its own row in Super Productivity.',
  project:
    "New tasks become subtasks of one task named after the project, so Super Productivity's Today shows one row per project.",
  block:
    'New tasks become subtasks of a block: a task you planned for today in the linked Super Productivity project. Everything else goes to one Unplanned task per project, so you see what you planned and what just happened.',
};

const hintStyle = { 'font-size': '12px', color: theme.fgSubtle };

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
  const [createError, setCreateError] = createSignal('');

  async function createTags() {
    if (creating()) return;
    setCreating(true);
    setCreateError('');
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
      <label
        data-setting="Group tasks"
        style={{ display: 'flex', 'flex-direction': 'column', gap: '2px', padding: '8px 0' }}
      >
        <span
          style={{ display: 'flex', 'align-items': 'center', gap: '10px', 'font-size': '14px' }}
        >
          <span style={{ color: theme.fg }}>Group tasks</span>
          <select
            value={store.superProductivityGrouping}
            onChange={(e) => changeGrouping(e.currentTarget.value)}
            style={{ ...settingsFieldStyle, 'font-size': '13px', cursor: 'pointer' }}
          >
            <For each={Object.entries(GROUPING_LABEL)}>
              {([id, label]) => <option value={id}>{label}</option>}
            </For>
          </select>
        </span>
        <span style={hintStyle}>{GROUPING_HINT[store.superProductivityGrouping]}</span>
      </label>
      <Show when={store.superProductivityGrouping === 'block'}>
        <SettingsCheckboxRow
          label="Pick the block with a model"
          checked={store.superProductivityPickBlock}
          onChange={setSpPickBlock}
          description="Ask the task-naming model which block a new task belongs to; sends the prompt, the titles of today's blocks in that project and your category names to its provider. Off, a task goes to Unplanned unless you pick a block in the New task form"
        />
        <Show when={store.superProductivityPickBlock}>
          <ModelSelect
            label="Model"
            value={store.taskNameModel}
            choices={TASK_NAME_MODELS}
            onChange={(id) => setTaskNameModel(id as TaskNameModelId)}
            hint="Also names tasks, when that is on under AI assist. Project settings can turn picking off for a project."
          />
        </Show>
        <Show when={tags()}>
          {(list) => (
            <SettingsCard gap="10px" setting="Tags">
              <span style={{ 'font-size': '13px', color: theme.fg }}>Tags (optional)</span>
              <span style={hintStyle}>Tags show in Super Productivity where your time went.</span>
              <Show when={missingSpBlockTags(list()).length > 0}>
                <div style={{ display: 'flex', 'flex-direction': 'column', gap: '4px' }}>
                  <button
                    type="button"
                    class="btn-secondary"
                    disabled={creating()}
                    onClick={() => void createTags()}
                    style={{
                      ...settingsFieldStyle,
                      'align-self': 'flex-start',
                      'font-size': '13px',
                      cursor: 'pointer',
                    }}
                  >
                    {creating() ? 'Creating…' : 'Create suggested tags'}
                  </button>
                  <span style={hintStyle}>
                    Adds {missingSpBlockTags(list()).join(', ')} to Super Productivity.
                  </span>
                </div>
              </Show>
              <Show when={createError()}>
                <div role="alert" style={{ 'font-size': '12px', color: theme.error }}>
                  {createError()}
                </div>
              </Show>
              <label style={{ display: 'flex', 'align-items': 'center', gap: '10px' }}>
                <span style={{ 'font-size': '13px', color: theme.fg }}>Unplanned</span>
                <select
                  value={unplannedId()}
                  onChange={(e) =>
                    setSpUnplannedTag(list().find((t) => t.id === e.currentTarget.value))
                  }
                  style={{ ...settingsFieldStyle, 'font-size': '13px', cursor: 'pointer' }}
                >
                  <option value="">No tag</option>
                  <For each={list()}>{(tag) => <option value={tag.id}>{tag.title}</option>}</For>
                </select>
              </label>
              <fieldset style={{ border: 'none', margin: '0', padding: '0', 'min-width': '0' }}>
                <legend style={{ 'font-size': '13px', color: theme.fg, padding: '0 0 6px' }}>
                  Categories
                </legend>
                <div style={{ display: 'flex', 'flex-wrap': 'wrap', gap: '6px 16px' }}>
                  <For each={list().filter((tag) => tag.id !== unplannedId())}>
                    {(tag) => (
                      <label
                        style={{
                          display: 'flex',
                          'align-items': 'center',
                          gap: '6px',
                          'font-size': '13px',
                          color: theme.fg,
                          cursor: 'pointer',
                        }}
                      >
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
                </div>
              </fieldset>
              <span style={hintStyle}>
                With categories picked, only tasks carrying one of them count as blocks, and the
                model tags unplanned work with the one that fits.
              </span>
            </SettingsCard>
          )}
        </Show>
      </Show>
    </>
  );
}
