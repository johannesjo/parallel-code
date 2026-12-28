# Parallel Code

Electron desktop app for running coding agents in isolated Git worktrees. Desktop releases target **macOS, Linux and Windows**. The phone UI is a separate web frontend.

- **Frontend:** SolidJS, strict TypeScript, Vite.
- **Backend:** Node.js, Electron, node-pty.
- **Package manager:** npm. CI uses Node.js 22.
- Shared project guidance lives here; `CLAUDE.md` imports this file. Keep personal model and workflow preferences in global instructions.

## Development and verification

- `npm run dev` starts the Electron development app.
- `npm run build` builds and packages the app; `npm run build:remote` rebuilds the phone UI.
- `npm run typecheck` checks frontend types and their imports; it does **not** cover the entire Electron backend. `npm run typecheck:electron` checks backend TypeScript; `npm run compile` also emits `dist-electron/`.
- Run focused tests while developing:
  - `npm run test:unit -- path/to/file.test.ts` for logic/backend tests (Node environment).
  - `npm run test:client -- path/to/file.client.test.tsx` for DOM/component tests (happy-dom).
  - `npm run test:changed` runs the tests of both suites that uncommitted changes affect; run it before committing.
- For code changes, run `npm run check` and relevant tests before handoff. It runs backend and frontend type checking, lint, and a formatting check in parallel, reports every failing step in one run, and prints output only for failures; caches in `node_modules/.cache` make repeat runs fast. For documentation-only changes, check the changed files with Prettier.
- Vitest switches to its compact `agent` reporter (failures only) when it detects a coding agent, so don't pass `--reporter` or pipe test output through `tail`.
- A test run uses at most 6 workers, because agents in other worktrees often test at the same time. `--maxWorkers` overrides the limit for one run.
- `npm test` runs both test suites. `npm run test:ci` adds unit coverage thresholds. `npm run check:static` includes dead-code and architecture checks as well as type checking and lint; use it when changing exports or module dependencies.
- See `.github/workflows/ci.yml` for the complete CI sequence, including security-rule fixture tests and the real-PTY coordinator test. Ordinary test runs skip opt-in PTY, Docker, and real-agent suites; real-agent tests can launch paid services. Report skipped or unavailable verification.
- After changing `electron/task-resources/`, run its tests against the real kernel and systemd, which CI skips: `RUN_TASK_GROUPS_TEST=1 npm run test:unit -- electron/task-resources/linux.test.ts` (Linux only).
- CI tests that Semgrep rules work on fixtures; it does not scan the repository with Semgrep. `npm run lint:security` and `npm run lint:secrets` run separate scans and require Semgrep and Gitleaks respectively.
- happy-dom cannot verify native Electron views. For browser-preview changes, follow the native smoke checks in `docs/browser-preview.md`.

When committing, use conventional commit messages, such as `fix(terminal): restore focus`. Git hooks enforce the format and, on commit, run `lint-staged` (lint and format of the staged files), both type checks, and a lockfile check; pushing runs `check` and `npm test`. Changes to `package.json` must include the corresponding `package-lock.json` update.

## Architecture and conventions

- Use SolidJS function components, signals, and stores. Preserve reactive property access and clean up subscriptions, timers, and terminal resources when their owner is disposed. The component convention does not prohibit utility classes.
- Keep strict TypeScript; use `unknown` and narrow it instead of introducing `any`. Lint treats warnings as failures, including non-null assertions.
- Use the existing loggers in `src/lib/log.ts` (desktop renderer) and `electron/log.ts` (main). Lint permits `console.warn` and `console.error`, but rejects other console methods unless explicitly exempted.
- Follow the existing store domain modules. `src/store/core.ts` owns the main store; `src/store/store.ts` re-exports domain operations. The store never imports `src/components/`; logic that both need belongs in `src/store/` or `src/lib/`.
- Lint fails when a source file passes 800 lines, or its own limit in `eslint.size-limits.js` for files that were already larger. Move something out by subject instead of raising a limit, and lower the limit after a split.
- Electron TypeScript uses NodeNext resolution: follow existing relative imports with `.js` suffixes.
- Desktop renderer/main communication uses Electron IPC. The phone UI uses the existing HTTP/WebSocket API. Renderer imports of backend code are restricted to the shared modules allowed in `.dependency-cruiser.cjs`.

