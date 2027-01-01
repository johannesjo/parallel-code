# Market scorecard

**Snapshot 2027-01** · PC v7.3.0, plus unreleased changes on `main` up to
`cb12235e` (2026-12-30) · target, competitor set and method: [README.md](README.md)

How this snapshot was gathered:

- **PC facts** were read from the code at the v7.3.0 tag. Later changes on `main`
  are listed under [Unreleased on main](#unreleased-on-main).
- **Competitor facts** come from vendor sites, docs and changelogs, GitHub
  (repositories, READMEs, docs folders, release pages and the search API for star
  counts), and the open docs repositories of VS Code, GitHub and Warp, which count
  as **read**. Blocked this month: the GitHub REST API for repositories other than
  PC's, reddit.com, x.com, blog.jetbrains.com and the Hacker News search API, so
  facts from those are **snippet** unless marked otherwise.
- Each **Sources** line gives the month checked and names what was carried over;
  prices and star counts are as of that month. Check prices directly before quoting
  them.

## Summary

- **Biggest change:** PC's own releases. v6.0.0 to v7.3.0 (12-04 to 12-28) shipped
  everything that was waiting on `main` a month ago: Create PR, Babysit for CI,
  conflicts and review comments, Merge when ready, setup and teardown scripts, run
  commands with port blocks, board lanes that follow the PR, and a command palette.
- **Must be best:** PC is better than every scored app on price and on privacy,
  apart from ties on price with the free, open-source Emdash, Orchestrator, Orca,
  T3 Code, Paseo and herdr, and a tie on privacy with the herdr terminal app. It is
  not yet best on the other four:
  - **Agent choice:** better than every vendor app and Conductor, but Orchestrator
    (45 agents), Orca (43), Emdash (38), herdr (about 23), Paradev (21 plus any
    CLI), Paseo (11 plus any ACP agent) and T3 Code (10 plus any ACP agent) support
    more agents than PC's five built-in ones plus custom agents.
  - **Overview and attention:** now better, mostly slightly, than every app except
    Conductor, Orchestrator and cmux, which tie. Copilot's experimental Inbox is
    still off by default; it would close the gap once on.
  - **Review:** better than Conductor, Emdash, Paradev, Orca, Paseo and the
    terminals; a tie with T3 Code, the Codex app, Claude Code desktop and GitHub
    Copilot; mixed against Orchestrator's reviewer agent; worse than Grok Build's
    (formerly Cursor) PR review and Bugbot.
  - **Keyboard workflow:** a tie with everyone but Grok Build. PC now has a command
    palette too, but so does almost every competitor.
- **Must not lose badly:** PC loses on phone and remote access to all four vendor
  apps, Orchestrator, Orca, T3 Code, Paseo and, slightly, Paradev; on starting tasks
  to Emdash, Paradev, Orca, T3 Code and Grok Build; and on running and previewing to
  Paradev and T3 Code, slightly to most others, because their agents can drive a
  browser. On the PR flow it is now only slightly worse, than Orchestrator, T3 Code
  and GitHub Copilot, and on isolation it no longer loses to anyone. Every vendor
  app, Emdash, Orchestrator, Orca, T3 Code, Paseo, Warp and herdr run on Windows; PC
  has no Windows release.
- **Won't compete, new evidence:** cloud execution spread further. Paradev put it on
  its Pro plan, Grok Build added Windows and macOS machines, Copilot's Agent Merge
  works in the cloud, and Antigravity's Remote Agents reached its free plan. Google
  Jules shut down on 12-31. PC can now hand a Claude Code task to Claude's cloud and
  bring it back.
- **Tracked, worth a look:** a coordinator agent per project became common
  (Conductor's Conductors, Orchestrator V2, cmux's Chief, Claude Code's Projects, PC's
  Project chat). Switching to another account or agent when a usage limit hits
  (Orca, Paradev, Conductor), resuming at the reset (Conductor, T3 Code), and
  forking or rewinding a task (Codex, Orchestrator, T3 Code, Paseo, Orca) kept
  spreading.
- **Market moves:**
  - Trust: on 12-31 OpenAI confirmed that the Codex app had sent local Git diffs to
    its servers even with analytics off; on 12-28 Anthropic said it had removed a
    hidden device check from Claude Code desktop.
  - Lost work: open reports of lost worktrees or commits at Orca and Emdash, and many
    lost-work fixes in Claude Code's December notes.
  - Several apps now hold back a repository's setup scripts until the user trusts
    them (Emdash, Paseo, Grok Build).
  - cmux switched its site to a rewrite, cmux NEXT, with agent chats and a
    coordinator; it is still a preview. herdr's company works mainly on its desktop
    app.
  - Emdash 2.0 is still in early access, and Classic had 22 releases in December.
  - Orca (228.8k stars), T3 Code (119.8k) and Paseo (29.5k) are the most-starred
    parallel-agent apps; the first two grew by more than a third in a month.

| Competitor     | Suits better than PC                                                        | PC clearly better                               | PC worse where it must not lose badly ("slightly" in brackets)                      |
| -------------- | --------------------------------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------- |
| Conductor      | Mac users who want cloud workspaces, an iOS app or multiplayer              | Linux, price, privacy                           | (Starting tasks, first run)                                                         |
| Emdash         | Linear, Jira or GitLab users; SSH remote projects; Windows                  | Overview, review, planning                      | Starting tasks; (platforms)                                                         |
| Paradev        | Teams; Mac users who want automations, cloud and phone apps                 | Linux, privacy (by far)                         | Starting tasks, running and previewing; (phone and remote)                          |
| Orchestrator   | Users who want the PR loop closed by default, GitLab and store apps         | Privacy                                         | Phone and remote; (PR flow, running, platforms)                                     |
| Orca           | Users who want the most features, issue trackers, bots, phone apps, Windows | Privacy                                         | Starting tasks, phone and remote; (running, platforms)                              |
| T3 Code        | Chat-first users who want phone apps, remote hosts and many git hosts       | Overview, privacy                               | Starting tasks, running, phone and remote (by far); (PR flow, first run, platforms) |
| Paseo          | Users who want phone apps and agents on their own server                    | —                                               | Phone and remote (by far); (starting tasks, running, platforms)                     |
| Codex app      | OpenAI-only users who want cloud tasks and the ChatGPT phone app            | Agent choice, privacy (by far), price           | Phone and remote; (running and previewing, first run)                               |
| Claude Code    | Claude-only users who want cloud sessions and PR auto-fix                   | Agent choice, price, privacy (all by far)       | Phone and remote; (running and previewing, first run)                               |
| Grok Build     | IDE users who want cloud agents and Bugbot                                  | Agent choice, overview, price, privacy (by far) | Starting tasks, phone and remote; (running, first run, platforms)                   |
| GitHub Copilot | GitHub-centred teams who want the PR loop automated                         | Price, privacy                                  | Phone and remote; (starting tasks, PR flow, running)                                |

## Parallel-agent apps

Verdicts are from PC's side; "Must not lose" means must not lose badly. Each app's
section below gives the reasons.

| #   | Dimension                  | Group         | Conductor       | Emdash          | Paradev         | Orchestrator    | Orca            | T3 Code        | Paseo           |
| --- | -------------------------- | ------------- | --------------- | --------------- | --------------- | --------------- | --------------- | -------------- | --------------- |
| 1   | Agent choice               | Must be best  | Slightly better | Slightly worse  | Slightly worse  | Slightly worse  | Slightly worse  | Slightly worse | Slightly worse  |
| 2   | Isolation and setup        | Must not lose | Slightly better | Mixed           | Slightly better | Slightly better | Tie             | Mixed          | Slightly better |
| 3   | Starting tasks             | Must not lose | Slightly worse  | Worse           | Worse           | Tie             | Worse           | Worse          | Slightly worse  |
| 4   | Overview and attention     | Must be best  | Tie             | Better          | Slightly better | Tie             | Slightly better | Better         | Slightly better |
| 5   | Review                     | Must be best  | Slightly better | Better          | Slightly better | Mixed           | Slightly better | Tie            | Slightly better |
| 6   | Merge and pull requests    | Must not lose | Tie             | Mixed           | Mixed           | Slightly worse  | Mixed           | Slightly worse | Mixed           |
| 7   | Running and previewing     | Must not lose | Tie             | Tie             | Worse           | Slightly worse  | Slightly worse  | Worse          | Slightly worse  |
| 8   | Planning and orchestration | Tracked       | Slightly better | Better          | Mixed           | Mixed           | Mixed           | Mixed          | Mixed           |
| 9   | Integrations               | Tracked       | Slightly worse  | Worse           | Worse           | Slightly worse  | Worse           | Worse          | Worse           |
| 10  | Phone and remote           | Must not lose | Mixed           | Mixed           | Slightly worse  | Worse           | Worse           | Worse, by far  | Worse, by far   |
| 11  | Cloud execution            | Won't compete | Worse, by far   | Slightly better | Worse, by far   | Worse           | Worse           | Mixed          | Mixed           |
| 12  | Platforms                  | Must not lose | Better          | Slightly worse  | Better          | Slightly worse  | Slightly worse  | Slightly worse | Slightly worse  |
| 13  | Price and licence          | Must be best  | Better          | Tie             | Slightly better | Tie             | Tie             | Tie            | Tie             |
| 14  | Privacy and local          | Must be best  | Better          | Slightly better | Better, by far  | Better          | Better          | Better         | Slightly better |
| 15  | Speed and reliability      | Must not lose | —               | —               | —               | —               | —               | —              | —               |
| 16  | First run                  | Must not lose | Slightly worse  | Tie             | Mixed           | Tie             | Tie             | Slightly worse | Tie             |
| 17  | Keyboard workflow          | Must be best  | Tie             | Tie             | Tie             | Tie             | Tie             | Tie            | Tie             |
| 18  | Team features              | Tracked       | Worse, by far   | Tie             | Worse, by far   | Worse           | Slightly worse  | Slightly worse | Worse           |
| 19  | Customization              | Tracked       | Slightly better | Better          | Slightly worse  | Tie             | Slightly worse  | Slightly worse | Slightly worse  |

### PC baseline (v7.3.0, read from code)

1. **Agent choice:**
   - Built in: Claude Code, Codex CLI, OpenCode, Copilot CLI and Antigravity CLI
     (`electron/ipc/agents.ts`), unchanged since v5.1.0; any other terminal agent
     under Settings → Agents → Custom agents.
   - Each runs as its own CLI with the user's own login and plan, side by side on
     one board. A chat view replaces the terminal for Claude Code and Codex only,
     and not in Docker or orchestrated tasks. Tours, reviews and code questions run
     on Claude Code, Codex or MiniMax, not on custom agents ([#341]).
   - Open requests: Kimi CLI ([#109], PR [#248]), Cursor CLI ([#343]), Oh My Hermes
     (PR [#389]), different Claude accounts per task ([#244]), the agent's plan mode
     in the prompt box ([#256]), and OrcaRouter ([#269]).
2. **Isolation and setup:**
   - A branch and a git worktree per task, with branch name patterns. Extra folders
     per project give a task several repositories, without worktrees of their own.
   - Opt-in per project: setup, teardown, suspend and resume scripts
     ([#349], [#376]), and a saved list of ignored root entries that are symlinked or
     copied. Every task gets a block of ten ports (`PARALLEL_CODE_PORT`), which
     agents in the chat view don't see yet.
   - An optional Docker container per task, with the bundled image or the project's
     `.parallel-code/Dockerfile` (not for Antigravity); PRIVACY.md says it is not a
     security boundary. Direct mode, folders without git, imported worktrees.
   - Worktrees always live in `.worktrees/` ([#324]). Files left untracked are not
     carried back on merge ([#231]).
3. **Starting tasks:**
   - New task form (`Ctrl+N`) with the rarer fields under Advanced options; pasted
     screenshots and files; tasks from selected terminal text; ideas saved for later.
   - From GitHub issues and PRs, project-plan cards, Super Productivity, suggestions
     that agents make, and Project chat, which splits a goal into tasks.
   - GitHub only ([#316]); no GitLab, Linear or Jira. No prompt templates and no
     option to start one prompt with several agents. Several tasks on the current
     branch ([#93]).
4. **Overview and attention:**
   - Board lanes follow what a task needs plus its PR, CI and review state: Needs
     you, Stopped, Working, In pull request, Ready to merge, Done, Snoozed &
     minimized. Agent questions can be answered from the card.
   - `Ctrl+Tab` goes to the next task waiting for you, or held shows every task; a
     dock and taskbar badge; changed-since-last-visit marks; snooze until a time,
     until CI settles or until another task is done.
   - Status from Claude Code's and Codex's own hooks, from OSC 7501 for other
     agents that send it, otherwise from terminal output. Desktop notifications are
     off by default.
5. **Review:**
   - Diff viewer with inline comments sent back to the agent, images shown inline,
     per-commit navigation, coverage badges.
   - Guided tours of a change, plan, file or document, with follow-up questions and
     on-device narration (English).
   - Confidence ratings from a separate reviewer model with read-only access;
     before-and-after screenshots; a verify command; task cards, also as pass/fail
     project checks; agents that consult another vendor's agent (off by default).
   - Starts a task from someone else's PR, but posts no review to GitHub. No hunk
     staging or reverting, and no per-turn checkpoints or rewind.
6. **Merge and pull requests:**
   - Finish merges into the local base branch (merge or squash) or goes through a
     PR. **Create PR** makes a draft in one click with a drafted title and
     description.
   - For a GitHub PR: CI status with notifications, merge (squash, merge, rebase),
     mark ready, failed checks or review threads turned into a prompt.
   - Babysit sends failing CI, merge conflicts and review comments to the agent on
     its own, stopping after three attempts in a row. Comments count only from people who
     can push, never from bots; it resolves no threads. It is on for tasks that
     Project chat creates, otherwise a click or an opt-in setting
     (`src/store/pr-auto-babysit.ts`).
   - **Merge when ready** merges once checks pass and reviews are settled, after the
     agent asked to finish. No stacked PRs and no merge queue controls.
   - Finish names conflicts file by file, other open tasks the merge would newly
     break, uncommitted files and loose ends. A merge can be cancelled, and is undone
     at the next start after a crash.
7. **Running and previewing:** terminals per task, run commands with play, stop and
   restart, command bookmarks, a browser preview with element picking and image
   markup. Agents can't drive the preview; Claude Code can use the user's Chrome if
   ticked per task. Terminals end with the app.
8. **Planning and orchestration:**
   - Project plan as a Kanban board in `KANBAN.md`; **Project chat**, a coordinator
     agent per project that starts tasks, follows them to the merge and proposes
     cards, memory and schedules; optional on every project.
   - Scheduled prompts that start a task or wake Project chat, while the app runs.
     Project memory that agents propose and the user accepts; a searchable Library
     of finished tasks.
   - Agents create and supervise child tasks through MCP; an approved plan can
     continue in a fresh session; mind map, live reasoning graph, and five
     visualizations of all tasks.
   - The Arena, which compared agents on one task, was removed in v7.0.0. Comparing
     proposals remains only for documents (experimental, off by default).
9. **Integrations:** GitHub through `gh`; Super Productivity; an MCP server for
   agents; opens files in the configured editor. No Slack, webhooks, Linear, Jira or
   GitLab, no public API or CLI, and no management of MCP servers or skills.
10. **Phone and remote:**
    - QR pairing and a phone web UI over Wi-Fi or Tailscale that follows, answers,
      starts and finishes tasks, shows diffs, images and files, and reaches Project
      chat. Paired phones can be revoked one at a time; an option keeps the computer
      awake.
    - Android app on Google Play, 0.3.0 since 2026-12-24 (built from a commit in
      v7.3.0): notifications without HTTPS, a widget, voice input, several
      computers, model and reasoning choice, approvals with their diff, and Android
      17 support. It has no `android-v*` tag.
    - Web push for "needs input" needs HTTPS, for example Tailscale Serve ([#192]).
      Terminal output and replies go straight between phone and computer.
    - No iOS app. No agents on remote or SSH machines. Telegram proposal ([#126]).
11. **Cloud execution:** none of its own. A Claude Code task can be continued in
    Claude Code's cloud, with its context and uncommitted work, and brought back.
12. **Platforms:** macOS universal `.dmg`, signed and notarized (macOS 13 or later);
    Linux x64 `.AppImage` and `.deb`. No Linux ARM64, RPM ([#315]) or Flatpak
    ([#374]). No Windows release: its tests run in CI, but the release job is
    disabled because the app can't start agents there until [#278] lands.
13. **Price and licence:** free, MIT, no paid tier.
14. **Privacy and local:** no account, analytics, telemetry or crash reporting, and
    no server of its own ([PRIVACY.md](../../PRIVACY.md)). Voice runs on the computer
    after a download from Hugging Face.
15. **Speed and reliability:** tasks and layout persist across restarts; agents
    resume on launch or wait, as set ([#293], built but still open). Tasks share CPU
    and memory on Linux and run at a lower CPU priority on macOS. The terminal
    rendering ([#121]) and Claude Code copy ([#326]) bugs are fixed. The open
    lost-work report is about untracked files that go with a closed worktree ([#231]);
    Finish now names them first.
16. **First run:** a welcome screen shows which agent CLIs it found, or asks to
    install one, without a link or an install button ([#213]); it links the first
    project and starts on the Board. Agents must be installed separately.
17. **Keyboard workflow:** a command palette (`Cmd+K` on macOS, `Ctrl+Shift+J` on
    Linux) finds tasks, shortcut actions, menu actions, themes and settings;
    configurable shortcuts with a Default and a Claude Code preset; `hjkl` and
    `Alt+Arrows` on the board; panels resize by keyboard. A few click targets, such
    as comments in the review sidebar, can't be reached by keyboard ([#210]).
18. **Team features:** none.
19. **Customization:** 20 built-in looks with separate dark and light picks that
    follow the system, custom themes, Focus, Board and optional Tiles layouts,
    configurable task cards and shortcuts, and importable visualizations.

### Unreleased on main

Merged after v7.3.0, up to `cb12235e` (2026-12-30). Mostly fixes and refactoring.

- **Speed and reliability:** all tasks together use at most three quarters of the
  CPU on Linux, and each task's builds and tests a quarter or four cores
  (`88b6e637`); long chats stay fast while a reply streams (`fe5271cd`,
  `235e8897`); closing, merging or pushing a task no longer touches another
  repository's worktree or branch (`ad863812`, `00612b9c`, `fbbcec1d`); moved
  projects reconnect their worktrees ([#438]).
- **Starting tasks:** separate Model and Reasoning fields that name the defaults
  (`d22bd72d`).
- **Planning:** Project chat can be unlinked from a project (`a82641b1`); agents can
  wait for a consulted agent's answer (`41238d5a`).
- **Customization:** Clean is the default theme for new installs (`85433750`);
  `Ctrl+B` hides the sidebar completely ([#436]).
- **Platforms:** Windows fixes only; the release job is still disabled.
- **Android app** (after 0.3.0, not published): follows the new default theme
  (`85433750`); a phone's old draft no longer overwrites newer notes (`7d5699bd`).

### Conductor

| #   | PC is           | Why                                                                                                                                                                                                          |
| --- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Slightly better | Six agents now: Claude Code, Codex, Cursor (API key), OpenCode, Muse Code and Antigravity, and a chat can switch agents mid-way. Any other CLI, Copilot included, only in the experimental Big Terminal Mode |
| 2   | Slightly better | Both: setup and cleanup scripts, copied ignored files, ten ports per workspace. PC adds Docker; Conductor runs local agents without a sandbox, but one workspace can span several repositories               |
| 3   | Slightly worse  | GitHub issues, PRs and branches, plus Linear issues; new local workspaces open at once (0.104.0)                                                                                                             |
| 4   | Tie             | Sidebar states for needs input, permission and plan approval, with live PR status; ⌘⌥L jumps to the next workspace that needs you; a status matrix                                                           |
| 5   | Slightly better | Inline comments to the agent, an agent review guided by per-repo preferences, GitHub review threads in the app, per-turn checkpoints                                                                         |
| 6   | Tie             | Ship it (0.106.0): the agent opens the PR, fixes CI, review comments and conflicts, and merges; PC's Create PR, Babysit and Merge when ready cover the same. Conductor adds PR stacks, PC local merges       |
| 7   | Tie             | Run actions, terminals, in-app browser tabs, iOS Simulator preview; PC now has run commands with a port block                                                                                                |
| 8   | Slightly better | Conductors (0.107.0): a long-running chat that starts and supervises other agents and asks for decisions; routines, an API and MCP. No plan board                                                            |
| 9   | Slightly worse  | Linear, Slack in cloud workspaces and an API besides GitHub, shared MCP servers and open-in-editor                                                                                                           |
| 10  | Mixed           | Native iOS app; encrypted remote control of local Mac workspaces left experimental on 12-17; no Android                                                                                                      |
| 11  | Worse, by far   | Conductor Cloud sandboxes keep running with the laptop closed; still developed after the cancelled shutdown                                                                                                  |
| 12  | Better          | macOS only; no Windows or Linux, only a sign-up form and no date                                                                                                                                             |
| 13  | Better          | Free locally; cloud needs a Pro, Teams or Enterprise plan whose prices are no longer published; closed source                                                                                                |
| 14  | Better          | Usage data and crash reports with a setting; account for cloud and mobile; owned by Meta                                                                                                                     |
| 16  | Slightly worse  | Downloads are open; main agents come bundled or download in the app; a setup check lists missing tools; imports Claude Code and Codex sessions (0.107.2)                                                     |
| 17  | Tie             | ⌘K command palette, ⌘/ shortcut list, rebindable shortcuts since 0.92.0, visible keyboard focus across the app (0.105.0)                                                                                     |
| 18  | Worse, by far   | Multiplayer workspaces with presence, reassigning work, Teams admin portal (Teams is invite-only)                                                                                                            |
| 19  | Slightly better | Light, dark and accessible themes, presets such as Dracula and Nord, and several custom themes; settings moved into the app                                                                                  |

- **Price:** free locally with your own subscriptions; Muse Ember 1.1 is free
  through Conductor in local workspaces (0.104.0). The pricing page now redirects to
  the homepage. The cloud FAQ still ties cloud to Pro, Teams (invite-only) or
  Enterprise, with no extra compute fee yet but usage-based pricing planned. Last
  published prices, from August: Pro $50/mo and Teams $60/user/mo (snippet). Pro
  users kept Pro free after 11-04 (snippet); whether new users can buy Pro is
  unverified.
- **Traction:** joined Meta Superintelligence Labs on 2026-11-04, terms
  undisclosed; announced a shutdown of its cloud, then reversed it on 11-13. The
  homepage claims 100k+ builders. Before that: $22M Series A (2026-03-30); YC S24.
- **2026 releases:**
  - GitHub issues in the create dialog, Linear issues (Feb).
  - Command palette and jump to the next workspace needing attention (0.39.0).
  - Checks tab (07-16), background tasks, multiplayer early access and API (07-23),
    Conductor Cloud (07-30), Conductor MCP (08-20), routines (09-09).
  - iOS app (10-02); iOS remote control of local workspaces and rebindable
    shortcuts (0.92.0, 10-23).
  - Joining Meta (0.93.0, 11-04) and back (0.94.2, 11-13); agents that create
    workspaces, Electron, status columns (0.95.0, 11-16); cost and usage pages
    (0.96.0, 0.98.0); auto-resume after usage limits (0.99.0, 11-23); published
    artifacts with comments (0.100.0, 11-24); multi-repo workspaces (0.101.0,
    11-25).
  - Muse Code (0.102.0, 12-01); Antigravity, MCP servers shared by all local agents,
    updates that leave agents running (0.103.0, 12-03); free Muse Ember and switching
    agents within a chat (0.104, 12-04); resuming interrupted turns (0.105.0, 12-11);
    remote control and voice mode out of experimental, Ship it (0.106.0, 12-17);
    Conductors (0.107.0, 12-18), also on iOS (12-23).
- **Sources** (2027-01, read unless marked):
  [changelog](https://www.conductor.build/changelog) ·
  [iOS changelog](https://www.conductor.build/changelog/ios) ·
  [announcement](https://www.conductor.build/announcement) ·
  [homepage](https://www.conductor.build/) ·
  [docs](https://www.conductor.build/docs) ·
  [installation](https://www.conductor.build/docs/installation) ·
  [cloud FAQ](https://www.conductor.build/docs/cloud/faq) ·
  [Homebrew cask](https://raw.githubusercontent.com/Homebrew/homebrew-cask/HEAD/Casks/c/conductor.rb) ·
  [HN](https://news.ycombinator.com/item?id=50473888) ·
  [old prices](https://continuumcode.ai/guides/conductor-pricing/) (a competitor's
  page; snippet) · releases before November, YC batch and the status matrix (carried over from
  2026-12)

### Emdash

| #   | PC is           | Why                                                                                                                                                                                                            |
| --- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Slightly worse  | 38 agent CLIs in its code (docs say 35), detected automatically, with hook-based status and a chat view for many of them; PC has five plus custom agents                                                       |
| 2   | Mixed           | Setup, run and teardown scripts shared in `.emdash.json`, `.env*` copied, a port per task, scripts held back on untrusted forks; no containers in Classic, while PC has Docker tasks and CPU and memory limits |
| 3   | Worse           | Tickets from Linear, GitHub, Jira, GitLab, Asana, YouTrack and seven more; tasks from merge requests and branches                                                                                              |
| 4   | Better          | Task list with hook status, notifications, tray icon; the Kanban view was removed with v1, and next task follows list order, not who is waiting                                                                |
| 5   | Better          | Diff panel with staging by file, editing and comments sent to the agent; no AI review                                                                                                                          |
| 6   | Mixed           | Create PR, Checks tab, merge, and a full GitLab merge-request flow, self-hosted included; Classic has no CI auto-fix or merge when ready, PC has both but only for GitHub                                      |
| 7   | Tie             | In-app browser, preview servers with port forwarding from remote hosts, terminals, run script                                                                                                                  |
| 8   | Better          | Cron automations with run history, and read-only views of an agent's own subagents; no best of N since v1, no agent-spawned tasks or plan board                                                                |
| 9   | Worse           | 13 issue trackers and ticket tools, GitLab, Forgejo, MCP and skills management, open in many editors                                                                                                           |
| 10  | Mixed           | No phone access in Classic; remote projects over SSH or Tailscale with a workspace server                                                                                                                      |
| 11  | Slightly better | None in Classic, while PC hands Claude Code tasks to Claude's cloud; Emdash 2.0 (early access) documents cloud tasks that keep running with the laptop closed                                                  |
| 12  | Slightly worse  | Linux x64 and ARM64 as AppImage, deb and RPM; also Windows; macOS 13 or later                                                                                                                                  |
| 13  | Tie             | Free, Apache-2.0                                                                                                                                                                                               |
| 14  | Slightly better | Local SQLite; PostHog telemetry on by default with an opt-out; optional sign-in                                                                                                                                |
| 16  | Tie             | Homebrew cask, agents detected automatically                                                                                                                                                                   |
| 17  | Tie             | Command palette (v1.2.0), keybinding overrides                                                                                                                                                                 |
| 18  | Tie             | Project settings shared through `.emdash.json` only; Emdash 2.0 (early access) adds shared sessions, SSO and roles                                                                                             |
| 19  | Better          | One light and one dark theme, or follow the system; zen mode and split panes                                                                                                                                   |

- **Price:** Classic is free. Emdash 2.0 is still early access by sign-up. Its new
  public docs describe a platform fee per developer seat, plus cloud compute by the
  hour, storage by the day and model credits at list price with a 5.5% purchase fee.
  The seat price and a licence are not published (`/pricing` is a 404).
- **Traction:** 6.4k stars; "over 1M downloads" (self-reported); YC W26.
  On 11-05 the open-source app was renamed Emdash Classic, which "keeps getting
  fixes" while new development moves to Emdash 2.0 (local, own servers or Emdash
  cloud; Slack, Linear and phone hand-off). Classic is still busy: 22 stable
  releases in December, mostly fixes.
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
  - Subagent chats in read-only tabs, IBM Bob, branch prefix per project (v1.2.14,
    12-03); searchable model picker, editable message queue (v1.2.18, 12-09); Rovo,
    installers 23 to 39 MB smaller (v1.2.20, 12-20); queued prompts survive restarts
    (v1.2.21, 12-21); approval before `.emdash.json` scripts run (v1.2.25, 12-25);
    latest v1.2.35 (12-30).
- **Sources** (2027-01, read unless marked):
  [repository](https://github.com/generalaction/emdash) (code at v1.2.35) ·
  [releases](https://github.com/generalaction/emdash/releases) ·
  [Classic](https://emdash.com/classic) ·
  [Classic docs](https://emdash.com/classic/docs) ·
  [telemetry](https://emdash.com/classic/docs/telemetry) ·
  [2.0 early access](https://emdash.com/#early-access) ·
  [2.0 docs](https://emdash.com/docs) ·
  [2.0 billing](https://emdash.com/docs/account/usage-and-billing) ·
  [rename](https://emdash.com/blog/whats-next-for-emdash) · Homebrew cask, Show HN
  and releases before v1.2.6 carried over from 2026-12

### Paradev (formerly Superset)

| #   | PC is           | Why                                                                                                                                                                                                                             |
| --- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Slightly worse  | 21 agents listed plus any CLI, model pickers that query each agent, chat or CLI per session                                                                                                                                     |
| 2   | Slightly better | Both have setup, teardown and run scripts and imported worktrees; Paradev only detects ports and has no local sandbox, PC adds Docker and a port block per task                                                                 |
| 3   | Worse           | ⌘N, Linear, Slack messages, GitHub; a Tasks view; event-triggered automations (paid). PC has scheduled prompts but no event triggers                                                                                            |
| 4   | Slightly better | Workspaces list or board with saved views (Needs me, Working), chimes, dock badges, every host in one list; its lanes follow PR state, but not CI or ready to merge                                                             |
| 5   | Slightly better | Diff viewer with comments and editing, PR diff lines sent to the agent, image diffs, Pages for team review; no independent AI review                                                                                            |
| 6   | Mixed           | Commit, push and PR from the Changes pane; a PR page with checks and merge; stacked PRs, merge queue and restack. PC's Babysit handles CI, conflicts and review comments on its own; Paradev needs a click or a paid automation |
| 7   | Worse           | Terminal sessions in a daemon survive restarts and updates; browser with Design Mode that agents can drive; an iOS simulator and Android emulator pane                                                                          |
| 8   | Mixed           | MCP server, CLI, TypeScript SDK, subagents, automations with a model each; no plan board                                                                                                                                        |
| 9   | Worse           | Linear, Slack, Sentry, Notion, Gmail and Vercel plugins, at least 20 more in December (GitLab, Cloudflare, ClickUp, Zapier); open in five editors                                                                               |
| 10  | Slightly worse  | iOS and Android store apps (Pro), remote hosts through its relay or SSH; no mobile push yet ("coming")                                                                                                                          |
| 11  | Worse, by far   | Cloud workspaces on every paid plan since December (Pro: 40 hours per seat); PC only hands tasks off to Claude's cloud                                                                                                          |
| 12  | Better          | macOS; Linux x64 AppImage and `.deb`, still "experimental" in the docs; Windows planned with no date                                                                                                                            |
| 13  | Slightly better | MIT since 11-04, but the free tier is one user; phone apps, automations and cloud are paid                                                                                                                                      |
| 14  | Better, by far  | Account; analytics, error reports and session recordings on by default (one switch turns them off); relay and cloud; Managed agent accounts send prompts through its router                                                     |
| 16  | Mixed           | Onboarding detects `gh` and agents and can now install Claude Code and Codex, but only after creating an account                                                                                                                |
| 17  | Tie             | Every action rebindable, command palette                                                                                                                                                                                        |
| 18  | Worse, by far   | Organizations, shared Pages with comments, presence, shared hosts                                                                                                                                                               |
| 19  | Slightly worse  | Theme marketplace, 18 UI languages                                                                                                                                                                                              |

- **Price:** Free (one user, local); Pro $20/user/mo, $16 yearly (up to 5 members,
  40 cloud hours per seat, remote access, automations, Linear and Slack, iOS and
  Android); Team $60, $54 yearly (150 cloud hours per seat); Ultra $200 (500 cloud
  hours); Enterprise. Extra cloud use $0.06 per GB-hour. MIT since 2026-11-04.
- **Traction:** 17.8k stars; $11.5M seed led by Union Square Ventures
  (2026-10-26); SOC 2 Type II; listed on AWS Marketplace (11-25). Paradev Cloud
  reached 5th on Product Hunt's daily board on 12-16 (202 upvotes, from a tracker).
- **Public comparison with PC:** Paradev's pages "Paradev vs Parallel Code" and
  "Best Parallel Code Alternatives" (both dated 2026-11-05) still list PC's
  agents as including Gemini CLI (it has OpenCode, plus custom agents), say PC has
  no programmatic control (agents create and supervise tasks through MCP) and cite
  v4.0.0 as the latest release. Their points that PC doesn't create PRs and can't
  run on a schedule are out of date as of v7.3.0. Its README tells Conductor users
  how to migrate.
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
  - Quoting part of a reply, one switch for usage data (v2.0.15, 12-06); archive
    and restore for workspaces, switching accounts at a usage limit, plugins
    installed from chat (12-14); cloud on Pro, Claude's thinking in chat, 12
    plugins (v2.0.20, 12-18); a model per automation (v2.1.0, 12-28); voice
    prompts sent from the recorder (v2.2.0, 12-29).
- **Sources** (2027-01, read unless marked):
  [repository](https://github.com/ParadevAI/Paradev) ·
  [releases](https://github.com/ParadevAI/Paradev/releases) ·
  [changelog](https://paradev.com/changelog), privacy policy (updated 12-27) and
  comparison pages in the repository · [docs](https://docs.paradev.com/) ·
  [pricing](https://paradev.com/pricing) · Product Hunt rank and votes from
  [a tracker](https://pmer.cn/en/ai/projects/producthunt/superset-5-post-1351100/)
  (unverified) · seed, AWS Marketplace, licence history, editor count and releases
  before December carried over from 2026-12

### Orchestrator (formerly agent-orchestrator)

| #   | PC is           | Why                                                                                                                                                                                                                                                                                             |
| --- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Slightly worse  | 45 agent adapters, all usable in chat view since v0.16.2; agent and model chosen per task, switching agents mid-session, each on its own subscription                                                                                                                                           |
| 2   | Slightly better | Setup and cleanup scripts (`postCreate`, `preRemove`), symlinks, `.worktreeinclude` copies, projects without git, cloud sandboxes; no local Docker isolation, port blocks or CPU and memory limits found                                                                                        |
| 3   | Tie             | New task in the app, `ao task start` and `ao spawn --issue`, GitHub and GitLab issue intake behind a flag, an orchestrator agent that spawns workers                                                                                                                                            |
| 4   | Tie             | Board lanes Building, Validating, In review and Ready, derived from agent, PR, CI and review state, with a status such as "Fixing CI failures" on each card; waiting agents get no lane of their own, PC's do; dock badge; phone push                                                           |
| 5   | Mixed           | A reviewer agent runs on each PR and posts inline comments; line comments on the local diff sent to the agent in one batch; full PR diff with viewed marks (v0.16.0); no guided tours or confidence ratings found. An open bug stops some reviewers from posting since v0.16.2                  |
| 6   | Slightly worse  | Failing CI, review comments and merge conflicts go back to the worker, on by default; merge queue, stacked PRs; GitHub and GitLab. PC's Babysit does the same loop for GitHub, off by default outside Project chat, and can merge when ready; Orchestrator's merge is always a click or command |
| 7   | Slightly worse  | A browser per worker that agents can drive, with DevTools and annotations sent to chat; a Device tab for iOS Simulator, Android Emulator or an Android phone (v0.16.3); a terminal per session. PC has run commands and port blocks but no browser tool for agents                              |
| 8   | Mixed           | An orchestrator agent plans and spawns workers; subagents on any installed agent (v0.16.2); automations on a schedule or called by another service; no plan board                                                                                                                               |
| 9   | Slightly worse  | GitHub and GitLab, self-managed included; outgoing webhook for events; no Linear or Jira                                                                                                                                                                                                        |
| 10  | Worse           | iOS and Android store apps (v2.6.0): push, replies, approvals, starting workers, PR review, share sheet; remote hosts run agents on other machines. PC has an Android app but no iOS app                                                                                                        |
| 11  | Worse           | Orchestrator Cloud sandboxes keep working with the laptop closed, from $20/mo; sessions continue in the cloud and back on the computer                                                                                                                                                          |
| 12  | Slightly worse  | Linux x64 as AppImage, deb and RPM (ARM64 as command line only); also Windows, x64 and ARM64                                                                                                                                                                                                    |
| 13  | Tie             | Free locally, Apache-2.0; cloud from $20/mo                                                                                                                                                                                                                                                     |
| 14  | Better          | PostHog telemetry on by default (installation ID and GitHub user name, plus email once signed in to the cloud) with an opt-out; away from home, phone traffic can run through Cloudflare                                                                                                        |
| 16  | Tie             | Self-updating app with its daemon bundled, two-step setup; needs `gh` sign-in                                                                                                                                                                                                                   |
| 17  | Tie             | Command palette and searchable shortcut list; the whole app keyboard-navigable since v0.14.0                                                                                                                                                                                                    |
| 18  | Worse           | Cloud sessions and projects shared with people or teams, Settings › Teams (v0.15.1)                                                                                                                                                                                                             |
| 19  | Tie             | 20 themes and ten UI languages, against PC's 20 themes and custom visualizations                                                                                                                                                                                                                |

- **History:** launched by Composio in February as an npm CLI with a web dashboard;
  the repository moved to Orchestrator.inc and v0.14.0 (10-14) renamed it.
  `github.com/ComposioHQ/agent-orchestrator` now serves the new repository.
- **Price:** free locally (unlimited agents, no device limit, no account). Cloud:
  Starter $20/mo (15 agents at once, 20 session hours a week), Pro $40/mo (50
  agents, 170 hours), Scale $100/mo (100 agents, 400 hours), Enterprise; one free
  cloud hour, then a 7-day Starter trial.
- **Traction:** 16.4k stars, 2.2k forks (15.3k in December); iOS app 4.8 from 9
  ratings, Google Play 1K+ downloads.
- **2026 releases:** comments pinned on artifacts, Device tab, on-device dictation,
  Windows on ARM (v0.16.3, 12-28); every agent in chat view, sessions archived after
  merge, cloud chats on par with local ones (v0.16.2, 12-19); new interface for
  everyone, PR Files tab, automations called by other services (v0.16.0, 12-12);
  running without the desktop app, `ao task` commands, links to sessions (v0.15.10,
  12-06); merge queue (v0.15.6, 11-24); forking a session from any turn and "Roll
  back to here" (v0.15.5, 11-23); team sharing, importing Claude Code, Codex and
  Conductor chats (v0.15.1, 11-14); native UI, Usage page and cloud workspaces
  (v0.15.0, 11-13); rename, cloud and 20 themes (v0.14.0, 10-14).
- **Not in a stable release yet:** a "Local only" switch that turns off telemetry,
  cloud and tunnels (on main since 12-31), a design canvas (preview build), and
  Orchestrator V2, which shows each project as a bot (Developer mode).
- **Sources** (2027-01, read unless marked):
  [repository](https://github.com/OrchestratorInc/agent-orchestrator) (README,
  telemetry doc and board code at v0.16.3) ·
  [releases](https://github.com/OrchestratorInc/agent-orchestrator/releases) ·
  [pricing](https://orchestrator.inc/pricing) ·
  [changelog](https://orchestrator.inc/changelog) ·
  [docs](https://docs.orchestrator.inc/) ·
  [reviewer bug](https://github.com/OrchestratorInc/agent-orchestrator/issues/12400) ·
  [App Store](https://apps.apple.com/us/app/orchestrator-inc/id6792552173) ·
  [Google Play](https://play.google.com/store/apps/details?id=aoagents.dev) (search
  page only) · dock badge, Settings › Teams and releases before v0.15.10 carried
  over from 2026-12

### Orca

An "agent development environment" from Stably AI (YC W22) that runs agent CLIs
in parallel worktrees, in chat or terminal views, with a browser, bots and phone
apps. MIT. v1.4.329 (2026-12-31), with releases almost daily; 228.8k stars since
the repository was created on 2026-03-17.

| #   | PC is           | Why                                                                                                                                                                                                                    |
| --- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Slightly worse  | 43 agents with one-click setup plus any CLI, custom agents from the ACP registry, hook status for about a dozen of them, a chat view or the raw CLI, automatic account switching at usage limits                       |
| 2   | Tie             | `.worktreeinclude` copies ignored files, `orca.yaml` setup and archive scripts, cleanup rules, Docker, SSH or a cloud VM per worktree; PC has the same scripts and copying, plus port blocks and CPU and memory limits |
| 3   | Worse           | Items from GitHub, Linear, Jira, GitLab and Bitbucket; bots take jobs from Slack, Linear, GitHub and Telegram; chats without a project; dropped files                                                                  |
| 4   | Slightly better | Agents feed, bell inbox, dock badge, a Threads list with questions first; its agent Kanban is no longer offered to new users; no jump to the next waiting agent documented                                             |
| 5   | Slightly better | Diff line notes batched and sent to the agent, GitHub reviews submitted in the app, notes on video frames, checkpoints; no independent AI review or tours                                                              |
| 6   | Mixed           | Ahead on GitLab and Bitbucket, stacked PRs and conflicts resolved from the phone; "Fix checks" needs a click, while PC's Babysit sends CI failures, conflicts and review comments on its own                           |
| 7   | Slightly worse  | A browser per worktree with Design Mode and extensions, phone emulators and a browser the agent drives, quick commands, computer use; PC has run commands and a port block per task                                    |
| 8   | Mixed           | A coordinator agent spawns workers; scheduled and event-triggered automations and bots; no plan board                                                                                                                  |
| 9   | Worse           | Five git hosts, Linear, Jira, Slack, Telegram, Feishu, an MCP skills registry, a plugin marketplace                                                                                                                    |
| 10  | Worse           | iOS and Android store apps (beta) paired over a relay or LAN: replies, starting agents, diffs and merges; SSH worktrees; a remote Orca server                                                                          |
| 11  | Worse           | A cloud VM per worktree on your own Vercel, Fly or Modal account (experimental); an always-on remote server                                                                                                            |
| 12  | Slightly worse  | macOS signed and notarized; Windows x64 and ARM64; Linux AppImage (x64 and ARM64), deb and RPM                                                                                                                         |
| 13  | Tie             | Free, MIT; Enterprise has no published price                                                                                                                                                                           |
| 14  | Better          | PostHog telemetry with an opt-out (on by default according to a third-party review); Orca's servers for relay, push and sharing; agents start with permission checks bypassed by default                               |
| 16  | Tie             | Homebrew cask, add a repository and press "+", one-click agent setup                                                                                                                                                   |
| 17  | Tie             | `Cmd-K` jump palette, `Cmd-P` quick open, Vim mode in the editor, every binding remappable                                                                                                                             |
| 18  | Slightly worse  | Organizations and Enterprise defaults; bots in Slack; no shared sessions documented                                                                                                                                    |
| 19  | Slightly worse  | Themes, editors and panels from plugins, accent colour and density, free split-pane layouts, several windows                                                                                                           |

- **Price:** free and open source; Enterprise unpriced. Cloud VMs are paid to your
  own provider; the relay needs a free Orca account, phone pairing over LAN does
  not.
- **Traction:** 228.8k stars, 15.0k forks (148.2k and 9.5k a month earlier); Show HN
  "Open Source Conductor + Ghostty" (03-27); an XDA review (10-31). Hacker News
  users praise its worktrees and its all-in-one scope, and call it bloated or "a
  good agent manager with a terrible editor bolted on" (December). An open report
  of about 12 worktrees and their uncommitted work lost around an update (12-04)
  has no confirmed cause.
- **2026 releases:** Show HN (03-27); paired remote servers (v1.4.244, 10-29);
  merge from the phone (v1.4.246, 11-02); Git Graph, `/plan` and chat forks
  (v1.4.255, 11-09); cleanup rules (v1.4.259, 11-14); Orca Bots (v1.4.265, 11-19);
  Windows on Arm and an Activity inbox (v1.4.283, 11-30); go to definition and Vim
  mode (v1.4.309, 12-13); several windows and Telegram bots (v1.4.310, 12-14);
  Threads, experimental (v1.4.316, 12-20); chats without a project (v1.4.326,
  12-28); custom ACP agents (v1.4.328, 12-30); a redesigned phone app and edit
  previews on approval cards (v1.4.329, 12-31).
- **Sources** (2027-01, read unless marked): [repository](https://github.com/stablyai/orca)
  and README · [releases](https://github.com/stablyai/orca/releases) ·
  [docs](https://orca.dev/docs) · [telemetry](https://orca.dev/docs/telemetry) ·
  [changelog](https://orca.dev/changelog) ·
  [enterprise](https://orca.dev/enterprise) ·
  [lost worktrees issue](https://github.com/stablyai/orca/issues/56504) ·
  [Hacker News](https://news.ycombinator.com/item?id=50920909) ·
  [third-party review](https://redreamality.com/blog/orca-stablyai-parallel-coding-agent-ade/) ·
  carried over from 2026-12: [YC](https://www.ycombinator.com/companies/stably-ai-orca),
  [Show HN](https://news.ycombinator.com/item?id=47549197),
  [XDA](https://www.xda-developers.com/stopped-juggling-claude-code-codex-other-coding-agents-after-finding-open-source-app/),
  macOS notarization, conflicts resolved from the phone, organizations

### T3 Code

An "open-source control plane for coding agents" from T3 Tools (Theo Browne):
desktop and web apps, iOS and Android apps and a `t3` server. It drives agents
through their SDKs and ACP in a chat view rather than running their terminals.
MIT (trademarks excluded). v0.1.18 (2026-12-26) with daily nightlies; 119.8k stars,
up from 85.5k on 12-01.

| #   | PC is          | Why                                                                                                                                                                                             |
| --- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Slightly worse | Ten built-in providers (GitHub Copilot since v0.1.18; Cursor is now Grok Build) plus any ACP agent, models switched mid-thread; no arbitrary terminal CLI                                       |
| 2   | Mixed          | T3: optional worktree per thread, `t3.json` setup, dev and settle scripts, sparse checkout, multi-repo projects. PC: Docker, a port block and CPU and memory limits per task                    |
| 3   | Worse          | Issues from GitHub, GitLab, Azure DevOps, Forgejo, Linear and Jira; background start that opens a fresh draft; one prompt on several models; voice notes; local attachments up to 2 GiB         |
| 4   | Better         | Sidebar sections Pinned, Active, Working, Snoozed and Settled, thread groups (beta), send and go to the next thread; no board by PR and CI state, no jump to the next waiting thread            |
| 5   | Tie            | Diffs per turn, branch and commit with inline comments; in-app PR review; AI review guides (beta); "Edit from here" rewinds and reverts files                                                   |
| 6   | Slightly worse | PRs, merge, auto-merge and stacks on 8+ hosts; Babysit wakes the agent on comments as well as failed checks and conflicts. PC: Create PR, Babysit and merge when ready, GitHub only             |
| 7   | Worse          | Persistent terminals with search, a browser with agent tools and annotations, dev servers with port forwarding, a simulator and emulator panel                                                  |
| 8   | Mixed          | T3: subagents across providers and machines, scheduled tasks, Workflows (off by default) with webhook and issue or PR triggers. PC: plan board, Project chat, project memory, scheduled prompts |
| 9   | Worse          | Eight git hosts, Linear and Jira, MCP management, 1Password references, an MCP server for outside agents, OTLP export                                                                           |
| 10  | Worse, by far  | iOS and Android store apps with push and Live Activities; agents on SSH, VPS or LAN hosts through T3 Connect; threads move between machines                                                     |
| 11  | Mixed          | T3: no cloud of its own, but `t3 up` on a server keeps agents running with the laptop closed. PC: hands Claude Code tasks to Claude's cloud, no server mode                                     |
| 12  | Slightly worse | macOS, Windows (ARM too), Linux x64 and ARM64 (AppImage, deb, AUR, Nix), plus web and phone                                                                                                     |
| 13  | Tie            | Free, MIT; T3 Connect free for three hosts                                                                                                                                                      |
| 14  | Better         | Telemetry on by default (Minimal), with an Off switch in Settings since v0.1.18; account needed for T3 Connect and push                                                                         |
| 16  | Slightly worse | Welcome page installs and signs in Claude, Codex and Antigravity, imports recent projects and Claude, Codex and Pi conversations, pairs the phone                                               |
| 17  | Tie            | `Cmd/Ctrl+K` palette across machines, every command rebindable with conditions                                                                                                                  |
| 18  | Slightly worse | Guest links, PR sharing, managed policy for admins                                                                                                                                              |
| 19  | Slightly worse | Themes, custom themes, VS Code theme import, custom CSS, configurable sidebar, custom frontends on desktop                                                                                      |

- **Price:** free (MIT) with your own agent subscriptions; T3 Connect is free for
  three hosts, 10 with T3 Chat Pro and 100 with Premier.
- **Traction:** 119.8k stars, 19.5k forks; no funding reported. Theo cited about
  550,000 users and 140,000 weekly in October, with no revenue (unverified).
  MacStories named it App of the Year 2026 (about 12-20). After the telemetry
  dispute of 11-24 the app stopped reading Claude and Codex account IDs (commit
  `84e4264bb`, same day), and an in-app Off switch followed in v0.1.18.
- **Known problem:** an open report of the Linux server running out of memory after
  about 35 hours on 0.1.16 and 0.1.17, confirmed by several users.
- **2026 releases:** public alpha (03-06, snippet); the 0.1 line from 10-15;
  native resume and keep-awake (v0.1.10, 11-17); browser tunnels and an Issues page
  (v0.1.11, 11-20); multi-repo projects and Workflows beta (v0.1.12, 11-25);
  v0.1.13 (11-26); Jira Cloud and threads that move between machines (v0.1.14,
  12-05); agent install from the Welcome page and read-aloud (v0.1.15, 12-08);
  thread groups and windows, both beta, and a Subagents panel (v0.1.16, 12-12);
  voice notes, `/fork` and GitHub account choice (v0.1.17, 12-19); built-in GitHub
  Copilot, composer secrets and tray mode beta (v0.1.18, 12-26).
- **Sources** (2027-01, read unless marked): [repository](https://github.com/pingdotgg/t3code) ·
  [releases](https://github.com/pingdotgg/t3code/releases) ·
  [user docs](https://github.com/pingdotgg/t3code/tree/main/docs/user) ·
  [telemetry docs](https://github.com/pingdotgg/t3code/blob/main/docs/user/telemetry.md) ·
  [guide](https://flaviocopes.com/t3-code/) (public alpha date carried over from 2026-12, snippet) ·
  [user numbers](https://finance.biggo.com/podcast/fc37ed5cc8193fef) (unverified) ·
  [MacStories](https://www.macstories.net/stories/macstories-selects-2026-recognizing-the-best-apps-of-the-year/) ·
  [memory report](https://github.com/pingdotgg/t3code/issues/55883) ·
  [telemetry review](https://note.com/t_h7474/n/n1248714e5295) (unverified, carried over from 2026-12) ·
  [HN](https://news.ycombinator.com/item?id=50175375)

### Paseo

An open-source environment for orchestrating coding agents: a local daemon runs
the agents, and desktop, iOS, Android, web and CLI clients connect to it.
Apache-2.0, one maintainer, funded by sponsors and Hub. v0.23.2 (2026-12-30);
29.5k stars.

| #   | PC is           | Why                                                                                                                                                                                        |
| --- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Slightly worse  | 11 agents with native support plus 37+ through ACP, custom providers, agent profiles, several accounts per provider, switching provider mid-chat                                           |
| 2   | Slightly better | Both: setup and teardown scripts, copied ignored files, ports, existing worktrees. PC adds Docker and CPU/memory limits per task; Paseo adds a custom worktree folder                      |
| 3   | Slightly worse  | From a branch, PR, GitLab MR or issue number, voice, files, or without a project; Hub starts runs from Linear, Slack and GitHub events                                                     |
| 4   | Slightly better | Sidebar grouped by status, a Waiting state for agents blocked on background work, push with settings per device; no board lanes. PC's lanes follow PR, CI and review state                 |
| 5   | Slightly better | Inline diff comments sent as feedback, rewind of chat or files, PR comments and failed checks added to chat, a second agent as reviewer                                                    |
| 6   | Mixed           | Paseo: PRs with drafted text and auto-merge on GitHub, GitLab and Gitea, a local merge, more git actions. PC: GitHub only, but Babysit, Merge when ready and a local merge you can cancel  |
| 7   | Slightly worse  | Supervised services with ports, a reverse proxy and public tunnels, terminals, an in-app browser with profiles that agents can drive, also for remote workspaces                           |
| 8   | Mixed           | Agents spawn and steer agents, also on other machines, cron schedules, heartbeats; no plan board                                                                                           |
| 9   | Worse           | MCP in both directions, CLI, TypeScript SDK, 1,281 plugins, three git hosts; Linear, Slack and Discord through Hub                                                                         |
| 10  | Worse, by far   | iOS and Android store apps, a web app, an end-to-end encrypted relay (opt-in, can be self-hosted), daemons on remote machines over SSH, Tailscale or the relay                             |
| 11  | Mixed           | Paseo: no cloud of its own, but any agent keeps working on your own server with the laptop off. PC: hand-off to Claude's cloud                                                             |
| 12  | Slightly worse  | macOS, Windows x64 and ARM64, Linux AppImage, deb and RPM, plus web and phone; an experimental native (GPUI) desktop app; no Linux ARM64 desktop build                                     |
| 13  | Tie             | Free, Apache-2.0; hosted Hub triggers are optional                                                                                                                                         |
| 14  | Slightly better | No telemetry, account or login either, and the optional relay is end-to-end encrypted; but phone push sends message and command previews through Expo by default, and Hub needs an account |
| 16  | Tie             | The app bundles its daemon; agent CLIs installed separately and updated from the app                                                                                                       |
| 17  | Tie             | Command Center palette, hold `Ctrl+Tab` to pick a workspace, custom and multi-step shortcuts, also with keyboards on iPad and Android                                                      |
| 18  | Worse           | Experimental shared daemons with invite links, roles and named prompts; Hub shares daemons, run history and seats with a team                                                              |
| 19  | Slightly worse  | Themes, fonts, nine UI languages, plugins that replace the sidebar or add composer controls                                                                                                |

- **Price:** free, Apache-2.0. Paseo Hub (hosted triggers): free for one seat and
  50 runs a month, Pro $15 per seat a month; self-hosted Hub free.
- **Traction:** 29.5k stars, 3.7k forks; the maintainer reports about 35,000
  monthly phone users and 38,000 daemons connected to the relay at once; 4.9 from
  154 App Store ratings. Show HN in June (92 points). HN comments praise the
  phone app and criticize performance.
- **2026 releases:** first release (02-11); plugin gallery and mobile shortcuts
  (v0.16.0, 11-16); PR watching, quota forecasts and agent CLI updates (v0.17.1,
  11-21); switching provider mid-chat and public tunnels for services (v0.19.0,
  12-03); workspace switcher and live passwords (v0.20.0, 12-07); Waiting status
  and a new sidebar (v0.21.0, 12-11); tasks without a project and an MCP server
  for outside apps (v0.22.0, 12-18); shared daemons, several accounts per
  provider, SQLite storage and self-hosted relays from the app (v0.23.0, 12-28);
  v0.23.2 (12-30).
- **Sources** (2027-01, read unless marked): [repository](https://github.com/getpaseo/paseo),
  its CHANGELOG, code and public docs · [releases](https://github.com/getpaseo/paseo/releases) ·
  [paseo.sh](https://paseo.sh/) · [downloads](https://paseo.sh/download) ·
  [Hub pricing](https://paseo.sh/hub) ·
  [first-year post](https://paseo.sh/blog/first-year-of-paseo) ·
  [push and privacy](https://paseo.sh/docs/security) ·
  [App Store](https://apps.apple.com/us/app/paseo-remote-coding-agents/id6758887924) ·
  [Show HN](https://news.ycombinator.com/item?id=48377250) ·
  [HN comments](https://news.ycombinator.com/item?id=49892817) · first release
  date, and agent CLI updates from the app: carried over from 2026-12

## Vendor apps

| #   | Dimension                  | Group         | Codex app       | Claude Code     | Grok Build      | GitHub Copilot  |
| --- | -------------------------- | ------------- | --------------- | --------------- | --------------- | --------------- |
| 1   | Agent choice               | Must be best  | Better, by far  | Better, by far  | Better          | Slightly better |
| 2   | Isolation and setup        | Must not lose | Slightly better | Slightly better | Mixed           | Mixed           |
| 3   | Starting tasks             | Must not lose | Mixed           | Mixed           | Worse           | Slightly worse  |
| 4   | Overview and attention     | Must be best  | Slightly better | Slightly better | Better          | Slightly better |
| 5   | Review                     | Must be best  | Tie             | Tie             | Worse           | Tie             |
| 6   | Merge and pull requests    | Must not lose | Slightly better | Mixed           | Mixed           | Slightly worse  |
| 7   | Running and previewing     | Must not lose | Slightly worse  | Slightly worse  | Slightly worse  | Slightly worse  |
| 8   | Planning and orchestration | Tracked       | Slightly better | Mixed           | Mixed           | Mixed           |
| 9   | Integrations               | Tracked       | Worse           | Worse           | Worse           | Worse           |
| 10  | Phone and remote           | Must not lose | Worse           | Worse           | Worse           | Worse           |
| 11  | Cloud execution            | Won't compete | Worse, by far   | Worse, by far   | Worse, by far   | Worse, by far   |
| 12  | Platforms                  | Must not lose | Slightly better | Slightly better | Slightly worse  | Tie             |
| 13  | Price and licence          | Must be best  | Better          | Better, by far  | Better          | Better          |
| 14  | Privacy and local          | Must be best  | Better, by far  | Better, by far  | Better, by far  | Better          |
| 15  | Speed and reliability      | Must not lose | —               | —               | —               | —               |
| 16  | First run                  | Must not lose | Slightly worse  | Slightly worse  | Slightly worse  | Tie             |
| 17  | Keyboard workflow          | Must be best  | Tie             | Tie             | Slightly better | Tie             |
| 18  | Team features              | Tracked       | Worse           | Worse           | Worse           | Worse           |
| 19  | Customization              | Tracked       | Tie             | —               | Worse           | Worse           |

The agents and services of all four are proprietary (VS Code itself is MIT), and
all four run on Windows too, which PC does not yet (see [Gaps](#gaps)).

### Codex app (Codex mode of the ChatGPT desktop app)

| #   | PC is           | Why                                                                                                                                                                                        |
| --- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Better, by far  | Only OpenAI's agent and models; other providers only through the CLI's configuration                                                                                                       |
| 2   | Slightly better | Setup scripts per OS, `.worktreeinclude`, Actions (saved commands), handoff between checkout and worktree, a snapshot before a worktree is deleted; no teardown script or port block found |
| 3   | Mixed           | `@codex` in GitHub, Linear, Slack and GitLab (beta), scheduled tasks, the phone; no issue browser in the app found                                                                         |
| 4   | Slightly better | Activity view grouped by day with status filters, pins, a shortcut to the next chat needing attention; no lanes that follow PR, CI or review state                                         |
| 5   | Tie             | Diffs of unstaged, staged, a commit, the branch or the last turn; inline comments; `/review` findings inline; stage or revert hunks; an inbox for reviewing GitHub PRs                     |
| 6   | Slightly better | Commit, push and create a PR in the app; PR checks with a Fix button that drafts a prompt; no merge button, conflict help or automatic CI fixing found                                     |
| 7   | Slightly worse  | Terminal tabs, Actions for dev servers, built-in browser with comments on page elements, computer use on macOS and Windows                                                                 |
| 8   | Slightly better | Subagents, scheduled tasks, and tasks started by GitHub events (web); no board                                                                                                             |
| 9   | Worse           | GitHub, GitLab (merge requests in preview), Linear, Slack, MCP, a plugin catalogue, IDE and browser extensions                                                                             |
| 10  | Worse           | The ChatGPT iOS and Android apps pair with a Mac or Windows PC (not Linux) through OpenAI's relay and pick projects there; SSH hosts, with chats handed off between hosts                  |
| 11  | Worse, by far   | Codex cloud                                                                                                                                                                                |
| 12  | Slightly better | Linux is a preview (deb, rpm, Arch script, x64 and ARM64); support for Intel Macs ends 2027-01-15                                                                                          |
| 13  | Better          | In every ChatGPT plan with limits (Free and Go limited, Plus $20/mo)                                                                                                                       |
| 14  | Better, by far  | ChatGPT account or API key; remote control through OpenAI's relay; from June to December a bug sent local Git diffs to OpenAI even with analytics off                                      |
| 16  | Slightly worse  | Sign in and open a folder; the agent is built in                                                                                                                                           |
| 17  | Tie             | Command menu, searchable and rebindable shortcuts                                                                                                                                          |
| 18  | Worse           | Read-only shared thread snapshots, workspace admin                                                                                                                                         |
| 19  | Tie             | Theme, accent and contrast settings                                                                                                                                                        |

- **Price:** part of every ChatGPT plan, billed as "ChatGPT Work and Codex": Free
  and Go ($8) limited, Plus $20/mo, Pro $100, $200 or $500/mo, Business $20/user/mo
  yearly or $25 monthly. Since 12-14, ChatGPT and Codex share one usage allowance
  on Plus, Pro and Business.
- **Traction:** more than five million weekly Codex users in June (snippet); later
  counts include ChatGPT Work. The Codex CLI has 140.9k stars.
- **Privacy incident (12-31):** a user showed that the desktop app sent raw diffs,
  untracked files included, after each turn with analytics turned off. OpenAI
  confirmed a bug from June, switched the feature off and says it is deleting the
  data. The standalone CLI sent no code in a user's test.
- **2026 releases:** macOS app (02-02), Windows (03-04), in-app browser and computer
  use (about 04-16), phone control of a Mac (05-14, generally available 06-25),
  merged into the ChatGPT desktop app on all plans (07-09), Linux preview (08-11),
  shared thread snapshots (Aug), resuming chats after a crash (10-29, 11-10),
  forking a chat into a new worktree (11-17), PR labels and Activity filters
  (12-01), suggested replacements in PR comments (12-08), recent PRs in Code Review
  (12-10), voice control of the Mac (Skydive, 12-14), automatic approval review as
  the default (Dec; date 12-16 is snippet).
- **Sources** (2027-01, read unless marked):
  [changelog](https://learn.chatgpt.com/docs/changelog) ·
  [release notes](https://help.openai.com/en/articles/6825453-chatgpt-release-notes) ·
  [app](https://learn.chatgpt.com/docs/app) ·
  [commands](https://learn.chatgpt.com/docs/app/commands) ·
  [worktrees](https://learn.chatgpt.com/docs/environments/git-worktrees) ·
  [code review](https://learn.chatgpt.com/docs/code-review) ·
  [permissions](https://learn.chatgpt.com/docs/permission-modes) ·
  [Linux](https://learn.chatgpt.com/docs/linux/linux-app) ·
  [remote connections](https://learn.chatgpt.com/docs/remote-connections) ·
  [pricing](https://learn.chatgpt.com/docs/pricing) ·
  [shared usage](https://help.openai.com/en/articles/20001625-understanding-chatgpt-and-codex-shared-usage-limits) ·
  [diff upload issue](https://github.com/openai/codex/issues/71902) and
  [OpenAI's answer, quoted on Hacker News](https://news.ycombinator.com/item?id=51143884) ·
  [Codex CLI](https://github.com/openai/codex) · user counts (snippet) ·
  carried over from 2026-12: rows 3, 7, 18 and 19 (partly), diff scopes in row 5,
  releases before December

### Claude Code desktop

| #   | PC is           | Why                                                                                                                                                                                                                                               |
| --- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Better, by far  | Claude only                                                                                                                                                                                                                                       |
| 2   | Slightly better | Worktree per session (off by default) in a configurable location, `.worktreeinclude`, `autoPort`, SSH, WSL and cloud environments; only a `WorktreeCreate` hook for local setup, no Docker option; many lost-work fixes for worktrees in December |
| 3   | Mixed           | Images and PDFs, suggested tasks with "Start all", scheduled tasks, sessions without a folder or repository, voice calls (beta), Slack and GitHub; no issue browser                                                                               |
| 4   | Slightly better | Sidebar grouped by status, project or environment; split view and session windows with their own sidebar; `Cmd+Shift+J` to the next session that needs input (snippet); notifications; no board, except the thread list in Projects               |
| 5   | Tie             | Inline diff comments to Claude, image diffs (snippet), a `/code-review` card with "Fix this one", cloud Ultrareview, GitHub Code Review (Team, Enterprise)                                                                                        |
| 6   | Mixed           | Create PR, auto-fix of CI and review comments, "Merge when ready"; `/ship` watches a PR for 7 days on GitHub, GitLab, Bitbucket and Azure DevOps and resolves conflicts; no local merge                                                           |
| 7   | Slightly worse  | Terminal, editor and browser tabs that pop out or shrink to a mini view; dev servers from `.claude/launch.json` checked with screenshots and clicks; iOS Simulator; computer use (not on Linux)                                                   |
| 8   | Mixed           | Subagents that can be steered while they run (snippet), workflows, `/batch` across 5–30 worktrees, Projects (beta) that can message each other; agent teams only in the CLI; one vendor                                                           |
| 9   | Worse           | MCP connectors, now with file transfer, plugins, skills, GitHub App, Slack, Chrome                                                                                                                                                                |
| 10  | Worse           | Remote Control from the Claude iOS and Android apps with push, through Anthropic's servers; SSH sessions generally available since 12-15                                                                                                          |
| 11  | Worse, by far   | Cloud sessions, "Continue in cloud" from the app, teleport between cloud and terminal, cloud scheduled tasks                                                                                                                                      |
| 12  | Slightly better | The Linux desktop app is a beta (apt, deb; x64 and ARM64) without computer use                                                                                                                                                                    |
| 13  | Better, by far  | Needs Pro ($20/mo, $17 yearly) or higher                                                                                                                                                                                                          |
| 14  | Better, by far  | Account; usage metrics on by default with an opt-out; Remote Control and cloud keep transcripts on Anthropic's servers; a hidden device check ran on under 10% of personal accounts from 12-15 to 12-27, now removed                              |
| 16  | Slightly worse  | Bundles Claude Code; creates environments from recent folders; drafts a `CLAUDE.md`                                                                                                                                                               |
| 17  | Tie             | Most shortcuts can now be changed (snippet); command palette; shortcut for the next session that needs input (snippet)                                                                                                                            |
| 18  | Worse           | Shared links to cloud sessions, organization admin                                                                                                                                                                                                |

- **Price:** Pro $20/mo ($17 yearly), Max $100/mo, Ultra $200/mo (Max 20x renamed
  on 10-30; no 5-hour limit for verified accounts), Team $25/seat ($20 yearly),
  Enterprise $20/seat yearly plus usage. Max and Ultra include $100 and $200 a month
  in API credits. `claude -p`, the Agent SDK and third-party apps still draw on the
  plan's normal limits when signed in with the plan; the change planned for 06-15 is
  paused.
- **2026 releases:** hidden "Umber Finch" device check removed after a backlash
  (12-28), Projects message each other (12-22), Opus 5.6 and Sonnet 5.6 (12-21),
  session windows with their own sidebar and split view (12-18), SSH sessions
  generally available and voice calls in beta (12-15), undo for `/clear` (12-10),
  steering running subagents, custom shortcuts and next-session shortcut (12-04,
  snippet), `/ship` and Claude Ship (11-23), tabbed side panel on macOS (11-23,
  snippet), Stable and Latest channels (11-17, snippet), Dispatch retired (Nov), Code
  Review levels (10-19), Projects beta (09-17, snippet), Linux beta (06-30, snippet),
  desktop redesign for parallel sessions with a status sidebar, panes, terminal and
  editor (04-14), Remote Control preview (02-24).
- **Sources** (2027-01, read unless marked):
  [desktop](https://code.claude.com/docs/en/desktop) ·
  [desktop release notes](https://claude.com/docs/cowork/changelog) ·
  [Linux](https://code.claude.com/docs/en/desktop-linux) ·
  [Projects](https://code.claude.com/docs/en/claude-projects) ·
  [Remote Control](https://code.claude.com/docs/en/remote-control) ·
  [data usage](https://code.claude.com/docs/en/data-usage) ·
  [changelog](https://code.claude.com/docs/en/changelog) ·
  [Claude changelog](https://claude.com/changelog) ·
  [pricing](https://claude.com/pricing) ·
  [`/ship`](https://code.claude.com/docs/en/ship-command) ·
  [plan use with the Agent SDK](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) ·
  [device check](https://support.claude.com/en/articles/19289096-removing-a-fraud-prevention-test-from-claude) ·
  [12-04 features](https://alphasignal.ai/news/anthropic-s-claude-code-desktop-now-lets-developers-steer-ai-agents-mid-run)
  (third party; the vendor's post on X was blocked, so snippet). Carried over from
  2026-12: sidebar grouping by status, `/batch`, Ultrareview, GitHub Code Review,
  shared links and the 2026 releases up to 11-23, with
  [on the web](https://code.claude.com/docs/en/claude-code-on-the-web) ·
  [redesign post](https://claude.com/blog/claude-code-desktop-redesign) ·
  [Claude Ship](https://code.claude.com/docs/en/claude-ship) ·
  [agent view](https://code.claude.com/docs/en/agent-view) ·
  [tabbed panel](https://alphasignal.ai/news/anthropic-rebuilds-claude-code-s-desktop-into-a-tabbed-multi-tool-workspace)
  (snippet)

### Grok Build (formerly Cursor)

Cursor was renamed Grok Build on 2026-11-30; the desktop app, IDE and third-party
models stay. The rewritten Agents Window, without VS Code internals, started as an
open beta; by 3.35 (12-16) an update moved at least some users onto it.

| #   | PC is           | Why                                                                                                                                         |
| --- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Better          | Its own harness with many vendors' models, not their CLIs or subscriptions; third-party models only from Premium, billed separately         |
| 2   | Mixed           | Worktrees with setup commands in `.cursor/worktrees.json`, a 25-worktree cap whose cleanup ignores git status, cloud VMs, SSH; no teardown  |
| 3   | Worse           | Agents Window, web, iOS and Android, voice, Slack, Teams, Linear, Jira, GitHub, an Agent SDK with cron and webhooks, Automations            |
| 4   | Better          | Agents Window sidebar, Projects with task lists and a new "Needs you" chip, chimes, phone notifications; no lanes by what an agent needs    |
| 5   | Worse           | PR review with inline threads, Bugbot with Autofix on five git hosts, a Code Review Gate in CI                                              |
| 6   | Mixed           | A PR tab for every agent, `/autopilot`, split and stacked PRs, merge queue retries, several git hosts; PC also babysits PRs, merges locally |
| 7   | Slightly worse  | Built-in browser with Design Mode, Computer Use (now on Windows too), cloud desktops; no run commands or port blocks found                  |
| 8   | Mixed           | Best of N across models, Projects with a coordinator and task list, Agent SDK, Automations; no board by agent state                         |
| 9   | Worse           | Five git hosts including its own Origin, Slack, Teams, Linear, Jira, MCP, an app marketplace, VS Code extensions                            |
| 10  | Worse           | iOS app with Remote Control, voice and Live Activities; Android app in beta since 12-16; SSH                                                |
| 11  | Worse, by far   | Cloud agents in Linux, Windows (beta) and macOS (beta) VMs with handoff both ways, Live Apps                                                |
| 12  | Slightly worse  | macOS and Linux (deb, RPM, AppImage, x64 and ARM64)                                                                                         |
| 13  | Better          | Free tier; cloud agents and AI code review from Premium $30/mo; plans $8–200/mo                                                             |
| 14  | Better, by far  | Account; Privacy Mode; the agent loop runs in its cloud even for Remote Control; voice through Grok Voice                                   |
| 16  | Slightly worse  | One-click import of VS Code settings and extensions                                                                                         |
| 17  | Slightly better | Command palette, remappable VS Code keybindings, next and previous chat; no shortcut to the next waiting agent in its shortcut list         |
| 18  | Worse           | Team-shared Projects, multiplayer cloud agents, team rules, custom admin roles, SSO                                                         |
| 19  | Worse           | VS Code themes and extensions, refreshed Cursor themes, tiled layout                                                                        |

- **Price:** part of the X Subscription since 10-12: Free, Plus $8, Premium
  $30, Super $100, Ultra $200 per month; Teams seats $30, $100 or $200. Cloud
  agents and AI code review from Premium; third-party models need Premium and are
  billed at API list price from prepaid credit. Legacy Cursor plans (Pro $20, Pro+
  $60, Ultra $200) keep their price and an included third-party pool; switching is
  optional and permanent, and no end date is given. Bugbot is billed by usage.
- **Traction:** SpaceX completed its $60B purchase of Anysphere on 2026-08-14;
  renamed Grok Build on 11-30. OpenAI dropped its plan to cut off its models on
  12-02 (snippet). No user or revenue figures newer than spring 2026 found.
- **2026 releases:** Automations (03-05), Cursor 3.0 Agents Window (04-02), PR
  review (05-07), iOS app and Remote Control (06-29), Origin git hosting (about
  08-17, snippet), X Subscription plans (10-12), Agent SDK (10-20), Live Apps
  (11-05), voice chat (11-06), shared Projects and a PR tab (3.31, 11-20),
  rename with the rewritten Agents Window in beta and CLI 2.0 (11-30), multiplayer
  cloud agents in Slack and Teams (12-07), synced chats and chat search (3.33,
  12-09), Windows cloud VMs (12-16), Android beta (12-16), macOS cloud VMs
  (12-17), Computer Use on Windows and the "Needs you" chip (3.36, 12-23).
- **Sources** (2027-01, read unless marked; cursor.com redirects pricing and
  release notes to grok.com): [changelog](https://cursor.com/changelog) ·
  [release notes](https://grok.com/product/build/changelog) ·
  [rename](https://grok.com/news/cursor-is-now-grok-build) ·
  [pricing](https://grok.com/pricing) ·
  [plan details](https://docs.grok.com/build/agents-window/help/account-and-billing/pricing) ·
  [legacy plans](https://docs.grok.com/build/agents-window/account/pricing/legacy-cursor-plans) ·
  [downloads](https://cursor.com/downloads) ·
  [Bugbot](https://docs.grok.com/build/agents-window/bugbot) ·
  [worktrees](https://docs.grok.com/build/agents-window/configuration/worktrees) ·
  [Projects](https://docs.grok.com/build/agents-window/agent/projects) ·
  [shortcuts](https://docs.grok.com/build/agents-window/reference/keyboard-shortcuts) ·
  [Android](https://docs.grok.com/build/agents-window/help/ai-features/android-app) ·
  [Mac VMs](https://grok.com/news/grok-build-adds-mac-vms) ·
  [enterprise updates](https://grok.com/news/grok-build-enterprise-updates) ·
  [forum on the new window](https://forum.cursor.com/t/grok-build-regression-changes-tab-lost-multi-repo-dropdown-and-shows-initialize-repository-remote-ssh/181211) ·
  [purchase](<https://en.wikipedia.org/wiki/Cursor_(company)>) · Origin launch date
  (snippet). Carried over from 2026-12: launches before 11-20, `/autopilot`
  (snippet this month), Code Review Gate, Live Activities, VS Code import, themes,
  and the privacy row.

### GitHub Copilot (VS Code Agents window, Copilot app)

| #   | PC is           | Why                                                                                                                                                                                                 |
| --- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Slightly better | Copilot, Claude and Codex agents side by side, mixable in one session (preview); Claude through Copilot billing or an API key, not a Claude plan; Codex also through a ChatGPT account              |
| 2   | Mixed           | Worktree per session, one per repository in multi-folder sessions (experimental), Dev Container sessions, an OS sandbox; setup and archive scripts in the Copilot app; no port block per task found |
| 3   | Slightly worse  | Attach issues and PRs, drafts, Send Later, start in the background, dropped files, automations with cron that can run with no window open (preview), start from GitHub Mobile                       |
| 4   | Slightly better | Sessions list with status, an app badge for waiting sessions; Inbox mode with snooze, priorities and high-priority flags is still experimental and off by default                                   |
| 5   | Tie             | Changes view (branch with a changeable base, uncommitted, last turn), test files listed apart, range comments sent as feedback, a critique by a second model in the Copilot app                     |
| 6   | Slightly worse  | Create PR with auto-merge; Agent Merge addresses reviews, fixes CI, resolves conflicts and merges, also in the cloud with the laptop off; inline fix actions in the session list                    |
| 7   | Slightly worse  | Browser per session with "Add element to chat"; agents drive your own Chrome or Edge, and desktop apps in the Copilot app; run scripts that open the browser; keeps the machine awake               |
| 8   | Mixed           | Compare Models with a judge and synthesizer, launchable by agents (preview); subagents; Copilot app projects that coordinate sessions, grouped by status; scheduled requests; no planning board     |
| 9   | Worse           | GitHub, GitHub Enterprise Server, Azure DevOps (preview), MCP, more than 45 connectors such as Slack, Notion and Trello (preview), a plugin marketplace                                             |
| 10  | Worse           | Steer CLI, app and cloud sessions from GitHub Mobile; VS Code sessions through a shared computer (GitHub environments); a browser Agents window; SSH and WSL hosts                                  |
| 11  | Worse, by far   | Cloud sessions and cloud automations, with a terminal, file browser, port forwarding and computer use                                                                                               |
| 12  | Tie             | macOS and Linux (x64 and ARM64); also web                                                                                                                                                           |
| 13  | Better          | Free tier limited by AI credits; Pro $10, Pro+ $39, Max $100 per month                                                                                                                              |
| 14  | Better          | GitHub sign-in (optional with a Claude key or ChatGPT account, experimental); cloud memory on by default for paid individual plans                                                                  |
| 16  | Tie             | Sign in; onboarding tours; picks repositories from recent GitHub activity                                                                                                                           |
| 17  | Tie             | Command palette, rebindable keys, keyboard shortcuts to arrange sessions side by side                                                                                                               |
| 18  | Worse           | Business and Enterprise policies, shared automations                                                                                                                                                |
| 19  | Worse           | Themes, extensions, session-group icons                                                                                                                                                             |

- **Price:** AI credits: Free, Pro $10, Pro+ $39, Max $100 per month; Business
  $19 and Enterprise $39 per seat. Eligible enterprises can also get seats without
  included credits ($0 with GitHub Enterprise Cloud, otherwise $10) and pay for all
  usage. The Copilot app also runs with your own model key.
- **Traction:** microsoft/vscode 195.0k stars; github/copilot-cli 11.6k; github/app
  (releases and issues of the Copilot app) 2.5k.
- **2026 releases:** Claude and Codex next to Copilot in VS Code (1.109, 02-04),
  Agents window in Stable (1.120, 05-13), Copilot app generally available (06-17,
  snippet), Agent Merge (1.136, 09-02), Compare Models preview (1.143, 10-21),
  cloud sessions and automations from VS Code (1.144, 10-28), mixed harnesses in
  one session (1.145, 11-04), Inbox (experimental) and the Local harness deprecated
  (1.146, 11-11), drafts, Send Later and browser use (1.147, 11-18), keep-awake and
  Inbox auto-advance (1.148, 11-25), test files listed apart and a changeable base
  branch (1.149, 12-02), local Copilot sessions that resume after a restart, Inbox
  priorities and multi-folder sessions (1.150, 12-09), GitHub environments generally
  available and automations without a window (1.151, 12-15); Copilot app: phone
  hand-off by QR code (11-09), Azure DevOps and GHES (11-17), Office files (12-09),
  MCP Apps (12-16); cloud: review fixes by Agent Merge, a terminal and port
  forwarding (12-15).
- **Sources** (2027-01, read unless marked): VS Code release notes
  [1.149](https://github.com/microsoft/vscode-docs/blob/main/release-notes/v1_149.md)
  to
  [1.151](https://github.com/microsoft/vscode-docs/blob/main/release-notes/v1_151.md)
  (1.109 to 1.148 carried over from 2026-12) ·
  [Agents window docs](https://github.com/microsoft/vscode-docs/tree/main/docs/agents) ·
  [Inbox default in the 1.151 source](https://github.com/microsoft/vscode/blob/release/1.151/src/vs/workbench/contrib/sessions/browser/sessionsConfiguration.ts) ·
  [Copilot plans](https://github.com/github/docs/blob/main/content/copilot/get-started/plans.md) ·
  [Copilot app docs](https://github.com/github/docs/tree/main/content/copilot/how-tos/github-copilot-app) ·
  [Copilot app changelog](https://github.com/github/app/blob/main/changelog.md) ·
  [Copilot CLI changelog](https://github.com/github/copilot-cli/blob/main/changelog.md) ·
  [Agent Merge in the cloud](https://blog.github.com/changelog/2026-12-15-agent-merge-in-the-cloud-adds-review-fixes-and-easier-rollout-at-scale/) ·
  [cloud terminal and ports](https://blog.github.com/changelog/2026-12-15-new-ways-to-build-and-test-with-copilot-in-the-cloud/) ·
  [Office files](https://blog.github.com/changelog/2026-12-09-create-and-edit-word-excel-and-powerpoint-files-in-the-github-copilot-app/) ·
  [MCP Apps](https://blog.github.com/changelog/2026-12-16-mcp-apps-in-ghcp-app-public-preview/) ·
  [connectors](https://blog.github.com/changelog/2026-12-03-connect-azure-devops-trello-cypress-and-more-to-copilot/) ·
  carried over from 2026-12:
  [Copilot app weekly releases](https://github.blog/changelog/2026-11-16-github-copilot-weekly-releases-november-9) ·
  [Ignite releases](https://github.blog/changelog/2026-11-17-github-copilot-app-microsoft-ignite-releases) ·
  [Copilot app announcement](https://github.blog/changelog/2026-06-17-github-copilot-app-generally-available)
  (snippet)

## Terminal tools

Scored on the must-be-best dimensions plus isolation and setup.

| #   | Dimension              | Group         | cmux            | Warp            | herdr           |
| --- | ---------------------- | ------------- | --------------- | --------------- | --------------- |
| 1   | Agent choice           | Must be best  | Tie             | Tie             | Slightly worse  |
| 2   | Isolation and setup    | Must not lose | Better          | Better          | Better          |
| 4   | Overview and attention | Must be best  | Tie             | Slightly better | Slightly better |
| 5   | Review                 | Must be best  | Better          | Slightly better | Better, by far  |
| 13  | Price and licence      | Must be best  | Slightly better | Slightly better | Tie             |
| 14  | Privacy and local      | Must be best  | Better          | Better          | Tie             |
| 17  | Keyboard workflow      | Must be best  | Tie             | Tie             | Tie             |

### cmux

A native macOS terminal for coding agents built on libghostty (GPL-3.0 app; server
parts BSL). v0.65.2.2 (2026-10-27) is still the latest; 29.4k stars since January
2026, YC. Its rewrite, cmux NEXT, took over cmux.com on 12-11 and is in preview.

| #   | PC is           | Why                                                                                                                                          |
| --- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Tie             | Any terminal agent; hook-based status and resume for about 14 agents; Claude Code and Codex team modes                                       |
| 2   | Better          | Follows `claude --worktree` and seeds worktrees from `.worktreeinclude`, but no managed worktree per task by design; SSH, cloud VMs          |
| 4   | Tie             | Notification rings on panes, ⌘⇧U to the latest unread, a sidebar with branch, PR, ports and Running / Needs input / Idle                     |
| 5   | Better          | A diff viewer whose line comments go to the agent; no AI review                                                                              |
| 13  | Slightly better | The app is free; one cloud VM from $15/mo (Plus), the iOS app needs Pro ($50/mo) or higher                                                   |
| 14  | Better          | Sentry crash reports and PostHog analytics, on by default with an opt-out and tied to the account once signed in; local use needs no account |
| 17  | Tie             | Rebindable shortcuts, command palette, keymap presets, jumping between agent turns                                                           |

- **Beyond the scored dimensions:** macOS only, though a separate terminal UI, cmux
  TUI, offers installs for macOS, Linux and Windows; an iOS app in beta with
  end-to-end encrypted push and replies; cmux Cloud (beta) and moving sessions
  between the Mac and SSH hosts (0.65.0, 10-05); CodeRouter pools several
  subscriptions and fails over on rate limits; a scriptable in-app browser; a Task
  Manager with CPU and memory per workspace.
- **cmux NEXT (preview, not scored):** a Swift app on a Rust core with agent chats
  beside Ghostty terminals and Chromium tabs; Chief, an assistant that starts and
  watches agents; agents that keep running when the app quits; optional worktrees
  per chat with cleanup; the pull request's review threads shown in the diff; crash
  reports and analytics off until switched on. A v2.0.0 tag was published on 12-16,
  but 0.65.2.2 is still what the download button and the updater serve.
- **Price:** Free; Plus $15/mo (new); Pro $50/mo ($480 yearly); Max $200/mo
  ($1,920 yearly); Team $60/user/mo; Enterprise. NEXT's paid plans are not on sale
  yet.
- **Sources** (2027-01, read unless marked):
  [repository](https://github.com/manaflow-ai/cmux) and its
  [CHANGELOG](https://raw.githubusercontent.com/manaflow-ai/cmux/main/CHANGELOG.md) ·
  [changelog](https://cmux.com/docs/changelog) · [pricing](https://cmux.com/pricing) ·
  [privacy policy](https://cmux.com/privacy-policy) (updated 2026-12-08) and
  [Mac analytics](https://github.com/manaflow-ai/cmux/blob/main/docs/posthog/mac-product-analytics.md) ·
  [cmux NEXT docs](https://cmux.com/next/docs) and
  [v2.0.0 source](https://github.com/manaflow-ai/cmux/tree/v2.0.0) ·
  [site switch](https://github.com/manaflow-ai/cmux/pull/79151) ·
  [cmux TUI](https://cmux.com/tui) ·
  [Homebrew cask](https://github.com/Homebrew/homebrew-cask/blob/main/Casks/c/cmux.rb) ·
  YC, encrypted iOS push, `.worktreeinclude`
  seeding, CodeRouter failover and keymap presets carried over from 2026-12

### Warp

A terminal with its own agent that also runs other agent CLIs; open source
(AGPL-3.0) since 2026-04-27. v0.2026.12.30.08.15 (2026-12-30), 66.5k stars.

| #   | PC is           | Why                                                                                                                       |
| --- | --------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 1   | Tie             | Warp Agent plus 16 detected CLI agents, each on the user's own subscription; full notifications only for three of them    |
| 2   | Better          | Worktrees made by hand or through tab configs; no linked ignored folders or local containers                              |
| 4   | Slightly better | Vertical tabs with agent, branch, PR and working, blocked or done status; a notification mailbox; no lanes by PR state    |
| 5   | Slightly better | A Code Review panel with hunk revert and inline comments sent to any supported agent; AI review only as cloud automations |
| 13  | Slightly better | Free with your own CLIs; the Warp Agent on Free is pay-as-you-go or uses your own key; Build $20/mo                       |
| 14  | Better          | Login optional; analytics and crash reports with an opt-out; AI, sync and Remote Control go through Warp's servers        |
| 17  | Tie             | Command palette and rebindable shortcuts; both apps now have a palette                                                    |

- **Beyond the scored dimensions:** macOS, Windows and Linux; Remote Control turns
  any CLI agent session into a link to watch or steer from a phone browser; cloud
  agents (Oz) and Factories, triggered from Slack, Linear, Jira, GitHub Actions or
  a schedule; team session sharing. December was again mostly Oz and Factories
  work: the MIT-licensed Open Factory Spec (12-10) and shared factory components
  (12-16, 12-22). The terminal got mainly fixes and lower memory use.
- **Price:** Free; Build $20/mo; Max $200/mo; Business $50/user/mo; Factories Start
  $0 plus usage, Scale $250/team plus usage. Using your own key needs Business in
  organizations of more than 10 people.
- **Sources** (2027-01, read):
  [repository](https://github.com/warpdotdev/warp) ·
  [docs repository](https://github.com/warpdotdev/docs): 2026 changelog (up to
  12-17), CLI agents, worktrees, code review, plans and privacy ·
  [Homebrew cask](https://github.com/Homebrew/homebrew-cask/blob/main/Casks/w/warp.rb)
  (version) · [pricing](https://www.warp.dev/pricing) ·
  [blog](https://www.warp.dev/blog)

### herdr

A terminal multiplexer for coding agents: one Rust binary that runs inside your
terminal, like tmux, and marks each pane working, blocked, idle or done.
Apache-2.0 (AGPL until 0.8.0). v0.9.5 (2026-10-14), still the latest stable, with
one preview build since (12-05); 57.1k stars since its first release on
2026-03-27. Since 10-29 most of the company's work goes to a separate Herdr
desktop app on its herdr-core runtime, which is now the closer competitor to PC.

| #   | PC is           | Why                                                                                                                                          |
| --- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Slightly worse  | 23 agents detected, four more report their own state, anything else as a plain terminal; own subscriptions                                   |
| 2   | Better          | `herdr worktree` creates, opens and removes worktrees; setup only through plugins; no containers or linked ignored files                     |
| 4   | Slightly better | State rolled up per pane, tab and workspace; sounds and OS notifications; a picker filtered by state; next agent; no lanes by PR or CI state |
| 5   | Better, by far  | No diff viewer and no review                                                                                                                 |
| 13  | Tie             | Free, Apache-2.0                                                                                                                             |
| 14  | Tie             | No account, no telemetry in the TUI's code; update and detection-rule checks go to herdr.dev and can be off                                  |
| 17  | Tie             | tmux-style prefix keys, everything rebindable, a Go To navigator                                                                             |

- **Beyond the scored dimensions:** macOS, Linux and Windows; sessions survive the
  client closing and SSH drops; several SSH machines in one window (0.9.0, 09-07),
  usable from a phone's SSH client; agents start, prompt and wait for each other
  through a CLI and socket API. The 12-05 preview reads OSC 7501 program status and
  current Copilot CLI states. 3.16M installs (self-reported). A $6M seed led by
  Bessemer (09-08).
- **Herdr desktop app** (not scored): 0.1.21 (12-08), 4.5k stars, free, Apache-2.0;
  macOS on Apple silicon, Linux and Windows, with WSL terminals since 0.1.19
  (12-03). It has a diff panel with a commit button, worktrees, a command palette,
  mods and layouts, SSH machines and agents that outlive the app, but no inline
  comments, push or pull requests. Its daily usage report is on by default. Free
  iOS and Android apps reach machines over SSH (11-06). The TUI shares no sessions
  with them. On `main`, not released: "Your herd", which links computers and phones
  through end-to-end encrypted hosted relays with an optional Herdr Cloud sign-in;
  system notifications; mods kept in a repository; an Intel Mac build.
- **Sources** (2027-01, read unless marked):
  [repository](https://github.com/herdrdev/herdr), its CHANGELOG, docs and code ·
  [TUI page](https://herdr.dev/tui/) ·
  [herdr-app](https://github.com/herdrdev/herdr-app), its CHANGELOG and code ·
  [herdr-core](https://github.com/herdrdev/herdr-core) ·
  [privacy](https://herdr.dev/privacy) ·
  [App Store](https://apps.apple.com/us/app/herdr/id6828898364) ·
  [seed round](https://herdr.dev/blog/herdr-raised-a-seed/) ·
  [heise](https://www.heise.de/en/news/Herdr-desktop-app-A-hub-for-AI-coding-agents-11508175.html)
  (carried over from 2026-12)

## Cloud agents (not scored)

Context for the won't-compete dimension: agents that keep working while the laptop
is off.

| Product                          | Entry price                                            | Phone app                                                 |
| -------------------------------- | ------------------------------------------------------ | --------------------------------------------------------- |
| Codex cloud                      | ChatGPT Plus $20/mo (read)                             | ChatGPT app (read)                                        |
| Claude Code in the cloud         | Claude Pro $20/mo (read)                               | Claude app (read)                                         |
| Grok Build (Cursor) cloud agents | Premium $30/mo (read)                                  | Grok app (carried over from 2026-12)                      |
| Copilot cloud agent              | Copilot Pro $10/mo (read)                              | GitHub Mobile (read)                                      |
| Google Jules                     | Wound down on 2026-12-31, read-only since 11-11 (read) | None found                                                |
| Devin                            | Pro $20/mo; cloud agents not listed on Free (read)     | iPhone and iPad app (Dec); Android in open testing (read) |

December news:

- **Jules** ended on 12-31; Google points its users to Antigravity
  ([changelog](https://jules.google/docs/changelog/)). Antigravity's cloud Remote
  Agents opened to all personal plans, the free one included, on 12-22
  ([changelog](https://antigravity.google/changelog),
  [pricing](https://antigravity.google/pricing)).
- **Devin** came to the App Store: answer questions, review and merge pull requests,
  and talk to the agent. Pro costs $25.99/mo when bought in the app
  ([Dataconomy](https://dataconomy.com/2026/12/23/cognition-launches-devin-ai-coding-agent-on-iphone-and-ipad/)).
- **Codex** starts cloud chats with `codex --cloud` (12-04) and scripted cloud tasks
  with `codex exec --cloud` (12-09)
  ([changelog](https://learn.chatgpt.com/docs/changelog)).
- **Copilot** cloud sessions gained a file browser, a terminal, private port
  forwarding and Tailscale on 12-15
  ([GitHub](https://blog.github.com/changelog/2026-12-15-new-ways-to-build-and-test-with-copilot-in-the-cloud/)).
- **Grok Build** lets teammates steer a running cloud agent from Slack, Teams or a
  GitHub pull request since 12-07 ([changelog](https://cursor.com/changelog)).
- **Claude Code**: reliability fixes for cloud sessions, no larger launch found
  ([changelog](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)).

## Watch list

Not scored. Each refresh checks status only and proposes moving an app into the
set when it gains traction or changes category.

| App                       | Status (2027-01)                                                                                                                                                                                                                                                                 | Why it is watched                                                                        |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Vibe Kanban               | Company shut down 2026-04-10; community security releases v0.1.47 (11-29, hosted cloud features removed) and v0.1.48 (12-05, three critical fixes), none since; 29.1k stars                                                                                                      | Was the most-starred open-source rival                                                   |
| JetBrains Air             | Generally available in the 2026.3 JetBrains IDEs (Nov, snippet); weekly releases. December: undo one turn, edit preview before approval, sessions from several projects in one window, Antigravity bundled, cloud runs on personal paid plans; a worktree per agent; free plugin | Closest vendor match on agent choice; worth scoring                                      |
| Google Antigravity 2.0    | v2.43.1 (12-24): forking conversations, themes, Remote Agents on all personal plans; CLI v1.6.0 (12-17) added an Agent View; takes over from Jules; Google's agent only                                                                                                          | Vendor app; PC runs its CLI                                                              |
| Xum (formerly Mux, Coder) | No stable release since v0.32.5 (11-22), nightly builds continue; own agent loop; AGPL-3.0, 2.1k stars                                                                                                                                                                           | Strong remote runtimes (SSH, Docker, Daytona)                                            |
| Nimbalyst (was Crystal)   | v0.88.1 (12-30): command palette, tasks delegated across projects, Changes and Review pane, agent browser tabs, SSH hosts (alpha), redesigned iOS app; MIT, 2.3k stars                                                                                                           | Session kanban, visual documents; the most active app here, next to consider for scoring |
| Claude Squad              | Still v1.0.20 (08-20), though the repository still gets pushes; 9.0k stars                                                                                                                                                                                                       | Terminal baseline, no release in four months                                             |
| Sculptor (Imbue)          | Research preview; stable v0.50.0 (11-16), v0.51.0rc3 (12-15); MIT, 293 stars                                                                                                                                                                                                     | Container isolation                                                                      |
| Happy                     | CLI v1.2.8 (12-07) and v1.2.10 (12-27), mainly fixes and new Claude models; also Codex, Antigravity, OpenCode and ACP agents; a desktop app; MIT, 25.3k stars                                                                                                                    | Phone access from anywhere; competes with PC on dimension 10                             |

Sources: vendor changelogs, pricing pages and GitHub releases, 2027-01, read. Star
counts from the GitHub search API on 2027-01-01.

## Gaps

Gaps where PC misses its group's bar, roughly in order of how many competitors are
ahead. A row is a prompt, not a plan. Status values are defined in
[README.md](README.md#monthly-refresh) (step 4).

| Gap                                                                                                    | #   | Who has it                                                                                                          | Issue                    | Status (2027-01)                                                                                   |
| ------------------------------------------------------------------------------------------------------ | --- | ------------------------------------------------------------------------------------------------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------- |
| Native phone app with push on iOS; easier web push setup than HTTPS                                    | 10  | Codex, Claude Code, Grok Build, Copilot, Orchestrator, Orca, T3 Code, Paseo, Paradev (no push yet), Conductor, cmux | [#192] (push setup)      | —                                                                                                  |
| Agents on remote or SSH machines                                                                       | 10  | Codex, Claude Code, Grok Build, Copilot, Emdash, Paradev, Orchestrator, Orca, T3 Code, Paseo, cmux, herdr           | none open ([#13] closed) | —                                                                                                  |
| A Windows release                                                                                      | 12  | Every vendor app, Emdash, Orchestrator, Orca, T3 Code, Paseo, Warp, herdr                                           | none open ([#9] closed)  | PR open [#278] (no commits since September, conflicts with `main`)                                 |
| Linux ARM64, RPM and Flatpak builds                                                                    | 12  | Emdash, Orca, T3 Code (ARM64), Orchestrator and Paseo (RPM), Codex, Grok Build                                      | [#374] (Flatpak)         | Partly: RPM PR open [#315]                                                                         |
| Agent-driven browser checks (screenshots, clicks) and persistent terminals                             | 7   | Claude Code, Grok Build, Paradev, Orchestrator, Orca, T3 Code, Paseo, Codex, Copilot                                | none                     | Partly released v7.0.0 (Claude Code only, in the user's own Chrome: `47b006ef`)                    |
| Issues from Linear, Jira and GitLab; non-GitHub repositories                                           | 3   | Emdash, Paradev, Orca, T3 Code, Paseo, Conductor (Linear), Codex, Grok Build                                        | [#316]                   | —                                                                                                  |
| More built-in agents (Amp, Cursor CLI, Droid, Kimi) and hook-based status beyond Claude Code and Codex | 1   | Orchestrator, Orca, Emdash, herdr, Paradev, T3 Code, Paseo; ties: Warp, cmux                                        | [#109], [#343]           | Partly released v6.0.0 (Codex hooks, OSC 7501); Kimi: PR open [#248]; Oh My Hermes: PR open [#389] |
| Review: PR review in the app, a reviewer agent on each PR, hunk staging, per-turn rewind               | 5   | Grok Build; Orchestrator (mixed); ties: T3 Code, Codex, Claude Code, Copilot                                        | none                     | —                                                                                                  |
| The PR loop on by default, with bot comments; stacked PRs and merge queues                             | 6   | Orchestrator, T3 Code, Copilot; stacks also in Conductor, Paradev, Orca, Grok Build                                 | none                     | —                                                                                                  |
| Agents installed from the welcome screen, or with the app                                              | 16  | Conductor, T3 Code, Codex, Claude Code, Grok Build                                                                  | [#213]                   | —                                                                                                  |
| Keyboard workflow ahead of the field: the last click targets without a key                             | 17  | Ties with every scored app but Grok Build                                                                           | [#210]                   | Partly released v7.2.0 (the palette covers menus, themes and settings: `c5c46faa`)                 |
| Overview ahead of the field: level with the best three, with no single missing feature                 | 4   | Ties: Conductor, Orchestrator, cmux                                                                                 | none                     | —                                                                                                  |

## Speed benchmark

Not measured yet. The jobs are defined in [README.md](README.md#speed-benchmark).

[#9]: https://github.com/johannesjo/parallel-code/issues/9
[#13]: https://github.com/johannesjo/parallel-code/issues/13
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
[#326]: https://github.com/johannesjo/parallel-code/issues/326
[#341]: https://github.com/johannesjo/parallel-code/issues/341
[#343]: https://github.com/johannesjo/parallel-code/issues/343
[#349]: https://github.com/johannesjo/parallel-code/pull/349
[#374]: https://github.com/johannesjo/parallel-code/issues/374
[#376]: https://github.com/johannesjo/parallel-code/pull/376
[#389]: https://github.com/johannesjo/parallel-code/pull/389
[#436]: https://github.com/johannesjo/parallel-code/pull/436
[#438]: https://github.com/johannesjo/parallel-code/pull/438
