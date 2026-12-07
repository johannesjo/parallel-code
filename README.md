<p align="center">
  <img src="build/logo-text-squared.svg" alt="Parallel Code" height="76">
</p>

<p align="center">
  <strong>Ten agents.<br>
  Ten branches.<br>
  One afternoon.</strong>
</p>

<p align="center">
  Run coding agents from any vendor in their own worktrees.<br>
  See what each one changed and what was checked, then choose what ships.
</p>

<p align="center">
  Works with Claude Code, Codex, OpenCode, Copilot, and Antigravity · Every change isolated in its own git worktree · Free, open source, no extra platform fee
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Electron-47848F?logo=electron&logoColor=white" alt="Electron">
  <img src="https://img.shields.io/badge/SolidJS-2C4F7C?logo=solid&logoColor=white" alt="SolidJS">
  <img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey" alt="macOS | Linux | Windows">
  <img src="https://img.shields.io/github/license/johannesjo/parallel-code" alt="License">
</p>

<p align="center">
  <a href="https://youtu.be/sLf0tsQA3pU">
    <img src="https://img.shields.io/badge/Watch%20Intro-YouTube-red?logo=youtube&logoColor=white&style=for-the-badge" alt="Watch intro on YouTube">
  </a>
</p>

<p align="center">
  <img src="screens/longer-video.gif" alt="Parallel Code demo" width="800">
</p>

## This fork

