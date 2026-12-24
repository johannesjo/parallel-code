# Codex settings and the `-c` flag

Parallel Code gives Codex settings for one launch, such as the reasoning level or the app's own
MCP server, without changing the user's `config.toml`. It used to pass all of them with
`-c key=value`. Since Codex 0.175.0 (9 December 2026) the help calls that flag deprecated:
"Override a legacy configuration key. Prefer a dedicated flag or set the key in `config.toml`."

Last checked on 23 December 2026, with Codex 0.180.0 and the pre-release 0.181.0-alpha.12:

- `-c` still works for every key the app uses. It is limited to the keys that existed when it was
  deprecated. The release notes of 0.175.0 and 0.180.0 name neither a date nor a version for its
  removal.
- Codex warns about some of those keys: `model_reasoning_effort`, `approvals_reviewer` and
  `web_search`. It does not warn about `hooks` and `mcp_servers`.
- Of the commands the app runs, only `codex exec` got flags for the first three (0.180.0). `codex`,
  `codex resume` and `codex app-server` have none, and nothing has one for hooks or MCP servers.

## What the app does

| Launch                                                          | Settings                                                       | Passed by, if Codex has it                                                           |
| --------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Questions, tours, drafts, consults (`electron/ipc/ask-code.ts`) | reasoning level, web search off, MCP servers off, no approvals | `--effort`, `--web-search` and `--disable` (0.180.0 on); the rest by `-c`, see below |
| Document runs (`electron/documents/agents.ts`)                  | reasoning level, no approvals; for a question, MCP servers off | `--effort` and `--disable` (0.180.0 on); the rest by `-c`, see below                 |
| Chat (`electron/chat/sessions.ts`)                              | the app's MCP server                                           | `config` in the `thread/start` or `thread/resume` request (used from 0.175.0 on)     |
| Terminals (`codex`, `codex resume`)                             | reasoning level, reviewer, hooks, the app's MCP server         | nothing suitable, see below                                                          |
| Hook trust check (`electron/agent-hooks/codex-trust.ts`)        | hooks                                                          | nothing suitable: it checks the flags a terminal will get                            |

In every other case the app uses `-c`.

- **How the app tells:** it reads `codex exec --help` or `codex app-server --help` before each such
  launch (`electron/ipc/codex-cli-flags.ts`). That takes about 50 ms and works after an update of
  Codex without restarting the app. If the help can't be read, the app uses `-c`.
- **Chat:** Codex treats a conversation's `config` like `-c` on the command line. It goes on top of
  the user's config, its sub-agents get it too, and Codex does not save it. The app sends it only to
  a Codex that calls `-c` deprecated or no longer lists it, because older versions can drop it when
  they reload their config (0.128.0, read in its source).
- **The token** of the app's MCP server stays in the app's own file, readable by the user only. Both
  ways name that file, not the token.

## Keeping MCP servers out of questions

When Codex only answers a question, it runs in a read-only sandbox. The tools of MCP servers run
outside it, so the app starts these runs without any (`electron/ipc/codex-mcp-servers.ts`):

- **Configured servers** are switched off by name, with
  `-c 'mcp_servers={"name"={command="true",enabled=false}}'`. Codex itself gives the names: the app
  sends `config/read` to a short-lived `codex app-server`. That takes about 100 ms and does not start
  or contact a server. The answer has the user's servers, those set for the whole computer in
  `/etc/codex`, and those in a trusted project's `.codex/config.toml`.
- **The servers of plugins and of ChatGPT's apps** go with their features, `plugins` and `apps`.
- **If Codex does not give the names,** it is not asked. Usually `codex exec` would fail for the same
  reason, such as a mistake in `config.toml`. Codex quotes the config there, which can hold a token,
  so the app leaves those parts out (`electron/shared/cli-error.ts`).

Checked with a server of each kind and Codex 0.58.0, 0.66.0, 0.89.0, 0.100.0, 0.125.0, 0.167.0,
0.180.0 and the pre-release: none started. One gap is left: 0.78.0 to 0.88.0 (January 2026) do not
name a project's servers, so these still start there. Consults do not run on those versions at all,
as they lack `--ephemeral`.

