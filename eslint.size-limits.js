/** Lines a source file may have. Tests are exempt, as are stylesheets, which ESLint does not read. */
export const MAX_LINES = 800;

/**
 * Files over `MAX_LINES`, each at the size it had when the rule came in (2026-12-28), so that
 * they stop growing. To add to one of them, move something out of it by subject, and lower its
 * limit to the new size. Raise a limit only when a split would make the file harder to follow.
 */
export const FILE_LIMITS = {
  // These two only wire modules together; both had grown past 3,000 lines before their split.
  'electron/ipc/register.ts': 250,
  'electron/remote/server.ts': 250,

  'electron/chat/claude.ts': 1416,
  'electron/documents/runs.ts': 1849,
  'electron/ipc/codex-chat.ts': 933,
  'electron/ipc/git-diff-base.ts': 832,
  'electron/ipc/git-merge.ts': 1406,
  'electron/ipc/git-undo.ts': 1157,
  'electron/ipc/git-worktree.ts': 1018,
  'electron/ipc/git.ts': 1514,
  'electron/ipc/pr-checks.ts': 943,
  'electron/ipc/pty.ts': 2082,
  'electron/mcp/coordinator/prompts.ts': 937,
  'electron/mcp/delegation.ts': 2293,
  'electron/mcp/mcp-tool-list.ts': 1263,
  'src/App.tsx': 1437,
  'src/components/ChangedFilesList.tsx': 1428,
  'src/components/KanbanPage.tsx': 1891,
  'src/components/NewTaskPanel.tsx': 2141,
  'src/components/PromptInput.tsx': 1244,
  'src/components/ScrollingDiffView.tsx': 1172,
  'src/components/TaskAITerminal.tsx': 1207,
  'src/components/TaskPanel.tsx': 1726,
  'src/components/TerminalView.tsx': 1688,
  'src/components/TilingLayout.tsx': 845,
  'src/components/UnderstandingTourDialog.tsx': 890,
  'src/components/icons.tsx': 1299,
  'src/documents/CompareView.tsx': 999,
  'src/documents/DocumentWorkspacePanel.tsx': 1390,
  'src/documents/store.ts': 1892,
  'src/graph/GraphCanvas.tsx': 1162,
  'src/investigation/ReasoningGraph.tsx': 1231,
  'src/lib/create-understanding-tour.ts': 1344,
  'src/remote/AgentDetail.tsx': 1020,
  'src/store/persistence.ts': 1990,
  'src/store/remoteTaskHandler.ts': 1058,
  'src/store/superProductivity.ts': 1228,
  'src/store/taskStatus.ts': 1817,
  'src/store/tasks.ts': 2398,
  'src/store/types.ts': 1219,
};
