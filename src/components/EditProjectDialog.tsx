import { createSignal, createEffect, createUniqueId, For, on, Show, type JSX } from 'solid-js';
import { Dialog } from './Dialog';
import { DialogFooter } from './DialogFooter';
import {
  updateProject,
  spConnection,
  listSpProjects,
  setProjectSpMapping,
  setProjectSpPickBlock,
  store,
} from '../store/store';
import type { SpProject } from '../../electron/shared/super-productivity';
import { errMessage } from '../lib/log';
import { theme } from '../lib/theme';
import type { Project } from '../store/types';
import { ImportWorktreesDialog } from './ImportWorktreesDialog';
import { RemoveProjectConfirm } from './RemoveProjectConfirm';
import { updateProjectCoordination } from '../store/projects';
import { isDocumentProject, isPlannableProject } from '../store/projects';
import {
  ProjectCheckbox,
  ProjectField,
  ProjectSection,
  projectInputStyle,
} from './ProjectDialogParts';
import { ProjectBookmarksField } from './ProjectBookmarksField';
import { ProjectRunCommandsField } from './ProjectRunCommandsField';
import { ProjectEnvVarsField } from './ProjectEnvVarsField';
import { ProjectExtraFoldersField } from './ProjectExtraFoldersField';
import { ProjectColorPicker } from './ProjectColorPicker';
import { ProjectIconField } from './ProjectIconField';
import { ProjectFolderField } from './ProjectFolderField';
import { ProjectTaskSection } from './ProjectTaskSection';
import { ProjectWorktreeSetupSection } from './ProjectWorktreeSetupSection';
import { ProjectChatSettingsSection } from './ProjectChatSettingsSection';
import { ProjectVerificationSection } from './ProjectVerificationSection';
import { createProjectSettingsForm } from './project-settings-form';
import { DialogTabs, dialogTabId, dialogTabPanelId, type DialogTab } from './DialogTabs';

interface EditProjectDialogProps {
  project: Project | null;
  /** Opens on this tab instead of the name; one the project does not have is ignored. */
  openOn?: ProjectTab;
  onClose: () => void;
}

type ProjectTab = 'general' | 'tasks' | 'verification' | 'chat';

