# Project memory, library and coordinator plan

Status: Proposal, not started. Written 2026-12-07; revised once after a subagent review against the code (see **Review log**).

Claude's redesigned Projects (beta since 2026-09-17) makes a project the unit of work: one coordinator chat routes work to parallel threads, every thread reads and writes one shared project memory, a Library keeps files and everything the threads produce, and projects can run scheduled tasks. Parallel Code already isolates work per task, sorts tasks by what they need on the Board, lets agents create tasks over MCP and keeps a project plan in `KANBAN.md`. What it lacks is anything that outlives a single task. This plan adds five pieces, in this order:

1. **Library**: artifacts and task summaries kept after their worktree is gone.
2. **Overlap hints**: which open tasks will conflict once another lands.
3. **Project memory**: decisions and constraints every task can read, reviewed by the user.
4. **Project coordinator**: the Kanban planning agent, able to follow up on the tasks it created.
5. **Scheduled runs**: recurring prompts per project.

Each piece ships on its own. Library and overlap need no model calls. The coordinator uses the other three, and a schedule can target the coordinator.

## Product decisions

- Everything stays local and works with every supported agent. Nothing here requires Claude, a cloud session or an account.
- Memory, library and schedules live in app data, not in the repository. A repository file could make opening a hostile clone change what agents read or run, the same reason `verifyCommand` is app state (`src/store/types.ts:141-144`). Worktrees would also see stale copies of a committed file, and agents often cannot write to the main checkout.
- Nothing an agent proposes for memory reaches other tasks until the user accepts it. Memory is a channel that persists across tasks, so a prompt injection picked up from an issue or web page must not spread through it unreviewed.
- The coordinator never merges, closes or lands work. The user stays the one who integrates.
- Follow the UI and motion rules in `AGENTS.md`: neutral styling for routine information, warning colour only for real conflicts, no layout shift, no new attention elements in dense task headers or cards.

## Non-goals

- Sharing projects, memory or the library with other people.
- Running threads in the cloud. Continuing a task in Claude Code's cloud already exists and is unchanged.
- Learning the user's working style (Claude Projects claims this; it is opaque and hard to correct).
- Per-project usage numbers. Subscription meters are account-wide, so any split would be an estimate. Revisit if session-level token counts become available for every agent.

## 1. Library

Closing or merging a task removes its worktree (`deleteTask` in `electron/ipc/tasks.ts:136`), and with it the plan file, saved tours and anything else that lived only there. Change tours live only in renderer memory and are discarded when the task panel closes.

### What it keeps

| Kind         | Source                                                                 | Where it is accepted                        |
| ------------ | ---------------------------------------------------------------------- | ------------------------------------------- |
| Plan         | Plan watcher, `IPC.PlanContent` (`electron/ipc/plans.ts:198-202`)      | Main                                        |
| Agent tour   | `tour_publish`, relayed by `callRenderer` (`electron/ipc/register.ts`) | Renderer, after validation                  |
| Change tour  | Generated in the renderer                                              | Renderer, when generation completes         |
| Saved tour   | `.tour.md` written by Save tour (`tour-files.ts`)                      | Renderer, after the write                   |
| PR text      | `pr_draft_publish`, or the description of a created PR                 | Renderer, after validation                  |
| Report       | `signal_done` / `land_self` completion reports (sub-tasks only)        | Main                                        |
| Screenshots  | Before-and-after captures (`electron/ipc/task-screens.ts`)             | Main; opt-in per project, see **Retention** |
| Task summary | Written when the task leaves the store, see **Task summary**           | Renderer                                    |

Tours, PR drafts and loose ends pass through the renderer, which validates them and may reject them. Record them only after the renderer accepts them, never from the main-side relay, or the library would keep publishes the app refused.

Keep only the latest item of each kind per task, except the task summary, which is written once.

### Task summary

The summary is what makes "what did we do last month?" answerable: task name, prompts (`promptHistory`), branch, base branch, PR link, whether it was merged or closed, completion summary if any, loose ends, latest confidence rating and the agent used.

