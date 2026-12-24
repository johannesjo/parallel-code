# Project memory, library and coordinator plan

**Separate follow-up — “While you were away” (built for desktop)**

On the project page the changes are marked on the [Open tasks](kanban.md#open-tasks) rows (called Threads at first) since 2026-12-23, and the recap went away with the one list for everything around Project chat (last entry of **As built**). Project chat is optional on that page: it starts there only when the user asks for it. What follows describes the build before that.

The catch-up view compares open followed tasks with the last focused visit to Project chat. Each project saves change markers in app state, without copying replies or logs. Threads and the recap distinguish decisions, failures and review. The recap reads check results directly, independently of report delivery, routing and the project brief.

To suggest one starting point, the recap uses the Finish dialog’s Git simulation for up to three changed review tasks against followed worktrees on the same base. It distinguishes new conflicts from uncommitted overlap and flags incomplete checks. It cannot detect semantic conflicts or tell whether two cleanly merging edits work together. Only the user reviews and merges.

Status: Built. Phase 1 is built: step 0 (merge-tree fix), step 1 (Library), step 2 (overlap hints), step 3 (project memory), step 4 (project coordinator), step 5 (scheduled runs). Phase 2 is built: steps 1 to 6 of the **Phase 2 build plan** below, with where the build differs in its **As built**. The Android app does not show Project chat apart from the tasks yet. Written 2026-12-07; revised after two reviews against the code, a survey of prior art and a comparison with Claude Projects (see **Prior art**, **Phase 2** and **Review log**). A visual explainer of the same plan is in [projects-plan.html](projects-plan.html).

Claude's redesigned Projects (beta since 2026-09-17) makes a project the unit of work: one coordinator chat routes work to parallel threads, every thread reads and writes one shared project memory, a Library keeps files and everything the threads produce, and projects can run scheduled tasks. Parallel Code already isolates work per task, sorts tasks by what they need on the Board, lets agents create tasks over MCP and keeps a project plan in `KANBAN.md`. What it lacks is anything that outlives a single task.

Phase 1 adds, in this order:

0. **Merge-tree fix**: an existing bug that reports "no conflicts" when git fails. Ships on its own, first.
1. **Library**: a snapshot of each task's artifacts and a summary, kept after the task is gone.
2. **Overlap hints**: in the Finish dialog, which other open tasks merging this one would newly break.
3. **Project memory**: decisions and constraints every new task starts with, reviewed by the user.
4. **Project coordinator**: the Kanban planning agent, able to follow up on the tasks it created.
5. **Scheduled runs**: recurring prompts that start a task.

Each piece ships on its own. The Library, overlap hints and schedules need no model calls of their own. The coordinator uses memory and overlap.

Phase 2 then moves closer to Claude Projects, in layers on top of phase 1: Project chat first when you open a project's plan, task reports sent to Project chat, a Project chat that keeps running and restarts from app state, and later handing it existing tasks. Phase 1 is the stepping stone: the Claude Projects version is mostly additions to it, so phase 1 leaves three seams ready (see **Phase 2**) and nothing is rebuilt.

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

## Prior art

What other tools do, and what this plan takes from each. Sources were read on 2026-12-07; the competitor scorecard in `docs/market/scorecard.md` covers the desktop apps in more depth.

| Source                                                                                                                                                                             | What it does                                                                                                                                                                | What this plan takes                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Claude Projects, redesigned](https://claude.com/resources/articles/projects-redesigned)                                                                                           | A coordinator chat routes work to parallel cloud threads that share one project memory; a Library collects files and outputs; projects can run scheduled tasks.             | The overall shape in phase 1; in phase 2 also Project chat first, task reports, a restartable chat and a memory index. Not its cloud-only threads or memory written without review. |
| [GitHub Copilot Memory](https://docs.github.com/en/copilot/concepts/agents/copilot-memory)                                                                                         | Memories carry citations to code; an agent checks them against the current branch before use and corrects contradicted ones. Memories expire after 28 days, per repository. | Optional file citations on memory entries and a staleness check against the base branch. Not the expiry, see **Staleness**.                                                         |
| [Devin Knowledge](https://docs.devin.ai/product-guides/knowledge) and [knowledge maintenance](https://docs.devin.ai/use-cases/gallery/scheduled-knowledge-maintenance)             | Suggests knowledge from chat feedback for the user to edit, save or dismiss; a scheduled session proposes creates, merges and deletes, each approved by hand.               | Propose-then-approve, and a schedule template that proposes merging and retiring entries.                                                                                           |
| [Devin advanced mode](https://docs.devin.ai/product-guides/advanced-mode)                                                                                                          | Starts child sessions without asking unless **Auto-approve child sessions** is turned off.                                                                                  | An optional **Confirm tasks before they start** setting for the coordinator.                                                                                                        |
| [Cursor Memories](https://docs.cursor.com/context/memories)                                                                                                                        | A second model extracts memories from chats and asks the user to approve them. Users report memories applying outside their project.                                        | A test that memory never crosses projects.                                                                                                                                          |
| [Windsurf Cascade memories](https://docs.windsurf.com/windsurf/cascade/memories.md)                                                                                                | Auto-generated, kept on the local machine; its docs say durable knowledge belongs in rules or `AGENTS.md`.                                                                  | A **Copy as guidance** action that moves a proven entry into the repository's guidance by the user's hand.                                                                          |
| [Kiro steering](https://kiro.dev/docs/steering/), [Cline Memory Bank](https://docs.cline.bot/best-practices/memory-bank)                                                           | Markdown files in the repository, loaded at session start; Kiro chooses per file when to include it (always, on matching files, on request).                                | A contrast: this plan keeps memory out of the repository. Path-scoped entries are an open question for when 8 KB is too small.                                                      |
| Architecture decision records                                                                                                                                                      | Decisions are superseded, never edited away, so the history of why something changed survives.                                                                              | `supersedes` / `supersededBy` on memory entries.                                                                                                                                    |
| [Codex automations](https://developers.openai.com/codex/app/automations)                                                                                                           | Recurring runs in a background worktree or the checkout; findings go to an inbox, and a run with nothing to report archives itself; frequent runs pile up worktrees.        | **Close if nothing changed** per schedule, and a cap on open scheduled tasks.                                                                                                       |
| Renovate                                                                                                                                                                           | Readable schedule presets instead of cron, and a dashboard where proposed updates wait for approval.                                                                        | Presets, and the Memory page as a queue of proposals.                                                                                                                               |
| Zuul (OpenStack's CI gate)                                                                                                                                                         | Tests each queued change as if the changes ahead of it had already merged.                                                                                                  | Confirms the "base with A merged, then B" check; chained checks are the next step.                                                                                                  |
| [Conflux](https://docs.rs/crate/cflx/latest/source/src/worktree_ops.rs), Clash, [Grove](https://awesome.ecosyste.ms/projects/github.com%2Fnathandrake2406%2Fgrove), conflict-check | Small tools that warn about conflicts between parallel worktrees, from file overlap and `git merge-tree` up to symbols and semantic clashes.                                | Evidence of demand, `merge-tree` without touching worktrees, and the caveat that a clean textual merge can still break.                                                             |
| Merge queues and stacked PRs (Paradev, Orchestrator, Conductor, T3 Code; `docs/market/scorecard.md:56-59`)                                                                         | Spread among competitors in November 2026.                                                                                                                                  | Where a full merge order probably belongs later; this plan stops at hints.                                                                                                          |

## Shared storage

One folder per project: `<userData>/projects/<projectId>/` holding `memory.json` and `library/` (`index.json` plus `items/`). Use `getUserDataDir()` (`electron/user-data-dir.ts:25`), never `app.getPath('userData')` directly.

- **Writes** go through `atomicWriteFile` (`electron/mcp/atomic.ts`) and a per-project write queue (the `queueFileMutation` pattern, `electron/mcp/preamble.ts:42`). Atomic writes alone do not stop two read-modify-write updates from losing one another. Deleting a project's folder goes through the same queue, so a late write cannot recreate it.
- **Validation**: the main process derives the project from an authenticated task id, or takes a project id from the renderer that matches a strict pattern (letters, digits, `-` and `_`; never a dot or separator). Item ids are UUIDs the main process made, checked before any path join, before any side effect. `.semgrep/filesystem-safety.yml` covers only `electron/mcp/**`, `mcp-runtime.ts` and `register.ts`, and CI does not scan the repository with Semgrep, so unit tests of the validation are the real safeguard. Extend the rule's paths anyway.
- **Corrupt files**: a file that fails to parse is renamed aside (`memory.json.corrupt-<timestamp>`) and reported; it is never replaced by an empty file that a later write would make permanent. Library items are written before the index, and every read reconciles the two: an item the index misses is added back, an entry whose item is gone is dropped, and a corrupt index is rebuilt from the items.
- **Project removal**: `RemoveProjectConfirm` (`src/components/RemoveProjectConfirm.tsx`) shows how many memory entries and library items the project has, with an unticked **Also delete memory and library**. Each folder records its project's path in `project.json`; a project added again from that path gets the kept data back (`ProjectDataReattach`), since a re-added project has a new id.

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
- latest plan, agent tour, completion report and loose ends. PR description drafts are generated on demand (`src/store/pr-draft.ts`) and not held on the task, so there is none to keep.

A task with no prompt and no artifact leaves no snapshot.

This avoids a write on every plan update (the plan watcher sends content about every 200 ms while a plan is edited, and re-sends plans found on disk at launch, `electron/ipc/plans.ts:337`). It also avoids recording publishes the renderer later rejects, and needs no task-to-project lookup in the main process.

Deferred: change tours (renderer memory only, `src/components/TaskPanel.tsx:225`) and before-and-after screenshots. Screenshots may show secrets and are temporary files replaced on each run today (`electron/ipc/task-screens.ts:352`); keeping them would change what the app retains, so they need their own opt-in setting and a size cap.

### When the snapshot is written

There are two ways a task leaves the store:

- `removeTaskFromStore` (`src/store/tasks.ts:729`), used by closes from the desktop and the phone (`src/remote/remoteTaskHandler.ts:322`), merges, coordinator teardown and project removal.
- The `MCP_TaskClosed` handler (`src/store/tasks.ts:1659-1697`), used when the coordinator lands, merges or closes a sub-task (`electron/mcp/coordinator/teardown.ts:118,229`). It removes the task without calling `removeTaskFromStore`.

Document agents and project page agents leave through `forgetTask` (`tasks.ts:790`, `src/documents/agent-task.ts:144`) and get no snapshot. The comment at `tasks.ts:731` claiming one convergence point is out of date; correct it in the same change.

Super Productivity hooks both paths with `armSpCompletion` / `fireSpCompletion`, but it only sends when something armed it first (`src/store/superProductivity.ts:592-597`), and a phone close never arms. The library must not copy that:

- `fireLibrarySnapshot(taskId)` runs from both removal paths and **always** writes, while the task is still readable (phase 1 of removal).
- `armLibraryOutcome(taskId, 'merged')` before a merge only supplies the outcome; without it the outcome is "closed".
- Project removal suppresses snapshots explicitly, the way `removeProjectWithTasks` disarms Super Productivity (`src/store/project-cleanup.ts:25`, `disarmSpCompletion` at `superProductivity.ts:588`).

### UI

A **Library** page beside the existing project pages (`KanbanPage`, titled Plan, and `GitHubIssuesPage`), opened from the project's menu rather than another icon on the sidebar row (`libraryProjectId`, one project page at a time). A list of finished tasks, newest first, beside the selected one's snapshot. Search covers the summary text and prompts, not only titles: "what did we do about sync last month?" must find something. The plan renders as Markdown in place; the tour shows its cards as text, since the tour viewer needs the task's worktree, which is gone.

New IPC channels: `LibraryRecordSnapshot`, `LibraryList`, `LibraryRead`, `LibraryDelete`, and for project removal `ProjectDataCount`, `ProjectDataDelete` and `ProjectDataReattach`. Update `electron/ipc/channel-manifest.json`, the allowlist in `electron/preload.cjs`, and run `electron/preload-allowlist.test.ts`.

### Tests

- Unit: one snapshot per task from each removal path (desktop close, phone close, merge, `MCP_TaskClosed`); outcome "merged" only when armed; none on project removal; concurrent snapshots keep every entry; invalid ids refused before any filesystem call; a corrupt index is set aside, not overwritten.
- Client: the Library list, grouping and search.

### As built

- **The project page opens on an Overview**, a tab beside History, Memory and Schedules, as the one entry point to the project's features: open tasks grouped as the Board groups them, memory proposals waiting, each schedule's next or missed run, and the latest finished tasks, each leading to its own page; Plan and GitHub issues are one click away. A click on a project's sidebar row opens it; right-click, the row's ⋯ button, or a click while its folder is missing opens the menu. The page is titled with the project's name, and the Finished tasks tab is now called History.
- **One snapshot per task**: a close event that arrives while the task animates out records nothing more. A merge's armed outcome survives a project removal that ended up keeping the task.
- **A Close if nothing changed whose close fails** forgets its "Nothing to report" outcome, so a later close records what actually happened.
- **Over-long fields are cut, not fatal**: a branch name is cut like a prompt; a PR link too long to keep is left out, since a cut link leads nowhere.
- **The open entry stays as it is** when the list reloads (another task closing): an open delete confirmation is kept and the entry is not read again.
- **The remove-project dialog** that opened before the count arrived (after 300 ms) stays without the delete option, so nothing moves under the cursor. Kept data that comes back with a re-added project also reloads an open Memory view.
- **Agents can read it**, so "what did we try for X last month?" works for them too. `library_search { query, limit? }` returns the newest records of the agent's own project that match, using the History tab's search over the same shortened index text (name, branch, prompts, summary). `library_read { id }` returns one record trimmed to under 40,000 characters of text: the first four and latest four prompts, the start of the plan and report, ten loose ends, the last twenty output lines, and the tour's subject without its cards. Both use the memory tools' route family and sessions (§3 **How agents reach it** and **Who gets the tools**): the project comes from the task id, phone tokens and the GitHub page and document agents are refused, and an id from another project reads as not found. Records are stripped of hidden characters and peer-message markers and framed as history, not instructions, in the tool descriptions and each result; the server instructions are unchanged. Read-only: agents cannot write or delete records.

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

In the Finish dialog only, for v1, right below the changed files: "Merging this gives _Fix auth_ 2 new conflicts", file names on hover, warning colour only for real conflicts and plain text for uncommitted overlap. With no other open task the line is left out, which is known before any check runs. Otherwise its first line is held from the start ("Checking other open tasks for conflicts…"), so the dialog does not jump, and ends as one line per affected task, "No conflicting files with the 3 other open tasks on main", or why the check could not run. Computing on open needs no cache across all pairs and no triggers.

For a merge through a pull request the base is the PR's base as origin had it at the last fetch (`refs/remotes/origin/<base>`, else the local branch); the check fetches nothing.

### Text, not meaning

A clean result means git can combine the text, not that the combined code works: one task renaming a function another task calls merges cleanly and breaks the build. The Finish dialog's wording says "no conflicting files", never "safe to merge". Tools such as Grove and conflict-check try to catch these semantic clashes; that is out of scope here.

### Deferred

- **Chained checks**, as Zuul does: check C against base + A + B, which turns pair hints into a merge order.
- **Verify on the merge result**: run the project's verify command on base + A + B in a temporary worktree. Opt-in, since it costs a build per check.
- **Merge queues and stacked PRs**, which competitors added in November; a full merge order probably belongs there.

A project-wide view (all pairs, a suggested merge order) is also deferred. If added, recompute when a task's polled git status reports a new `head_sha` (`electron/ipc/git.ts:812`); the turn watcher is not a commit signal (it runs only for tasks with diff-reading cards and detects finished turns, `src/store/turn-watcher.ts:41-45`).

New IPC: `GetMergeImpact { projectRoot, branchName, baseBranch, viaPullRequest?, candidates: [{ taskId, branch, worktreePath? }] }` returning `{ status: 'ok' | 'unknown', reason?, impacts: [{ taskId, newConflicts: string[], uncommittedOverlap: string[], unknown? }] }`. The renderer picks the candidates (`src/components/merge-impact.ts`: other open worktree tasks of the project, no sub-tasks, on the same base, at most 30) and the main process validates every branch and path (`electron/ipc/git-merge-impact.ts`).

### Tests (git integration)

- Tasks forked from different main commits, unrelated files: no impact.
- Same lines in A and B: B gains a conflict.
- B already conflicts with the base: not blamed on A.
- A conflicts with the base: "unknown".
- Same file, different hunks: no conflict.
- Uncommitted overlap reported as uncommitted only.
- A merge through a PR is checked against origin's copy of the base.

### As built

- **A file against a directory counts as shared** (`lib` in one task, `lib/x.txt` in the other), both in the cheap filter before the merge check and for uncommitted overlap, since git reports that as a file/directory conflict.
- **A task whose branch could not be checked** still reports its uncommitted overlap, after "could not be checked".
- **A base the merge check cannot compare with** (deleted, never fetched) reads as unknown, not as up to date; and the conflict banner offers "merge instead" only when the conflict check actually ran.

## 3. Project memory

Notes, the reasoning graph and loose ends belong to one task and go with it. Task seven does not know why task three dropped an approach.

### Entries

```ts
interface MemoryEntry {
  id: string;
  text: string; // at most 500 characters
  /** One line, at most 100 characters: the Memory page's list and phase 2's index. */
  summary: string;
  kind: 'decision' | 'constraint' | 'fact';
  status: 'proposed' | 'active' | 'superseded' | 'archived';
  source: { kind: 'user' } | { kind: 'agent'; taskId: string; taskName: string };
  createdAt: string;
  acceptedAt?: string;
  /** Repository-relative files the entry is about; at most 5. */
  citations?: string[];
  /** Head of the base branch when the entry was accepted or last re-confirmed. */
  acceptedAtCommit?: string;
  /** Entries this one replaces once accepted. */
  supersedes?: string[];
  supersededBy?: string;
}
```

`memory_propose` takes the summary optionally; without one, the app uses the text's first sentence, cut at a word boundary, and the user can edit it on the Memory page. Phase 1 already stores and shows it, so phase 2's index needs no migration.

Active entries are capped at about 8 KB in total; past the cap the Memory page asks the user to archive first. Pending proposals are capped at 5 per task and 30 per project; further proposals are refused with a message saying so.

Text is checked on the way in: reject control and invisible characters and anything that imitates the app's peer-message markers, reusing `UNSAFE_TEXT` and `PEER_MARKER` (`electron/mcp/delegation.ts:97-101`).

### How agents reach it

The MCP stdio server talks to the main process over HTTP. Memory routes join the per-task route family (`electron/remote/server.ts:1469-1491`), called through `taskOwnerRequest` (`electron/mcp/client.ts:187`), as mind maps and reasoning do. Not the delegation route `/api/session/tools`: there, capabilities are undefined while orchestration is off (`delegation.ts:362-370`) and sub-tasks may only call `signal_done` and `land_self` (`:663-679`), so memory would vanish for most sessions.

- The project is derived from the authenticated task id; an agent never names a project.
- Phone tokens (mobile and paired) are refused on these routes.
- `memory_propose { text, kind, summary?, citations?, supersedes? }` creates a proposed entry. Citations are repository-relative paths, normalised, with no absolute paths and no `..`. `supersedes` names active entries of the same project. `memory_read` returns active entries that pass the staleness check.

### How new tasks get it

Agents seldom call optional tools, so a memory that waits for `memory_read` mostly goes unread. Instead, **active entries are added to each new task's first prompt**, for every agent, MCP or not. A per-project setting can turn this off; it is on once the project has an active entry.

- Add them when the initial prompt is written to the agent (`writeToAgentWhenReady`, `src/store/tasks.ts:292`), not to the stored `initialPrompt`. Otherwise issue linking (`src/store/github-issue-link.ts:27`), `promptHistory`, automatic task naming and the Library summary would all pick up the memory text.
- Frame them as: project notes the user accepted; they record earlier decisions and do not override the current request. Accepted entries, including constraints the user typed, are the user's own words and must not be framed as untrusted text, or agents learn to ignore exactly what the user approved.
- `memory_read` stays for mid-task refreshes and for the coordinator.
- No line in `serverInstructions()`: the comment at `electron/mcp/mcp-tool-list.ts:957-962` says Claude Code's 2048-character budget is already exceeded for top-level tasks with peers, and the server builds its instructions once at startup (`electron/mcp/server.ts:546-550`).

### Staleness

Copilot Memory checks a memory's citations against the current branch before using it. Here the app does the check, not the agent, so it works for every agent:

- An entry without citations is always served.
- If every cited file exists on the base branch and none changed since `acceptedAtCommit`, the entry is served.
- If a cited file changed since `acceptedAtCommit` (`git diff --quiet <acceptedAtCommit> <base> -- <paths>`), the entry is still served, and the Memory page marks it **Cited code changed** with **Still true** (re-confirms, moving `acceptedAtCommit` to the current head), **Replace** and **Archive**.
- If a cited file is not on the base branch, the entry is withheld. The page says whether the file was removed since acceptance or has not reached the base yet; an entry about unmerged code becomes live once that code merges.
- If git fails, the entry is served and marked unknown; a broken check must not silently empty memory.

Results are cached per base head, so starting several tasks does not repeat the git calls.

There is no expiry. Copilot deletes memories after 28 days because nobody reviewed them; here every active entry was accepted by the user, and a decision should not vanish because nobody touched it for a month.

### Superseding

When an accepted entry `supersedes` others, they become `superseded` with `supersededBy` set: never served, and shown under their replacement as history. "We moved the release to May" keeps "release in March" and the reason it changed. On the Memory page, **Edit** fixes wording in place; **Replace** writes a new entry that supersedes the old one.

### Copy as guidance

Entries that prove durable can move into the repository's committed guidance, as Windsurf's own docs advise. **Copy as guidance** copies the entry as a Markdown bullet and names the guidance files the repository has (`AGENTS.md`, `CLAUDE.md`), then offers to archive the entry so it is not sent twice. The app never writes those files itself: committed guidance stays the user's, and runtime content stays out of it (`AGENTS.md`, **Worktree and runtime boundaries**).

### Reviewing proposals

- The **Memory page** (beside History) lists proposals first with Accept, Edit and Dismiss and the task each came from, then active entries (with any staleness marks), then superseded and archived ones. Entries the user types there are active at once.
- The **Finish dialog** shows the task's own proposals, unticked, under "Remember for this project", so review happens where the user already looks. Pre-ticking would turn review into a rubber stamp; loose ends are pre-ticked only because they go back to the same agent.
- Proposals from tasks that leave without the Finish dialog (finish-card and phone merges, `finish-request-merge.ts:28-46`, `remoteTaskHandler.ts:475`; plain closes; `land_self`) and from the coordinator wait on the Memory page. The project's page header shows a plain count.
- No automatic acceptance.

### Tests

- Unit: proposed, superseded and archived entries are never returned or added to prompts; caps and text checks; citation paths validated; concurrent proposals all kept; project derived from the task token, and a task in one project never receives another project's entries; phone tokens refused (`electron/remote/memory-route.test.ts`, modelled on `notes-route.test.ts`); memory text is added at send time and absent from `initialPrompt`, `promptHistory` and the issue link; accepting an entry with `supersedes` marks the old ones.
- Git integration: staleness states (unchanged, cited file changed, cited file removed, not yet on the base, git failure served as unknown).
- Client: Memory page review flow, staleness marks and **Still true**; Finish dialog proposals start unticked.

### As built

Where the build differs from the text above:

- **Memory is a view of the project page**, not a page of its own: one place for what the project knows, as Claude Projects keeps knowledge in one place, and no second page to thread through every store module. The project menu's **Memory** item opens it; its tab says how many proposals wait ("Memory · 2 to review"). Nothing is added to the sidebar row.
- **The block goes after the request**, as the canvas guidance does, framed as "the request above takes precedence". Prepended, it would hide the prompt's opening from the check that confirms the agent received it (`src/components/prompt-verify.ts`).
- **"First prompt"** is the queued prompt (a plan handoff queues one again for its fresh session) or, if none was queued, whatever first reaches the task's first pane: an edited, dropped or typed request. Other panes do not get the block. Coordinator sub-tasks and delegation attempts get their first prompt from the main process (`electron/mcp/coordinator/task-creation.ts`), which appends the block there; the renderer pushes the project's setting to main with its other sub-task settings. The renderer's copy of that prompt, which it shows, keeps in the Library and searches for an issue link, has no block, and the renderer adds none to a sub-task's later prompts. A sub-task restored before its assignment went out gets it without the block.
- **Finish dialog proposals are accepted when the main action runs** (Merge, Merge on GitHub or Close task), not when ticked; unticked ones wait on the Memory tab.
- **Text is one paragraph**: whitespace collapses, since each entry is one bullet in a prompt. Besides controls and bidi marks, the check refuses invisible characters a model still reads, such as Unicode tag characters, the word joiner and soft hyphens, so an accepted entry cannot carry text the user never saw; task suggestions share the check. Entry ids are `mem_` and 16 hex digits.
- **New text re-derives a derived summary** on Accept or Edit; a summary the agent or the user wrote stays.
- **Ticked Finish proposals the user already decided on** in the Memory page (dismissed or accepted there) are skipped, not reported as failures after the merge.
- **A memory file without an entry list** reads as empty and stays where it is; the next change sets it aside before writing, instead of replacing it.
- **Who gets the tools**: every task session, the Kanban agent included (it plans the project's work); not the GitHub page or document agents, and not legacy coordinators without a task id.
- **Staleness base**: the task's base branch for its first prompt and `memory_read`; the project's main branch on the Memory page. A cited file that arrived on the base after acceptance reads as **Cited code changed**, so the user confirms the entry once the code exists.
- **Copy as guidance** checks which of `AGENTS.md` and `CLAUDE.md` the project has and names those.
- Not built: restoring an archived entry.

## 4. Project coordinator

The Kanban planning agent (`kanbanAgentTaskId`, `electron/shared/project-page-agents.ts`) is already a project-level agent: a hidden task in the project checkout (`gitIsolation: 'none'`), registered through `registerTaskAuthority` (`src/store/github-agent.ts:46-70`, `src/store/kanban.ts:370`), with the `page` profile. It can create independent tasks and import worktrees (`delegation.ts:129-139, 365-368, 681-689`). The coordinator is that agent, able to follow up on what it started.

### Why not the child relation

Sub-task children are created from the parent's branch and land into it (`land_self`), and the child tools (`get_task_status`, `send_prompt`, `wait_for_idle`) already cover status, prompts and waits. But a page agent works in the main checkout and has no branch of its own, so its children would land straight into the checkout, which is exactly why checkout creators may only create independent tasks (`delegation.ts:133-136`, `creationGuard` at `:414-421`). The coordinator keeps independent tasks and gains follow-up through peer messaging.

### What changes

1. **Ownership survives restarts.** `independentRequests` and `openIndependent` (`delegation.ts:186-197`) live in memory only, so after a restart the agent owns nothing and its open-task cap resets. Add `createdByTaskId` to `Task` and `PersistedTask`: save it (`persistence.ts:~515`), restore it (`:1482`) and restore it for collapsed tasks (`:1660`); pass it through `taskAuthorityInput` (`src/store/delegation.ts:39`).
2. **The cap is counted, not rebuilt.** Open registered tasks with that `createdByTaskId`, plus launches in flight. Rebuilding `openIndependent` would double-count in-flight entries (`delegation.ts:585`) and re-registrations (`src/store/projects.ts:334`) and depend on registration order at restore (`persistence.ts:1068`).
3. **No new profile.** A new profile would have to be added to `SessionProfile`, the MCP server's argument whitelist (`electron/mcp/server.ts:458-466`; an unknown value makes the server exit and the agent loses every tool), `callTool`'s profile check (`delegation.ts:692`) and tool selection. Instead, keep `page`, turn on `peers` for the Kanban agent only, and in `canContact` (`delegation.ts:810-830`) let a page agent contact only tasks it follows. One helper, `coordinatorFollows(coordinatorTaskId, task)`, decides that for `canContact`, `list_created_tasks` and phase 2's reports; in phase 1 it compares `createdByTaskId`, and phase 2's handover changes only this helper. The GitHub page agent stays as it is.
4. **Follow-up through peer tools.** `get_agent_output`, `send_agent_prompt` and `wait_for_agent_prompt` (`delegation.ts:939+`) address agent sessions. Delivery goes through the peer queue (`queueMessage`), which waits for prompt readiness, unsent drafts and recent typing (for a chat, only until it is idle with no open approval or question), honours the recipient's paused delegation (`:1143`) and wraps the text as peer content (`:91-108`). Never write to a PTY directly.
5. **Status on demand.** `list_created_tasks` asks the renderer when called, as card listing does through `callRenderer` (`electron/ipc/register.ts:2076`), and returns per task: name, Board lane, working / waiting / idle, PR link, whether a Finish request is pending, and the `agentId` and `sessionInstanceId` the peer tools need (`delegation.ts:900`). Finish requests live only in the renderer (`types.ts:487`).
6. **Memory and overlap.** `memory_read`, `memory_propose` and a read-only merge-impact query.
7. **Still forbidden:** `merge_task`, `close_task`, `land_self`.

### Policies

- Follow-ups to tasks the coordinator created do not need the project's peer access setting (`allowPeerAccess`, `delegation.ts:827`), since the user asked the coordinator to run that work. Peer access still governs everything else.
- The user stops follow-ups for one task with **Stop Project chat messages**, a hold on the coordinator's messages to it that delivery honours as it does a pause, without the pause's effect on sub-tasks.
- `maxIndependentPerCreator` (`delegation.ts:197, 573`) still applies, counted as above.
- **No state of its own.** Everything Project chat needs to carry on lives in app state and is read through tools: the tasks it follows (`list_created_tasks`), memory (`memory_read`) and the plan (`KANBAN.md`). Its terminal history is a convenience, not a record, so a fresh session on the same project carries on where the last one stopped. Phase 2's restarts and always-running chat depend on this.
- **Confirm tasks before they start**, a per-project setting, on by default: Project chat can start paid tasks on a phone message, a scheduled prompt or a task report while nobody watches (Devin, by contrast, starts child sessions without asking until auto-approve is turned off). When on, `create_task` returns "awaiting approval" and the proposed task appears as a suggestion card on the Plan page, with **Start**, **Start all** and **Dismiss**. Suggestion cards exist already (`suggest_task`, `electron/mcp/mcp-tool-list.ts:436`) but need a task panel to appear on, which is why page agents do not get them today (`hasTaskSuggestionTools`, `:498`); the Plan page becomes that place. A task started from a card is owned by the coordinator like one it created directly, and `list_created_tasks` also lists proposals still waiting.

### UI

The planning agent's pane on the Plan page is the coordinator chat; no new page. Rename its entry to **Project chat** once it can follow up. Its prompt box keeps the rule of never replacing a draft (`kanban.ts:369-374`).

### Deferred

- Linking created tasks to `KANBAN.md` cards. It needs a new `create_task` field, and `linkNewTaskToKanbanCard` refuses tasks without a worktree (`kanban.ts:158`), while independent tasks follow project defaults and may run in the checkout (`remoteTaskHandler.ts:243`).
- A separate agent or model per created task. (Project chat's own model is chosen per project; see As built.)
- Blocking waits on owned tasks; polling `list_created_tasks` is enough for v1.
- Reaching the coordinator from the phone (phase 2).

### As built

Where the build differs from the text above:

- **Confirm tasks before they start is not built yet.** The coordinator starts tasks directly, as the planning agent did before, which the plan names as the default. Building it means a Plan-page home for suggestion cards and a second answer from `create_task`; it waits until someone asks for it.
- **No merge-impact query for the coordinator yet.** Overlap shows in the Finish dialog, where the user decides; the coordinator gets memory (`memory_read`, `memory_propose`) but not a read-only overlap tool.
- **Ownership is set for every creator**, not only the coordinator: `handleCreateIndependentTask` records `createdByTaskId` for any task that creates an independent one, so every creator's cap survives a restart. Only the Kanban agent follows its tasks (`coordinatorFollows`).
- **The cap counts registered tasks plus launches not yet registered with their creator**, so a task registered during its own launch counts once: on its first registration, it is recorded on one of its creator's launches in flight, and a launch that finds its task recorded on another launch swaps places with it. A task registering again (an MCP retry, a verify-command change) claims nothing. Sub-tasks do not inherit their parent's creator, so they neither count against the cap nor appear in `list_created_tasks`.
- **`list_created_tasks` returns** `taskId`, `name`, `branchName`, `lane` (the Board lane's title), `state` (`working`, `needs_user` or `idle`), `prUrl`, `finishRequestPending`, `messagesPaused` and `sessions` (agent and launch ids, shell panes left out). The main process picks the tasks; the renderer checks each is followed before it answers (or in the project, with peer access on; see Step 5 as built), and the main process parses the answer.
- **Stop Project chat messages** is a "Project chat" section in the task's delegation panel, not a task-menu item: that panel is where peer messages already live. It sets a hold of its own, persisted with the task, that keeps only the coordinator's messages waiting; messages from other senders go past them. It is not the delegation pause, which would also stop the task's sub-tasks and its own task creation.
- **No task reaches the coordinator**: following is one way, so `canContact` still refuses every page agent as a recipient.
- **A fast front desk and a strategist.** Project chat starts on a fast model so replies come quickly: Claude Code on Sonnet at low effort, Codex on its own default model at low reasoning; other agents run as configured. It answers, routes and tracks, and leaves code and diffs to tasks (its brief is in `sessionInstructions`). For harder calls (splitting a large goal, overlapping tasks, a task failing twice, architecture or merge order, or the user saying "think hard") it uses `consult`. Consults from Project chat work even with consults off in Settings, and the strategist answers them read-only in the project checkout: by default the front desk's provider at high effort (Claude Code on Opus), and any provider can be chosen per project. Both choices are made in the Project chat header (`projectChatModels` on the project) and apply from the next session. The model is applied at launch (`launchAgentDef`), in the terminal and in the chat view, not stored on the task.
- **Reports and keep-running are on by default.** `autoSendReports` and `keepRunning` are stored only when turned off. Keep-running restarts Project chat only once its task exists, after the user first opens it; nothing launches for projects whose Project chat was never opened.

### Tests

- Unit: a page agent with peers reaches only tasks it created; another top-level task, another project's task and a task created by the GitHub page agent are refused; ownership and the cap survive a restore in a different order and for collapsed tasks; a paused task is not messaged; `merge_task`, `close_task` and `land_self` stay refused; the MCP server starts with the Kanban agent's launch arguments; with confirmation on, no task exists until the user starts it, and a started one is owned by the coordinator.
- Client: a message to a task whose prompt box holds a draft waits; suggestion cards on the Plan page start, start all and dismiss.

## 5. Scheduled runs

### Model

```ts
interface ProjectSchedule {
  id: string;
  name: string;
  preset:
    | { kind: 'daily' | 'weekdays'; time: string } // local "HH:MM"
    | { kind: 'weekly'; day: number; time: string }
    | { kind: 'every-hours'; hours: number }
    | { kind: 'once'; at: string }; // local date and time; disables itself after running
  prompt: string;
  agentId: string;
  skipPermissions: boolean; // default false
  closeIfUnchanged: boolean; // default false
  enabled: boolean;
  lastRunAt?: string;
  lastTaskId?: string;
  missedAt?: string;
}
```

Presets, not cron: there is no cron library in `package.json`, and presets cover the common cases. Stored on `Project.schedules` in app state, for the same reason as `verifyCommand`. Isolation and Docker follow the project's defaults.

v1 schedules start a new task only. Sending a scheduled prompt to the coordinator is deferred: the peer queue needs an agent session as sender (`delegation.ts:1009-1014`) and would wrap the user's own prompt as untrusted peer text (`:1192`), and the coordinator's process starts only when its pane mounts (`GitHubAgentPane.tsx:34`, `TerminalView.tsx:1338`), so after a restart there is no session to receive it. Phase 2 adds it in the renderer, the way `sendToDocumentTask` does (`src/documents/document-task.ts:282`): send when idle; otherwise hold one waiting instruction and send it once the agent looks idle, which unsent input in its terminal prevents, so a draft is never replaced. That instruction lives in memory only: it survives the agent exiting until the same session resumes, but not an app restart, so a scheduled prompt still needs the outbox (see **Layer 2**).

### Runner

- `src/store/schedules.ts` with one 60-second timer. The renderer is the right host: PR checks, usage and task status polling already run in `src/store`, background throttling is off (`electron/main.ts:162`) and the app quits when its last window closes, on macOS too (`main.ts:369-371`), so the renderer lives exactly as long as the app.
- Wait for the agent list to load before judging an agent missing.
- Before starting a run, set `lastRunAt` and await `saveState`, so a renderer reload cannot start the same run twice.
- `createTask({ initialPrompt })` validates the project path and starts the setup script itself (`src/store/tasks.ts:407-409, 523`).
- Skip a run while `lastTaskId` is still open, so one schedule never has more than one open task. Across a project, at most 5 scheduled tasks are open at once; further runs are recorded as skipped. Codex warns that frequent automations pile up worktrees; this keeps them bounded.
- A run is **due** if its time passed less than 10 minutes ago and the app was running; it starts. Older than that (the app was closed, the computer slept through it) it is **missed**: record `missedAt` and start nothing.

### Missed runs and confirmation

- Missed runs show persistently in the project's schedule list with **Run now**, not as notifications: notifications share one short-lived slot (`src/store/notification.ts:24-35`), so several projects would overwrite each other.
- Enabling a schedule the first time, and changing its agent, permissions or prompt, shows what it will do: the prompt, the agent, the next run, the project's isolation and Docker settings, that it starts a paid session, and how permissions behave. Without skip-permissions the run stops at its first permission prompt and waits for the user; with it, it runs unattended.
- Tasks it starts carry a plain "Scheduled" label.

### Nothing to report

A scheduled check that finds nothing should not leave a task on the Board; Codex archives such runs. With **Close if nothing changed** on, once the run's first turn ends (the agent is idle with no question pending), the app checks: no commits ahead of the base, a clean working tree, no Finish request and no task suggestions. If all hold, it closes the task. The Library snapshot keeps the prompt and the last lines of the agent's output, labelled "nothing to report", so the run is still on record.

It is off by default, because a run can do its work outside the repository, such as commenting on issues, and still change nothing locally.

### Templates

Prefilled prompts for common schedules, editable before saving:

- **Tidy project memory** (weekly): read project memory and propose merged or retired entries with `supersedes`, as Devin's knowledge maintenance does. Every change still waits on the Memory page.
- **Triage new issues** (weekdays): list issues opened since the last run and suggest tasks for the ones worth doing.

### Tests

- Unit: next-run computation for each preset across DST changes and time zones; a `once` schedule disables itself after running; due versus missed around the grace window; no run while the previous task is open; the project-wide cap; `lastRunAt` saved before the task starts; an agent missing only after the list has loaded; **Close if nothing changed** closes only an idle task with no commits, a clean tree, no Finish request and no suggestions, and writes its snapshot.
- Client: the confirmation shows the permission behaviour and reappears after a relevant change.

### As built

Where the build differs from the text above:

- **Schedules are a third view of the project page**, beside History and Memory, opened from the project menu's **Schedules** item. Its tab says how many runs were missed ("Schedules · 1 missed"), in the same plain way the Memory tab counts proposals.
- **More fields than the model above.** `activeSince` (runs count from when a schedule was created, turned on or retimed, so none starts the moment it is saved), `lastSlotAt` (the latest run time handled, so a skipped or missed one is not retried every minute), `skipped` (why the latest run did not start) and `confirmed` (a fingerprint of the agent, permissions and prompt the user confirmed). Code: `src/lib/schedules.ts` (time arithmetic, validation, templates) and `src/store/schedules.ts` (runner and edits).
- **`{{lastRun}}` in a prompt** becomes the previous run's time, so "issues opened since the last run" works; the triage template uses it.
- **Run now** also catches up a missed run. It refuses while the schedule's previous run is open or the project already has 5 open scheduled tasks, as a timed run would. It starts only what the user confirmed: for a schedule whose agent, permissions or prompt nobody confirmed (saved off, or edited by hand), it first shows what the run does, with **Confirm and run**.
- **A missed one-off turns off too**, and keeps its Run now.
- **Docker**: projects have no Docker default, so runs start on this computer; the confirmation says so.
- **Close if nothing changed** applies to worktree tasks only, and only while nobody else wrote to the task (one prompt in its history). "First turn ended" is two checks a minute apart that find the task idle: no question, no busy shell, not a task the user has opened (now, or earlier in this app run; focus that lands on it because the task above it left does not count), and no unsent prompt or terminal typing, which also covers a first prompt auto-send gave up on. "Nothing changed" needs a status that was read: a head commit, and commits ahead counted against a resolved base, never inferred. The Library keeps the run as **Nothing to report** with its prompt and the last 40 lines of agent output.
- **Runs still starting count** towards "the previous run is still open" and the project cap, since a task reaches the store only once its worktree is built; so does a run whose close failed, since its worktree is still there. A timed run re-reads its schedule before it starts, so one turned off, deleted or left unconfirmed by an edit while an earlier run of the same tick was starting does not run.
- **A one-off cannot be turned on for a time already past**, and Run now turns it off. A failed start leaves `{{lastRun}}` on the last run that did start.
- **A saved schedule restores off** unless its confirmation matches its agent, permissions and prompt.
- **The "Scheduled" label** sits in the Board card's meta row, after the agent's name.
- **Templates** are buttons at the top of the new-schedule form; picking one fills the name, timing and prompt.

## Phase 2: Claude Projects layers

Claude Projects is the main inspiration. Phase 2 moves closer to it in layers on top of phase 1. Each layer ships on its own, and none replaces phase 1 work. Building the Claude Projects version first would have put its hardest and least testable piece, an always-running chat judged by timing and behaviour, before anything could ship.

### Seams phase 1 leaves

| Seam                                                | Where                                            | What it makes cheap later      |
| --------------------------------------------------- | ------------------------------------------------ | ------------------------------ |
| A one-line `summary` on every memory entry          | **3. Project memory**, Entries                   | The memory index               |
| One helper decides which tasks Project chat follows | **4. Project coordinator**, `coordinatorFollows` | Handing over existing tasks    |
| Project chat keeps no state of its own              | **4. Project coordinator**, Policies             | Restarts and an always-on chat |

### Layer 1: Project chat first

- Opening a project's Plan shows Project chat beside the board. Plan remembers, per project, if the user closed the chat, and opens the way it was left.
- The project's menu gets **Open Project chat**, and Project chat gets a keyboard shortcut.
- Small: only where the existing pane opens. No new process, nothing sent.

Tests (client): Plan opens with the chat; a closed chat stays closed for that project only; the menu item opens Plan with the chat.

### Memory index

While active entries fit in 8 KB, every new task gets them in full, as in phase 1: agents seldom fetch. Past 8 KB, the first prompt holds constraints in full and one line per other entry (its summary and id), and says that `memory_read { ids }` returns the full text. Agents without the app's MCP tools get as many full entries as fit, newest first, and the Memory page says that some were left out. The 8 KB cap then limits what is sent in full; the stored total rises to about 64 KB.

"Remember that…" typed by the user takes effect at once: when a message sent from the app's own prompt box starts with "remember that" or "remember:", the app saves the rest as an active entry with source user, confirms quietly with **Undo**, and still sends the message. Only the app's prompt box counts. An agent writing "the user asked me to remember" proves nothing, so agent proposals still wait for review.

Tests (unit): below the cap entries are sent in full; above it the index holds every summary and all constraints in full; `memory_read { ids }` refuses ids from another project; only prompt-box text creates an active entry, and **Undo** removes it.

### Layer 2: Send to Project chat

One renderer path, `sendToProjectChat(projectId, text)`, modelled on `sendToDocumentTask` (`src/documents/document-task.ts:282`): send when Project chat is idle, hold one waiting instruction while it is busy and send it once it looks idle, never over unsent input in its terminal. The text comes from the app or the user, so it does not go through the peer queue and is not wrapped as untrusted. While Project chat is not running, messages wait in a per-project outbox, shown on the Plan page as a plain count, and go out when it starts.

Two features use it:

- **Task reports.** When a task Project chat follows finishes a turn and is idle with no question pending, exits, or opens a Finish request, the app queues a report: name, Board lane, status, PR link, the completion report's bottom line and the number of loose ends. Reports are batched per project as sub-task updates are (`electron/mcp/coordinator/notifications.ts`, 30 seconds by default), one message per batch, and a task reported idle is not reported again until it works again. Task names and PR titles come from agents and pass the same text checks as memory. By default a batch is staged in Project chat's prompt box, as a coordinator's sub-task updates are (`stagedNotification`, `src/components/DelegationPanel.tsx:309`); a per-project **Send task reports automatically** setting sends it, off by default like `autoSendChildUpdates` (`src/components/NewTaskPanel.tsx:205`). Claude Projects' coordinator "sees what threads report back, not every step they take"; reports, not transcripts, keep Project chat's context small.
- **Scheduled prompts to Project chat.** A schedule's target can be Project chat instead of a new task. This is the item phase 1 deferred.

Tests (unit): idle, exit and a Finish request each queue one report; reports batch; an idle task is not reported twice; tasks Project chat does not follow are never reported; staged when the setting is off, sent when on; a draft is never replaced; the outbox holds until the chat runs; a scheduled prompt to Project chat arrives through the same path, not as peer text.

### Layer 3: Project chat keeps running

- Today its process starts when its pane mounts (`GitHubAgentPane.tsx:34`, `TerminalView.tsx:1338`). A per-project **Keep Project chat running** setting, off by default, starts it at launch without its pane on screen and restarts it after it exits, with backoff. Either keep a hidden `TerminalView` mounted for it or move the spawn into the store; decide when building, after measuring what a hidden terminal costs.
- **Fresh Project chat** ends the session and starts a new one with a brief built from app state: the tasks it follows and their status (the data of `list_created_tasks`), memory, and a pointer to `KANBAN.md`, as **Implement in fresh session** hands a plan to a new session (`src/store/plan-handoff.ts`). The app has no reliable signal that an agent's context is nearly full, so this starts as a user action; Claude Code also compacts on its own.

Tests: unit for the brief (follows the helper, includes memory, holds no terminal history) and for restart backoff; client for starting without the pane and stopping when the setting turns off.

### Layer 4: Handing over and the rest

- **Hand to Project chat** in a task's menu. The task joins `coordinatorFollows` through a saved `handedToTaskId`, the header shows a plain "Project chat" label (a label, not a badge, per `AGENTS.md`), and **Take back** ends it. Handing over a task that skips permissions asks first, since Project chat reads issues and a hidden instruction there could then reach a task that runs unattended.
- A separate agent or model for Project chat and for the tasks it creates.
- Project chat from the phone, through the HTTP API with a token role that reaches only Project chat.
- Merge-order suggestions from the merge-impact query, if users want them (an open question below).

### Choices, not layers

- **Who writes memory.** Claude Projects lets Claude write memory itself. Here agents propose and the user accepts; only the user's own "remember that…" skips review. Letting agents write freely would undo the review, not build on it.
- **Project instructions in the app.** Claude Projects has them; here they would compete with `AGENTS.md` and `CLAUDE.md`, which are versioned and seen by teammates and other tools. Decide before layer 4 whether to build them at all.

### What it costs, and the guard for each

| Cost                                    | Guard                                                            |
| --------------------------------------- | ---------------------------------------------------------------- |
| Tokens: every report is a paid turn     | Reports batched and staged by default                            |
| Resources: one more process per project | **Keep Project chat running** is opt-in                          |
| Two drivers on one task                 | Handover only by the user, with a label and **Take back**        |
| A new path for prompt injection         | Only followed tasks; asking before handing over unattended tasks |
| Only agents with the app's MCP tools    | Phase 1 features keep working with every agent                   |

## Phase 2 build plan

Written 2026-12-08 against the code as phase 1 left it. Phase 2 is built in the order below, one commit per step, each with its tests. The three parts phase 1 deferred (**Confirm tasks before they start**, the coordinator's read-only overlap query, restoring an archived memory entry) are built here too, with the layer they belong to.

### Where Project chat's settings live

One place: a **⋯** menu in Project chat's own header, beside its title. **Send task reports automatically**, **Keep Project chat running** and **Confirm tasks before they start** are ticks there; **Fresh Project chat…** and **Plan a goal…** are actions. They are per project and saved with the project (`Project.projectChat`), like `memoryInPrompts`. The project settings dialog stays about the repository.

### Step 1: Project chat first

- `Project.projectChat.closed` (stored only when true). Plan opens with Project chat unless the user closed it there; the toggle in Plan's heading is renamed **Project chat** and only opens or closes it. Planning a goal, which prefilled the planning prompt on every open, moves to **Plan a goal…** in the chat's menu and the empty board's **Create and plan with Project chat**.
- The board's side panel (a task or a draft) still takes the chat's place while open, but that is not the user closing it: the chat comes back when the side panel closes. Only the toggle, the close button and the scrim record a close.
- **Open Project chat** in the project menu opens Plan with the chat and focuses its prompt box; a new global shortcut (**Show or hide Project chat**, ⌘/Ctrl+Shift+Y) does the same for the current project, and closes the chat when Plan already shows it.
- Opening Plan therefore starts the planning agent's CLI when it is not running. Nothing is sent, so no turn is paid for; the comment in `createAgentPaneState` that forbade this changes with it.

### Step 2: Memory index, "remember that…", restoring entries

- `MEMORY_LIMITS.activeBytes` rises to 64 KB (what may be stored); `MEMORY_LIMITS.promptBytes` (8 KB) is what a first prompt carries in full. `memoryPromptBlock(entries, { tools })`:
  - Within 8 KB: every entry in full, as in phase 1.
  - Past it, with the app's MCP tools (`agent.canvasTools`, set when the session spawned; always for coordinator sub-tasks): constraints in full, newest first, while they fit in 8 KB, then one line per remaining entry, `- (kind) summary [mem_…]`, and a line saying `memory_read` with `ids` returns the full text.
  - Past it, without the tools: constraints, then the other entries, each newest first, in full while they fit; the rest is left out.
- `memory_read { ids? }` returns those entries only. Ids are looked up in the task's own project, so another project's id reads as not found; withheld and archived entries are never returned, nor is what other tasks proposed. The caller's own waiting proposals come with a note, so it does not file them again.
- The Memory page's meter reads against 64 KB and, past 8 KB, says what new tasks get instead of everything.
- **"Remember that…"**: a message the user sends by hand from the app's own prompt box (the task prompt box, Project chat's included, and the chat composer) that starts with "remember that" or "remember:" saves the rest as an active entry with source user, kind `constraint` when it says always, never, must, do not or only, else `fact`. A quiet notice confirms it with **Undo**, which removes the entry (a new `remove` change, allowed only for an active entry the user wrote that nothing replaced). The message is sent either way. A text the checks refuse, or a full memory, is reported and not saved. Auto-sent prompts, agents' text and the phone do not count.
- **Restore** on an archived entry makes it active again, re-checking the cap and recording the current base head.

### Step 3: Send to Project chat

- `src/store/project-chat.ts` holds `sendToProjectChat(projectId, text, kind)`, modelled on `sendToDocumentTask`: sent at once when Project chat is running and looks idle; otherwise held as its one waiting instruction, in a queue kept apart from the task's `initialPrompt` and prompt box and sent once the agent looks idle again; never sent while its terminal holds unsent input, and refused while another instruction waits. "Running" means its terminal is mounted and its session spawned; a session nothing renders cannot be read for readiness, so it counts as not running.
- What cannot go out waits in a per-project **outbox**, persisted with app state and flushed oldest first whenever Project chat becomes able to take one. A newer report batch replaces an older one still waiting. Plan's heading shows a plain count beside the toggle ("Project chat · 2 waiting"), and the chat's header lists what waits with **Discard**.
- **Task reports.** For tasks Project chat follows (`coordinatorFollows`), the renderer watches the Board state and records a report when a task finishes a turn (working → idle or ready), starts waiting on the user, exits, or opens a Finish request; plus the user's own answers to its proposals (started, dismissed) and hand-overs. A task reported idle is not reported idle again until it works again. Reports gather for 30 seconds per project, newest state per task, then become one batch: name, Board lane, state, PR link, the completion report's first sentence and the number of loose ends. Names and summaries are cleaned with the memory text checks, quoted, and the batch says they were written by the tasks' agents.
- By default a batch is **staged**: it shows above Project chat's prompt box as "Task reports (2)" with **Send**, **Edit** (moves the text into the prompt box) and **Dismiss**, and Plan's heading counts it. A newer batch merges into a staged one that was not edited. With **Send task reports automatically**, batches go through `sendToProjectChat`, except that routine reports (a finished turn, a started or dismissed proposal, a task taken back) stay staged, with the heading saying when they go: with the next batch that holds a report needing a decision (waiting, review, failed, exited, Finish request, hand-over), or 10 minutes after they were staged, refreshed then and without tasks working again. Each wakes Project chat for a turn, which costs tokens and attention. Every report line also says what Project chat is expected to do next, such as suggesting an answer or telling the user a failure's cause.
- **Scheduled prompts to Project chat.** A schedule gains `target: 'task' | 'project-chat'` (default task). A Project chat run hands its expanded prompt to `sendToProjectChat`, headed with the schedule's name; agent, permissions and Close if nothing changed do not apply and are hidden. The confirmation says the prompt goes to Project chat, which may start tasks, and waits in the outbox while Project chat is not running. A run is skipped while the previous run of the same schedule still waits. The target is part of the confirmed fingerprint.

### Step 4: Project chat keeps running

- A `ProjectChatHost` in the app root owns every project's Project chat terminal. Plan's chat pane only offers it a slot (`setProjectChatSlot`); the host renders the terminal into that slot, or, with **Keep Project chat running** on, into an off-screen container, or nowhere. One owner means the pane and the hidden copy can never mount the same session twice; moving between them remounts the terminal, which re-attaches to the running session as navigating away and back does today.
- With the setting on, the host creates the planning agent's task once the agent list has loaded, so the CLI starts at launch. When its session exits, the host restarts it after a backoff (5 s, 30 s, 2 min, then 10 min; reset after 10 minutes of uptime). A restart resumes the conversation, except after a resume that exited again within 30 seconds, which starts fresh. Turning the setting off stops the restarts and unmounts the hidden terminal; the session itself is left alone, as leaving Plan leaves it today.
- **Fresh Project chat…** asks first, then ends the session and starts a new one whose first prompt is a brief built from app state: the tasks it follows with their lane and state (the data of `list_created_tasks`, proposals included), the schedules it proposed that still wait, the served memory block, the outbox and staged reports it has not seen, and a pointer to `KANBAN.md`. The brief ends by asking it to wait for the user. It is refused while the prompt box holds a draft or the terminal has unsent input, as **Implement in fresh session** is.

### Step 5: Hand-over, confirmation, overlap for Project chat

- **Hand to Project chat** in a task's menu (right-click on its card or row): sets `Task.handedToTaskId` to the planning agent's task, persisted and sent to the main process with a new `handOver` delegation action; `coordinatorFollows` accepts `createdByTaskId` or `handedToTaskId`. Top-level tasks only, not sub-tasks or page agents. A task that skips permissions asks first. The task header shows a plain "Project chat" label for every task it follows, and the delegation panel's Project chat section offers **Take back** for handed tasks beside **Stop Project chat messages**. Handing over and taking back are reported to Project chat. Handed tasks do not count against the creator cap. `list_created_tasks` says how each task came to be followed (`createdBy: 'project-chat' | 'user'`).
- **Reading tasks it does not follow**: with the project's peer access on, `list_created_tasks` also returns the project's other open top-level tasks, after the followed ones and marked `readOnly` instead of `createdBy`, and `get_agent_output` reads those with a live session, so Project chat can spot work that already runs. It is read-only (`projectAccess` in `delegation.ts`): messages, reports and `merge_impact` still need a followed task, and `coordinatorFollows` is unchanged.
- **Confirm tasks before they start**, on by default: with the tick on (pushed to the main process with the project's delegation policy), Project chat's `create_task` answers `awaiting_approval` with a proposal id instead of starting a task. The renderer keeps the proposal as a suggestion on the planning agent's task and shows it as a card above Project chat's prompt box with **Start**, **Edit first**, **Dismiss**, and **Start all** when there are several. A task started from a card is created like one Project chat started directly, with its `createdByTaskId`; a repeated request id returns the same proposal. `list_created_tasks` lists proposals still waiting.
- **`merge_impact { taskId }`** for Project chat: for a task it follows, which other open tasks of the project merging it would newly break, as the Finish dialog's overlap check answers it. The renderer picks the candidates as it does for the dialog; the main process validates them and runs the same check.
- **Cards for created tasks**: `create_task` takes an optional `card` (a card title on `KANBAN.md`); a created worktree task is linked to that card, and the board moves it to In progress, as a task started from the card would be.

### Step 6: Project chat on the phone

Built last, once the desktop layers work. A paired phone gets each project's Project chat as a pinned entry above its tasks, with the terminal text it already shows for tasks and a message box. Messages go through a new route that reaches only Project chat and hands the text to `sendToProjectChat`, so the phone follows the same rules: never over a draft, held while it works, outboxed while it is not running. Mobile (unpaired) tokens are refused, as they are for prompts today.

### Choices made

- **Project instructions in the app: not built.** `AGENTS.md` and `CLAUDE.md` are where instructions live, and **Copy as guidance** is the path for memory that proves durable.
- **Who writes memory:** unchanged; agents propose, the user accepts, and only the user's own "remember that…" skips review.
- **Merge-order suggestions:** none from the app. Project chat can call `merge_impact` and suggest an order itself; the user decides.

### As built

Built on 2026-12-08, one commit per step, then one for what a review of the whole branch found. Where the build differs from the text above:

- **Step 1** is as written; the empty board's button is **Create and plan with Project chat**.
- **Step 2**: "remember that…" saves the rest of the message's first line, not the whole message.
- **Step 3: the outbox does the sending.** The code is in `src/lib/project-chat-outbox.ts` (items and their texts), `src/store/project-chat-send.ts` (outbox and sender) and `src/store/project-chat-reports.ts` (watcher and staged batch). Items do not wait as Project chat's `initialPrompt`. They wait in the outbox, and a sender passes one per turn to the prompt box once Project chat's terminal is mounted, its agent is idle and settled, and nothing of the user's waits at its input. Sending marks the agent busy, so the next item waits for that turn to end. A new report batch merges into the one waiting, newest state per task, rather than replacing it; never into the batch being sent. What waits is listed in the tray above the prompt box with **Discard**, not in the header. The outbox holds 20 items and refuses more instead of dropping the oldest, since each sender was told its item waits: a schedule skips the run, saying why; a report batch stays staged in the tray; the phone is told. Reports also cover a task that reports its work done or fails, and a turn the task has already resumed is dropped from the batch. **Edit** on a staged batch puts its text after a draft in the prompt box.
- **Step 4**: the host moves the chat's element into the slot or an inert off-screen holder by hand, not through a portal, whose events Solid would hand to the portal's owner rather than Plan's handlers. **Fresh Project chat…** is also refused while a prompt still waits or a message is being written. Its brief points to `KANBAN.md`, lists the open tasks Project chat follows with lane, state and pull request, marks the ones handed to it, and lists its proposals still waiting, so it does not propose them again. It also holds the reports from the tray and the outbox. The memory follows as for any first prompt: Project chat now gets the memory in its first prompt, which phase 1 left out for every page agent (the GitHub agent still goes without).
- **Step 5, hand-over**: a saved hand-over that no longer fits the task (a sub-task now, or another project) is dropped on restore. **Take back** is also in the task's menu, and it closes only the messages the task and Project chat queued for each other. Hand-overs are reported apart from the task's own reports, so a turn ending at once does not replace them.
- **Step 5, confirmation**: a proposal is a task suggestion on Project chat's task that records the request ID; its cards read **Start task**, **Edit first**, **Dismiss** and **Start all**. The main process sets no cap on proposals; the renderer keeps at most 8 waiting, as for suggestions. A repeated request returns where its card stands, after the tick is turned off and after a restart too, as long as the card is among the 20 newest answered suggestions; an older request counts as new. Project chat's `create_task` meets a card's rules whether or not the user confirms tasks, so the setting never decides whether a call fails: a name of at most 80 characters, with spacing tidied; a prompt of at most 32,000 bytes; no hidden characters. Every policy push sends the whole policy, so a peer-access change cannot change confirming. The tick is on unless the project stores `confirmTasks: false`, and the main process treats a missing policy, or one that leaves the field out, as on, so Project chat cannot start a task before the renderer's policy arrives. A proposal made while Project chat is off screen shows a notice with **Open Project chat**.
- **Step 5, `merge_impact`** answers, for each other open task, the files that would newly conflict, its uncommitted files the merge changes and whether Project chat follows it. File lists stop at 50, with counts. The Finish dialog and the tool share `checkMergeImpact`.
- **Step 5, cards**: only Project chat may pass `card`. A title not on the plan is refused before anything starts, on both paths. A card removed before the user starts its proposal leaves the task unlinked, with the existing notice.
- **Step 5, the creator cap**: a launch names its task to the main process before the task registers, so the cap counts it once in between, and a proposal the user starts meanwhile never takes the launch's place.
- **Step 6**: the phone lists Project chat in its own section above the search field, one entry per project whose Project chat exists, even while nothing runs: it then reads **Not running**, with how many messages wait. The main process builds these entries from the hidden task ID, and the GitHub and document page agents no longer reach the phone's task list. Messages go through `POST /api/mobile/project-chat`, which takes a paired token only and text up to 4000 characters, keeping line breaks. They wait in the outbox as the user's own words, not marked as the app's. The reply says whether the message is being sent or waits, and why, in words for someone away from the computer. Quick keys stay raw terminal input, so the phone can still answer Project chat's prompts; there is no Finish, no diff tab and no shell mode. The Android app is not updated: it lists Project chat as an ordinary task, and the shared protocol samples carry the new `projectChat` and `waiting` fields.
- **Threads beside Project chat** (2026-12-09, after the steps): as a thread opens beside the coordinator chat in Claude Projects, a task Project chat follows opens to the right of Project chat, on the project page and on Plan alike, without leaving either. It opens from its chip in Project chat's **Tasks** strip or a thread link in the chat; reports in the tray and outbox also link to open tasks it still follows. One shows at a time, and opening another replaces it. It closes with the panel's edge tab or Escape; a Plan card opened beside takes its place, and a new-task draft hides it until sent or cancelled. The project stores it (`projectChatThreadTaskId`), so it shows again on return; an archived, snoozed or deleted task is not shown. It is Plan's side panel, always on the right and sharing its width, so the task's terminal is never mounted twice. Below a 1000px window it covers the page until closed; up to about 1460px the project page's own stacking puts Project chat below the page while it shows. On the project page the task shortcuts (send, close, Finish) stay off, since Project chat there may have the keyboard; the task's own buttons work. Moving to another task while it shows opens that task in its place, or closes it for a task Project chat does not follow. The code is in `src/store/project-thread.ts`.
- **Threads view** (2026-12-09): as Claude Projects lists threads beside its coordinator chat, a code project's page opens on **Threads**, the tasks Project chat follows grouped as **Decisions**, **Failed**, **Ready for review**, **Working** and **Idle**. Each row shows the task's status glyph, its name, one line on what it is doing (the plan step in progress while it works, else its agent's last reply; a waiting task leads with what it waits for), how long ago it last acted and its pull request number. A click opens the task beside Project chat, as a thread link does; closed tasks are one click away in History. The Overview tab is called **Context** beside it, and a project without Project chat (its folder missing) still opens on the Overview. The project page drops the **Tasks** strip above Project chat, which the view replaces; Plan keeps it. The sidebar row and the menu's **Project page** open Threads. The code is in `src/components/ProjectThreads.tsx`.
- **A quieter Project chat** (2026-12-09): in the chat view, a run of Project chat's tool calls shows only the tasks it started and a quiet ⋯ that opens the calls; a failed call still shows the full summary. Task reports, scheduled prompts and a fresh session's brief, which the app sends, read as one muted line that opens to the text. A new Project chat starts in the chat view where its agent has one; an existing one keeps the view it was left in, since the terminal is not saved as a choice. For Claude's chat view the system prompt gets a short appended style (`PROJECT_CHAT_STYLE`, `electron/chat/claude.ts`): one to three sentences on what it started, decided or needs, a line per task, no tool calls or file lists, and a task to investigate code. It is not in the MCP server instructions, which a client may cut at 2048 characters; Codex's chat view and the terminal do not get it yet.
- **A thread in the page's place** (2026-12-09): on the project page, a task opened beside Project chat takes the page's place, so the page reads chat | task. The page stays mounted and hidden, Project chat widens into its room, and the task keeps its panel, its resize handle and its edge tab, with about half the room by default. A **← Threads** line above the task goes back to the Threads tab, whichever tab showed before; Escape closes the task too, and focus returns to its row. The task's width there is saved apart from Plan's side panel, and the page does not stack while the task shows. Plan keeps the task beside its board. App messages are known by their whole opening sentence, so a message the user types that starts the same way is never folded.
- **Proposals beside the chat** (2026-12-22): Claude Projects saves preferences to memory on its own; here the user keeps the click, since a wrong rule would reach every new task. The memory suggestions of all the project's agents show as cards above Project chat's prompt box (`src/components/ProjectMemoryCards.tsx`), not only on the Memory tab.
- **Schedules by asking** (2026-12-22): Project chat proposes a schedule with `schedule_propose`. It is saved turned off and marked `proposed`, so an app version that does not know the mark sees an ordinary schedule that is off. **Turn on…** asks with the same facts as the Schedules tab. A proposal cannot set skipped permissions, a check command or an agent; unknown fields are refused by name. The code is in `electron/shared/schedule-proposal.ts` and `src/store/schedule-proposals.ts`.
- **One-click setup** (2026-12-22): as a new Claude project explores its repository and recommends a setup, **Set up this project** has Project chat read the repository and propose a goal, rules, first tasks and schedules through the cards above. It is an outbox item of its own kind, worded when it is sent (`src/lib/project-setup.ts`), so it names the schedules of that moment and waits while Project chat is busy or closed. Until the next message, a task Project chat creates waits as a card whatever **Confirm tasks before they start** says: the app keeps the promise that nothing starts, not the wording.
- **What you ask for starts at once** (2026-12-22): as in a Claude project, an idea typed into Project chat becomes a running task without another click. The setting from step 5 is now **Confirm tasks you didn't ask for** (still `confirmTasks`, on by default) and holds only the rest: what Project chat creates after a task report, a scheduled prompt or a fresh session's brief. What decides is the message it acts on, its last prompt (`isUsersMessage`, `src/lib/project-chat-app-messages.ts`; `createForProjectChat`, `src/store/task-proposals.ts`), not what it was led to create, so a text it reads for your message can still talk it into a task. Without a last prompt, the task waits. A phone message counts as yours, since only a paired phone sends one. `propose: true` leaves a card when you ask for ideas, and `create_task` with a waiting proposal's exact name and no prompt starts it, so "start it" in the chat works. A task in another project still takes your own click.
- **Project chat's conversation on the phone** (2026-12-22): a Project chat in the chat view has no terminal, so the phone showed it empty since step 6. The list now marks it as a chat (`withProjectChats`, `electron/remote/server.ts`), which opens the phone's chat screen, and its card previews the last line of the conversation. Messages keep the route and the outbox of step 6 rather than going straight to the chat, so they start tasks at once, answer a flagged decision and are taken mid-turn; the chat composer hands them over (`HostQueue`, `src/components/chat/composer-state.ts`) instead of queueing them on the phone, where they would be lost with the page. The desktop sends the reason with the count (`waitReason`), so the line on the phone follows it and survives a reload. The queue goes in order, so this composer has no **Interrupt and send now**: Stop lets the next message through. A message a paired phone sends as an ordinary chat action, as the Android app does, follows the same rules in the server, but is refused with the reason where it would wait, since that app shows nothing of the outbox. A failed turn holds what the app sends on its own until the user writes; writing from the phone counts now.
- **Finished tasks above the prompt box** (2026-12-22): Project chat is told of a finished turn without a question up to 10 minutes later, and that there is nothing to do, so finished work could go unmentioned. The app now lists it itself, with no model turn in between. The report watcher saves what a turn came to with its task (`finishedTurn`), `src/store/finished-tasks.ts` decides what is listed, and the row's button is the Finish card's own (`src/components/finish-request-action.ts`). A followed task that is ready notifies again, and Project chat's questions now do too.
- **Messages wait with the project** (2026-12-22): as in a Claude project, ideas can be typed faster than they are worked on. What the user sent while Project chat worked used to wait in the chat view's message box, went out one per turn and was lost with the app. It now joins the outbox of step 3, saved with the project, as `typed` items beside the phone's. The user's items go before the app's, and all that can go in one turn (`src/lib/project-chat-own-messages.ts`), so Project chat sees related ideas together; the app's items still go one per turn. In the chat view they pass the prompt box by, so a draft on the desktop no longer holds back a message from the phone. Stop marks what waits as `held`, saved as well, and so does moving to another conversation; connecting again to the same one, as after a restart, holds only `!` commands, which may have run already or would run unseen. The limits count apart, 20 items of the app's and 100 of the user's, so ideas never push out a report. The message box shows this queue in place of its own (`SavedQueue`, `src/components/chat/composer-state.ts`); task chats keep theirs, in memory.
- **Answering on the Threads list** (2026-12-23): one task showed up to four times on the project page (recap, finished tasks, reports, Threads), and an answer meant opening the task. Each task now shows once, on its Threads row, with its answer (`src/components/ThreadAnswer.tsx`) and its finish step (`ThreadFinish.tsx`). A terminal agent's dialog is read and answered as the prompt peek does, and a chat agent's request is the chat's own card; both share their parts (`prompt-answer.tsx`, `chat/ChatRequests.tsx`), so an approval always shows what it allows. A reply goes to the task's agent directly; Project chat hears of it through the reports. Rows still come and go by themselves, so a click on an answer or a merge within half a second of that is dropped, and focus stays in the list when the control it was on goes (`thread-list-guard.ts`, `src/lib/click-hold.ts`). The recap's changes are marked **New** on the rows (`src/store/thread-news.ts`), and finished tasks and the recap show above the chat only where no Threads list is beside it. Reports that need nothing from the user are one line (`ProjectChatUpdates.tsx`). In a narrow window the chat no longer goes below the page but becomes its first tab (`chatIsTab`, `src/store/library-page.ts`), mounted throughout, so it keeps its terminal. The count on the Threads tab follows the sidebar's **Needs you** (`src/store/waiting-threads.ts`) and shows only there, since the list is in view otherwise.
- **Extra tasks wait in line** (2026-12-23): with ideas starting at once, Project chat soon had as many tasks open as it may keep, and each further one was refused or needed a click. Such a task now waits as a proposal with a time (`queuedAt`) and starts by itself, first come, first served (`src/store/task-queue.ts`, `src/store/task-queue-runner.ts`). The renderer decides, as it knows what waits: the main process leaves Project chat's limit to it and still refuses every other agent past the limit. A place, or a turn in line, is taken at once, so two requests can't share a place and tasks asked for together keep their order; nobody passes the line but the user with **Start now**. A start is recorded in the same save as its task, so a crash can't start it twice. Asked for again under its name with another prompt, a task in line takes that prompt, and Project chat gets the old one back in case it was other work. An app version before this one shows a task in line as an ordinary card. A task that could not start keeps its reason and lets the others pass; it isn't tried again by itself, as a broken setup would fail every minute. Nothing in the line shows on the Board or the phone, as it asks nothing of the user.
- **Merged tasks close by themselves** (2026-12-23): merged tasks held the places the line waits for until the user closed each one. The ones Project chat started now close when nothing in them could be missed (`src/components/close-merged-tasks.ts`, which has the list), found so twice, a minute apart, and once more right before closing. That includes what only the app's memory holds, such as unsent chat messages and review comments, and what a phone shows. **Close a task when it is merged** turns it off; merging with **Close task after merge** unticked keeps that one task (`keptAfterMerge`). Only a merge on GitHub counts: a branch merged by hand on the computer looks like one that was never worked on. A pull request whose branch was updated on GitHub just before the merge keeps its task open, as the worktree then lacks a commit.
- **Let Codex work unattended** (2026-12-23): Claude Code runs in auto mode where it can, but Codex stopped for a click at every commit in a worktree and at every tool of the app, `create_task` included, so with Codex an idea did not become work on its own. A tick now hands these requests to Codex's automatic review (`approvalsReviewer` in the chat view, `-c approvals_reviewer` in a terminal). "Never ask" would make commits and network access fail, and skipping permissions reaches beyond the worktree. It is off by default, since it decides for the user what may leave the sandbox. It covers Project chat as well, as one that stops at `create_task` starts nothing. A task saves the choice (`codexAutoReview`): on, off, or unset for the user's own Codex settings. Version 0.180, released the same day, uses the review by itself in a workspace-write session with OpenAI's own service. Unset leaves that alone, as someone who never ticked the box should notice nothing; after an untick, Project chat and the tasks it starts are told "off". The chat asks for the organization's policy first (`configRequirements/read`): given a reviewer the policy forbids, Codex 0.180 refuses the whole turn, and 0.124 lets it pass. When the review ends a turn, Codex reports it as it does the user's Esc. If nobody pressed a key since the turn began, the app counts it as failed (`userMayHaveStopped`, `electron/ipc/pty.ts`), so Project chat hears of it. A terminal without the app's Codex hooks reports neither.
- **Project chat is optional on the project page** (2026-12-23): the page is the way to a project from the sidebar's new project tree, and most visits want its tasks, not its chat, yet every visit started the chat's agent. The page now opens at full width and starts the chat only from **Start Project chat**; `src/store/project-page-chat.ts` decides whether it shows. Projects that already had a chat keep it open until the user closes it. **Threads** became **Open tasks** and lists every open task of the project, since without the chat there is no other list of them on the page. A chat that waits is listed under Needs you in the sidebar, as it has no row of its own. Plan still opens with its chat.
- **One list for everything around Project chat** (2026-12-23): the chat had collected a tray, a tasks strip, finished tasks, a line of waiting tasks, a recap and three kinds of cards around its prompt box, and Plan, the project page and the phone each showed another selection. Now the conversation keeps only the current question, the user's waiting messages and faults, and the Open tasks list holds the rest, beside the project's other tasks, in the same groups everywhere (`src/store/thread-sections.ts`, `src/components/ProjectThreadList.tsx`). One line under the chat's title counts it (`src/store/waiting-threads.ts`) and leads to the list or unfolds it over the conversation (`ThreadSheet.tsx`), so its height never changes. Only what stands still without the user counts as **Needs you**; proposals wait in the list, raise no notification any more, and the memory ones still need a click each. A failure Project chat is already told of stays with it until the turn it reads of it in ends (`failureInHand`, `src/store/project-chat-reports.ts`). That is kept in memory, so after a restart such a task goes to the user. The renderer sends the phone the same groups and count, without what the project's memory proposes (`src/store/remote-threads.ts`); the phone only reads them, and the Android app ignores them. Project chat's settings moved to a tab of the project's settings, where **Approve tasks you didn't ask for** became **Start tasks you didn't ask for**, with the same default.

## Open questions

- Should the phone show the Library and memory proposals, read-only? Later, through the existing HTTP API with its token scoping.
- Should merge-impact results feed the coordinator's suggestions ("land A before B") or stay a hint for the user?
- Phase 2 sends an index once memory passes 8 KB. If agents still miss entries they need, should entries also be scoped to paths, as Kiro's file-match steering does? A first prompt does not know which files a task will touch, so this needs a better signal than the prompt.
- Is semantic conflict detection (Grove, conflict-check) worth building, or is running the verify command on the merge result enough?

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

**2026-12-07, prior-art survey** (see **Prior art**). Changes:

- Memory entries take optional file citations; the app withholds or marks entries whose cited files are gone or changed, with no expiry (from Copilot Memory).
- Entries can supersede others, keeping the history of changed decisions (from architecture decision records).
- **Copy as guidance** moves a durable entry into the repository's guidance by the user's hand (from Windsurf's advice).
- Overlap states that a clean textual merge is not proof the code works, and lists chained checks and verify on the merge result as next steps (from Zuul and the conflict tools).
- The coordinator gets an optional **Confirm tasks before they start**, shown as suggestion cards on the Plan page (from Devin).
- Schedules gain **Close if nothing changed**, a cap on open scheduled tasks, a one-time preset and templates, including a weekly memory tidy-up (from Codex automations and Devin).

**2026-12-07, Claude Projects comparison** (see **Phase 2**). Changes:

- Phase 1 is the stepping stone; phase 2 adds the Claude Projects version in layers: Project chat first, a memory index, a send-to-Project-chat path with task reports and scheduled prompts, an always-running chat that restarts from app state, then handover.
- Phase 1 gains three seams: a `summary` on memory entries, one `coordinatorFollows` helper, and no state held only in Project chat.
- "Remember that…" typed in the app's prompt box becomes active at once; agent proposals still wait for review.
