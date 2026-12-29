# Agent consult plan

Status: phase 1 built; see **Phase 1 as built** under Plan.

## Problem

Claude Code and Codex call each other directly today, outside Parallel Code: Claude runs `codex exec` in its shell or uses Codex as an MCP server, and Codex runs `claude -p`. Those calls often fail because they run inside the caller's own limits:

- Claude's shell commands time out after 2 minutes by default (10 at most), and MCP tool calls have their own timeouts. A Codex run often takes longer and is killed partway.
- Codex's default sandbox blocks network access and writes outside the workspace. `claude -p` needs both to reach its API and its `~/.claude` state, so it fails or hangs.
- The child CLI may start without the right login, env file or model, and the caller gets raw output it has to interpret.

Parallel Code already runs both CLIs headless with the user's logins and env files. It can run the call for the caller and tell it when the answer is ready, so nothing waits inside a tool call.

## Goal

An agent running in Parallel Code asks another agent a question, carries on or ends its turn, and is told when the answer is ready. It reads the answer with a tool call. Failures are reported the same way. The user can see every consult, cancel it, and read the answer.

### Non-goals

- **Consults that write.** A consult never changes the caller's worktree. Work that changes code goes to a child task in its own worktree or to a **Second opinion** pane (`docs/agent-handoff-plan.md`).
- **Agents beyond Claude and Codex.** `docs/acp-chat-spike.md` says "Not now" to ACP.
- **Automatic loops.** A consulted agent cannot consult, and nothing consults on a schedule or from a hook.
- **In the first version:** follow-up questions in the same session, **Open as pane**, chat-view callers, coordinator-mode parents and Docker tasks. Each has a blocker, described below. Chat-view callers were added on 2026-12-09; see **Phase 1 as built**.

## Prior art

- **OpenCode subagents** run in the background in child sessions, and the parent "receives a report when a child goes idle". We take this interaction model.
- **openai/codex-plugin-cc** wraps the Codex app server, with background jobs and `/codex:status`, `/codex:result` and `/codex:cancel`. Claude fetches results itself.
  - Its README warns that its automatic review gate "can create a long-running Claude/Codex loop and may drain usage limits".
  - A third-party write-up reports a subagent claiming Codex ran when it did not.
  - We take job IDs, status and cancel. Status comes from the process, never from an agent.
- **PAL MCP `clink`** starts other CLIs inside an MCP call "with relaxed permission flags". We avoid both the long call and the relaxed permissions.
- **Codex app server and ACP** sit behind the runner interface as later transports.

## What exists, and what doesn't fit

- **Headless launch and parsing for both CLIs:** `buildHeadlessLaunch` and `createHeadlessParser` in `electron/documents/agents.ts`.
  - Claude: `-p --output-format stream-json --verbose` with `--session-id` or `--resume` (`:57-73`).
  - Codex: `exec --json` with `resume <id>` (`:75-88`).
  - Both return `{ resultText, sessionId, error }`.
  - The prompt goes in argv; only ask-code pipes it over stdin, and only for fresh runs (`electron/ipc/ask-code.ts:171, 247, 331`).
- **Process handling:** `spawnCandidate` and `killCandidate` in `electron/documents/runs.ts`. They give an own process group, a timeout and a kill grace period.
  - Killing by negative pid is POSIX-only, so on Windows only the direct child dies (`runs.ts:516-535`).
  - Document runs are not killed when the app quits; quit only calls `killAllAgents` (`electron/main.ts:345`).