What does not work:

- **`-c mcp_servers={}`** was enough up to 0.66. Since 0.73 at the latest, Codex merges the empty
  table into the user's own.
- **`enabled=false` alone,** without a command or URL in the entry, fails with "invalid transport" for
  a project's server (0.89.0 and 0.100.0) and for any server with 0.66.
- **`codex mcp list --json`** has the names, too, but it contacts every server that has a URL. With
  one that did not answer, it took 5 to 15 seconds.
- **`--ignore-user-config`** also drops the user's model and provider.

## Approvals and notices

Nobody is there to approve anything in a `codex exec` run, so the app passes
`-c approval_policy="never"` to each one. There is no flag for that, and 0.180.0 does not warn about
the key.

- **The sandbox stays closed.** If the user's config names a reviewer
  (`approvals_reviewer = "auto_review"`), Codex otherwise lets a command out of the sandbox after an
  automatic review, even in a read-only run (seen with 0.167.0, 0.174.0 and 0.180.0).
- **The approval notice goes away.** Otherwise 0.179.0 and 0.180.0 print "This thread is configured to
  ask a human for approval" with every run. It stays where a company's rules forbid `never`.

Codex also prints other notices in runs that answer, for example about a model it does not know or a
connection it lost for a moment. So for a question, the app shows an error only if the run fails or
ends without an answer: the last error Codex reported, or else what it wrote to stderr.

## Why terminals stay on `-c`

### A profile

`-p <name>` puts `$CODEX_HOME/<name>.config.toml` on top of the user's `config.toml`. From 0.134.0 on
such a file carries everything a terminal needs: the reasoning level, the hooks with their trust
entries, and the MCP server. It works with `codex`, `codex resume`, `codex exec` and
`codex exec resume` (tried with 0.167.0 and 0.180.0). It still doesn't fit:

- **It takes the place of the user's own profile.** Codex refuses a second `-p`.
- **Codex saves the user's choices into it.** With a profile active, a model set as default with
  `/model` and the trust for a folder go into the profile's file instead of `config.toml`. In a file
  the app makes for one terminal, they would be lost.
- **It ranks lower.** A project's `.codex/config.toml` overrides a profile, but not `-c`. A
  reasoning level picked in the app would have no effect in such a project.
- **It needs a file per terminal in the user's `$CODEX_HOME`,** because each one has its own MCP
  entry.
- **`codex app-server` refuses it,** so the hook trust check could not use it.
- **It doesn't avoid the notice** "Running without the shared background server" either.

### An app server for each terminal

`--remote <address>` connects the terminal UI to a running `codex app-server`. The app could start
one, create the conversation there with its settings as it does for a chat, and let the terminal join
with `codex resume <id> --remote <address>`. Tried with 0.167.0 and 0.180.0, it doesn't fit either:

- **`/new` drops the settings.** They belong to the one conversation. In the next one the reasoning
  level and the app's MCP server are gone; with `-c` they stay.
- **The terminal can't join before the first message.** A task without a first prompt could not
  start.
- **The server has the same gap.** For all its conversations it takes settings by `-c` only.

### Other ways

These were ruled out from the docs, the help and the source, without trying them:

- **A `$CODEX_HOME` per terminal:** Codex keeps its login, its sessions and the user's saved choices
  there.
- **The project's `.codex/` folder:** it belongs to the user's repository, and Codex reads it only
  in folders the user trusts.
- **`codex mcp add` or a plugin:** both change the user's own configuration.
- **Managed or system configuration:** applies to the whole computer.
- **Environment variables:** Codex has none for these settings.
- **`--approve-for-me` for the reviewer:** also changes the approval policy and the sandbox.

## When to look again

Look again when a release adds options to `codex` or `codex resume`, or announces the end of `-c`.
Without the flag, a terminal that gets one of these settings would not start, and Codex would not
answer questions, as its MCP servers could not be switched off.

1. Compare `codex --help`, `codex resume --help`, `codex exec --help` and `codex app-server --help`
   with the version named above, and read the
   [changelog](https://developers.openai.com/codex/changelog).
2. In a terminal task, press F2 to see Codex's warnings.
3. Update this page and the comments that link to it.
