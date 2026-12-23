import { createSignal } from 'solid-js';
import { normalizeBranchPattern } from '../../electron/shared/branch-name';
import type { ProjectIconId } from '../lib/project-icon';
import type {
  GitIsolationMode,
  Project,
  RunCommand,
  TerminalBookmark,
  WorktreeInclude,
} from '../store/types';
import { finalizeChecks, type CheckDraft } from './ProjectChecksFields';
import {
  envDraftsFrom,
  envDraftsError,
  finalizeEnvDrafts,
  type EnvDraft,
} from './project-env-drafts';

/** Editable copy of a project's settings, saved only when the dialog saves. */
export function createProjectSettingsForm() {
  const [name, setName] = createSignal('');
  const [color, setColor] = createSignal('');
  const [icon, setIcon] = createSignal<ProjectIconId | undefined>();
  const [allowPeerAccess, setAllowPeerAccess] = createSignal(false);
  const [branchPrefix, setBranchPrefix] = createSignal('task');
  const [deleteBranchOnClose, setDeleteBranchOnClose] = createSignal(true);
  const [closeTaskOnMerge, setCloseTaskOnMerge] = createSignal(true);
  const [defaultGitIsolation, setDefaultGitIsolation] = createSignal<GitIsolationMode>('worktree');
  const [defaultBaseBranch, setDefaultBaseBranch] = createSignal('');
  const [startFromLocalBase, setStartFromLocalBase] = createSignal(false);
  const [coverageReportPath, setCoverageReportPath] = createSignal('');
  const [verifyCommand, setVerifyCommand] = createSignal('');
  const [evidenceChecks, setEvidenceChecks] = createSignal<CheckDraft[]>([]);
  const [verifyAutoRun, setVerifyAutoRun] = createSignal(true);
  const [bookmarks, setBookmarks] = createSignal<TerminalBookmark[]>([]);
  const [runCommands, setRunCommands] = createSignal<RunCommand[]>([]);
  const [agentEnv, setAgentEnv] = createSignal<EnvDraft[]>([]);
  const [extraFolders, setExtraFolders] = createSignal<string[]>([]);
  const [setupScript, setSetupScript] = createSignal('');
  const [teardownScript, setTeardownScript] = createSignal('');
  const [suspendScript, setSuspendScript] = createSignal('');
  const [resumeScript, setResumeScript] = createSignal('');
  // Off keeps today's per-task defaults; the list is only saved while on.
  const [includesEnabled, setIncludesEnabled] = createSignal(false);
  const [includes, setIncludes] = createSignal<WorktreeInclude[]>([]);
  // True while a just-enabled list waits for its default seed.
  const [includesSeeding, setIncludesSeeding] = createSignal(false);

  function load(p: Project) {
    setName(p.name);
    setColor(p.color);
    setIcon(p.icon);
    setAllowPeerAccess(p.allowPeerAccess === true);
    setBranchPrefix(normalizeBranchPattern(p.branchPrefix ?? 'task'));
    setDeleteBranchOnClose(p.deleteBranchOnClose ?? true);
    setCloseTaskOnMerge(p.closeTaskOnMerge ?? true);
    setDefaultGitIsolation(p.defaultGitIsolation ?? 'worktree');
    setDefaultBaseBranch(p.defaultBaseBranch ?? '');
    setStartFromLocalBase(p.startFromLocalBase === true);
    setCoverageReportPath(p.coverageReportPath ?? '');
    setVerifyCommand(p.verifyCommand ?? '');
    setEvidenceChecks(p.evidenceChecks ? [...p.evidenceChecks] : []);
    setVerifyAutoRun(p.verifyAutoRun !== false);
    setBookmarks(p.terminalBookmarks ? [...p.terminalBookmarks] : []);
    setRunCommands(p.runCommands ? [...p.runCommands] : []);
    setAgentEnv(envDraftsFrom(p.agentEnv));
    setExtraFolders(p.extraFolders ? [...p.extraFolders] : []);
    setSetupScript(p.worktreeSetupScript ?? '');
    setTeardownScript(p.worktreeTeardownScript ?? '');
    setSuspendScript(p.worktreeSuspendScript ?? '');
    setResumeScript(p.worktreeResumeScript ?? '');
    setIncludesEnabled(p.worktreeIncludes !== undefined);
    setIncludes(p.worktreeIncludes ? [...p.worktreeIncludes] : []);
    setIncludesSeeding(false);
  }

  /** The fields `updateProject` stores; peer access saves separately. */
  function updates() {
    return {
      name: name().trim(),
      color: color(),
      icon: icon(),
      branchPrefix: normalizeBranchPattern(branchPrefix()),
      deleteBranchOnClose: deleteBranchOnClose(),
      closeTaskOnMerge: closeTaskOnMerge(),
      defaultGitIsolation: defaultGitIsolation(),
      defaultBaseBranch: defaultBaseBranch() || undefined,
      startFromLocalBase: startFromLocalBase(),
      coverageReportPath: coverageReportPath().trim() || undefined,
      verifyCommand: verifyCommand().trim() || undefined,
      evidenceChecks: finalizeChecks(evidenceChecks()),
      verifyAutoRun: verifyAutoRun(),
      terminalBookmarks: bookmarks(),
      runCommands: runCommands().length > 0 ? runCommands() : undefined,
      agentEnv: finalizeEnvDrafts(agentEnv()),
      extraFolders: extraFolders().length > 0 ? extraFolders() : undefined,
      worktreeSetupScript: setupScript().trim() ? setupScript() : undefined,
      worktreeTeardownScript: teardownScript().trim() ? teardownScript() : undefined,
      worktreeSuspendScript: suspendScript().trim() ? suspendScript() : undefined,
      worktreeResumeScript: resumeScript().trim() ? resumeScript() : undefined,
      worktreeIncludes: includesEnabled() && !includesSeeding() ? includes() : undefined,
    };
  }

  /** All of it, unfinished rows included, to tell whether anything changed. */
  const content = () => [updates(), allowPeerAccess(), evidenceChecks(), agentEnv()];

  return {
    name,
    setName,
    color,
    setColor,
    icon,
    setIcon,
    allowPeerAccess,
    setAllowPeerAccess,
    branchPrefix,
    setBranchPrefix,
    deleteBranchOnClose,
    setDeleteBranchOnClose,
    closeTaskOnMerge,
    setCloseTaskOnMerge,
    defaultGitIsolation,
    setDefaultGitIsolation,
    defaultBaseBranch,
    setDefaultBaseBranch,
    startFromLocalBase,
    setStartFromLocalBase,
    coverageReportPath,
    setCoverageReportPath,
    verifyCommand,
    setVerifyCommand,
    evidenceChecks,
    setEvidenceChecks,
    verifyAutoRun,
    setVerifyAutoRun,
    bookmarks,
    setBookmarks,
    runCommands,
    setRunCommands,
    agentEnv,
    setAgentEnv,
    extraFolders,
    setExtraFolders,
    setupScript,
    setSetupScript,
    teardownScript,
    setTeardownScript,
    suspendScript,
    setSuspendScript,
    resumeScript,
    setResumeScript,
    includesEnabled,
    setIncludesEnabled,
    includes,
    setIncludes,
    includesSeeding,
    setIncludesSeeding,
    /** Why the env rows can't be saved yet, or '' when they can. */
    agentEnvError: () => envDraftsError(agentEnv()),
    load,
    updates,
    content,
  };
}

export type ProjectSettingsForm = ReturnType<typeof createProjectSettingsForm>;
