# Project memory, library and coordinator plan

Status: Proposal, not started. Written 2026-12-07; revised twice after reviews against the code (see **Review log**).

Claude's redesigned Projects (beta since 2026-09-17) makes a project the unit of work: one coordinator chat routes work to parallel threads, every thread reads and writes one shared project memory, a Library keeps files and everything the threads produce, and projects can run scheduled tasks. Parallel Code already isolates work per task, sorts tasks by what they need on the Board, lets agents create tasks over MCP and keeps a project plan in `KANBAN.md`. What it lacks is anything that outlives a single task.

This plan adds, in this order:

0. **Merge-tree fix**: an existing bug that reports "no conflicts" when git fails. Ships on its own, first.
1. **Library**: a snapshot of each task's artifacts and a summary, kept after the task is gone.
2. **Overlap hints**: in the Finish dialog, which other open tasks merging this one would newly break.
3. **Project memory**: decisions and constraints every new task starts with, reviewed by the user.
4. **Project coordinator**: the Kanban planning agent, able to follow up on the tasks it created.
5. **Scheduled runs**: recurring prompts that start a task.

Each piece ships on its own. The Library, overlap hints and schedules need no model calls of their own. The coordinator uses memory and overlap.

## Product decisions

- Everything stays local and works with every supported agent. Nothing here requires Claude, a cloud session or an account.
- Memory, library and schedules live in app data, not in the repository. A repository file could make opening a hostile clone change what agents read or run, the reason `verifyCommand` is app state (`src/store/types.ts:141-144`). Worktrees would also see stale copies of a committed file, and agents often cannot write to the main checkout.
- Nothing an agent proposes for memory reaches other tasks until the user accepts it. Memory persists across tasks, so a prompt injection picked up from an issue or web page must not spread through it unreviewed.
- The coordinator never merges, closes or lands work. The user stays the one who integrates.
- Removing a project keeps its memory and library unless the user explicitly chooses to delete them, as ideas already outlive their project (`src/store/projects.ts:159`).
- Follow the UI and motion rules in `AGENTS.md`: neutral styling for routine information, warning colour only for real conflicts, no layout shift, no new attention elements in dense task headers or cards.

## Non-goals

- Sharing projects, memory or the library with other people.
- Running threads in the cloud. Continuing a task in Claude Code's cloud already exists and is unchanged.
- Learning the user's working style (Claude Projects claims this; it is opaque and hard to correct).
- Per-project usage numbers. Subscription meters are account-wide, so any split would be an estimate.

## Shared storage

One folder per project: `<userData>/projects/<projectId>/` holding `memory.json` and `library/` (`index.json` plus `items/`). Use `getUserDataDir()` (`electron/user-data-dir.ts:25`), never `app.getPath('userData')` directly.

- **Writes** go through `atomicWriteFile` (`electron/mcp/atomic.ts`) and a per-project write queue (the `queueFileMutation` pattern, `electron/mcp/preamble.ts:42`). Atomic writes alone do not stop two read-modify-write updates from losing one another. Deleting a project's folder goes through the same queue, so a late write cannot recreate it.
- **Validation**: the main process derives the project from an authenticated task id or a validated project id that exists in app state. Item ids and extensions match a strict pattern before any path join, before any side effect. `.semgrep/filesystem-safety.yml` covers only `electron/mcp/**`, `mcp-runtime.ts` and `register.ts`, and CI does not scan the repository with Semgrep, so unit tests of the validation are the real safeguard. Extend the rule's paths anyway.
- **Corrupt files**: a file that fails to parse is renamed aside (`memory.json.corrupt-<timestamp>`) and reported; it is never replaced by an empty file that a later write would make permanent. Item files the index does not list are removed on the next write.
- **Project removal**: `RemoveProjectConfirm` (`src/components/RemoveProjectConfirm.tsx:36-45`) shows how many memory entries and library items the project has, with an unticked **Also delete memory and library**. A project linked again from the same path offers to reattach the kept data.

## 0. Merge-tree fix