`removeTaskFromStore` (`src/store/tasks.ts:729`) is not the only way a task leaves. When the coordinator lands, merges or closes a sub-task, main sends `MCP_TaskClosed` (`electron/mcp/coordinator/teardown.ts:118,229`) and the renderer handler (`src/store/tasks.ts:1659-1697`) removes the task without calling `removeTaskFromStore`. Document agents leave through `forgetTask` (`tasks.ts:774`), which needs no summary. The comment at `tasks.ts:731` claiming a single convergence point is out of date and should be corrected in the same change.

Super Productivity already solves the same problem: `armSpCompletion` records the outcome before a merge (`tasks.ts:851`) and `fireSpCompletion` sends it from both removal paths (`tasks.ts:737` and `:1677`). Copy that shape:

- `armLibrarySummary(taskId, outcome)` before a merge or close starts, so "merged" versus "closed" is known.
- `fireLibrarySummary(taskId)` from `removeTaskFromStore` and from the `MCP_TaskClosed` handler, while the task is still readable (phase 1 of removal).
- Skip it when the whole project is being removed, as Super Productivity does (`superProductivity.ts:549`); the project's library is deleted with it.

### Storage

- `<userData>/library/<projectId>/index.json` plus `items/<itemId>.<ext>` for content. Use `getUserDataDir()` (`electron/user-data-dir.ts:25`), never `app.getPath('userData')` directly.
- Item: `{ id, kind, title, taskId, taskName, branch, createdAt, file?, bytes, pinned }`.
- Writes go through `atomicWriteFile` (`electron/mcp/atomic.ts`) **and** a per-project write queue (the `queueFileMutation` pattern in `electron/mcp/preamble.ts:42`). Atomic writes alone do not stop two read-modify-write updates from losing one another.
- Validate `projectId`, `taskId`, item ids and extensions against a strict pattern before any path join, in the IPC handler, before side effects. `.semgrep/filesystem-safety.yml` only scans `electron/mcp/**` and `register.ts`; extend it to the new module.
- New IPC channels: `LibraryRecord`, `LibraryList`, `LibraryRead`, `LibraryPin`, `LibraryDelete`. Update `electron/ipc/channel-manifest.json`, the allowlist in `electron/preload.cjs`, and run `electron/preload-allowlist.test.ts`.

### Retention

- A size cap per project (default 200 MB). The oldest unpinned items go first, screenshots before text.
- Screenshots may show secrets or user data, and today they are temporary files replaced on each run (`task-screens.ts:352`). Keeping them changes what the app retains, so it is off by default with a per-project setting.
- Removing a project deletes its library folder.

### UI

A **Library** page beside the existing project pages (`KanbanPage`, titled Plan, and `GitHubIssuesPage`), reached from the project's menu rather than another icon on the sidebar row. A list grouped by task, newest first, with kind filters and search over titles. Opening an item reuses existing viewers: Markdown viewer for plans and reports, the tour viewer for tours, the image viewer for screenshots.

### Tests

- Each source records once, only after acceptance, and replaces the previous item of its kind.
- A task closed through `MCP_TaskClosed` and one closed through `removeTaskFromStore` both get one summary, with the right outcome. Project removal writes none.
- Concurrent records to one project keep every update.
- Invalid ids are refused before any filesystem call.
- Retention prunes oldest unpinned items first and never pinned ones.

## 2. Overlap hints

The merge section already reports files both a branch and its base changed (`overlappingFiles`, `electron/ipc/git-merge.ts:541`) and real conflicts with the base (`git merge-tree --write-tree`, `git-merge.ts:512`). Nothing compares open tasks with each other.

### The question to answer

"After task A lands, will task B still merge cleanly?" A plain `git merge-tree A B` answers a different question: it uses the merge base of A and B, so if they forked from different commits of main, main's own changes show up as conflicts between them.

Instead, for a pair (A, B) on the same base branch:

1. Merge A into the base in memory: `merge-tree --write-tree base A`, then `commit-tree` on the result. `git-diff-base.ts:494-505` already does this.
2. Check B against that commit with `merge-tree --write-tree --name-only -z`.

`merge-tree` needs no worktree; run it in the project root, where every task branch ref is visible.

### Scope and cost

- Only worktree tasks (`gitIsolation === 'worktree'`) with the same base branch. Direct-mode tasks, page agents and sub-tasks merging into a parent branch are left out. Docker makes no difference: git runs on the host.
- Run the cheap `git diff --name-only base...HEAD` for every task first; run the two-step check only for pairs whose file lists intersect. A project rarely has more than about 20 open tasks, so this stays cheap.
- Uncommitted changes cannot go into `merge-tree`. Report them as file-name overlap only, labelled as uncommitted.
- Cache committed results by `(base sha, A head, B head)`. Recompute a task's pairs when its HEAD changes (the turn watcher already notices commits, `src/store/turn-watcher.ts`) or the base moves.

### Old git

`merge-tree --write-tree` needs git 2.38 or later. Today `git-merge.ts:512-521` treats any error as conflict output, so on an older git the usage error parses to zero conflicts and reads as clean. Fix this first, for the existing merge section as well:

- Exit code 1 with conflict output means conflicts.
- Any other failure means "unknown", shown as such, never as "no conflicts".
- Parse `--name-only -z` output instead of scraping messages.

### Where it shows

- **Finish dialog** of task A: "Merging this means _Fix auth_ will need a rebase (2 conflicting files)", with the file names on hover. Warning colour only for real conflicts; plain text for overlap without conflict.
- **Project board** (the running tasks filtered to one project): one quiet line per affected pair under the title bar. Not on every card: cards are a dense area, and a line that comes and goes would move content.
- The main process returns raw pairs. Any ordering (green checks, `depends:` from `KANBAN.md`, which live in the renderer: `pr-checks.ts`, `kanban.ts:148-171`) is computed in the renderer. Ranking a full merge order is deferred until someone asks for it.

New IPC: `GetProjectOverlap { projectId, tasks: [{ taskId, branch, baseBranch, worktreePath }] }` returning `{ pairs: [{ a, b, files, conflicts, uncommitted, status: 'ok' | 'unknown' }] }`.

### Tests

Git integration tests in the style of `git-merge-*.integration.test.ts`:

- Two tasks forked from different main commits, touching unrelated files: no conflict reported.
- Two tasks editing the same lines: conflict reported for the second after the first lands.
- Same file, different hunks: overlap without conflict.
- Uncommitted overlap is reported as uncommitted only.
- A failing `merge-tree` (simulated) yields `unknown`, not an empty conflict list.

## 3. Project memory

Notes, the reasoning graph and loose ends all belong to one task and go with it. Task seven does not know why task three dropped an approach.

### Entries

`<userData>/projects/<projectId>/memory.json`, written atomically through a per-project queue, ids validated as in the library.

```ts
interface MemoryEntry {
  id: string;
  text: string; // at most 500 characters
  kind: 'decision' | 'constraint' | 'fact';
  status: 'proposed' | 'active' | 'archived';
  source: { kind: 'user' } | { kind: 'agent'; taskId: string; taskName: string };
  createdAt: string;
  acceptedAt?: string;
}
```

Active entries are capped at about 8 KB in total; the Memory page shows how much is used and asks the user to archive before adding past the cap.

### Writing

- `memory_propose` MCP tool for ordinary tasks, sub-tasks and the coordinator. Input: `text`, `kind`. It returns at once; the entry is `proposed`.
- Entries the user types on the Memory page are `active` immediately.
- No automatic acceptance in v1.

### Reviewing

The **Memory page** is the review queue: proposals on top with Accept, Edit and Dismiss, each showing the task it came from. The project's page header shows a plain count of waiting proposals, no colour.

