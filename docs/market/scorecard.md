# Market scorecard

**Snapshot 2026-12** · PC v5.1.0, plus unreleased changes on `main` up to
`07872d6` (2026-11-30) · target, competitor set and method: [README.md](README.md)

How this snapshot was gathered:

- **PC facts** were read from the code at the v5.1.0 tag. Later changes on `main`
  are listed under [Unreleased on main](#unreleased-on-main).
- **Competitor facts** come from vendor sites, docs and changelogs, GitHub
  (repositories, READMEs, docs folders, release pages and the search API for star
  counts), and the open docs repositories of VS Code, GitHub and Warp, which count
  as **read**. Most vendor sites blocked in October were reachable this month
  (conductor.build, cursor.com, the Codex docs, emdash.com, paradev.com, cmux.com,
  warp.dev, orchestrator.inc, herdr.dev, orca.dev). Still blocked: the GitHub REST
  API for repositories other than PC's, reddit.com, blog.jetbrains.com and some
  app-store pages, so facts from those are **snippet** unless marked otherwise.
- Each **Sources** line gives the month checked; prices and star counts are as of
  that month. Check prices directly before quoting them.

## Summary

- **Must be best:** PC is better than every scored app on price and on privacy,
  apart from ties on price with the free, open-source Emdash, Orchestrator, Orca,
  T3 Code, Paseo and herdr, and a tie on privacy with Paseo (no account, no
  telemetry). It is not yet best on the other four:
  - **Agent choice:** better than every vendor app, but Orca (41 agents), Emdash
    (34), Orchestrator (35+), herdr (about 23), Paradev (22 plus any CLI), Warp
    (16), cmux (14), T3 Code and Paseo (10 each plus any ACP agent) support more
    agents than PC's five built-in ones plus custom agents.
  - **Overview and attention:** slightly worse than Orchestrator, whose board
    lanes also follow PR, CI and review state. A tie with Conductor, Paradev, Orca,
    Paseo, GitHub Copilot, cmux, Warp and herdr. Copilot's experimental Inbox
    (needs-you first, snooze, auto-advance to the next waiting session) would move
    it ahead once on by default.
  - **Review:** better than Conductor, Emdash, Paradev, Orca, Paseo and the
    terminals; a tie with T3 Code, the Codex app, Claude Code desktop and GitHub
    Copilot; mixed against Orchestrator's reviewer agent; worse than Grok Build's
    (formerly Cursor) PR review and Bugbot.
  - **Keyboard workflow:** a tie with nearly everyone. Almost every competitor has
    a command palette; PC has a task switcher (a command palette is on `main`).
- **Must not lose badly:** PC loses on phone and remote access to all four vendor
  apps, Orchestrator, Orca, T3 Code, Paseo and now Paradev (Android app in
  November); on starting tasks to Emdash, Paradev, Orca, T3 Code and Grok Build; on
  running and previewing to Paradev, Orca, T3 Code, Paseo, Claude Code and Grok
  Build; and on the PR flow to GitHub Copilot, Orchestrator and T3 Code, which send
  failing CI, review comments and conflicts back to the agent on their own (PC
  v5.1.0 does this for failing CI only). Most other losses are slight.
- **Won't compete, new evidence:**
  - **Cloud execution:** every vendor app, Conductor, Paradev (generally available
    since 11-08), Orchestrator (from $20/mo), Orca (VMs on your own provider) and
    cmux offer it; T3 Code and Paseo keep agents running on your own server.
  - **Windows:** every vendor app, Emdash, Orchestrator, Orca, T3 Code, Paseo, Warp
    and herdr run on it.
- **Tracked, worth a look:** usage and quota meters with resume-at-reset
  (Conductor, Paradev, Orchestrator, Orca, Paseo), forking or rewinding a task
  from an earlier turn (Codex, Orchestrator, T3 Code, Paseo, Paradev), and stacked
  PRs with merge queues (Paradev, Orchestrator, Conductor, T3 Code) spread in
  November. Scheduled automations and team features stayed standard.
- **Market moves:**
  - Conductor announced it was joining Meta on 11-04 and would shut down its
    cloud, then reversed course on 11-13 ("Conductor is back"); it ships again as
    "Conductor from Meta".
  - Cursor was renamed Grok Build on 11-30, after SpaceX closed its purchase in
    August; its plans are now part of the X Subscription.
  - Emdash renamed its open-source app "Emdash Classic" on 11-20 and moved new
    development to Emdash 2.0, a team and cloud product on a waitlist.
  - Paradev relicensed from the Elastic License to MIT (11-04) and shipped an
    Android app.
  - herdr's company shipped a separate native desktop app and phone apps
    (10-29, 11-06); the herdr TUI has had no release since 10-14.
  - JetBrains Air became generally available inside all 2026.3 JetBrains IDEs
    (snippet).
  - Orca (148k stars), T3 Code (85k) and Paseo (27k), added to the set on 11-18,
    are the three most-starred apps in it.

| Competitor     | Suits better than PC                                                                   | PC clearly better                             | PC worse where it must not lose badly ("slightly" in brackets)                   |
| -------------- | -------------------------------------------------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------- |
| Conductor      | Mac users who want cloud workspaces, an iOS app or multiplayer                         | Agent choice, planning, Linux, price, privacy | (Starting tasks, PR flow, first run)                                             |
| Emdash         | Linear, Jira or GitLab users; SSH remote projects; Windows (Classic is in maintenance) | Review                                        | Starting tasks; (PR flow, Linux packaging)                                       |
| Paradev        | Teams; Mac users who want automations, cloud and phone apps                            | Linux, privacy (by far)                       | Starting tasks, running and previewing; (PR flow, phone and remote)              |
| Orchestrator   | Users who want the PR loop closed automatically and store apps                         | Privacy                                       | PR flow, phone and remote; (Linux packaging)                                     |
| Orca           | Users who want the most agents, issue trackers, bots, phone apps and Windows           | Privacy                                       | Starting tasks, running, phone and remote; (isolation, PR flow, platforms)       |
| T3 Code        | Chat-first users who want phone apps, remote hosts and an automated PR loop            | Privacy                                       | Starting tasks, PR flow, running, phone and remote; (first run, platforms)       |
| Paseo          | Users who want phone apps and agents on their own server                               | —                                             | Running, phone and remote (by far); (starting tasks, PR flow, platforms)         |
| Codex app      | OpenAI-only users who want cloud tasks and the ChatGPT phone app                       | Agent choice (by far), price, privacy         | Phone and remote; (running and previewing, first run)                            |
| Claude Code    | Claude-only users who want cloud sessions and PR auto-fix                              | Agent choice, price, privacy (all by far)     | Phone and remote, running and previewing; (PR flow, first run)                   |
| Grok Build     | IDE users who want cloud agents and Bugbot                                             | Agent choice, price, privacy (by far)         | Starting tasks, phone and remote, running; (PR flow, first run, Linux packaging) |
| GitHub Copilot | GitHub-centred teams who want the PR loop automated                                    | Price, privacy                                | PR flow, phone and remote; (starting tasks, isolation, running)                  |

## Parallel-agent apps

Verdicts are from PC's side; "Must not lose" means must not lose badly. Each app's
section below gives the reasons.

| #   | Dimension                  | Group         | Conductor       | Emdash          | Paradev         | Orchestrator   | Orca            | T3 Code         | Paseo           |
| --- | -------------------------- | ------------- | --------------- | --------------- | --------------- | -------------- | --------------- | --------------- | --------------- |
| 1   | Agent choice               | Must be best  | Better          | Slightly worse  | Slightly worse  | Slightly worse | Slightly worse  | Slightly worse  | Slightly worse  |
| 2   | Isolation and setup        | Must not lose | Mixed           | Mixed           | Mixed           | Mixed          | Slightly worse  | Mixed           | Mixed           |
| 3   | Starting tasks             | Must not lose | Slightly worse  | Worse           | Worse           | Tie            | Worse           | Worse           | Slightly worse  |
| 4   | Overview and attention     | Must be best  | Tie             | Slightly better | Tie             | Slightly worse | Tie             | Slightly better | Tie             |
| 5   | Review                     | Must be best  | Slightly better | Better          | Slightly better | Mixed          | Slightly better | Tie             | Slightly better |
| 6   | Merge and pull requests    | Must not lose | Slightly worse  | Slightly worse  | Slightly worse  | Worse          | Slightly worse  | Worse           | Slightly worse  |
| 7   | Running and previewing     | Must not lose | Tie             | Tie             | Worse           | Tie            | Worse           | Worse           | Worse           |
| 8   | Planning and orchestration | Tracked       | Better          | Mixed           | Mixed           | Mixed          | Mixed           | Slightly worse  | Mixed           |
| 9   | Integrations               | Tracked       | Slightly worse  | Worse           | Worse           | Slightly worse | Worse           | Worse           | Worse           |
| 10  | Phone and remote           | Must not lose | Mixed           | Mixed           | Slightly worse  | Worse          | Worse           | Worse, by far   | Worse, by far   |
| 11  | Cloud execution            | Won't compete | Worse, by far   | Tie             | Worse, by far   | Worse          | Worse           | Slightly worse  | Slightly worse  |
| 12  | Platforms                  | Must not lose | Better          | Slightly worse  | Better          | Slightly worse | Slightly worse  | Slightly worse  | Slightly worse  |
| 13  | Price and licence          | Must be best  | Better          | Tie             | Slightly better | Tie            | Tie             | Tie             | Tie             |
| 14  | Privacy and local          | Must be best  | Better          | Slightly better | Better, by far  | Better         | Better          | Better          | Tie             |
| 15  | Speed and reliability      | Must not lose | —               | —               | —               | —              | —               | —               | —               |
| 16  | First run                  | Must not lose | Slightly worse  | Tie             | Mixed           | Tie            | Tie             | Slightly worse  | Tie             |
| 17  | Keyboard workflow          | Must be best  | Tie             | Tie             | Tie             | Tie            | Tie             | Tie             | Tie             |
| 18  | Team features              | Tracked       | Worse, by far   | Tie             | Worse, by far   | Worse          | Slightly worse  | Slightly worse  | Slightly worse  |
| 19  | Customization              | Tracked       | Slightly better | —               | Slightly worse  | Tie            | Slightly worse  | Slightly worse  | Slightly worse  |

### PC baseline (v5.1.0, read from code)

1. **Agent choice:**
   - Built in: Claude Code, Codex CLI, OpenCode, Copilot CLI and Antigravity CLI
     (`electron/ipc/agents.ts`); any other terminal agent under Settings → Agents →
     Custom agents.
   - Each runs as its own CLI with the user's own login and plan, side by side on
     one board. Agent env files supply credentials the login shell doesn't export.
   - Open requests: Kimi CLI ([#109]), different Claude accounts per task
     ([#244]), the agent's plan mode as a prompt-box control ([#256]), and the
     OrcaRouter model-routing provider ([#269]).
2. **Isolation and setup:**
   - A branch and a git worktree per task, with a per-project branch prefix.
     Root-level git-ignored files and folders picked per task under "Symlink into
     worktree" are linked in; `node_modules`, `.env` and agent folders are
     preselected (`getSymlinkCandidates` in `electron/ipc/git.ts`).
   - An optional Docker container per task ("Run in Docker container"), with the
     bundled image or the project's `.parallel-code/Dockerfile`; direct mode on the
     main checkout, folders without git, imported worktrees.
   - No setup, run or teardown script per worktree and no port allocation.
     Worktrees always live in `.worktrees/` ([#324]). Ignored files are only
     symlinked from the repository root and picked again for each task; nothing is
     copied, saved as a list or carried back on merge ([#231]).
3. **Starting tasks:**
   - New task dialog (`Ctrl+N`); images and files pasted into the agent's terminal.
   - GitHub issues and PRs browsed and started as tasks (`electron/github/`),
     project-plan cards, Super Productivity's "Start in Parallel Code", and agents
     creating tasks through MCP.
   - GitHub only ([#316]); no GitLab, Linear or Jira. Several tasks on the
     current branch ([#93]).
4. **Overview and attention:**
   - Board lanes by what each task needs (Needs you, Stopped, Working, In pull
     request, Snoozed); `Ctrl+Tab` to the next task waiting for you; tiles and
     focus layouts.
   - Claude Code's status comes from its hooks (`electron/agent-hooks/`); the
     other agents' from their terminal output (`src/store/taskStatus.ts`). Desktop
     notifications; opt-in per-turn task briefs.
5. **Review:**
   - Diff viewer with inline comments sent back to the agent, per-commit
     navigation, coverage badges.
   - Guided change tour and understanding tours with follow-up questions.
   - Confidence ratings from a separate reviewer model with read-only access;
     before-and-after screenshots; a project verify command and evidence checks.
   - No hunk staging or reverting, and no per-turn checkpoints.
6. **Merge and pull requests:**
   - Finish merges into the local base branch (merge or squash) or pushes the
     branch. There is no create-PR button; the agent or GitHub opens the PR.
   - For a GitHub PR: CI status watcher with notifications, merge (squash, merge,
     rebase), mark ready, and failed checks with log tails or unresolved review
     threads turned into a prompt for the agent. Babysit sends failing CI back to
     the agent on its own, with a cap on attempts
     (`src/store/pr-babysit.ts`); review threads still need a click.
   - Merge conflicts block the local merge and are listed file by file; the Finish
     dialog brings the base in by rebase or a merge commit, or asks the agent to
     rebase and resolve them.
7. **Running and previewing:** shell terminals per task, saved terminal commands
   per project, a browser preview pane with element picking for prompts.
8. **Planning and orchestration:** project plan as a Kanban board in `KANBAN.md`
   with "Plan with agent"; agents create and supervise child tasks through MCP;
   Arena runs one prompt on two to four agents; mind map and live reasoning graph.
   No scheduled or event-triggered runs.
9. **Integrations:** GitHub through `gh`; Super Productivity; an MCP server for
   agents; opens files in the configured editor. No Slack, Linear, Jira or GitLab.
10. **Phone and remote:**
    - QR pairing and a phone web UI over Wi-Fi or Tailscale that follows, answers
      and starts tasks. A sideloaded Android app (not in the Play Store) adds
      notifications, a widget, voice input, each task's diff and PR checks, a "Fix
      CI" prompt from failed checks, and several linked computers.
    - Web push for "needs input" needs HTTPS, for example Tailscale Serve.
      Terminal output and replies go straight between phone and computer; push
      carries only the task name and ID through the browser's push service.
    - No iOS app. No agents on remote or SSH machines. Telegram proposal ([#126]).
11. **Cloud execution:** none; agents run only on the user's computer.
12. **Platforms:** macOS universal `.dmg`, signed and notarized; Linux x64
    `.AppImage` and `.deb`. No Linux ARM64 or RPM. No Windows build; WSL users
    report it works with rough edges ([#9], closed).
13. **Price and licence:** free, MIT, no paid tier.
14. **Privacy and local:** no account, analytics, telemetry or crash reporting, and
    no server of its own ([PRIVACY.md](../../PRIVACY.md)).
15. **Speed and reliability:** tasks and layout persist across restarts. Known
    bugs in this release, fixed on `main`: occasional terminal rendering issue
    ([#121]), copying from a Claude Code session ([#326]). Restoring tasks without
    resuming their agents ([#293]) is also on `main`.
16. **First run:** a welcome screen shows which agent CLIs it found, or that it
    found none, links the first project and starts on the Board. Agents must be
    installed separately; [#213] asks for more guidance when none is installed.
17. **Keyboard workflow:** most actions have configurable shortcuts, with a
    Default and a Claude Code preset; `hjkl` and `Alt+Arrows` on the board; a task
    switcher (`Cmd+K` on macOS, `Ctrl+Shift+J` on Linux) but no command palette.
    Panel resizing is mouse-only and some click targets can't be reached by
    keyboard ([#210]).
18. **Team features:** none.
19. **Customization:** 16 built-in looks with separate dark and light picks that
    follow the system, custom themes, Focus, Tiles and Board layouts, configurable
    shortcuts. (The README and features.md still say 10 themes.)

### Unreleased on main

Merged after v5.1.0, up to `07872d6` (2026-11-30). One change was reverted
(`bbe21286`, merging run commands into command bookmarks); run commands and port
blocks remain.

- **Merge and pull requests:** Create PR from the task header, Finish or the task
  menu, as a one-click draft with a drafted description (`5f030c96`, `f63f5580`);
  Babysit follows all of a task's PRs and also hands merge conflicts to the agent
  (`09804bd9`, `e2f9fc10`); Finish summarizes the branch and lists loose ends the
  agent recorded, and never merges locally past an open PR; Merge on board cards
  whose PR is ready.
- **Overview and attention:** board lanes follow PR, CI and review state, with new
  Ready to merge and Done lanes (`74f89593`, [#346], `ba49eb82`); a dock and
  taskbar badge counting tasks that wait for you; agent questions answered from
  board cards or a peek popup (`22a3f249`); hold `Ctrl+Tab` to pick from every task,
  `Ctrl+Shift+Tab` back to the previous one; changed-since-last-visit marks
  ([#371]); configurable cards (Bottom line, Confidence, Plan) replace task briefs;
  status from Codex's own hooks (`7fd8a4d8`) and from OSC 7501 program status of
  any unhooked agent (`916a2296`).
- **Isolation and setup:** opt-in per-project setup and teardown scripts and a
  saved include list whose entries are symlinked or copied ([#349]); suspend and
  resume scripts for minimized tasks ([#376]); agent env vars per project; new
  tasks from a fresh `origin` base.
- **Running and previewing:** run commands with play, stop and restart, and a block
  of ten ports per task in `PARALLEL_CODE_PORT` (`67bc6bd9`); command bookmarks;
  sending a shell's full output to the agent.
- **Keyboard:** the task switcher became a command palette that runs any action by
  name (`24678ebf`).
- **Planning:** implement an approved plan in a fresh session, with undo;
  agent-suggested tasks previewed before they start; peer tasks read each other's
  diffs and tasks in other projects.
- **Review:** guided tours play on plans and documents; a right-click menu on
  changed files.
- **Cloud:** continue a task in Claude Code's cloud from the desktop or the phone,
  and pull Claude web sessions into local tasks (`19974889`, `f6648aa0`,
  `7fcc3f78`).
- **Speed and reliability:** an option to resume agents on launch or let them wait
  ([#293], `9859547c`); fixes for the terminal rendering issue ([#121], [#348]) and
  copying from Claude Code ([#326], [#347]); less polling.
- **Phone:** Finish on phone tasks, a task list laid out like the board, Shift+Tab
  and arrow quick keys, a one-tap Tailscale switch, and fallback to other LAN
  addresses.
- **Platforms:** Windows builds run in CI, but the release job is disabled until
  [#278] lands.
- **Android app** (ships with `android-v*` releases; none tagged yet): continue a
  task in the cloud, terminal widths that match the desktop, a decluttered title
  bar and composer, and fixes for Android 17's local-network permission ([#352])
  and a QR scanner crash.

### Conductor

| #   | PC is           | Why                                                                                                                                                |
| --- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Better          | Bundles Claude Code, Codex and OpenCode, and reaches Cursor through its API; any other CLI only in the experimental Big Terminal Mode              |
| 2   | Mixed           | Conductor: setup, run and archive scripts, a block of 10 ports per workspace, a local secrets file. PC: ignored entries symlinked per task, Docker |
| 3   | Slightly worse  | GitHub issues, PRs and branches, plus Linear issues                                                                                                |
| 4   | Tie             | Sidebar states for needs input, permission and plan approval; ⌘⌥L jumps to the next workspace that needs you; a status matrix                      |
| 5   | Slightly better | Inline comments to the agent, an agent review guided by per-repo preferences, GitHub review threads in the app, per-turn checkpoints               |
| 6   | Slightly worse  | Create PR (⌘⇧P) with an agent-drafted description; a Checks tab treats CI, deployments, review comments and todos as merge blockers; PR stacks     |
| 7   | Tie             | Run tab and scripts, terminal, experimental in-app browser                                                                                         |
| 8   | Better          | Routines, an API and MCP; agents create workspaces and message other agents (0.95.0); no plan board and no agent comparison                        |
| 9   | Slightly worse  | Linear and an API besides GitHub, MCP and open-in-editor                                                                                           |
| 10  | Mixed           | Native iOS app (Pro) since 10-02, experimental remote control of local Mac workspaces since 10-23; no Android                                      |
| 11  | Worse, by far   | Conductor Cloud microVMs keep running with the laptop closed; the shutdown announced for 11-20 was called off                                      |
| 12  | Better          | macOS only (moved from Tauri to Electron in 0.95.0); no Windows or Linux                                                                           |
| 13  | Better          | Free locally; the pricing page lists no paid plans since the Meta deal; closed source                                                              |
| 14  | Better          | Usage data and crash reports with a setting; account for cloud and mobile; owned by Meta                                                           |
| 16  | Slightly worse  | Agents come bundled; a setup check lists missing tools; whether new downloads reopened is unverified                                               |
| 17  | Tie             | ⌘K command palette, ⌘/ shortcut list, rebindable shortcuts since 0.92.0                                                                            |
| 18  | Worse, by far   | Multiplayer workspaces with presence, reassigning work, Teams admin portal                                                                         |
| 19  | Slightly better | Light, dark and accessible themes plus five experimental ones; settings moved into the app                                                         |

- **Price:** free locally with your own subscriptions. The pricing page lists no
  plans (read); Pro users kept Pro free after 11-04, and older copies show Pro
  $50/mo and Teams $60/user/mo (snippet).
- **Traction:** joined Meta Superintelligence Labs on 2026-11-04, terms
  undisclosed; announced a shutdown of its cloud, then reversed it on 11-13. Before
  that: $22M Series A (2026-03-30, snippet); YC S24.
- **2026 releases:**
  - GitHub issues in the create dialog, Linear issues (Feb).
  - Command palette and jump to the next workspace needing attention (0.39.0).
  - Checks tab (07-16), background tasks, multiplayer early access and API (07-23),
    Conductor Cloud (07-30), Conductor MCP (08-20), routines (09-09).
  - iOS app (10-02); iOS remote control of local workspaces and rebindable
    shortcuts (0.92.0, 10-23).
  - Joining Meta (0.93.0, 11-04) and back (0.94.2, 11-13); agents that create
    workspaces, Electron, status columns (0.95.0, 11-16); cost and usage pages
    (0.96.0, 0.98.0); auto-resume after usage limits (0.99.0, 11-23); multi-repo
    workspaces (0.101.0, 11-25).
- **Sources** (2026-12, read unless marked):
  [changelog](https://www.conductor.build/changelog) ·
  [announcement](https://www.conductor.build/announcement) ·
  [pricing](https://conductor.build/pricing) ·
  [docs](https://www.conductor.build/docs/) ·
  [Homebrew cask](https://raw.githubusercontent.com/Homebrew/homebrew-cask/HEAD/Casks/c/conductor.rb) ·
  [HN](https://news.ycombinator.com/item?id=50473888) · Series A and old prices
  (snippet)

### Emdash

| #   | PC is           | Why                                                                                                                                          |
| --- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Slightly worse  | 34 agent CLIs in its docs, detected automatically, with hook-based status; PC has five plus custom agents                                    |
| 2   | Mixed           | A pool of ready worktrees (task start under a second, snippet), setup, run and teardown scripts in `.emdash.json`, `.env*` kept, SSH remotes |
| 3   | Worse           | Tickets from Linear, GitHub, Jira, GitLab, Asana, YouTrack and four more; tasks from merge requests and branches                             |
| 4   | Slightly better | Kanban whose cards move by state, hook status, notifications, tray icon; no jump to the next waiting task                                    |
| 5   | Better          | Diff panel with staging, editing and comments sent to the agent; no AI review                                                                |
| 6   | Slightly worse  | Create PR, Checks tab, merge; a full GitLab merge-request flow, self-hosted included                                                         |
| 7   | Tie             | In-app browser, preview servers with port forwarding from remote hosts, terminals, run script                                                |
| 8   | Mixed           | Scheduled automations and best of N; no agent-spawned subtasks or plan board                                                                 |
| 9   | Worse           | Ten issue trackers, GitLab, Forgejo, MCP and skills management, open in many editors                                                         |
| 10  | Mixed           | No phone access; remote projects over SSH or Tailscale with a workspace server                                                               |
| 11  | Tie             | None in Classic; Emdash 2.0 (waitlist) promises agents that keep running with the laptop closed                                              |
| 12  | Slightly worse  | Linux x64 and ARM64 as AppImage, deb and RPM; also Windows                                                                                   |
| 13  | Tie             | Free, Apache-2.0                                                                                                                             |
| 14  | Slightly better | Local SQLite; PostHog telemetry on by default with an opt-out; optional sign-in                                                              |
| 16  | Tie             | Homebrew cask, agents detected automatically                                                                                                 |
| 17  | Tie             | Command palette (v1.2.0), keybinding overrides                                                                                               |
| 18  | Tie             | None in Classic; Emdash 2.0 (waitlist) adds shared sessions, SSO and roles                                                                   |

- **Price:** free. Emdash 2.0 for teams is in waitlist-only early access with no
  published price or licence.
- **Traction:** 6.3k stars; "over 1 million downloads" (self-reported); YC W26.
  On 11-20 the open-source app was renamed Emdash Classic, which "keeps getting
  fixes" while new development moves to Emdash 2.0 (local, own servers or Emdash
  cloud; Slack, Linear and phone hand-off).
- **2026 releases:**
  - Show HN with 21 agents (02-24).
  - Zen mode and image paste (v1.1.40, 07-17).
  - Remote projects through a workspace server, file search, command palette, tray
    icon (v1.2.0, 08-28); Tailscale SSH (v1.2.2).
  - Usage page for Codex and Claude allowances, YouTrack, Jira (v1.2.8, 10-10).
  - GitLab repositories and merge requests (v1.2.9, 10-23).
  - Trust Repository for WSL folders, Windows polish, Clean Artifacts (v1.2.10,
    10-30); Git credentials for local push and pull (v1.2.11, 11-06); 2.0 waitlist
    (v1.2.12, 11-19); v1.2.13 (11-19).
- **Sources** (2026-12, read unless marked):
  [repository](https://github.com/generalaction/emdash) ·
  [releases](https://github.com/generalaction/emdash/releases) ·
  [Classic](https://emdash.com/classic) · [2.0 waitlist](https://emdash.com/waitlist) ·
  [docs](https://emdash.com/docs) (the site moved from emdash.sh) · telemetry
  default carried over from 2026-10

### Paradev (formerly Superset)

| #   | PC is           | Why                                                                                                                                  |
| --- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Slightly worse  | 22 agents listed plus any CLI, model pickers that query each agent, chat or CLI per session                                          |
| 2   | Mixed           | Setup, teardown and run scripts in `.superset/config.json`, ports detected per workspace, imported worktrees; no local sandbox       |
| 3   | Worse           | ⌘N, Linear, Slack messages, GitHub; a Tasks view; event-triggered automations (paid)                                                 |
| 4   | Tie             | Workspaces list or board with saved views (Needs me, Working), chimes, dock badges, every host in one list                           |
| 5   | Slightly better | Diff viewer with comments and editing, PR diff lines sent to the agent, image diffs, Pages for team review; no independent AI review |
| 6   | Slightly worse  | Commit, push and PR from the Changes pane; a PR page with checks and merge; stacked PRs, merge queue and restack (11-15)             |
| 7   | Worse           | Terminal sessions in a daemon survive restarts and updates; browser with Design Mode; an iOS simulator and Android emulator pane     |
| 8   | Mixed           | MCP server, CLI, TypeScript SDK, subagents, automations; no plan board or head-to-head comparison                                    |
| 9   | Worse           | Linear, Slack, Sentry, Notion, Gmail, Vercel, Neon and PostHog plugins; open in five editors                                         |
| 10  | Slightly worse  | iOS and Android store apps (Pro; Android since 11-22), remote hosts through its relay or SSH; no mobile push yet                     |
| 11  | Worse, by far   | Cloud workspaces generally available on Team and Ultra since 11-08                                                                   |
| 12  | Better          | macOS; the Linux AppImage is "experimental and untested"                                                                             |
| 13  | Slightly better | MIT since 11-04, but the free tier is one user; phone apps, automations and cloud are paid                                           |
| 14  | Better, by far  | Account; PostHog analytics tied to it (privacy policy updated 11-27); relay and cloud                                                |
| 16  | Mixed           | Onboarding checklist that detects `gh` and agents, after creating an account                                                         |
| 17  | Tie             | Every action rebindable, command palette                                                                                             |
| 18  | Worse, by far   | Organizations, shared Pages with comments, presence, shared hosts                                                                    |
| 19  | Slightly worse  | Theme marketplace, 17 UI languages                                                                                                   |

- **Price:** Free (one user, local); Pro $20/user/mo, $16 yearly (remote access,
  automations, Linear and Slack, iOS and Android); Team $60, $54 yearly (150 cloud
  hours per seat); Ultra $200 (500 cloud hours); Enterprise. MIT since 2026-11-04.
- **Traction:** 17.0k stars; $11.5M seed led by Union Square Ventures
  (2026-10-26); SOC 2 Type II; listed on AWS Marketplace (11-25).
- **Public comparison with PC:** Paradev's pages "Paradev vs Parallel Code" and
  "Best Parallel Code Alternatives" (both updated 2026-11-05) still list PC's
  agents as including Gemini CLI (it has OpenCode, plus custom agents), say PC has
  no programmatic control (agents create and supervise tasks through MCP) and cite
  v4.0.0 as the latest release. Their point that PC doesn't create PRs holds for
  v5.1.0. Its README tells Conductor users how to migrate.
- **2026 releases:**
  - Mobile agents (03-30); 2.0 beta with remote hosts (04-27); automations, CLI and
    Slack bot (05-18).
  - Workspaces board (08-16); Design Mode and PR split view (08-23); commit, push
    and PR from the Changes pane (09-06); Pages (09-20).
  - Plugins and Tasks view (10-11); simulator and emulator pane, SSH hosts (10-18);
    paid plans (10-23); rename to Paradev and seed (10-26).
  - Workspaces list with saved views (v2.0.3, 11-01); cloud generally available
    and MIT (v2.0.6, 11-08); stacked PRs and merge queue (v2.0.9, 11-15); Android
    app, new layout with a command palette, quota rings (v2.0.10–11, 11-22);
    v2.0.13 (11-30).
- **Sources** (2026-12, read unless marked):
  [repository](https://github.com/ParadevAI/Paradev) ·
  [releases](https://github.com/ParadevAI/Paradev/releases) ·
  [licence](https://github.com/ParadevAI/Paradev/blob/main/LICENSE.md) and its
  history · changelog, privacy policy and comparison pages in the repository ·
  [docs](https://docs.paradev.com/) · [pricing](https://paradev.com/pricing)

### Orchestrator (formerly agent-orchestrator)

| #   | PC is          | Why                                                                                                                                                                                          |
| --- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Slightly worse | 35+ agent harnesses, agent and model chosen per task, switching agents mid-session, each on its own subscription                                                                             |
| 2   | Mixed          | Setup and cleanup scripts (`postCreate`, `preRemove`), symlinks such as `.env`, projects without git, cloud sandboxes; no Docker found                                                       |
| 3   | Tie            | New task in the app, `ao spawn --issue`, GitHub and GitLab issue intake behind a flag, an orchestrator agent that spawns workers                                                             |
| 4   | Slightly worse | Board lanes Working, Needs you, In review and Ready to merge, derived from agent, PR, CI and review state; dock badge; phone push                                                            |
| 5   | Mixed          | A reviewer agent runs on each PR and posts inline GitHub comments; no inline comments of your own on the local diff                                                                          |
| 6   | Worse          | Failing CI, review comments and merge conflicts go back to the worker on their own until the PR is approved; merge; GitHub and GitLab                                                        |
| 7   | Tie            | A browser per worker with DevTools and annotations sent to chat; a terminal per session                                                                                                      |
| 8   | Mixed          | An orchestrator agent plans and spawns workers; recurring automations; no plan board or agent comparison                                                                                     |
| 9   | Slightly worse | GitHub and GitLab, self-managed included                                                                                                                                                     |
| 10  | Worse          | iOS (v2.4.0) and Android store apps: push, replies, approvals, starting workers, PR review, voice; remote hosts run agents on other machines. PC has no iOS app and a sideloaded Android one |
| 11  | Worse          | AO Cloud sandboxes keep working with the laptop closed, from $20/mo                                                                                                                          |
| 12  | Slightly worse | Linux x64 as AppImage, deb and RPM; also Windows                                                                                                                                             |
| 13  | Tie            | Free locally, Apache-2.0; AO Cloud from $20/mo                                                                                                                                               |
| 14  | Better         | PostHog telemetry on by default (installation ID and GitHub user name) with an opt-out; phone traffic can run through Cloudflare                                                             |
| 16  | Tie            | Self-updating app with its daemon bundled; needs `gh` sign-in                                                                                                                                |
| 17  | Tie            | Command palette; the whole app keyboard-navigable since v0.14.0                                                                                                                              |
| 18  | Worse          | Cloud sessions and projects shared with people or teams, Settings › Teams (v0.15.1)                                                                                                          |
| 19  | Tie            | 20 themes and nine UI languages, against PC's 16 looks and custom themes                                                                                                                     |

- **History:** launched by Composio in February as an npm CLI with a web dashboard;
  the repository moved to Orchestrator.inc and v0.14.0 (10-14) renamed it.
  `github.com/ComposioHQ/agent-orchestrator` now serves the new repository.
- **Price:** free locally (unlimited agents, two devices at once, no account). AO
  Cloud: Starter $20/mo (15 agents, 5 cloud projects), Pro $40/mo (50 agents, 20
  cloud projects), Enterprise; 7-day trial.
- **Traction:** 15.3k stars, 2.1k forks (13.8k in October).
- **2026 releases:** dock notifications, a reviewer agent per session and voice
  dictation on the phone (v0.12.0, about 08-05); rename, AO Cloud and 20 themes
  (v0.14.0, 10-14); switching agents mid-session (v0.14.6); shareable cloud
  sessions (v0.14.7, 10-28); native UI, Usage page and cloud workspaces (v0.15.0,
  11-13); team sharing, importing Claude Code, Codex and Conductor chats (v0.15.1,
  11-14); forking a session from any turn and "Roll back to here" (v0.15.5, 11-23);
  merge queue (v0.15.6, 11-24); v0.15.8 (11-29).
- **Sources** (2026-12, read unless marked):
  [repository](https://github.com/OrchestratorInc/agent-orchestrator) ·
  [releases](https://github.com/OrchestratorInc/agent-orchestrator/releases) ·
  [pricing](https://orchestrator.inc/pricing) ·
  [changelog](https://orchestrator.inc/changelog/releases/) ·
  [App Store](https://apps.apple.com/us/app/orchestrator-inc/id6792552173) ·
  Google Play (snippet)

### Orca

An "agent development environment" from Stably AI (YC W22) that runs agent CLIs
in parallel worktrees, in chat or terminal views, with a browser, bots and phone
apps. MIT. v1.4.284 (2026-11-30), with releases almost daily; 148.2k stars since
the repository was created on 2026-03-17.

| #   | PC is           | Why                                                                                                                                                                  |
| --- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Slightly worse  | 41 agents with one-click setup plus any CLI, hook status for 11 of them, a chat view or the raw CLI, Codex account hot-swap                                          |
| 2   | Slightly worse  | `.worktreeinclude` copies ignored files, `orca.yaml` symlinks and create commands, cleanup rules that keep unmerged branches; Docker, SSH or a cloud VM per worktree |
| 3   | Worse           | Items from GitHub, Linear, Jira, GitLab and Bitbucket; bots take jobs from Slack, Linear and GitHub; dropped files                                                   |
| 4   | Tie             | Agents feed, bell inbox, dock badge, dashboard columns, status from hooks and terminal titles; no jump to the next waiting agent documented                          |
| 5   | Slightly better | Diff line notes batched and sent to the agent, line history, checkpoints; no independent AI review or tours                                                          |
| 6   | Slightly worse  | Create PR on GitHub, GitLab and Bitbucket, stacked PRs, auto-merge, "Fix broken checks" sent to the agent, conflicts resolved from the phone                         |
| 7   | Worse           | A browser per worktree with Design Mode and extensions, phone emulators the agent drives, quick commands, computer use                                               |
| 8   | Mixed           | A coordinator agent spawns workers; scheduled and event-triggered automations and bots; no plan board                                                                |
| 9   | Worse           | Five git hosts, Linear, Jira, Slack, an MCP skills registry, a plugin marketplace                                                                                    |
| 10  | Worse           | iOS and Android store apps (beta) paired over a relay or LAN: replies, starting agents, diffs and merges; SSH worktrees; a remote Orca server                        |
| 11  | Worse           | A cloud VM per worktree on your own Vercel, Fly or Modal account; an always-on remote server                                                                         |
| 12  | Slightly worse  | macOS signed and notarized; Windows x64 and ARM64; Linux AppImage, deb and RPM                                                                                       |
| 13  | Tie             | Free, MIT; Enterprise has no published price                                                                                                                         |
| 14  | Better          | PostHog telemetry with an opt-out (default not documented); an Orca account and Orca's servers for relay, push and sharing                                           |
| 16  | Tie             | Homebrew cask, add a repository and press "+", one-click agent setup                                                                                                 |
| 17  | Tie             | `Cmd-J` jump palette, `Cmd-P` quick open, every binding remappable                                                                                                   |
| 18  | Slightly worse  | Organizations and Enterprise defaults; bots in Slack; no shared sessions documented                                                                                  |
| 19  | Slightly worse  | Themes, editors and panels from plugins, accent colour and density, free split-pane layouts                                                                          |

- **Price:** free and open source; Enterprise unpriced. Cloud VMs are paid to your
  own provider; relay and phone pairing need a free Orca account.
- **Traction:** 148.2k stars, 9.5k forks; Show HN "Open Source Conductor +
  Ghostty" (03-27); an XDA review (10-31).
- **2026 releases:** Show HN (03-27); paired remote servers (v1.4.244, 10-29);
  merge from the phone (v1.4.246, 11-02); Git Graph, `/plan` and chat forks
  (v1.4.255, 11-09); cleanup rules (v1.4.259, 11-14); Orca Bots (v1.4.265, 11-19);
  Windows on Arm and an Activity inbox (v1.4.283, 11-30).
- **Sources** (2026-12, read unless marked): [repository](https://github.com/stablyai/orca)
  and README · [releases](https://github.com/stablyai/orca/releases) ·
  [docs](https://orca.dev/docs) · [changelog](https://orca.dev/changelog) ·
  [enterprise](https://orca.dev/enterprise) ·
  [YC](https://www.ycombinator.com/companies/stably-ai-orca) ·
  [Show HN](https://news.ycombinator.com/item?id=47549197) ·
  [XDA](https://www.xda-developers.com/stopped-juggling-claude-code-codex-other-coding-agents-after-finding-open-source-app/)

### T3 Code

An "open-source control plane for coding agents" from T3 Tools (Theo Browne):
desktop and web apps, iOS and Android apps and a `t3` server. It drives agents
through their SDKs and ACP in a chat view rather than running their terminals.
MIT (trademarks excluded). v0.1.13 (2026-11-26) with daily nightlies; 85.5k stars,
up from 29.4k on 10-23 (snippet).

| #   | PC is           | Why                                                                                                                                                 |
| --- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Slightly worse  | Ten built-in providers plus any ACP agent, models switched mid-thread, work handed between agents; no arbitrary terminal CLI                        |
| 2   | Mixed           | T3: optional worktree per thread, `t3.json` setup, dev and settle scripts, sparse checkout, multi-repo projects. PC: Docker, linked ignored files   |
| 3   | Worse           | Issues from GitHub, GitLab, Azure DevOps, Forgejo, Linear and Jira; background start that opens a fresh draft; one prompt on several models; voice  |
| 4   | Slightly better | Sidebar sections Pinned, Active, Working, Snoozed and Settled; threads that need input move to the top; no board or jump to the next waiting thread |
| 5   | Tie             | Diffs per turn, branch and commit with inline comments; in-app PR review; AI review guides (beta); "Edit from here" rewinds and reverts files       |
| 6   | Worse           | Commit, push and PR with drafted text, merge, auto-merge and stacks on 8+ hosts; Babysit wakes the agent on failed checks, comments and conflicts   |
| 7   | Worse           | Persistent terminals, a browser with agent tools and annotations, dev servers with ports, a simulator and emulator panel                            |
| 8   | Slightly worse  | Subagents across providers and machines; durable Workflows with schedules, webhooks and issue or PR triggers; no plan board                         |
| 9   | Worse           | Eight git hosts, Linear and Jira, MCP management, OTLP export                                                                                       |
| 10  | Worse, by far   | iOS and Android store apps with push and Live Activities; agents on SSH, VPS or LAN hosts through T3 Connect; threads move between machines         |
| 11  | Slightly worse  | No cloud of its own, but `t3 up` on a server keeps agents running with the laptop closed                                                            |
| 12  | Slightly worse  | macOS, Windows (ARM too), Linux x64 and ARM64 (AppImage, deb, AUR, Nix), plus web and phone                                                         |
| 13  | Tie             | Free, MIT; T3 Connect free for three hosts                                                                                                          |
| 14  | Better          | Telemetry on by default (desktop opt-out only by an env var); account needed for T3 Connect and push; hashed account IDs (unverified)               |
| 16  | Slightly worse  | Welcome page detects and installs agents, imports recent projects and Claude, Codex and Pi conversations, pairs the phone                           |
| 17  | Tie             | `Cmd/Ctrl+K` palette across machines, every command rebindable with conditions                                                                      |
| 18  | Slightly worse  | Guest links, PR sharing, managed policy for admins                                                                                                  |
| 19  | Slightly worse  | Themes, custom themes, VS Code theme import, custom CSS, configurable sidebar                                                                       |

- **Price:** free (MIT) with your own agent subscriptions; T3 Connect is free for
  three hosts, more with T3 Chat plans.
- **Traction:** 85.5k stars, 14.9k forks; no funding reported. A telemetry dispute
  from 11-24: a third-party code read found telemetry on by default and hashed
  account IDs read from the Claude and Codex config files, which Theo disputed
  (unverified).
- **2026 releases:** public alpha (03-06, snippet); the 0.1 line from 10-15;
  native resume and keep-awake (v0.1.10, 11-17); browser tunnels and an Issues page
  (v0.1.11, 11-20); multi-repo projects and Workflows beta (v0.1.12, 11-25);
  v0.1.13 (11-26).
- **Sources** (2026-12, read unless marked): [repository](https://github.com/pingdotgg/t3code) ·
  [releases](https://github.com/pingdotgg/t3code/releases) ·
  [user docs](https://github.com/pingdotgg/t3code/tree/main/docs/user) ·
  [guide](https://flaviocopes.com/t3-code/) (snippet for dates) ·
  [telemetry review](https://note.com/t_h7474/n/n1248714e5295) (unverified) ·
  [HN](https://news.ycombinator.com/item?id=50175375)

### Paseo

An open-source environment for orchestrating coding agents: a local daemon runs
the agents, and desktop, iOS, Android, web and CLI clients connect to it.
Apache-2.0, one maintainer, sponsor-funded. v0.18.2 (2026-11-30); 26.5k stars.

| #   | PC is           | Why                                                                                                                                          |
| --- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Slightly worse  | Ten agents with native support plus 30+ through ACP, custom providers and agent profiles                                                     |
| 2   | Mixed           | Paseo: `paseo.json` setup and teardown, `.worktreeinclude` copies ignored files, a port per service, existing worktrees. PC: Docker per task |
| 3   | Slightly worse  | From a branch, PR, GitLab MR or issue number, voice, files; Hub starts runs from Linear, Slack and GitHub events                             |
| 4   | Tie             | Sidebar grouped by waiting on you, ready to review, working and done; push with settings per device; no board lanes                          |
| 5   | Slightly better | Inline diff comments sent as feedback, rewind of chat or files, PR comments and failed checks added to chat, a second agent as reviewer      |
| 6   | Slightly worse  | PR pane with checks, three merge methods and drafted text on GitHub, GitLab and Gitea; agents watch their PRs; no local merge found          |
| 7   | Worse           | Supervised services with ports and a reverse proxy, terminals, an in-app browser agents can drive, also for remote workspaces                |
| 8   | Mixed           | Agents spawn and steer agents, cron schedules, heartbeats; no plan board or agent comparison                                                 |
| 9   | Worse           | MCP, CLI, TypeScript SDK, a plugin gallery, three git hosts; Linear, Slack and Discord through Hub                                           |
| 10  | Worse, by far   | iOS and Android store apps, a web app, an end-to-end encrypted relay (opt-in), daemons on remote machines or a VPS                           |
| 11  | Slightly worse  | No cloud of its own, but a daemon on your own server keeps working with the laptop off                                                       |
| 12  | Slightly worse  | macOS, Windows x64 and ARM64, Linux AppImage, deb and RPM, plus web and phone; no Linux ARM64                                                |
| 13  | Tie             | Free, Apache-2.0; hosted Hub triggers are optional                                                                                           |
| 14  | Tie             | No telemetry, account or login; the optional relay is end-to-end encrypted; Hub needs an account                                             |
| 16  | Tie             | The app bundles its daemon; agent CLIs installed separately and updated from the app                                                         |
| 17  | Tie             | Command Center palette, custom and multi-step shortcuts, also with keyboards on iPad and Android                                             |
| 18  | Slightly worse  | Hub shares daemons, run history and seats with a team                                                                                        |
| 19  | Slightly worse  | Themes, fonts, six UI languages, plugins that replace the sidebar or add composer controls                                                   |

- **Price:** free, Apache-2.0. Paseo Hub (hosted triggers): free for one seat and
  50 runs a month, Pro $15 per seat a month; self-hosted Hub free.
- **Traction:** 26.5k stars, 3.3k forks; Show HN in June (92 points); HN comments
  report weak performance and hanging subagents (snippet).
- **2026 releases:** first release (02-11); plugin gallery and mobile shortcuts
  (v0.16.0, 11-16); PR watching, quota forecasts and agent CLI updates (v0.17.1,
  11-21); per-turn cost stats (v0.17.2, 11-22); remote browser proxy (v0.18.0,
  11-27); v0.18.2 (11-30).
- **Sources** (2026-12, read unless marked): [repository](https://github.com/getpaseo/paseo),
  its CHANGELOG and public docs · [releases](https://github.com/getpaseo/paseo/releases) ·
  [paseo.sh](https://paseo.sh/) · [Hub pricing](https://paseo.sh/hub) ·
  [Show HN](https://news.ycombinator.com/item?id=48377250)

## Vendor apps

| #   | Dimension                  | Group         | Codex app       | Claude Code     | Grok Build      | GitHub Copilot  |
| --- | -------------------------- | ------------- | --------------- | --------------- | --------------- | --------------- |
| 1   | Agent choice               | Must be best  | Better, by far  | Better, by far  | Better          | Slightly better |
| 2   | Isolation and setup        | Must not lose | Mixed           | Mixed           | Mixed           | Slightly worse  |
| 3   | Starting tasks             | Must not lose | Mixed           | Mixed           | Worse           | Slightly worse  |
| 4   | Overview and attention     | Must be best  | Slightly better | Slightly better | Slightly better | Tie             |
| 5   | Review                     | Must be best  | Tie             | Tie             | Worse           | Tie             |
| 6   | Merge and pull requests    | Must not lose | Mixed           | Slightly worse  | Slightly worse  | Worse           |
| 7   | Running and previewing     | Must not lose | Slightly worse  | Worse           | Worse           | Slightly worse  |
| 8   | Planning and orchestration | Tracked       | Mixed           | Mixed           | Mixed           | Slightly worse  |
| 9   | Integrations               | Tracked       | Worse           | Worse           | Worse           | Worse           |
| 10  | Phone and remote           | Must not lose | Worse           | Worse           | Worse           | Worse           |
| 11  | Cloud execution            | Won't compete | Worse, by far   | Worse, by far   | Worse, by far   | Worse, by far   |
| 12  | Platforms                  | Must not lose | Slightly better | Slightly better | Slightly worse  | Tie             |
| 13  | Price and licence          | Must be best  | Better          | Better, by far  | Better          | Better          |
| 14  | Privacy and local          | Must be best  | Better          | Better, by far  | Better, by far  | Better          |
| 15  | Speed and reliability      | Must not lose | —               | —               | —               | —               |
| 16  | First run                  | Must not lose | Slightly worse  | Slightly worse  | Slightly worse  | Tie             |
| 17  | Keyboard workflow          | Must be best  | Tie             | Slightly better | Tie             | Tie             |
| 18  | Team features              | Tracked       | Worse           | Worse           | Worse           | Worse           |
| 19  | Customization              | Tracked       | Tie             | —               | Worse           | Worse           |

The agents and services of all four are proprietary (VS Code itself is MIT), and
all four run on Windows too, which PC records under won't compete.

### Codex app (Codex mode of the ChatGPT desktop app)

| #   | PC is           | Why                                                                                                                                       |
| --- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Better, by far  | Only OpenAI's agent and models; other providers only through the CLI's configuration                                                      |
| 2   | Mixed           | Setup scripts per OS, `.worktreeinclude`, Actions (saved commands), handoff between checkout and worktree, forking a chat into a worktree |
| 3   | Mixed           | `@codex` in GitHub, Linear, Slack and GitLab (beta), scheduled tasks, the phone; no issue browser in the app found                        |
| 4   | Slightly better | Activity view of unread, running and waiting threads, pins, a shortcut to the next chat needing attention; no lanes                       |
| 5   | Tie             | Diffs of unstaged, staged, a commit, the branch or the last turn; inline comments; `/review` findings inline; stage or revert hunks       |
| 6   | Mixed           | Commit, push and create a PR in the app with a PR timeline; no CI view found                                                              |
| 7   | Slightly worse  | Terminal tabs, Actions for dev servers, built-in browser with comments on page elements, computer use on macOS and Windows                |
| 8   | Mixed           | Subagents and scheduled tasks; no board and no agent comparison                                                                           |
| 9   | Worse           | GitHub, GitLab (beta), Linear, Slack, MCP, a plugin catalogue, IDE and Chrome extensions                                                  |
| 10  | Worse           | The ChatGPT iOS and Android apps pair with a Mac or Windows PC (not Linux) through OpenAI's relay and pick projects there; SSH hosts      |
| 11  | Worse, by far   | Codex cloud                                                                                                                               |
| 12  | Slightly better | Linux is a preview (deb, rpm, x64 and ARM64)                                                                                              |
| 13  | Better          | In every ChatGPT plan with limits (Free and Go limited, Plus $20/mo)                                                                      |
| 14  | Better          | ChatGPT account or API key; remote control through OpenAI's relay                                                                         |
| 16  | Slightly worse  | Sign in and open a folder; the agent is built in                                                                                          |
| 17  | Tie             | Command menu, searchable and rebindable shortcuts                                                                                         |
| 18  | Worse           | Read-only shared thread snapshots, workspace admin                                                                                        |
| 19  | Tie             | Theme, accent and contrast settings                                                                                                       |

- **Price:** part of every ChatGPT plan, billed as "ChatGPT Work and Codex": Free
  and Go ($8) limited, Plus $20/mo, Pro $100, $200 or $500/mo, Business $20/user/mo
  yearly or $25 monthly.
- **Traction:** more than five million weekly Codex users in June (snippet); later
  counts include ChatGPT Work. The Codex CLI has 137.0k stars.
- **2026 releases:** macOS app (02-02), Windows (03-04), in-app browser and computer
  use (about 04-16), phone control of a Mac (05-14, generally available 06-25),
  merged into the ChatGPT desktop app on all plans (07-09), Linux preview (08-11),
  shared thread snapshots (Aug), resuming chats after a crash (10-29, 11-10),
  forking a chat into a new worktree (11-17).
- **Sources** (2026-12, read unless marked; the Codex docs moved from
  developers.openai.com to learn.chatgpt.com):
  [changelog](https://learn.chatgpt.com/docs/changelog) ·
  [app](https://learn.chatgpt.com/docs/app) ·
  [commands](https://learn.chatgpt.com/docs/app/commands) ·
  [remote connections](https://learn.chatgpt.com/docs/remote-connections) ·
  [pricing](https://learn.chatgpt.com/docs/pricing) ·
  [Codex CLI](https://github.com/openai/codex) · user counts (snippet)

### Claude Code desktop

| #   | PC is           | Why                                                                                                                                                      |
| --- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Better, by far  | Claude only                                                                                                                                              |
| 2   | Mixed           | Worktree per session (off by default) in a configurable location, `.worktreeinclude`, local, SSH and cloud environments, cloud setup scripts, `autoPort` |
| 3   | Mixed           | Images and PDFs, suggested tasks with "Start all", scheduled tasks, Slack and GitHub; no issue browser; Dispatch retired for new users                   |
| 4   | Slightly better | Sidebar grouped by status, project or environment; notifications; no jump to the next waiting session                                                    |
| 5   | Tie             | Inline diff comments to Claude, a `/code-review` card with "Fix this one", cloud Ultrareview, GitHub Code Review (Team, Enterprise)                      |
| 6   | Slightly worse  | Create PR, auto-fix of CI and review comments, "Merge when ready"; `/ship` watches a PR for 7 days and merges the base on conflicts; no local merge      |
| 7   | Worse           | Terminal, editor and browser tabs that pop out (macOS); dev servers from `.claude/launch.json` checked with screenshots and clicks; computer use         |
| 8   | Mixed           | Subagents, agent teams, `/batch` across 5–30 worktrees, Projects (beta); one vendor, no board                                                            |
| 9   | Worse           | MCP connectors, plugins, skills, GitHub App, Slack, Chrome                                                                                               |
| 10  | Worse           | Remote Control from the Claude iOS and Android apps with push, through Anthropic's servers; SSH sessions                                                 |
| 11  | Worse, by far   | Cloud sessions, teleport between cloud and terminal, cloud scheduled tasks                                                                               |
| 12  | Slightly better | The Linux desktop app is a beta (apt, deb)                                                                                                               |
| 13  | Better, by far  | Needs Pro ($20/mo, $17 yearly) or higher                                                                                                                 |
| 14  | Better, by far  | Account; usage metrics on by default with an opt-out; Remote Control and cloud keep transcripts on Anthropic's servers                                   |
| 16  | Slightly worse  | Bundles Claude Code; creates environments from recent folders                                                                                            |
| 17  | Slightly better | Shortcut list and many shortcuts; no rebinding found                                                                                                     |
| 18  | Worse           | Shared links to cloud sessions, organization admin                                                                                                       |

- **Price:** Pro $20/mo ($17 yearly), Max $100/mo, Ultra $200/mo (Max 20x renamed
  on 10-30), Team $25/seat ($20 yearly), Enterprise $20/seat yearly plus usage.
- **2026 releases:** Remote Control preview (02-24), desktop redesign for parallel
  sessions with a status sidebar, panes, terminal and editor (04-14), Linux beta
  (06-30, snippet), Projects beta (09-17, snippet), Code Review levels (10-19),
  Stable and Latest channels (11-17, snippet), `/ship` and Claude Ship (11-23),
  tabbed side panel on macOS (11-23, snippet), Dispatch retired (Nov).
- **Sources** (2026-12, read unless marked):
  [desktop](https://code.claude.com/docs/en/desktop) ·
  [Remote Control](https://code.claude.com/docs/en/remote-control) ·
  [on the web](https://code.claude.com/docs/en/claude-code-on-the-web) ·
  [data usage](https://code.claude.com/docs/en/data-usage) ·
  [changelog](https://code.claude.com/docs/en/changelog) ·
  [pricing](https://claude.com/pricing) ·
  [redesign post](https://claude.com/blog/claude-code-desktop-redesign) ·
  [`/ship`](https://code.claude.com/docs/en/ship-command) ·
  [Claude Ship](https://code.claude.com/docs/en/claude-ship) ·
  [agent view](https://code.claude.com/docs/en/agent-view) ·
  [tabbed panel](https://alphasignal.ai/news/anthropic-rebuilds-claude-code-s-desktop-into-a-tabbed-multi-tool-workspace)
  (snippet)

### Grok Build (formerly Cursor)

Cursor was renamed Grok Build on 2026-11-30; the desktop app, IDE and third-party
models stay, and the Agents Window was rewritten without VS Code internals (open
beta).

| #   | PC is           | Why                                                                                                                                  |
| --- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Better          | Its own harness with many vendors' models, not their CLIs or subscriptions; third-party models billed separately on the new plans    |
| 2   | Mixed           | Worktrees with setup commands in `.cursor/worktrees.json`, a 25-worktree cap whose cleanup ignores git status, cloud VMs, SSH        |
| 3   | Worse           | Agents Window, web, iOS with voice, Slack, Linear, Jira, GitHub, an Agent SDK with cron and webhooks, Automations                    |
| 4   | Slightly better | Agents Window sidebar, shared Projects with task lists, status chimes, iOS push and Live Activities; no lanes by what an agent needs |
| 5   | Worse           | PR review with inline threads, Bugbot with Autofix on five git hosts, a Code Review Gate in CI                                       |
| 6   | Slightly worse  | A PR tab for every agent, `/autopilot` keeps a PR moving, merge method picker, split and stacked PRs; PC v5.1.0 has no Create PR     |
| 7   | Worse           | Built-in browser with Design Mode, Computer Use (preview), cloud agents with a remote desktop                                        |
| 8   | Mixed           | Best of N across models with judging, shared Projects, Agent SDK, Automations; no board                                              |
| 9   | Worse           | Five git hosts including its own Origin, Slack, Linear, Jira, MCP, an app marketplace, VS Code extensions                            |
| 10  | Worse           | iOS app with Remote Control, voice and Live Activities; no Android app found; SSH                                                    |
| 11  | Worse, by far   | Cloud agents in VMs with handoff both ways, Live Apps                                                                                |
| 12  | Slightly worse  | macOS and Linux (deb, RPM, AppImage, x64 and ARM64)                                                                                  |
| 13  | Better          | Free tier; cloud agents and AI code review from Premium $30/mo; plans $8–200/mo                                                      |
| 14  | Better, by far  | Account; Privacy Mode; the agent loop runs in its cloud even for Remote Control; voice through Grok Voice                            |
| 16  | Slightly worse  | One-click import of VS Code settings and extensions                                                                                  |
| 17  | Tie             | `Cmd+K` palette that also finds settings, VS Code keybindings                                                                        |
| 18  | Worse           | Team-shared Projects, team rules, admin, SSO                                                                                         |
| 19  | Worse           | VS Code themes and extensions, refreshed Cursor themes, tiled layout                                                                 |

- **Price:** part of the X Subscription since about 10-13: Free, Plus $8, Premium
  $30, Super $100, Ultra $200 per month; cloud agents and AI code review from
  Premium; third-party models billed separately; legacy Cursor plans continue on
  unclear terms. Bugbot is billed by usage.
- **Traction:** SpaceX completed its $60B purchase of Anysphere on 2026-08-14
  (snippet); renamed Grok Build on 11-30.
- **2026 releases:** Automations (03-05), Cursor 3.0 Agents Window (04-02), PR
  review (05-07), iOS app and Remote Control (06-29), Origin git hosting (about
  08-17, snippet), X Subscription plans (about 10-13), Agent SDK (10-20), Live Apps
  (11-05), voice chat (11-06), shared Projects and a PR tab (3.31, late Nov),
  rename with the rewritten Agents Window in beta (11-30).
- **Sources** (2026-12, read unless marked; cursor.com now redirects pricing and
  docs to grok.com): [changelog](https://cursor.com/changelog) ·
  [release notes](https://cursor.com/docs/release-notes) ·
  [rename](https://grok.com/news/cursor-is-now-grok-build) ·
  [pricing](https://grok.com/pricing) · [downloads](https://cursor.com/downloads) ·
  [Bugbot](https://docs.grok.com/build/agents-window/bugbot) ·
  [worktrees](https://docs.grok.com/build/agents-window/configuration/worktrees) ·
  purchase and Origin (snippet)

### GitHub Copilot (VS Code Agents window, Copilot app)

| #   | PC is           | Why                                                                                                                                        |
| --- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Slightly better | Copilot, Claude and Codex agents side by side, mixable in one session (preview); Claude through Copilot billing, not a Claude subscription |
| 2   | Slightly worse  | Worktree per session, ignored files copied by setting, Dev Container sessions, an OS sandbox; setup and archive scripts in the Copilot app |
| 3   | Slightly worse  | Attach issues and PRs, drafts, Send Later, start in the background, dropped files, automations with cron, start from GitHub Mobile         |
| 4   | Tie             | Sessions list with status, an app badge for waiting sessions; an experimental Inbox (off by default) with snooze and auto-advance          |
| 5   | Tie             | Changes view (branch, uncommitted, last turn), range comments sent as feedback, a critique by a second model in the Copilot app            |
| 6   | Worse           | Create PR with auto-merge; Agent Merge addresses reviews, fixes CI, resolves conflicts and merges; inline fix actions in the session list  |
| 7   | Slightly worse  | Browser per session with "Add element to chat"; agents drive your own Chrome or Edge (preview); keeps the machine awake while agents work  |
| 8   | Slightly worse  | Compare Models with a judge and synthesizer, launchable by agents (preview); subagents; scheduled requests; no board                       |
| 9   | Worse           | GitHub, GitHub Enterprise Server, Azure DevOps (preview), MCP, Slack and Notion connectors, a plugin marketplace                           |
| 10  | Worse           | Steer CLI, app and cloud sessions from GitHub Mobile; a browser Agents window through a tunnel; SSH and WSL hosts                          |
| 11  | Worse, by far   | Cloud sessions and cloud automations                                                                                                       |
| 12  | Tie             | macOS and Linux; also web                                                                                                                  |
| 13  | Better          | Free tier limited by AI credits; Pro $10, Pro+ $39, Max $100 per month                                                                     |
| 14  | Better          | GitHub sign-in; cloud memory on by default                                                                                                 |
| 16  | Tie             | Sign in; onboarding tours; picks repositories from recent GitHub activity                                                                  |
| 17  | Tie             | Command palette, rebindable keys                                                                                                           |
| 18  | Worse           | Business and Enterprise policies, shared automations                                                                                       |
| 19  | Worse           | Themes, extensions, session-group icons                                                                                                    |

- **Price:** AI credits: Free, Pro $10, Pro+ $39, Max $100 per month; Business
  $19 and Enterprise $39 per seat. The Copilot app also runs with your own model
  key.
- **Traction:** microsoft/vscode 195.9k stars; github/copilot-cli 11.5k.
- **2026 releases:** Claude and Codex next to Copilot in VS Code (1.109, 02-04),
  Agents window in Stable (1.120, 05-13), Copilot app generally available (06-17,
  snippet), Agent Merge (1.136, 09-02), Compare Models preview (1.143, 10-21),
  cloud sessions and automations from VS Code (1.144, 10-28), mixed harnesses in
  one session (1.145, 11-04), Inbox (experimental) and the Local harness deprecated
  (1.146, 11-11), drafts, Send Later and browser use (1.147, 11-18), keep-awake and
  Inbox auto-advance (1.148, 11-25); Copilot app: phone hand-off by QR code (11-09),
  Azure DevOps and GHES (11-17).
- **Sources** (2026-12, read unless marked): VS Code release notes
  [1.109](https://github.com/microsoft/vscode-docs/blob/main/release-notes/v1_109.md)
  to
  [1.148](https://github.com/microsoft/vscode-docs/blob/main/release-notes/v1_148.md) ·
  [Agents window docs](https://github.com/microsoft/vscode-docs/tree/main/docs/agents) ·
  [Copilot plans](https://github.com/github/docs/blob/main/content/copilot/get-started/plans.md) ·
  [Copilot CLI changelog](https://github.com/github/copilot-cli/blob/main/changelog.md) ·
  [Copilot app weekly releases](https://github.blog/changelog/2026-11-16-github-copilot-weekly-releases-november-9) ·
  [Ignite releases](https://github.blog/changelog/2026-11-17-github-copilot-app-microsoft-ignite-releases) ·
  [Copilot app announcement](https://github.blog/changelog/2026-06-17-github-copilot-app-generally-available)
  (snippet)

## Terminal tools

Scored on the must-be-best dimensions plus isolation and setup.

| #   | Dimension              | Group         | cmux            | Warp            | herdr          |
| --- | ---------------------- | ------------- | --------------- | --------------- | -------------- |
| 1   | Agent choice           | Must be best  | Tie             | Tie             | Slightly worse |
| 2   | Isolation and setup    | Must not lose | Mixed           | Better          | Better         |
| 4   | Overview and attention | Must be best  | Tie             | Tie             | Tie            |
| 5   | Review                 | Must be best  | Better          | Slightly better | Better, by far |
| 13  | Price and licence      | Must be best  | Slightly better | Slightly better | Tie            |
| 14  | Privacy and local      | Must be best  | Better          | Better          | —              |
| 17  | Keyboard workflow      | Must be best  | Tie             | Tie             | Tie            |

### cmux

A native macOS terminal for coding agents built on libghostty (GPL-3.0 app; server
parts BSL). v0.65.2.2 (2026-10-27), still the latest; 29.0k stars since January 2026, YC.

| #   | PC is           | Why                                                                                                                       |
| --- | --------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 1   | Tie             | Any terminal agent; hook-based status and resume for about 14 agents; Claude Code and Codex team modes                    |
| 2   | Mixed           | Follows `claude --worktree` and seeds worktrees from `.worktreeinclude`, but no managed worktree per task; SSH, cloud VMs |
| 4   | Tie             | Notification rings on panes, ⌘⇧U to the latest unread, a sidebar with branch, PR, ports and Running / Needs input / Idle  |
| 5   | Better          | A diff viewer whose line comments go to the agent; no AI review                                                           |
| 13  | Slightly better | The app is free; cloud VMs and the iOS app need Pro ($50/mo) or higher                                                    |
| 14  | Better          | Sentry crash reports and analytics with an opt-out; local use needs no account                                            |
| 17  | Tie             | Rebindable shortcuts, command palette, keymap presets, jumping between agent turns                                        |

- **Beyond the scored dimensions:** macOS only (a Windows and Linux port is being
  hired for); an iOS app in beta with end-to-end encrypted push and replies; cmux
  Cloud (beta) and moving sessions between the Mac and SSH hosts (0.65.0, 10-05);
  CodeRouter pools several subscriptions and fails over on rate limits; a
  scriptable in-app browser; a Task Manager with CPU and memory per workspace.
- **Price:** Free; Pro $50/mo ($480 yearly); Max $200/mo; Team $60/user/mo;
  Enterprise.
- **Sources** (2026-12, read unless marked):
  [repository](https://github.com/manaflow-ai/cmux) and its
  [CHANGELOG](https://raw.githubusercontent.com/manaflow-ai/cmux/main/CHANGELOG.md) ·
  [changelog](https://cmux.com/changelog) · [pricing](https://cmux.com/pricing) ·
  [Homebrew cask](https://github.com/Homebrew/homebrew-cask/blob/main/Casks/c/cmux.rb) ·
  privacy carried over from 2026-10

### Warp

A terminal with its own agent that also runs other agent CLIs; open source
(AGPL-3.0) since 2026-04-27. v0.2026.11.18.08.17 (2026-11-19), 66.2k stars.

| #   | PC is           | Why                                                                                                                |
| --- | --------------- | ------------------------------------------------------------------------------------------------------------------ |
| 1   | Tie             | Warp Agent plus 16 detected CLI agents, each on the user's own subscription; notifications only for three of them  |
| 2   | Better          | Worktrees made by hand or through tab configs; no linked ignored folders or local containers                       |
| 4   | Tie             | Vertical tabs with agent, branch and active, waiting or idle status; a notification mailbox; click to jump         |
| 5   | Slightly better | A Code Review panel with hunk revert and inline comments sent to any supported agent; no AI review, by design      |
| 13  | Slightly better | Free with your own CLIs; the Warp Agent on Free is pay-as-you-go or uses your own key; Build $20/mo                |
| 14  | Better          | Login optional; analytics and crash reports with an opt-out; AI, sync and Remote Control go through Warp's servers |
| 17  | Tie             | Command palette and shortcuts                                                                                      |

- **Beyond the scored dimensions:** macOS, Windows and Linux; Remote Control turns
  any CLI agent session into a link to watch or steer from a phone browser; cloud
  agents (Oz) and Factories ("Factory Blueprints" since 11-30), triggered from
  Slack, Linear, GitHub Actions or a schedule; team session sharing. November
  releases were mostly Oz and Factories work.
- **Price:** Free; Build $20/mo; Max $200/mo; Business $50/user/mo; Factories Scale
  $250/team plus usage.
- **Sources** (2026-12, read):
  [repository](https://github.com/warpdotdev/warp) ·
  [docs repository](https://github.com/warpdotdev/docs): 2026 changelog, CLI
  agents, plans, pricing FAQ and privacy · [pricing](https://www.warp.dev/pricing) ·
  [blog](https://www.warp.dev/blog)

### herdr

A terminal multiplexer for coding agents: one Rust binary that runs inside your
terminal, like tmux, and marks each pane working, blocked, idle or done.
Apache-2.0 (AGPL until 0.8.0). v0.9.5 (2026-10-14), still the latest; 53.7k stars
since its first release on 2026-03-27. Since 10-29 most of the company's work goes
to a separate Herdr desktop app on its herdr-core runtime.

| #   | PC is          | Why                                                                                                              |
| --- | -------------- | ---------------------------------------------------------------------------------------------------------------- |
| 1   | Slightly worse | About 23 agents detected, five more report their own state, anything else as a plain terminal; own subscriptions |
| 2   | Better         | `herdr worktree` creates, opens and removes worktrees; no setup scripts, containers or linked ignored files      |
| 4   | Tie            | State rolled up per pane, tab and workspace; sounds and OS notifications; a picker filtered by state; next agent |
| 5   | Better, by far | No diff viewer and no review                                                                                     |
| 13  | Tie            | Free, Apache-2.0                                                                                                 |
| 14  | —              | No account; telemetry not documented for the TUI (the desktop app's daily usage report is on by default)         |
| 17  | Tie            | tmux-style prefix keys, everything rebindable, a Go To navigator                                                 |

- **Beyond the scored dimensions:** macOS, Linux and Windows; sessions survive the
  client closing and SSH drops; several SSH machines in one window (0.9.0, 09-07),
  usable from a phone's SSH client; agents start, prompt and wait for each other
  through a CLI and socket API. The same company now ships the Herdr desktop app
  (0.1.18, 11-24: diff panel, worktrees, command palette, agents that outlive the
  app) and free iOS and Android apps that reach machines over SSH (11-06); the TUI
  doesn't share sessions with them. 2.16M installs (self-reported). A $6M seed led
  by Bessemer (September, snippet).
- **Sources** (2026-12, read unless marked):
  [repository](https://github.com/herdrdev/herdr), its CHANGELOG and docs ·
  [tags](https://github.com/herdrdev/herdr/tags) ·
  [herdr-app](https://github.com/herdrdev/herdr-app) ·
  [privacy](https://herdr.dev/privacy) ·
  [App Store](https://apps.apple.com/us/app/herdr/id6828898364) ·
  [heise](https://www.heise.de/en/news/Herdr-desktop-app-A-hub-for-AI-coding-agents-11508175.html) ·
  funding (snippet)

## Cloud agents (not scored)

Context for the won't-compete dimension: agents that keep working while the laptop
is off.

| Product                          | Entry price                 | Phone app                 |
| -------------------------------- | --------------------------- | ------------------------- |
| Codex cloud                      | ChatGPT Plus $20/mo (read)  | ChatGPT app (read)        |
| Claude Code in the cloud         | Claude Pro $20/mo (read)    | Claude app (read)         |
| Grok Build (Cursor) cloud agents | Premium $30/mo (read)       | Grok app (read)           |
| Copilot cloud agent              | Copilot Pro $10/mo (read)   | GitHub Mobile (read)      |
| Google Jules                     | Free, 15 tasks a day (read) | None found                |
| Devin                            | Free, then $20/mo (read)    | None found; a desktop app |

Google Antigravity added cloud Remote Agents for AI Pro and Ultra subscribers on
11-06, steered from a phone web page
([9to5Google](https://9to5google.com/2026/11/06/google-antigravity-remote-agents-voice-mode/)).

## Watch list

Not scored. Each refresh checks status only and proposes moving an app into the
set when it gains traction or changes category.

| App                       | Status (2026-12)                                                                                                                                               | Why it is watched                                            |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Vibe Kanban               | Company shut down 2026-04-10; README still says sunsetting; community releases v0.1.46 (11-15) and v0.1.47 (11-29), board removed; 28.9k stars                 | Was the most-starred open-source rival                       |
| JetBrains Air             | Generally available as a layer of all 2026.3 JetBrains IDEs (Nov, snippet); a worktree per agent; Claude Agent, Codex, Copilot, Junie, OpenCode and ACP agents | Closest vendor match on agent choice; now worth scoring      |
| Google Antigravity 2.0    | v2.29 redesign with Voice Mode and cloud Remote Agents (11-06); v2.35.1 (11-24, snippet); Google's agent only                                                  | Vendor app; PC runs its CLI                                  |
| Xum (formerly Mux, Coder) | v0.32.5 (11-22), notarized macOS builds since v0.32.4; own agent loop with API keys; 2.1k stars                                                                | Strong remote runtimes (SSH, Docker, Daytona)                |
| Nimbalyst (was Crystal)   | v0.84.5 (11-27): workstreams that group sessions, a Run Manager for dev servers (alpha); MIT, 2.1k stars, iOS app                                              | Session kanban, visual documents                             |
| Claude Squad              | Still v1.0.20 (08-20); 8.9k stars                                                                                                                              | Terminal baseline, stalled                                   |
| Sculptor (Imbue)          | Research preview, v0.50.0 (11-16); 288 stars                                                                                                                   | Container isolation                                          |
| Happy                     | MIT, 24.9k stars; CLI v1.2.5 (09-22) and betas; now also Grok, Antigravity, OpenCode and ACP agents; a desktop app                                             | Phone access from anywhere; competes with PC on dimension 10 |

## Gaps

Gaps where PC misses its group's bar, roughly in order of how many competitors are
ahead. A row is a prompt, not a plan. Status values are defined in
[README.md](README.md#monthly-refresh) (step 4).

| Gap                                                                                          | #    | Who has it                                                                                                     | Issue               | Status (2026-12)                                              |
| -------------------------------------------------------------------------------------------- | ---- | -------------------------------------------------------------------------------------------------------------- | ------------------- | ------------------------------------------------------------- |
| Native phone apps with push, iOS included; easier push setup than HTTPS                      | 10   | Codex, Claude Code, Grok Build, Copilot, Orchestrator, Orca, T3 Code, Paseo, Paradev, Conductor, cmux          | [#192] (push setup) | —                                                             |
| Agents on remote or SSH machines                                                             | 10   | Codex, Claude Code, Grok Build, Copilot, Emdash, Paradev, Orchestrator, Orca, T3 Code, Paseo, cmux, herdr      | none                | —                                                             |
| Create a PR from the app, with a drafted description                                         | 6    | Conductor, Emdash, Paradev, Orchestrator, Orca, T3 Code, Paseo, Codex, Claude Code, Grok Build, Copilot        | none                | On main (`5f030c96`, `f63f5580`)                              |
| Auto-fix review comments and conflicts as well as CI; merge when ready; stacked PRs          | 6    | Orchestrator, T3 Code, Claude Code (`/ship`), Copilot (Agent Merge), Grok Build (`/autopilot`, Bugbot Autofix) | none                | Partly on main (conflicts: `e2f9fc10`)                        |
| Issues from Linear, Jira and GitLab; non-GitHub repositories                                 | 3    | Emdash, Paradev, Orca, T3 Code, Paseo, Conductor (Linear), Codex, Grok Build                                   | [#316]              | —                                                             |
| Setup, run and teardown scripts per worktree; a port block per worktree                      | 2, 7 | Conductor, Emdash, Paradev, Orchestrator, Orca, T3 Code, Paseo, Codex, Claude Code, Grok Build, Copilot        | [#231], [#324]      | On main ([#349], `67bc6bd9`); worktree folder: PR open [#325] |
| Agent-driven browser checks (screenshots, clicks) and persistent terminals                   | 7    | Claude Code, Grok Build, Paradev, Orca, T3 Code, Paseo, Codex, Copilot                                         | none                | —                                                             |
| Command palette                                                                              | 17   | Nearly every scored app                                                                                        | none                | On main (`24678ebf`)                                          |
| More built-in agents (Amp, Cursor CLI, Droid, Kimi) and hook-based status beyond Claude Code | 1    | Orca, Emdash, Orchestrator, herdr, Paradev, Warp, cmux, T3 Code, Paseo                                         | [#109]              | Partly on main (Codex hooks, OSC 7501); Kimi: PR open [#248]  |
| Board lanes that follow PR, CI and review state; a badge for waiting agents                  | 4    | Orchestrator; ties: Conductor, Paradev, Orca, Paseo, Copilot, cmux, Warp, herdr                                | none                | On main (`74f89593`, [#346], `22a3f249`)                      |
| Review: PR review in the app, a reviewer agent on each PR, hunk staging, per-turn rewind     | 5    | Grok Build; Orchestrator (mixed); ties: T3 Code, Codex, Claude Code, Copilot                                   | none                | —                                                             |
| Agents installed with the app, or installed from the welcome screen                          | 16   | Conductor, T3 Code, Codex, Claude Code, Grok Build                                                             | [#213]              | —                                                             |
| Linux ARM64 and RPM builds                                                                   | 12   | Emdash, Orchestrator, Orca, T3 Code (ARM64), Paseo (RPM), Codex, Grok Build                                    | none                | Partly: RPM PR open [#315]                                    |
| Worktree setup that copies ignored files, cleanup rules, Docker or SSH per worktree          | 2    | Orca                                                                                                           | [#231]              | Partly on main (copy in the include list, [#349])             |

## Speed benchmark

Not measured yet. The jobs are defined in [README.md](README.md#speed-benchmark).

[#9]: https://github.com/johannesjo/parallel-code/issues/9
[#93]: https://github.com/johannesjo/parallel-code/issues/93
[#109]: https://github.com/johannesjo/parallel-code/issues/109
[#121]: https://github.com/johannesjo/parallel-code/issues/121
[#126]: https://github.com/johannesjo/parallel-code/issues/126
[#192]: https://github.com/johannesjo/parallel-code/issues/192
[#210]: https://github.com/johannesjo/parallel-code/issues/210
[#213]: https://github.com/johannesjo/parallel-code/issues/213
[#231]: https://github.com/johannesjo/parallel-code/issues/231
[#244]: https://github.com/johannesjo/parallel-code/issues/244
[#248]: https://github.com/johannesjo/parallel-code/pull/248
[#256]: https://github.com/johannesjo/parallel-code/issues/256
[#269]: https://github.com/johannesjo/parallel-code/issues/269
[#278]: https://github.com/johannesjo/parallel-code/pull/278
[#293]: https://github.com/johannesjo/parallel-code/issues/293
[#315]: https://github.com/johannesjo/parallel-code/pull/315
[#316]: https://github.com/johannesjo/parallel-code/issues/316
[#324]: https://github.com/johannesjo/parallel-code/issues/324
[#325]: https://github.com/johannesjo/parallel-code/pull/325
[#326]: https://github.com/johannesjo/parallel-code/issues/326
[#346]: https://github.com/johannesjo/parallel-code/pull/346
[#347]: https://github.com/johannesjo/parallel-code/pull/347
[#348]: https://github.com/johannesjo/parallel-code/pull/348
[#349]: https://github.com/johannesjo/parallel-code/pull/349
[#352]: https://github.com/johannesjo/parallel-code/pull/352
[#371]: https://github.com/johannesjo/parallel-code/pull/371
[#376]: https://github.com/johannesjo/parallel-code/pull/376