`electron/ipc/git-merge.ts:511-521` treats any `git merge-tree --write-tree` failure as conflict output. On git older than 2.38, where `--write-tree` does not exist, the usage error parses to zero conflicts and the merge section reads as clean. The text scraping also breaks with translated git messages (nothing sets `LC_ALL`) and with quoted paths.

- Run `merge-tree --write-tree --name-only -z` with `LC_ALL=C`.
- Exit code 1 with output means conflicts; parse the NUL-separated names. Any other failure means "unknown", shown as such, never as "no conflicts".
- Resolve branch arguments to commit hashes first, after validating them (`electron/mcp/validation.ts:4`).
- Apply the same handling to `git-diff-base.ts:494-508`.

Tests (git integration): conflict, clean merge, a simulated failure that must yield "unknown", a path with spaces and non-ASCII characters.

## 1. Library

Closing or merging a task removes its worktree (`deleteTask`, `electron/ipc/tasks.ts:136`), and the task leaves the app with everything it held.

### What v1 keeps

Most artifacts already sit on the task until it leaves: the agent tour and completion report are persisted (`src/store/persistence.ts:497`, `:518`), and the plan content (`src/store/types.ts:393`) and loose ends (`:485`) are on the task. So v1 writes **one snapshot when the task leaves**, rather than hooking every place an artifact is published:

- summary: name, prompts (`promptHistory`), branch, base branch, PR link, merged or closed, agent, latest confidence rating, created and closed times
- latest plan, agent tour, PR description draft if the task holds one, completion report and loose ends

This avoids a write on every plan update (the plan watcher sends content about every 200 ms while a plan is edited, and re-sends plans found on disk at launch, `electron/ipc/plans.ts:337`). It also avoids recording publishes the renderer later rejects, and needs no task-to-project lookup in the main process.

Deferred: change tours (renderer memory only, `src/components/TaskPanel.tsx:225`) and before-and-after screenshots. Screenshots may show secrets and are temporary files replaced on each run today (`electron/ipc/task-screens.ts:352`); keeping them would change what the app retains, so they need their own opt-in setting and a size cap.

### When the snapshot is written

There are two ways a task leaves the store:

- `removeTaskFromStore` (`src/store/tasks.ts:729`), used by closes from the desktop and the phone (`src/remote/remoteTaskHandler.ts:322`), merges, coordinator teardown and project removal.
- The `MCP_TaskClosed` handler (`src/store/tasks.ts:1659-1697`), used when the coordinator lands, merges or closes a sub-task (`electron/mcp/coordinator/teardown.ts:118,229`). It removes the task without calling `removeTaskFromStore`.

Document agents and project page agents leave through `forgetTask` (`tasks.ts:774`, `src/documents/agent-task.ts:177`) and get no snapshot. The comment at `tasks.ts:731` claiming one convergence point is out of date; correct it in the same change.

Super Productivity hooks both paths with `armSpCompletion` / `fireSpCompletion`, but it only sends when something armed it first (`src/store/superProductivity.ts:592-597`), and a phone close never arms. The library must not copy that:

- `fireLibrarySnapshot(taskId)` runs from both removal paths and **always** writes, while the task is still readable (phase 1 of removal).
- `armLibraryOutcome(taskId, 'merged')` before a merge only supplies the outcome; without it the outcome is "closed".
- Project removal suppresses snapshots explicitly, the way `removeProjectWithTasks` disarms Super Productivity (`src/store/project-cleanup.ts:25`, `disarmSpCompletion` at `superProductivity.ts:588`).

### UI

A **Library** page beside the existing project pages (`KanbanPage`, titled Plan, and `GitHubIssuesPage`), opened from the project's menu rather than another icon on the sidebar row. A list grouped by task, newest first. Search covers the summary text and prompts, not only titles: "what did we do about sync last month?" must find something. Items open in the existing viewers (Markdown viewer for plans and reports, tour viewer for tours).

New IPC channels: `LibraryRecordSnapshot`, `LibraryList`, `LibraryRead`, `LibraryDelete`. Update `electron/ipc/channel-manifest.json`, the allowlist in `electron/preload.cjs`, and run `electron/preload-allowlist.test.ts`.