This is [BigWebstas/parallel-code](https://github.com/BigWebstas/parallel-code), a fork of [johannesjo/parallel-code](https://github.com/johannesjo/parallel-code) that adds first-class Windows, Linux and Android builds. `main` tracks upstream exactly. Each platform lives on its own branch, and CI builds it from there.

| Platform | Branch           | Build                   | What the fork adds                                                                                                                                                                                                                         |
| -------- | ---------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Windows  | `windows`        | NSIS installer (`.exe`) | Bundled ConPTY, process-tree kills, agent commands resolved from `PATH`, task close that frees locked worktrees, git run off the main thread, and a Claude usage bar fed under Git Bash. This is the integration branch for all fork work. |
| Linux    | `fork/extras`    | AppImage                | An AppImage built on Ubuntu 22.04 from the same source.                                                                                                                                                                                    |
| Android  | `android-native` | Debug APK               | The native phone app in [`android/`](android/README.md), a companion to **Connect Phone**.                                                                                                                                                 |

Pushing to one of those branches builds its artifact, which you can download from the run page of the **Fork builds** workflow. When the version in `package.json` is bumped, **Fork release** publishes all three together as a `fork-v<version>` release. The Android APK is a debug build, and no installer is signed or notarized.

To pick up upstream changes, merge `main` into each fork branch before bumping the version.

## How it works

1. **Start a task.** Describe it and pick an agent. Parallel Code creates a branch and a [git worktree](https://git-scm.com/docs/git-worktree), links `node_modules` and other git-ignored directories into it, and starts the agent there.
2. **Start the next one.** The Board sorts every task by what it needs from you: Needs you, Stopped, Working, In pull request. `Ctrl+Tab` jumps to the next task that is waiting for you.
3. **Review the diff.** Comment on lines and send the comments back to the agent, or ask for a guided tour of what changed.
4. **Merge it or toss it.** Finish merges the branch or pushes it for a pull request. Closing a task removes its worktree.

That is the core loop. Everything else is optional and stays out of the way until you use it.

## Screenshots

<p align="center">
  <img src="screens/showcase-board.png" alt="Board with ten agents sorted by what they need from you" width="800"><br>
  <em>Ten agents across Claude Code, Codex, Gemini and Copilot, sorted by what they need from you</em>
</p>

| Agents working, waiting for input, and ready to merge | One task in focus with its chat, files, notes, and shell |
| ----------------------------------------------------- | -------------------------------------------------------- |
| ![Overview](screens/showcase-overview.png)            | ![Focus view](screens/showcase-focus.png)                |
| **Inline review comments you send back to the agent** | **A guided tour of what the agent changed**              |
| ![Diff review](screens/showcase-diff-review.png)      | ![Change tour](screens/showcase-change-tour.png)         |
| **The agent's reasoning graph, updated live**         | **A mind map with branches linked to live tasks**        |
| ![Reasoning graph](screens/showcase-reasoning.png)    | ![Mind map](screens/showcase-mind-map.png)               |

## Why Parallel Code?

- **Mix the agents you already use** — [Claude Code](https://docs.anthropic.com/en/docs/claude-code), [Codex CLI](https://github.com/openai/codex), [OpenCode](https://opencode.ai/), [Copilot CLI](https://docs.github.com/en/copilot/concepts/agents/about-copilot-cli), [Antigravity CLI](https://antigravity.google/), or any other terminal agent, side by side on one board. Each runs as its own CLI, with your own login and plan.
- **Review is built in** — a diff viewer with inline comments you send back to the agent, guided tours of the changes, and an optional second-opinion review by a separate model, so an agent never grades its own work.
- **Every change isolated** — each task gets its own branch and worktree, and optionally its own Docker container.
- **Free, open source, local** — MIT licensed, no account, no extra subscription. Parallel Code has no server of its own: your code goes only to the agent CLIs you run and to the models you choose in Settings.
- **Keyboard-first** — every action has a shortcut.
- **Check in from your phone** — scan a QR code to follow and answer your agents over Wi-Fi or Tailscale.

### Where it fits

| If you use…                                           | Parallel Code adds                                                                                                                                               |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Several terminals or tmux**                         | Worktrees, branches and merges handled for you, and one board that shows which agent is waiting for you                                                          |
| **One vendor's desktop app** (Claude, Codex, Copilot) | Agents from different vendors on the same board, the same review flow for all of them, and an arena to compare them on one task                                  |
| **Another parallel-agent app**                        | Free and MIT licensed with no paid tier, macOS and Linux, a review loop you can send back to the agent, and phone access that connects straight to your computer |

**When something else fits better:** Parallel Code runs agents on your computer, so it is not for agents that keep working in the cloud while your laptop is off.

## Demo

<p align="center">
  <a href="screens/showcase.mp4">
    <img src="screens/best-video.gif" alt="Watch the demo" width="800">
  </a>
</p>

<p align="center">
  <em><a href="screens/showcase.mp4">▶ Watch the showcase (MP4)</a></em>
</p>

## Getting started

1. **Download** the latest release. Windows, Linux and Android builds come from this fork's [releases page](https://github.com/BigWebstas/parallel-code/releases/latest). macOS builds come from [upstream](https://github.com/johannesjo/parallel-code/releases/latest).
   - **Windows** — `-setup-*.exe` (nsis installer), or install from PowerShell: `powershell -ExecutionPolicy Bypass -File install.ps1`
   - **Linux** — `.AppImage` (fork), or `.AppImage` and `.deb` (upstream)
   - **Android** — the debug `.apk`. Allow installs from unknown sources, then pair it with **Connect Phone**. See [android/README.md](android/README.md)
   - **macOS** — `.dmg` (universal, signed and notarized), from upstream
   - Or run `./install.sh` (macOS/Linux) from a checkout

2. **Install at least one agent CLI** — Claude Code, Codex CLI, OpenCode, Copilot CLI or Antigravity CLI. The welcome screen shows which ones it found.
3. **Open Parallel Code**, choose a folder with your code (a git repository works best), and start a task.

<details>
<summary><strong>Build from source</strong></summary>

```sh
git clone https://github.com/BigWebstas/parallel-code.git
# Windows: git checkout windows. Linux: git checkout fork/extras.
cd parallel-code
npm install
npm run dev
```

Requires [Node.js](https://nodejs.org/) 22.12 or later. On Windows, the npm scripts use POSIX shell syntax, so run them through Git Bash: `npm config set script-shell "C:\Program Files\Git\bin\bash.exe" --location project`.

Phone access uses port `8777` in development (`npm run dev`) and `7777` in the installed app, so both can run together. Run `npm run build:remote` after changing the mobile UI, then use **Connect Phone** in the development app to get its connection link or QR code.

</details>

## Optional features

Each feature is described in [docs/features.md](docs/features.md).

- **Review** — inline review comments, a guided tour of the changes, confidence ratings from a separate reviewer model, per-file test coverage, before-and-after screenshots of UI changes, and tours that explain a plan or a file
- **Planning** — a Kanban project plan kept in `KANBAN.md`, agents that start and manage their own subtasks, an arena that runs one prompt with two to four agents to compare, a mind map and the agent's live reasoning graph, a live Markdown canvas, and notes
- **Running code** — shell terminals per task, a browser preview of your local app, per-project Docker sandboxes (not for Antigravity), direct mode without a worktree, folders without git, and importing existing worktrees
- **Phone** — a phone UI in any mobile browser, an Android app, and notifications when a task needs you. See [docs/phone.md](docs/phone.md)
- **Integrations** — PR CI status notifications, [Super Productivity](https://super-productivity.com) time tracking (an open-source to-do list and time tracker by the same developer), and a choice of model for code Q&A
- **Customization** — Focus, Tiles and Board layouts, configurable shortcuts, custom agents, and 10 themes

Every action has a keyboard shortcut. Press `Ctrl+/` or `F1` in the app to see them all, or read the [shortcut list](docs/features.md#keyboard-shortcuts).

## Contributing

Found a bug or have an idea? Use **Settings → General → Report a bug** in the app, or [open an issue](https://github.com/johannesjo/parallel-code/issues/new/choose). Pull requests are welcome, including ones written with coding agents; see [CONTRIBUTING.md](CONTRIBUTING.md) to get started.

---

If Parallel Code saves you time, consider giving it a [star on GitHub](https://github.com/johannesjo/parallel-code). It helps others find the project.

## License

MIT