export function EditProjectDialog(props: EditProjectDialogProps) {
  const titleId = createUniqueId();
  const tabPrefix = createUniqueId();
  const form = createProjectSettingsForm();
  const [tab, setTab] = createSignal<ProjectTab>('general');
  const [saving, setSaving] = createSignal(false);
  const [saveError, setSaveError] = createSignal('');
  const [showImportDialog, setShowImportDialog] = createSignal(false);
  const [confirmRemove, setConfirmRemove] = createSignal(false);
  const [spProjectId, setSpProjectId] = createSignal('');
  const [spPickBlock, setSpPickBlock] = createSignal(true);
  // null until loaded: the mapping is only saved from a list the user saw.
  const [spProjects, setSpProjects] = createSignal<SpProject[] | null>(null);
  // Drops a list that arrives after the dialog moved on to another project.
  let spProjectsLoad = 0;
  /** Branch and worktree settings only mean something where tasks run. */
  const isDocument = () => isDocumentProject(props.project ?? undefined);
  const showsSpPickBlock = () =>
    store.superProductivityGrouping === 'block' &&
    store.superProductivityPickBlock &&
    !isDocument();
  const showsTaskSettings = () => props.project?.isGitRepo !== false && !isDocument();
  const showsChat = () => isPlannableProject(props.project?.id ?? null);
  // A document project runs no tasks, so it gets General alone and no tab strip.
  const tabs = (): DialogTab<ProjectTab>[] =>
    isDocument()
      ? [{ id: 'general', label: 'General' }]
      : [
          { id: 'general', label: 'General' },
          { id: 'tasks', label: 'Tasks' },
          { id: 'verification', label: 'Verification' },
          ...(showsChat() ? [{ id: 'chat' as const, label: 'Project chat' }] : []),
        ];
  const content = () => JSON.stringify([form.content(), spProjectId(), spPickBlock()]);
  let openedWith = '';
  let nameRef!: HTMLInputElement;
  let verifyRef: HTMLInputElement | undefined;

  // Sync the form when a project opens. Keyed on identity, not fields: saving
  // updates the stored project while a peer-access save is still pending, and a
  // re-sync then would reset the form and move focus mid-save.
  createEffect(
    on(
      () => props.project,
      (p) => {
        if (!p) return;
        form.load(p);
        const first = tabs().find((t) => t.id === props.openOn)?.id ?? 'general';
        setTab(first);
        setSaveError('');
        setConfirmRemove(false);
        setSpProjectId(p.superProductivityProjectId ?? '');
        setSpPickBlock(p.superProductivityPickBlock !== false);
        openedWith = content();
        setSpProjects(null);
        // Bumped on every opening, so a list still loading from an earlier one is dropped.
        const load = ++spProjectsLoad;
        if (spConnection() !== 'not_configured' && !isDocumentProject(p)) {
          void listSpProjects().then((list) => {
            if (load === spProjectsLoad) setSpProjects(list);
          });
        }
        requestAnimationFrame(() => {
          if (first === 'chat') document.getElementById(dialogTabId(tabPrefix, first))?.focus();
          else (first === 'verification' && verifyRef ? verifyRef : nameRef)?.focus();
        });
      },
    ),
  );

  const canSave = () => form.name().trim().length > 0 && !form.agentEnvError();
  const saveDisabled = () => !canSave() || saving();
  const saveBlockedReason = () => {
    if (!form.name().trim()) return 'Enter a project name to save';
    // The env rows sit on the Tasks tab, so the reason has to show here too.
    if (form.agentEnvError()) return 'Fix the environment variables on the Tasks tab to save';
    return undefined;
  };
  const saveOnEnter = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.isComposing && canSave()) void handleSave();
  };

  async function handleSave() {
    if (!canSave() || !props.project || saving()) return;
    setSaving(true);
    setSaveError('');
    const projectId = props.project.id;
    const peerConsent = form.allowPeerAccess();
    const syncPolicy = showsTaskSettings();
    // Local fields save first: a failed peer-access update in the main process must
    // not drop unrelated edits. The dialog stays open to report and retry it.
    updateProject(projectId, form.updates());
    if (spProjects() !== null) setProjectSpMapping(projectId, spProjectId() || undefined);
    if (showsSpPickBlock()) setProjectSpPickBlock(projectId, spPickBlock());
    try {
      if (syncPolicy) await updateProjectCoordination(projectId, peerConsent);
      props.onClose();
    } catch (error) {
      setSaveError(errMessage(error));
    } finally {
      setSaving(false);
    }
  }

  // Panels stay mounted and are only hidden, so a running "Suggest with AI"
  // or an unsaved bookmark draft survives a tab switch.
  const TabPanel = (panelProps: { id: ProjectTab; children: JSX.Element }) => (
    <div
      role={tabs().length > 1 ? 'tabpanel' : undefined}
      id={dialogTabPanelId(tabPrefix, panelProps.id)}
      aria-labelledby={tabs().length > 1 ? dialogTabId(tabPrefix, panelProps.id) : undefined}
      hidden={tab() !== panelProps.id}
      data-dialog-scroll={tab() === panelProps.id ? '' : undefined}
      style={{
        flex: '1 1 auto',
        'min-height': '0',
        'overflow-y': 'auto',
        // Reach into the panel padding so the scrollbar sits at its edge
        // and focus rings on the inputs are not clipped.
        margin: '0 -24px 0 -4px',
        padding: '4px 24px 4px 4px',
        display: tab() === panelProps.id ? 'flex' : 'none',
        'flex-direction': 'column',
        gap: '24px',
      }}
    >
      {panelProps.children}
    </div>
  );

  return (
    <Dialog
      open={props.project !== null}
      onClose={props.onClose}
      closeOnBackdrop={content() === openedWith}
      width="520px"
      labelledBy={titleId}
      // Fixed height: switching tabs must not resize the dialog under the pointer.
      // Tall enough that Verification, the longest tab, fits on common screens;
      // the 32px margin keeps the backdrop visible on short windows.
      panelStyle={{
        overflow: 'hidden',
        height: 'min(900px, calc(100vh - 32px))',
        'max-height': 'calc(100vh - 32px)',
      }}
    >
      <Show when={props.project}>
        {(project) => (
          <>
            <h2
              id={titleId}
              style={{
                'flex-shrink': '0',
                margin: '0',
                'font-size': '17px',
                color: theme.fg,
                'font-weight': '600',
              }}
            >
              Project settings
            </h2>

            <Show when={tabs().length > 1}>
              <DialogTabs
                tabs={tabs()}
                active={tab()}
                onChange={setTab}
                idPrefix={tabPrefix}
                label="Project settings sections"
              />
            </Show>

            <TabPanel id="general">
              <ProjectField label="Name">
                {(id) => (
                  <input
                    id={id}
                    ref={nameRef}
                    class="input-field"
                    type="text"
                    value={form.name()}
                    onInput={(e) => form.setName(e.currentTarget.value)}
                    onKeyDown={saveOnEnter}
                    style={projectInputStyle}
                  />
                )}
              </ProjectField>

              <ProjectColorPicker color={form.color()} onChange={form.setColor} />
              <ProjectIconField icon={form.icon()} color={form.color()} onChange={form.setIcon} />

              <ProjectFolderField
                projectId={project().id}
                path={project().path}
                onRelinked={() => props.onClose()}
                onRemove={() => setConfirmRemove(true)}
              />

              <Show when={spProjects()}>
                {(list) => (
                  <ProjectField
                    label="Super Productivity project"
                    hint="Tasks you focus here are created and tracked in this project. Without one, they land in the project open in Super Productivity, or its default project."
                  >
                    {(id) => (
                      <select
                        id={id}
                        class="project-select"
                        value={spProjectId()}
                        onChange={(e) => setSpProjectId(e.currentTarget.value)}
                      >
                        <option value="">Not linked</option>
                        <For each={list()}>
                          {(spProject) => <option value={spProject.id}>{spProject.title}</option>}
                        </For>
                        <Show when={spProjectId() && !list().some((sp) => sp.id === spProjectId())}>
                          <option value={spProjectId()}>(archived or deleted project)</option>
                        </Show>
                      </select>
                    )}
                  </ProjectField>
                )}
              </Show>
              <Show when={showsSpPickBlock()}>
                <ProjectCheckbox
                  label="Let a model pick the Super Productivity block"
                  checked={spPickBlock()}
                  onChange={setSpPickBlock}
                  description="Off, this project's prompts and block titles are not sent to it for that, and new tasks go to Unplanned unless you pick a block."
                />
              </Show>
            </TabPanel>

            <Show when={!isDocument()}>
              <TabPanel id="tasks">
                <Show when={showsTaskSettings()}>
                  <ProjectTaskSection
                    form={form}
                    onImportWorktrees={() => setShowImportDialog(true)}
                    onEnter={saveOnEnter}
                  />

                  <ProjectWorktreeSetupSection form={form} projectRoot={project().path} />

                  <ProjectSection title="Agent collaboration">
                    <ProjectCheckbox
                      label="Allow peer access between tasks"
                      checked={form.allowPeerAccess()}
                      onChange={form.setAllowPeerAccess}
                      description={
                        <>
                          Eligible top-level agents in this project can discover each other, read
                          output and diffs, and send each other messages. A message is delivered
                          once the recipient is ready and, if it runs in a terminal, you are not
                          typing there. Project chat can see the status of every open top-level task
                          and read the output of running agents, but messages only tasks it started
                          or you handed to it. Running sessions get the tools after a supported
                          restart and resume; sessions with custom MCP configuration need separate
                          setup.
                        </>
                      }
                    />
                  </ProjectSection>
                </Show>

                <ProjectSection title="Extra folders">
                  <ProjectExtraFoldersField
                    folders={form.extraFolders()}
                    projectRoot={project().path}
                    onChange={form.setExtraFolders}
                  />
                </ProjectSection>

                <ProjectSection title="Environment">
                  <ProjectEnvVarsField
                    drafts={form.agentEnv()}
                    error={form.agentEnvError()}
                    onChange={form.setAgentEnv}
                  />
                </ProjectSection>

                <ProjectSection title="Terminal">
                  <ProjectRunCommandsField
                    runs={form.runCommands()}
                    onChange={form.setRunCommands}
                  />
                  <ProjectBookmarksField
                    bookmarks={form.bookmarks()}
                    onChange={form.setBookmarks}
                  />
                </ProjectSection>
              </TabPanel>

              <TabPanel id="verification">
                <ProjectVerificationSection
                  form={form}
                  projectRoot={project().path}
                  verifyRef={(el) => (verifyRef = el)}
                />
              </TabPanel>

              <Show when={showsChat()}>
                <TabPanel id="chat">
                  <ProjectChatSettingsSection projectId={project().id} />
                </TabPanel>
              </Show>
            </Show>

            {/* The error sits beside Save, where the retry happens. */}
            <DialogFooter
              error={saveError()}
              style={{
                'margin-top': 'auto',
                'padding-top': '16px',
                'border-top': `1px solid ${theme.border}`,
              }}
            >
              <button type="button" class="btn-secondary" onClick={() => props.onClose()}>
                Cancel
              </button>
              <button
                type="button"
                class="btn-primary"
                disabled={saveDisabled()}
                title={saveBlockedReason()}
                aria-busy={saving()}
                onClick={handleSave}
              >
                {saving() ? 'Saving…' : 'Save'}
              </button>
            </DialogFooter>
            <ImportWorktreesDialog
              open={showImportDialog()}
              project={project()}
              onClose={() => setShowImportDialog(false)}
            />
            <RemoveProjectConfirm
              projectId={confirmRemove() ? project().id : null}
              onDone={() => setConfirmRemove(false)}
              onRemoved={() => props.onClose()}
            />
          </>
        )}
      </Show>
    </Dialog>
  );
}