### Tests

- Unit: one snapshot per task from each removal path (desktop close, phone close, merge, `MCP_TaskClosed`); outcome "merged" only when armed; none on project removal; concurrent snapshots keep every entry; invalid ids refused before any filesystem call; a corrupt index is set aside, not overwritten.
- Client: the Library list, grouping and search.

## 2. Overlap hints

The merge section already reports files both a branch and its base changed (`overlappingFiles`, `git-merge.ts:541`) and conflicts with the base. Nothing compares open tasks with each other.

### The question to answer

"If I merge task A now, which other open tasks gain conflicts they do not already have?"

A plain `git merge-tree A B` answers a different question: it uses the merge base of A and B, so main's own changes show up as conflicts between tasks that forked from different commits. Checking B against base plus A alone also blames A for conflicts B already has with the base.

When the Finish dialog opens for A:

1. **Base** is the ref A will land on: its base branch for a local merge, the PR's base on the remote for a merge through a pull request.
2. Merge A into the base in memory (`merge-tree --write-tree`, then `commit-tree`, as `git-diff-base.ts:494-505` does). If A itself conflicts with the base, stop: every pair reads "unknown until this task is rebased".
3. For each other open worktree task B on the same base whose changed files intersect A's (cheap `git diff --name-only` first): conflicts of B against base+A, minus conflicts of B against base. Only the difference is reported.
4. Uncommitted changes in B cannot go into `merge-tree`; report them as file-name overlap only, labelled uncommitted.

Run everything in the project root, where all task branch refs are visible; no worktree is needed. Leave out direct-mode tasks, page agents and sub-tasks merging into a parent branch. Docker makes no difference: git runs on the host.

### Where it shows

In the Finish dialog only, for v1: "Merging this gives _Fix auth_ 2 new conflicts", file names on hover, warning colour only for real conflicts and plain text for uncommitted overlap. The line's space is reserved while the check runs, so the dialog does not jump. Computing on open needs no cache across all pairs and no triggers.

A project-wide view (all pairs, a suggested merge order) is deferred. If added, recompute when a task's polled git status reports a new `head_sha` (`electron/ipc/git.ts:812`); the turn watcher is not a commit signal (it runs only for tasks with diff-reading cards and detects finished turns, `src/store/turn-watcher.ts:41-45`).

New IPC: `GetMergeImpact { projectId, taskId }` returning `{ status: 'ok' | 'unknown', reason?, impacts: [{ taskId, newConflicts: string[], uncommittedOverlap: string[] }] }`. The main process is given the candidate tasks' branches and bases by the renderer and validates them.

### Tests (git integration)

- Tasks forked from different main commits, unrelated files: no impact.
- Same lines in A and B: B gains a conflict.
- B already conflicts with the base: not blamed on A.
- A conflicts with the base: "unknown".
- Same file, different hunks: no conflict.
- Uncommitted overlap reported as uncommitted only.

## 3. Project memory

Notes, the reasoning graph and loose ends belong to one task and go with it. Task seven does not know why task three dropped an approach.

### Entries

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

Active entries are capped at about 8 KB in total; past the cap the Memory page asks the user to archive first. Pending proposals are capped at 5 per task and 30 per project; further proposals are refused with a message saying so.

Text is checked on the way in: reject control and invisible characters and anything that imitates the app's peer-message markers, reusing `UNSAFE_TEXT` and `PEER_MARKER` (`electron/mcp/delegation.ts:97-101`).

### How agents reach it

The MCP stdio server talks to the main process over HTTP. Memory routes join the per-task route family (`electron/remote/server.ts:1469-1491`), called through `taskOwnerRequest` (`electron/mcp/client.ts:187`), as mind maps and reasoning do. Not the delegation route `/api/session/tools`: there, capabilities are undefined while orchestration is off (`delegation.ts:362-370`) and sub-tasks may only call `signal_done` and `land_self` (`:663-679`), so memory would vanish for most sessions.

- The project is derived from the authenticated task id; an agent never names a project.
- Phone tokens (mobile and paired) are refused on these routes.
- `memory_propose { text, kind }` creates a proposed entry. `memory_read` returns active entries.

