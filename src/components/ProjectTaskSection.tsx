import { renderBranchName } from '../../electron/shared/branch-name';
import { sectionLabelStyle } from '../lib/theme';
import { DownloadIcon } from './icons';
import { SegmentedButtons } from './SegmentedButtons';
import {
  ProjectCheckbox,
  ProjectField,
  ProjectSection,
  projectButtonStyle,
  projectHintStyle,
  projectMonoInputStyle,
} from './ProjectDialogParts';
import type { ProjectSettingsForm } from './project-settings-form';

interface ProjectTaskSectionProps {
  form: ProjectSettingsForm;
  onImportWorktrees: () => void;
  onEnter: (e: KeyboardEvent) => void;
}

/** How new tasks branch, isolate and clean up in a Git project. */
export function ProjectTaskSection(props: ProjectTaskSectionProps) {
  const form = () => props.form;
  return (
    <ProjectSection title="Branches and worktrees">
      <ProjectField
        label="Branch name"
        aside="prefix or pattern"
        hint="A prefix like task, or a pattern with {name}, {date} (YYYY-MM-DD) and {id}, e.g. session/you/{date}-{name}."
      >
        {(id) => (
          <>
            <input
              id={id}
              class="input-field"
              type="text"
              value={form().branchPrefix()}
              onInput={(e) => form().setBranchPrefix(e.currentTarget.value)}
              onKeyDown={(e) => props.onEnter(e)}
              placeholder="task"
              style={projectMonoInputStyle}
            />
            {/* Hidden, not removed, so clearing the prefix doesn't shift the form. */}
            <div
              style={{
                ...projectHintStyle,
                'font-family': "'JetBrains Mono', monospace",
                // One line, so a long pattern doesn't grow the form while typing.
                'white-space': 'nowrap',
                overflow: 'hidden',
                'text-overflow': 'ellipsis',
                visibility: form().branchPrefix().trim() ? 'visible' : 'hidden',
              }}
            >
              {renderBranchName(form().branchPrefix(), {
                name: 'Example task name',
                id: '…',
                date: new Date(),
              })}
            </div>
          </>
        )}
      </ProjectField>

      <ProjectField label="Default base branch" aside="blank = auto-detect main">
        {(id) => (
          <input
            id={id}
            class="input-field"
            type="text"
            value={form().defaultBaseBranch()}
            onInput={(e) => form().setDefaultBaseBranch(e.currentTarget.value)}
            onKeyDown={(e) => props.onEnter(e)}
            placeholder="main"
            style={projectMonoInputStyle}
          />
        )}
      </ProjectField>

      <ProjectCheckbox
        label="Start new tasks from the local base branch"
        description="Off: fetch the base branch first and start from the remote when the local branch is behind it."
        checked={form().startFromLocalBase()}
        onChange={(checked) => form().setStartFromLocalBase(checked)}
      />

      <div style={{ display: 'flex', 'flex-direction': 'column', gap: '6px' }}>
        <span style={sectionLabelStyle}>Default Git isolation</span>
        <SegmentedButtons
          options={[
            { value: 'worktree', label: 'Worktree' },
            { value: 'direct', label: 'Current branch' },
          ]}
          value={form().defaultGitIsolation()}
          onChange={(mode) => form().setDefaultGitIsolation(mode)}
        />
      </div>

      <ProjectCheckbox
        label="Delete branch and worktree when a task closes"
        checked={form().deleteBranchOnClose()}
        onChange={(checked) => form().setDeleteBranchOnClose(checked)}
      />

      <ProjectCheckbox
        label="Close a task when it is merged"
        description="Off: a merged task stays open until you close it. A local merge closes it only when closing also deletes the branch. A task Project chat started also closes once it is merged on GitHub, if nothing is left in it."
        checked={form().closeTaskOnMerge()}
        onChange={(checked) => form().setCloseTaskOnMerge(checked)}
      />

      <div style={{ display: 'flex', 'align-items': 'center', gap: '12px' }}>
        <span style={{ ...projectHintStyle, flex: '1' }}>
          Add worktrees that already exist in this repository as tasks.
        </span>
        <button
          class="btn-with-icon"
          type="button"
          onClick={() => props.onImportWorktrees()}
          style={projectButtonStyle}
        >
          <DownloadIcon size={12} />
          Import worktrees…
        </button>
      </div>
    </ProjectSection>
  );
}