The Finish dialog is not the acceptance point. Finish-card merges (including unattended auto-merge, `finish-request-merge.ts:28-46`), phone merges (`remoteTaskHandler.ts:475`), plain closes and `land_self` all skip it, and the coordinator has no Finish step at all. If proposals are later shown in Finish as a shortcut, they start unticked: pre-ticking would turn review into a rubber stamp. Loose ends are safe to pre-tick only because they go back to the same agent.

### Reading

- `memory_read` MCP tool returning active entries, newest first, wrapped in the same untrusted-content framing peer messages use (`electron/mcp/delegation.ts:81-95`): notes recorded by earlier tasks and accepted by the user, not instructions.
- Its description says to call it before planning or starting work. There is no line in `serverInstructions()`: the comment at `mcp-tool-list.ts:957-962` says the 2048-character budget Claude Code applies is already exceeded for top-level tasks with peers, and the MCP server builds its instructions once at startup (`electron/mcp/server.ts:545-551`), so edits would not reach running sessions anyway.
- The MCP server is a separate stdio process. `memory_read` asks the main process over the existing client channel; it does not read `userData` itself.
- Agents without MCP: a per-project setting **Add project memory to the first prompt** prepends active entries to the initial prompt. Off by default.

### Tests

- A proposed entry is not returned by `memory_read` until accepted; an archived one never is.
- `memory_propose` refuses oversized text and unknown kinds.
- The cap blocks new active entries and the page explains why.
- Concurrent proposals from several tasks are all kept.

## 4. Project coordinator

The Kanban planning agent (`kanbanAgentTaskId`, `electron/shared/project-page-agents.ts`) is already a project-level agent: a hidden task in the project checkout (`gitIsolation: 'none'`), registered through `registerTaskAuthority` (`src/store/github-agent.ts:46-70`, `src/store/kanban.ts:370`), with the `page` profile. It can create independent tasks and nothing else (`delegation.ts:129-139, 365-368, 683-689`). The coordinator is that agent, able to follow up on what it started.

### What changes

1. **Ownership survives restarts.** `independentRequests` and `openIndependent` (`delegation.ts:186-194`) are in memory only, so after a restart the agent owns nothing and its open-task cap silently resets. Add a persisted `createdByTaskId` to `Task` and `PersistedTask`, carry it through `taskAuthorityInput` (`src/store/delegation.ts:72`), and rebuild ownership and the cap from it when tasks register.
2. **Follow-up through peer tools.** The child tools (`get_task_status`, `send_prompt`, `wait_for_idle`, `list_tasks`) resolve through the coordinator's own child map and require `coordinatorTaskId` to match (`delegation.ts:735-801`); independent tasks never enter it. The peer tools (`get_agent_output`, `send_agent_prompt`, `wait_for_agent_prompt`, `delegation.ts:939+`) do reach top-level tasks. Add a `coordinator` profile with `peers: true`, and in `canContact` (`delegation.ts:810-830`) allow a coordinator to contact only tasks whose `createdByTaskId` is itself. Page agents stay excluded otherwise.
3. **Safe delivery.** Use the peer queue (`queueMessage`), which waits for prompt readiness, unsent drafts and recent typing, and wraps text as untrusted (`delegation.ts:1133-1215`). Never write to a PTY directly and never use `coordinator.sendPrompt` for these tasks.
4. **Status it can report.** A `list_created_tasks` tool returning, for each owned task: name, Board lane, whether the agent is working, waiting or idle, PR link and whether a Finish request is pending. Finish requests live only in the renderer (`types.ts:487`), so the renderer pushes a small per-task status into main when they change.
5. **Context tools.** `memory_read`, `memory_propose` and a read-only `get_project_overlap`.
6. **Still forbidden:** `merge_task`, `close_task`, `land_self`. It works in the checkout and has no branch to merge into (`delegation.ts:133-136`).
7. **Plan link.** Tasks it creates attach to the `KANBAN.md` card it names, so the plan doubles as its progress report.

Keep `maxIndependentPerCreator` (`delegation.ts:197, 573`), now counted from persisted ownership.

### UI