### How new tasks get it

Agents seldom call optional tools, so a memory that waits for `memory_read` mostly goes unread. Instead, **active entries are added to each new task's first prompt**, for every agent, MCP or not. A per-project setting can turn this off; it is on once the project has an active entry.

- Add them when the initial prompt is written to the agent (`writeToAgentWhenReady`, `src/store/tasks.ts:292`), not to the stored `initialPrompt`. Otherwise issue linking (`src/store/github-issue-link.ts:27`), `promptHistory`, automatic task naming and the Library summary would all pick up the memory text.
- Frame them as: project notes the user accepted; they record earlier decisions and do not override the current request. Accepted entries, including constraints the user typed, are the user's own words and must not be framed as untrusted text, or agents learn to ignore exactly what the user approved.
- `memory_read` stays for mid-task refreshes and for the coordinator.
- No line in `serverInstructions()`: the comment at `electron/mcp/mcp-tool-list.ts:957-962` says Claude Code's 2048-character budget is already exceeded for top-level tasks with peers, and the server builds its instructions once at startup (`electron/mcp/server.ts:546-550`).

### Reviewing proposals

- The **Memory page** (beside Library) lists proposals first with Accept, Edit and Dismiss and the task each came from, then active and archived entries. Entries the user types there are active at once.
- The **Finish dialog** shows the task's own proposals, unticked, under "Remember for this project", so review happens where the user already looks. Pre-ticking would turn review into a rubber stamp; loose ends are pre-ticked only because they go back to the same agent.
- Proposals from tasks that leave without the Finish dialog (finish-card and phone merges, `finish-request-merge.ts:28-46`, `remoteTaskHandler.ts:475`; plain closes; `land_self`) and from the coordinator wait on the Memory page. The project's page header shows a plain count.
- No automatic acceptance.

### Tests

- Unit: proposed and archived entries are never returned or added to prompts; caps and text checks; concurrent proposals all kept; project derived from the task token; phone tokens refused (`electron/remote/memory-route.test.ts`, modelled on `notes-route.test.ts`); memory text is added at send time and absent from `initialPrompt`, `promptHistory` and the issue link.
- Client: Memory page review flow; Finish dialog proposals start unticked.

## 4. Project coordinator

The Kanban planning agent (`kanbanAgentTaskId`, `electron/shared/project-page-agents.ts`) is already a project-level agent: a hidden task in the project checkout (`gitIsolation: 'none'`), registered through `registerTaskAuthority` (`src/store/github-agent.ts:46-70`, `src/store/kanban.ts:370`), with the `page` profile. It can create independent tasks and import worktrees (`delegation.ts:129-139, 365-368, 681-689`). The coordinator is that agent, able to follow up on what it started.

### Why not the child relation

Sub-task children are created from the parent's branch and land into it (`land_self`), and the child tools (`get_task_status`, `send_prompt`, `wait_for_idle`) already cover status, prompts and waits. But a page agent works in the main checkout and has no branch of its own, so its children would land straight into the checkout, which is exactly why checkout creators may only create independent tasks (`delegation.ts:133-136`, `creationGuard` at `:414-421`). The coordinator keeps independent tasks and gains follow-up through peer messaging.

### What changes