### UI design

- Reserve visual intensity for urgency. Filled or tinted backgrounds, accent or status colours, and strong borders signal something that needs attention now, such as failures, blocking questions, or conflicts. Routine actions stay neutral: no accent fill, a plain border. A dialog's primary action, such as Finish, is marked by full-strength text, not colour, so it never looks quieter than Cancel or other secondary actions beside it. Routine actions can gain emphasis on hover. Showing state is an exception: a pressed toggle or a brief success confirmation may use accent or success colour.
- Dense areas such as task headers already contain status text and badges. Don't add another attention-seeking element; use a label, placement, or spacing to make an action discoverable.
- Explain a control with `title`. `src/components/TooltipLayer.tsx` shows it for the pointer and for keyboard focus, in place of the browser's tooltip, so don't build another one. A shortcut goes last, in brackets: `Settings (Ctrl+,)`. While the pointer is on an element, its `title` is blank in the DOM: don't read it back or find elements by it.
- Content must not jump. Focus, hover, typing, or a state change should not move surrounding content. Reserve space for elements that come and go, such as hints, badges, and errors (for example, toggle `visibility` or `opacity` rather than `display`), or overlay them. Accept layout shift only when it is unavoidable, such as new content arriving.

### Motion

- Instant beats animation. Animate only to explain a change the user might otherwise miss, such as where something went, what appeared, or what is still working. Hover, press, focus, selection, and switching panes or tabs respond at once or within about 100ms.
- Animations feel fast. Entrances take about 120–200ms, exits are shorter, and both ease out. Use the tokens in `:root` of `src/styles.css`: `--motion-fast` for hover, press, and focus feedback, `--motion-enter` for entrances, and `--ease-out` for the curve, instead of raw durations and `ease`. Durations that a JavaScript timer waits on, and the choreographed view transitions in `src/components/task-board.css`, stay explicit and are kept in step by hand. The phone UI repeats these tokens in `src/remote/mobile.css` for the shared chat view. Nothing the user waits on takes longer than 250ms. Never delay the actual state change or input for an animation, and never block clicks or typing while an element animates in.
- Use motion to hide latency, not add it. When work takes time (creating a worktree, spawning an agent, merging, loading), respond at once with the final layout, a placeholder, or a working indicator. Then fill in the result. Spinners and pulses are reserved for real ongoing work; prefer the `statusPulse` and `spinnerSpin` keyframes in `src/styles.css` over adding new loops.
- Everything stays smooth. Animate `opacity` and `transform`, not layout properties, on large or frequently updated elements (collapsing a small sidebar row is fine); never animate terminal sizes. Keep JavaScript timers that wait for an animation equal to its CSS duration, and zero when reduced motion turns it off. A newer change cancels or overrides a running animation instead of queueing behind it.
- Respect `prefers-reduced-motion`. Add new CSS animations to the reduced-motion block at the end of `src/styles.css`, or to a `prefers-reduced-motion` rule in their own stylesheet. Gate JavaScript animations with `prefersMotion()` from `src/lib/reducedMotion.ts`, or `createReducedMotion()` when a component must react to the setting changing. Query `matchMedia` directly only to handle its `change` event outside a signal, as `src/components/chat/create-reveal.ts` does.

### IPC changes

- Named channels originate in `electron/ipc/channel-manifest.json`; `electron/ipc/channels.ts` exports the manifest and its type.
- When adding a named channel, update the manifest and the inline allowlist in `electron/preload.cjs`, plus the handler and frontend call site as needed. The sandboxed preload cannot require the local JSON manifest.
- Desktop frontend helpers are in `src/lib/ipc.ts`; handlers live by subject in `electron/ipc/register-*.ts` and in subsystem modules such as `electron/documents/register.ts`. `registerAllHandlers` in `electron/ipc/register.ts` only builds what they share and calls them; add a handler to the module for its subject, not there.
- Show a failed call to the user with `errMessage(err)` from `src/lib/log.ts`. `invoke` already drops what Electron puts before the reason; `String(err)` adds "Error: " to it.
- Dynamic `channel:<uuid>` streams are managed by `Channel<T>` and are separate from manifest entries.
- Run `npm run test:unit -- electron/preload-allowlist.test.ts` after changing named channels or the preload allowlist.