The planning agent's pane on the Plan page is the coordinator chat; no new page. Rename its entry to **Project chat** once it can follow up. Its prompt box keeps `prefillKanbanAgentPrompt`'s rule of never replacing a draft (`kanban.ts:369-374`).

### Deferred

- A separate model or agent per created task (`create_task` `agent` / `model` fields). Useful for a cheap coordinator with strong workers; add once the basic loop works.
- Blocking waits (`wait_for_idle` equivalents) for owned tasks. Polling `list_created_tasks` is enough for v1.
- Reaching the coordinator from the phone.

### Tests

- A coordinator can read output from and message only the tasks it created; another top-level task and another project's tasks are refused.
- Ownership and the open-task cap survive a restart.
- A message to a task whose prompt box holds a draft waits instead of overwriting it.
- `merge_task`, `close_task` and `land_self` stay refused.

## 5. Scheduled runs

### Model

```ts
interface ProjectSchedule {
  id: string;
  name: string;
  cron: string; // local time
  prompt: string;
  target: 'new-task' | 'coordinator';
  agentId: string;
  enabled: boolean;
  lastRunAt?: string;
  lastTaskId?: string;
}
```

Stored on `Project.schedules` in app state, not in the repository, for the same reason as `verifyCommand`.

### Runner

- `src/store/schedules.ts` with one 60-second timer. The renderer is the right host: PR checks, usage and task status polling already run in `src/store`, `backgroundThrottling` is off (`electron/main.ts:162`) and the app quits when its last window closes, on macOS too (`main.ts:369-371`), so the renderer lives exactly as long as the app.
- `target: 'new-task'` calls `createTask({ initialPrompt })`, which validates the project path and starts the setup script itself (`tasks.ts:407-409, 523`), as independent task creation already relies on.
- `target: 'coordinator'` queues the prompt to the coordinator through the peer queue, so it never replaces a draft.
- Skip a run while `lastTaskId` is still open.
- If the stored agent is no longer installed, skip and notify.

### Missed runs

After the app was closed or the computer slept, do not start anything automatically at launch: restored agents are already being started then (`tasks.ts:727`). Show one notification per project, "Weekly triage was due on Monday", with **Run now**.

### Confirmation

Enabling a schedule the first time shows what it will do: the prompt, the agent, the next run time, that it starts a paid session, and how permissions behave. Without skip-permissions the run stops at its first permission prompt and waits; with it, it runs unattended. Tasks it starts carry a plain "Scheduled" label.

### Tests

- Next-run computation across DST changes and in different time zones.
- No run while the previous run's task is open.
- A missed run produces one notification and no task.
- A coordinator-targeted run waits for a draft in the coordinator's prompt box.

## Open questions

- Should the Library index task summaries in the phone UI, read-only? Probably later, through the existing HTTP API, reusing its token scoping.
- Should memory entries record the commit they were accepted at, so stale entries can be flagged after large changes?
- Should overlap results feed the coordinator's suggestions ("land A before B") or stay a user-facing hint only?

## Review log

**2026-12-07, first review** (subagent, checked against the code). Corrections folded into this plan:

- `removeTaskFromStore` is not the only removal path; summaries use the arm/fire pattern from Super Productivity.
- The child tools do not reach independent tasks; the coordinator uses the peer tools with an ownership rule.
- Creator ownership was in memory only; it is now persisted as `createdByTaskId`.
- The Finish dialog misses most closes and the coordinator; memory is reviewed on its own page, proposals never pre-ticked, no auto-accept.
- The server-instruction budget is already spent and fixed at startup; memory is read through a tool only.
- Pairwise `merge-tree A B` answered the wrong question; overlap now checks B against the base with A merged.
- An older git was read as "no conflicts"; failures now report "unknown".
- Library sources record only after the renderer accepts them; screenshots are opt-in; the index has a write queue and validated ids.
- Missed scheduled runs notify instead of starting at launch; the confirmation states permission behaviour.
- Overlap is shown in the Finish dialog and on the project board, not on every card.

A second review with more reasoning is planned before implementation starts.