1. **Ownership survives restarts.** `independentRequests` and `openIndependent` (`delegation.ts:186-197`) live in memory only, so after a restart the agent owns nothing and its open-task cap resets. Add `createdByTaskId` to `Task` and `PersistedTask`: save it (`persistence.ts:~515`), restore it (`:1482`) and restore it for collapsed tasks (`:1660`); pass it through `taskAuthorityInput` (`src/store/delegation.ts:39`).
2. **The cap is counted, not rebuilt.** Open registered tasks with that `createdByTaskId`, plus launches in flight. Rebuilding `openIndependent` would double-count in-flight entries (`delegation.ts:585`) and re-registrations (`src/store/projects.ts:334`) and depend on registration order at restore (`persistence.ts:1068`).
3. **No new profile.** A new profile would have to be added to `SessionProfile`, the MCP server's argument whitelist (`electron/mcp/server.ts:458-466`; an unknown value makes the server exit and the agent loses every tool), `callTool`'s profile check (`delegation.ts:692`) and tool selection. Instead, keep `page`, turn on `peers` for the Kanban agent only, and in `canContact` (`delegation.ts:810-830`) let a page agent contact only tasks whose `createdByTaskId` is itself. The GitHub page agent stays as it is.
4. **Follow-up through peer tools.** `get_agent_output`, `send_agent_prompt` and `wait_for_agent_prompt` (`delegation.ts:939+`) address agent sessions. Delivery goes through the peer queue (`queueMessage`), which waits for prompt readiness, unsent drafts and recent typing, honours the recipient's paused delegation (`:1143`) and wraps the text as peer content (`:91-108`). Never write to a PTY directly.
5. **Status on demand.** `list_created_tasks` asks the renderer when called, as card listing does through `callRenderer` (`electron/ipc/register.ts:2076`), and returns per task: name, Board lane, working / waiting / idle, PR link, whether a Finish request is pending, and the `agentId` and `sessionInstanceId` the peer tools need (`delegation.ts:900`). Finish requests live only in the renderer (`types.ts:487`).
6. **Memory and overlap.** `memory_read`, `memory_propose` and a read-only merge-impact query.
7. **Still forbidden:** `merge_task`, `close_task`, `land_self`.

### Policies

- Follow-ups to tasks the coordinator created do not need the project's peer access setting (`allowPeerAccess`, `delegation.ts:827`), since the user asked the coordinator to run that work. Peer access still governs everything else.
- The user stops follow-ups for one task by pausing delegation on it, which delivery already honours; the task's menu names this **Stop coordinator messages**.
- `maxIndependentPerCreator` (`delegation.ts:197, 573`) still applies, counted as above.

### UI

The planning agent's pane on the Plan page is the coordinator chat; no new page. Rename its entry to **Project chat** once it can follow up. Its prompt box keeps the rule of never replacing a draft (`kanban.ts:369-374`).

### Deferred

- Linking created tasks to `KANBAN.md` cards. It needs a new `create_task` field, and `linkNewTaskToKanbanCard` refuses tasks without a worktree (`kanban.ts:158`), while independent tasks follow project defaults and may run in the checkout (`remoteTaskHandler.ts:243`).
- A separate agent or model per created task.
- Blocking waits on owned tasks; polling `list_created_tasks` is enough for v1.
- Reaching the coordinator from the phone.

### Tests

- Unit: a page agent with peers reaches only tasks it created; another top-level task, another project's task and a task created by the GitHub page agent are refused; ownership and the cap survive a restore in a different order and for collapsed tasks; a paused task is not messaged; `merge_task`, `close_task` and `land_self` stay refused; the MCP server starts with the Kanban agent's launch arguments.
- Client: a message to a task whose prompt box holds a draft waits.

## 5. Scheduled runs

### Model

```ts
interface ProjectSchedule {
  id: string;
  name: string;
  preset:
    | { kind: 'daily' | 'weekdays'; time: string } // local "HH:MM"
    | { kind: 'weekly'; day: number; time: string }
    | { kind: 'every-hours'; hours: number };
  prompt: string;
  agentId: string;
  skipPermissions: boolean; // default false
  enabled: boolean;
  lastRunAt?: string;
  lastTaskId?: string;
  missedAt?: string;
}
```

Presets, not cron: there is no cron library in `package.json`, and presets cover the common cases. Stored on `Project.schedules` in app state, for the same reason as `verifyCommand`. Isolation and Docker follow the project's defaults.

v1 schedules start a new task only. Sending a scheduled prompt to the coordinator is deferred: the peer queue needs an agent session as sender (`delegation.ts:1009-1014`) and would wrap the user's own prompt as untrusted peer text (`:1192`), and the coordinator's process starts only when its pane mounts (`GitHubAgentPane.tsx:34`, `TerminalView.tsx:1338`), so after a restart there is no session to receive it. When added, it should go through the renderer's prompt box the way `sendToDocumentAgent` does (`src/documents/agent-task.ts:120`): send when idle, hold as the waiting instruction when busy, never replace a draft, and show "Open Plan to run" if the session is not running.

