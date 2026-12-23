# Custom agents

Parallel Code has built-in support for Claude Code, Codex CLI, OpenCode, Copilot CLI and Antigravity CLI. Any other agent that runs in a terminal can be added as a custom agent and then picked in the New task dialog like the built-in ones.

Add, edit or remove one under **Settings → Agents → Custom agents**.

## The fields

| Field                     | Required | What it does                                                                                                                                                                             | Example                              |
| ------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| **Name**                  | yes      | Shown in the agent picker and on task cards.                                                                                                                                             | `Gemini`                             |
| **Command**               | yes      | The program to run. A name on your `PATH` or an absolute path. Use an absolute path if the agent exits at once with "command not found".                                                 | `gemini`, `/opt/homebrew/bin/gemini` |
| **Launch args**           | no       | Added to every fresh start, for example a model.                                                                                                                                         | `--model gemini-2.5-pro`             |
| **Resume args**           | no       | Used **instead of** the launch args when Parallel Code reopens a task after a restart, to continue its conversation. Leave it empty and a reopened task starts a new conversation.       | `--resume latest`                    |
| **Skip permissions args** | no       | Added when a task has **Skip permissions** ticked in the New task dialog. The checkbox appears for agents that have these args, or whose command is one Parallel Code knows (see below). | `--yolo`                             |

Arguments are split on spaces, and quotes are not supported, so a single argument can't contain a space. If you need that, point **Command** at a small wrapper script that passes the arguments on.

The flags in the examples are illustrations: check your agent's `--help`, since flags change between versions.

### How a launch is put together

```text
<command> <launch args or resume args> <pane flags> <skip permissions args> <MCP args>
```

- **Pane flags** are what **Resume with flags…** on an agent pane added to that one pane. For Claude Code and Codex in the terminal, a model set there wins over one in the launch or resume args. Three kinds of new task inherit pane flags such as `--chrome`: one you start directly from the agent's suggestion card, an independent task the agent creates, and a worktree the agent imports. Two sorts of flag are held back:
  - Flags that skip permission prompts: the ones Parallel Code knows, and the agent's own **Skip permissions args**. A flag that takes a value is held back only with that value, so with `--mode auto` as skip permissions args, a typed `--mode plan` is still inherited. Only independent tasks in the same project and imported worktrees get them, and only if you ticked **Propagate skip-permissions to sub-tasks** for the agent's task.
  - A model or reasoning level, which always stays with the pane.
- **Skip permissions args** are added only for tasks that skip permissions, and only if the launch or resume args don't contain them already. Subtasks an agent creates get them only if you ticked **Propagate skip-permissions to sub-tasks**. Otherwise they are also removed from the subtask's launch and resume args.
- **MCP args** are added only when the task takes part in agent orchestration (see below).

### Editing an agent

**Edit** opens the same form with the current values. The agent keeps its identity, so its env file and the tasks that use it stay linked. Changes apply the next time an agent starts or restarts: an agent that is already running keeps the launch it started with. Flags added to one pane with **Resume with flags…** are kept.

## Credentials and environment

Parallel Code starts each agent from your login shell's environment. If the agent needs variables your shell doesn't export, such as an API key, put them in a `KEY=VALUE` file and pick it for that agent under **Settings → Agents → Agent environment**.

For Docker tasks the agent runs inside the container, so it must be installed in the image (or in the project's `.parallel-code/Dockerfile`).

## What works differently from built-in agents

- **Status on the board.** For built-in agents other than Claude Code and Codex, and for every custom agent, Parallel Code works out whether the agent is working, waiting or asking a question from its terminal output. It recognises an input line that starts with `❯` or `›`. Other agents still work, but their status is less precise. An agent or wrapper script can report its status exactly instead; see [Reporting status](#reporting-status).
- **The first prompt.** A task's prompt is typed in once the agent shows its input line. For an agent whose input line Parallel Code doesn't recognise, it is typed once the output has stayed unchanged for about 1.5 seconds. It is held while the screen shows a numbered menu whose cursor is `❯` or `›` (`❯ 1. …`) or a question Parallel Code recognises; answer the agent and the prompt goes in afterwards. Menus drawn differently, for example inside a box or with `●` or `>` as the cursor, are not recognised, so answer any startup dialog before the prompt is due.
- **Commands named like a built-in agent.** Parallel Code recognises some agents by the command's file name and gives a custom agent with such a command that agent's handling. `claude` gets Claude Code's status hooks, session IDs and MCP flag. Any name that contains `codex`, such as a wrapper called `my-codex`, gets Codex's session handling and MCP config; only a command named exactly `codex` also gets Codex's status hooks, on macOS and Linux and outside Docker. They are tested with Codex CLI 0.167; a Codex that doesn't accept them keeps the status worked out from its terminal output. `copilot` gets its own MCP flag, and `agy` none, since Parallel Code writes its workspace MCP config instead. `claude`, `codex`, `gemini`, `copilot` and `agy` also get a default skip-permissions flag when that field is empty. A wrapper script with any other name gets the generic handling.
- **Tours, reviews and code questions** run only with Claude Code, Codex or MiniMax, chosen in Settings, not with custom agents.
- **The chat view** is only available for Claude Code and Codex.
- **Agent orchestration.** When a custom agent with a command it doesn't recognise runs a coordinated task, Parallel Code adds `--mcp-config <file>`, as for Claude Code. Use a custom agent there only if it accepts that flag.

## Reporting status

An agent, or a wrapper script around one, can tell Parallel Code what it is doing by printing a [Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status) sequence (OSC 7501) to its terminal. Claude Code does this by itself when it runs without Parallel Code's hooks, for example in Docker.

```sh
printf '\033]7501;state=working\033\\'
printf '\033]7501;state=blocked:kind=permission:msg=%s\033\\' "$(printf 'Deploy to prod?' | base64 | tr -d '\n')"
printf '\033]7501;state=idle\033\\'
```

- `working` puts the card in **Working**. `blocked` moves it to **Needs you**: `kind=permission` marks an approval, `kind=question` a question. `msg` is optional base64 text shown in the status tooltip.
- `done` marks a finished turn, `error` a failed one, and `idle` a program waiting for input. Always end a turn with one of them: once a program reports, Parallel Code stops guessing from the screen, so a turn that never reports its end stays **Working** until the program exits. On a turn longer than 30 minutes, send `working` again at least every 30 minutes; a report older than that is dropped and Parallel Code goes back to guessing.
- Keys typed into the terminal count as evidence until the next report: Esc or Ctrl-C during `working` reads as an interrupt, and Enter or a digit at a `kind=permission` prompt as an approval. Report `idle` after an interrupt, as the protocol asks.
- `id=name` reports for a worker inside the program. The card stays **Working** while any worker is working, even after the main record is `done`.
- Claude Code and Codex report activity through Parallel Code’s hooks when installed. Codex versions that also report terminal status use it to tell Parallel Code when an approval dialog opens or closes.

## Checking a new agent

1. Run the command with your launch args in a terminal inside the project folder. It should start its interactive prompt.
2. Start a task with a short prompt, such as "list the files here". The prompt should be typed in and the card should move to **Working**, then out of **Working** when the agent finishes its turn. If it asks you something, the card moves to **Needs you**.
3. If you set resume args, quit and reopen Parallel Code. The task should come back in the same conversation.
4. If you set skip permissions args, start a task with **Skip permissions** ticked and check that the agent doesn't ask before running tools.

If a step fails, run the same command line in a terminal to see the agent's own error, then fix the field with **Edit**.