- **Locked-down flags:** ask-code runs Claude with `--tools Read,Grep,Glob --restricted --strict-mcp-config --no-session-persistence` and passes the user's login settings back through `reviewLogin`, because `--restricted` drops them (`ask-code.ts:105-130, 184-187`). It runs Codex without web search: `--web-search disabled`, or `-c` settings before Codex 0.180.0. It also runs it without the user's MCP servers, plugins and ChatGPT apps. Codex has no flag for that, so the app has it list the servers and turns each one off ([codex-config-flag.md](codex-config-flag.md#mcp-servers-in-questions-and-consults)).
- **Codex read-only is not a read boundary.** Codex's shell tool cannot be switched off (`ask-code.ts:306-308`). `--sandbox read-only` blocks writes, and network access on macOS and Linux. It does not stop reads of `~/.ssh`, `~/.aws` or other projects.
- **Session-tool route.** `/api/session/tools` rejects every tool but `signal_done` when orchestration is off (`electron/remote/server.ts:1541-1544`), and `DelegationService.callTool` asserts orchestration (`electron/mcp/delegation.ts:650-651`).
  - Canvas-token tools such as `request_finish` work with orchestration off (`electron/mcp/mcp-tool-list.ts:1019-1021`, `electron/mcp/server.ts:110-130, 270`).
  - Coordinator-mode parents get no canvas MCP (`src/components/TerminalView.tsx:1351-1354`).
- **Peer messages can't carry answers.** `canDeliverMessage`, `expireMessages`, the per-sender request map, `peerEnvelope`, the renderer's `peerDeliveryBlocker` and the delivery loop all assume a real sending session and orchestration being on (`delegation.ts:266-273, 812-827, 1092-1110, 1192, 1231-1235`; `src/store/delegation.ts:225, 263`).
  - Without bracketed paste, every newline in typed text becomes a space (`electron/ipc/pty.ts:1133-1135`).
  - The delivery primitives underneath are reusable: `getAgentPromptReadiness`, `getAgentInputBlocker`, `writeAgentPrompt` and the renderer's `composerInputBlocker`.
- **Resuming panes by recency.** Claude and Codex panes resume `--continue` / `resume --last`, the most recent session in the directory (`electron/ipc/agents.ts:25, 52`; `electron/shared/session-resume.ts:5-9`). Only Claude can pin a session id. A Codex session saved by a consult in the caller's worktree would become the session the next Codex pane restart resumes.
- **Chat-view agents** registered a canvas agent with no session and no PTY (`electron/ipc/register.ts`) when this was planned, so terminal delivery could not reach them. **Cleared on 2026-12-09:** the notice now goes to the chat as a message; see **Phase 1 as built**.
- **What the main process knows.** It knows only the caller's own agent command and env file (`electron/shared/delegation-types.ts:40-42`). Other agents' env files live in the renderer (`src/store/delegation.ts:82`).

## Design

### Agent-facing tools

Three canvas-token tools, like `request_finish`, so they work whether orchestration is on or off:

```
consult        { agent: 'claude' | 'codex', question: string, requestId: string,
                 includeDiff?: boolean, files?: string[] }
               → { consultId, state: 'running' }
consult_result { consultId } → { state, answer?, error? }
consult_cancel { consultId } → { state }
```

- **`consult` returns at once.** The tool text says: "You are told in your input when the answer is ready; read it with `consult_result`. Carry on, or end your turn. Do not run `codex` or `claude` in your shell for this."
- **`requestId` makes retries idempotent.** The same id with different content is an error.
- **`includeDiff`** adds the task's branch diff to the prompt (`getWorktreeDiff`, size-capped). The consulted agent also reads the live worktree, so it sees uncommitted changes either way.
- **`files`** lists paths for the consulted agent to start with. They are checked with `validateDocumentPath` plus the symlink check in `documentFilePath` (`runs.ts:63-72, 213-218`). They only go into the prompt, so this is hygiene, not a boundary.
- **`consult_result` and `consult_cancel` authorise by task.** Any agent in the caller's task may read its consults, including after its session restarts.
- **Who gets the tools:** worktree and direct tasks with canvas MCP, top-level and child. In the first version, not coordinator-mode parents, chat-view agents or Docker tasks; chat-view agents have had them since 2026-12-09. The tool list is fixed when a session launches, so turning the setting on needs a restart and resume of open sessions, as `canCreate` does. The setting says so.

### Consult service (main process)

`electron/mcp/consult.ts` owns consult records:

```
{ id, taskId, callerAgentId, agent, question, state:
  'running' | 'answered' | 'failed' | 'cancelled', startedAt, endedAt?,
  answer?, error?, logTail: string[] }
```

- **Records live in memory,** bounded per task (the last 20) and globally.
- **Caps:** 2 running consults per task and 4 across the app. A call over a cap fails at once.
- **Timeout:** 15 minutes. There are no retries.
- **State comes from the process alone:** exit code, parser outcome or timeout.
- **Lifecycle:** cancel a task's consults on unregister, close and archive, before its worktree is removed. A new `killAllConsults()` runs on app quit, next to `killAllAgents`. Document runs need the same, as a separate fix.
- **Which agent to run:** the renderer pushes the command and env file of each consultable agent to the main process. That is a new `DelegationRequest` action, sent when settings change, carrying no secrets, only paths. The env is `buildPtySpawnEnv({}, loadEnvFile(envFile), projectAgentEnv(projectId))`, as chat does (`register.ts:584-588`).

### Runner

1. Move `buildHeadlessLaunch`, `createHeadlessParser` and the kill logic to `electron/headless/`. Move the `documentAgentSupport` table they need to `electron/shared/`. Document runs and `electron/documents/annotations.ts`, which has its own kill logic (`:437-450`), move onto it unchanged.
2. Consult launches, fresh runs only in phase 1:
   - **Claude:** `-p` with the prompt over stdin, `--output-format stream-json --verbose`, `--tools Read,Glob,Grep --restricted --strict-mcp-config --no-session-persistence`, and the login settings via `reviewLogin`. This is the flag set ask-code already runs.
   - **Codex:** `exec --json --ephemeral --sandbox read-only --web-search disabled -`, plus the `-c` settings that turn approvals and the user's MCP servers off, with the prompt over stdin. `--ephemeral` keeps it from saving a session the user's panes would resume.
   - **System prompt for the consult role:** answer the question, read but change nothing, do not commit, push or call any Parallel Code tool. It explicitly overrides the instructions Parallel Code adds to a child worktree's instruction file (`electron/mcp/preamble.ts`), and it does not repeat that file's delimiters.
3. **Windows:**
   - Spawn with `windowsHide`.
   - Kill the process tree (`taskkill /T /F`) instead of using a negative pid.
   - Resolve npm `.cmd` shims without `shell: true`, which Semgrep forbids.
   - Codex consults stay off on Windows until its read-only sandbox is checked there.
4. A `HeadlessRunner` interface (`start`, `cancel`, events `log` and `done`) keeps the app server or ACP open as later replacements.

### Notifying the caller

A small queue of its own in the consult service, not peer messages:

- **When a consult ends,** the caller's pane gets one line, typed when its prompt is ready and the user's composer is empty: "Codex answered your consult `<id>`. Read it with `consult_result`." On failure: "Consult `<id>` with Codex failed: `<reason>`."
- **It reuses the delivery primitives:** prompt readiness, the input-blocker check, `writeAgentPrompt` and the renderer's composer check. It keeps peer delivery's rule of never retrying a write that may have landed.
- **One line, not the answer.** Long answers typed into a terminal lose their newlines, and the agent reads a tool result more reliably than pasted text. The answer itself is model output and reaches the caller only as a `consult_result` value.
- **If the caller's session ended,** the notice is dropped. The answer stays in the record and the UI.
- **No dependency on orchestration,** peer access or the delegation panel's visibility.

### User interface

- **A Consults strip in the task,** next to the agent panes. It is shown whenever the task has consults; it is not the delegation panel, which hides when orchestration is off (`DelegationPanel.tsx:146`).
  - One row per consult: agent, the question's first line, elapsed time, state.
  - A running row has the `statusPulse` working indicator and **Cancel**. An answered row has **View**.
  - A failed row shows its reason in the error colour. Everything else stays neutral, per `AGENTS.md`.
- **No attention entry.** The caller handles the answer, and the user sees the strip.
- **Setting:** Settings › Orchestration › **Let agents consult other agents**, off by default.
  - The description says that a consult runs on this computer with your logins.
  - It says that Codex consults can read any file you can, because Codex's shell can't be turned off; they can't write or reach the network.
  - It says that open sessions need a restart and resume to get the tools.
  - The consult timeout sits under it.

## Security and spend

- **Claude consults:** reads only, inside the worktree (`--restricted`), no shell, no MCP servers, no saved session.
- **Codex consults:** no writes and no network for its shell (macOS and Linux), and no web search, but reads anywhere the user can, through its shell. This is no more than the user running `codex` themselves, and it is stated in the setting. The sandbox doesn't cover the tools of MCP servers, so none of the user's start, nor do plugins or ChatGPT apps; if Codex can't list the servers, the consult fails. Codex before 0.149.0 has [a few gaps](codex-config-flag.md#mcp-servers-in-questions-and-consults). Disabled on Windows until checked.
- **Docker tasks get no consult tools.** A consult runs on the host with the user's logins, so a containerised agent could use it to read host files, which would be a sandbox escape.
- **No recursion:** consulted runs have no MCP config.
- **Bounded:** caps per task and app, the timeout, a 64 KB question limit, and the bounded record list. Consult caps are separate from ask-code's and document runs'; there is no app-wide model budget yet.
- **Logs:** questions and answers stay in memory and the UI. The main log gets ids, agent and state only.

## Blockers to clear before or during phase 1

1. **Codex sessions polluting pane resume. Cleared.** `codex exec --ephemeral` runs "without persisting session files to disk" (checked on codex-cli 0.174.0). Codex consults pass it, so phase 1 includes Claude → Codex. `codex exec` also reads the prompt from stdin, and `--output-last-message <file>` writes only the final answer, as a fallback to parsing the event stream.
2. **Stdin prompts on both CLIs.**
   - ask-code already pipes fresh-run prompts.
   - Add a real-CLI smoke test, opt-in like the other real-agent suites, for both consult launches.

## Plan

**Phase 1: one-question, read-only consults**

1. Move the headless launch, parsers, support table and kill logic to `electron/headless/` and `electron/shared/`; documents and annotations stay green.
2. Add the consult launches with the system prompt, Windows spawn and kill handling, and stdin prompts.
3. Build the consult service: records, caps, timeout, cancel, lifecycle hooks, `killAllConsults` on quit, and agent commands and env pushed from the renderer.
4. Add the tools: tool definitions and canvas-token routing like `request_finish`, gating on the setting plus task kind, and a sentence in the session instructions.
5. Add the notice queue.
6. Add the Consults strip, the setting and the renderer state over the existing delegation channels. Any new named channel follows the IPC rules in `AGENTS.md`.
7. Add tests:
   - unit tests for both launches' arguments, the service (fake spawn: answered, failed, timeout, cancel, caps, idempotent ids, close and quit cleanup), the notice queue and tool gating by task kind;
   - a client test for the strip;
   - the opt-in real-CLI smoke test.
8. Add a `docs/features.md` entry.

**Phase 1 as built** differs from the steps above:

- Consults reuse the ask-code runner (`electron/ipc/ask-code.ts`) with their own request registry and caps, instead of moving the headless code to `electron/headless/`. Documents and annotations are unchanged.
- The `consult` tool takes `agent`, `question` and `requestId`. For reviews the caller should include the requirements and relevant diff in the question. Claude can read the worktree but cannot run `git diff`.
- Task sessions launched with consults get an early instruction to use them for cross-model reviews and second opinions. Project chat keeps its own routing to the strategist.
- `consult_result` reads immediately by default. The task UI keeps the original question and diff, so the tool omits them from its reply. With `waitMs` it waits up to 30 seconds for an answer, failure or cancellation. If still running, it returns just the ID and state. The caller can wait again with the same ID. Stopping a wait leaves the consult running.
- When the asking agent reads a finished result, the app clears any pending notice. A read by another agent in the same task leaves the notice in place. If closing the task interrupts a wait, the cancellation notice stays available to a restarted agent.
- Claude consults print plain text (`--output-format text`), not stream-json; the strip shows no elapsed time.
- A Codex consult answers with Codex's final message only; its earlier progress notes are dropped. A failed Claude run whose whole output is one line, with nothing on stderr, reports that line as the reason, since Claude prints login errors there. A timed-out Codex consult keeps no partial text.
- Codex consults are refused on Windows until its read-only sandbox is checked there.
- Archiving a task does not cancel its consults: a running one finishes, its notice is dropped, and the answer stays in the strip.
- Closing a task cancels its consults before its worktree is removed, and forgets them only once the task is really closed. If the task is kept, for example because the removal failed, its agent gets a notice that the consult was cancelled once it runs again, in a terminal or as a chat. No consult starts while a task is closing.
- Cancelling a consult stops the CLI and every process it started, on Windows with `taskkill /T`. Quitting the app cancels all ask-code runs too.
- Chat-view sessions were a gap at first. Since 2026-12-09, Claude Code and Codex chats both get the consult tools by the same rule as terminals: the setting is on, or the chat is Project chat. The notice is sent to the chat as a message once the chat is idle with no open question or approval, and the agent reads the answer with `consult_result`, as in a terminal.
- Gaps: a coordinator child's own main pane doesn't get the consult tools yet, and the opt-in real-CLI smoke test is not written.

**Phase 2:** follow-up questions in the same session, a streamed log, **Open as pane**. Each needs saved sessions, so each waits on pinned resume ids for both CLIs, and on checking stdin with resume.

**Phase 3, when needed:** chat-view callers (delivery through the chat adapter; done 2026-12-09), coordinator-mode parents, consults started by the user from the UI, consult status on the phone, more agents through ACP.

## Open questions

1. **The setting's default:** off. Revisit once real use shows the caps hold.
2. **Should Claude consults be allowed in Docker tasks?** `--restricted` keeps Claude's reads inside the worktree, so it is possible. The simpler rule, no consults in Docker tasks, comes first.