### Runner

- `src/store/schedules.ts` with one 60-second timer. The renderer is the right host: PR checks, usage and task status polling already run in `src/store`, background throttling is off (`electron/main.ts:162`) and the app quits when its last window closes, on macOS too (`main.ts:369-371`), so the renderer lives exactly as long as the app.
- Wait for the agent list to load before judging an agent missing.
- Before starting a run, set `lastRunAt` and await `saveState`, so a renderer reload cannot start the same run twice.
- `createTask({ initialPrompt })` validates the project path and starts the setup script itself (`src/store/tasks.ts:407-409, 523`).
- Skip a run while `lastTaskId` is still open.
- A run is **due** if its time passed less than 10 minutes ago and the app was running; it starts. Older than that (the app was closed, the computer slept through it) it is **missed**: record `missedAt` and start nothing.

### Missed runs and confirmation

- Missed runs show persistently in the project's schedule list with **Run now**, not as notifications: notifications share one short-lived slot (`src/store/notification.ts:24-35`), so several projects would overwrite each other.
- Enabling a schedule the first time, and changing its agent, permissions or prompt, shows what it will do: the prompt, the agent, the next run, the project's isolation and Docker settings, that it starts a paid session, and how permissions behave. Without skip-permissions the run stops at its first permission prompt and waits for the user; with it, it runs unattended.
- Tasks it starts carry a plain "Scheduled" label.

### Tests

- Unit: next-run computation for each preset across DST changes and time zones; due versus missed around the grace window; no run while the previous task is open; `lastRunAt` saved before the task starts; an agent missing only after the list has loaded.
- Client: the confirmation shows the permission behaviour and reappears after a relevant change.

## Open questions

- Should the phone show the Library and memory proposals, read-only? Later, through the existing HTTP API with its token scoping.
- Should memory entries record the commit they were accepted at, so stale entries can be flagged after large changes?
- Should merge-impact results feed the coordinator's suggestions ("land A before B") or stay a hint for the user?

## Review log

**2026-12-07, first review** (subagent, checked against the code):

- `removeTaskFromStore` is not the only removal path.
- The child tools do not reach independent tasks; the coordinator uses peer tools with an ownership rule.
- Creator ownership was in memory only; it is persisted as `createdByTaskId`.
- The Finish dialog misses most closes and the coordinator, so it cannot be the only review point; proposals are never pre-ticked; no auto-accept.
- The server-instruction budget is spent and fixed at startup.
- Pairwise `merge-tree A B` answered the wrong question.
- An older git was read as "no conflicts".
- Screenshots opt-in; the index has a write queue and validated ids.
- Missed runs do not start at launch; the confirmation states permission behaviour.
- Overlap stays off the task cards.

**2026-12-07, second review** (subagent with extended reasoning). Changes:

- Scheduled prompts to the coordinator could not use the peer queue (no sender, framed as untrusted, no session after restart); v1 schedules start tasks only.
- Overlap reports only conflicts merging A adds, handles A conflicting with the base, defines the base as A's landing target, and runs in the Finish dialog only.
- The Library snapshot always writes (arming only supplies the outcome), so phone closes are covered; v1 takes one snapshot at removal instead of hooking every publish point.
- Memory is added to new tasks' first prompts at send time, framed as the user's accepted notes, with input checks and proposal caps; it is served through the per-task HTTP routes, not the delegation route; the unticked Finish shortcut is in v1.
- The coordinator keeps the `page` profile with peers instead of a new profile; the cap is counted from persisted ownership; status is fetched on demand and includes session ids; peer-access and pause policies are stated; the child relation is explained as rejected.
- Removing a project keeps memory and library unless the user chooses otherwise; one folder per project; corrupt files are set aside.
- Schedules use presets, carry skip-permissions, save `lastRunAt` before starting, define missed runs with a grace window and show them in the schedule list.
- The merge-tree fix ships first, on its own.
- Tests name their suite.
- Citations corrected.