### Worktree and runtime boundaries

- Worktree cleanup must not follow symlinks into the main checkout. Preserve the handling in `electron/ipc/worktree-cleanup.ts`. On Windows this includes junctions, which `git worktree remove` and Electron's `fs.rmSync` follow. Delete a folder that others write into with `removeFolder` (`electron/ipc/remove-folder.ts`): it does not, and it copes with `.asar` files, which Electron's `fs` takes for folders.
- A worktree's `node_modules` links single packages into the main checkout, never a directory or file that a package manager writes into: scope directories and `.bin` are real directories in the worktree, and package-manager state (npm's hidden lockfile, pnpm's `.pnpm` store and `.modules.yaml`, yarn's state files) is not linked. Package managers write through a linked directory or file, so `npm install` in a worktree would empty the main checkout's packages, and `pnpm add` would install into its `.pnpm` store. `electron/ipc/worktree-node-modules.integration.test.ts` runs real npm and pnpm installs against this layout; the pnpm suite skips where pnpm is not installed.
- Run a Git command that can wait for something outside Git, such as a hook, commit signing, a filter or a merge driver, with `runGit` (`electron/ipc/git-exec.ts`), which has a time limit and stops everything the command started. Merges and branch updates go through `gitOperation`, so that Cancel and quitting the app can stop them. Edit files in a checkout in `withCheckoutLock` (`electron/ipc/repo-lock.ts`), which waits for a merge there, but not for one elsewhere in the repository. Git overwrites files that it ignores without a word, so call `requireNoneIgnored` (`electron/ipc/ignored-files.ts`) before a command that brings files into a checkout. Write what a merge moves out of the way to the merge journal (`electron/ipc/merge-journal.ts`) before it moves, so that the next start can put it back after a crash; `electron/ipc/merge-recovery.integration.test.ts` kills the app at every step of a merge.
- Subtask instructions injected by the app are temporary runtime content. Keep them out of committed project guidance. When editing instruction-file handling, read `electron/mcp/preamble.ts`; do not copy its reserved delimiter strings into these guidance files, because cleanup treats them as runtime markers even inside Markdown examples.
- Preserve remote token roles and task scoping. Keep coordinator tokens out of shared URLs and bearer tokens out of logs; reuse the validation helpers in `electron/remote/http-helpers.ts` and `redactServerUrl` in `electron/remote/network-address.ts`.
- Add a route of the phone server as a row in `electron/remote/route-table.ts`: method, path, token roles, handler. A handler that changes something for a phone reads the body with `withPairedBody`, which checks again that the phone is still paired.
- Use the existing atomic-write helpers in `electron/mcp/atomic.ts` for coordinator persistence. Validate setup inputs before filesystem side effects; see `.semgrep/filesystem-safety.yml`.

## Where to look

- `src/components/`, `src/lib/`, `src/store/`: desktop UI, frontend utilities, and app state.
- `electron/ipc/`: terminal, Git/worktree, task, persistence, and other desktop handlers.
- `electron/mcp/`: MCP server and subtask coordinator; `electron/agent-hooks/`: agent lifecycle hooks.
- `src/remote/`, `electron/remote/`: phone UI and its server.
- `src/documents/`, `electron/documents/`: document workspaces; see `docs/document-workspaces.md`.
- `docs/browser-preview.md`: native browser architecture, limitations, and verification.
- `docs/market/`: competitor scorecard, refreshed monthly by a scheduled session; the README there holds the target and the method.
- `docs/architecture-overview.html`: broader architecture overview. New files under `docs/` are ignored unless explicitly included in `.gitignore`.
