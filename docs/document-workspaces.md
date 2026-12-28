# Document Workspaces

**Documents in Parallel Code, for exploring problems in prose**

Status: experimental, behind the _Document workspaces_ switch in Settings → Experimental.
Slices 1 to 4 of the plan below are built (the loop, comparison, annotations, HTML pages).

Parallel Code already runs several agents against the same codebase and keeps the results
isolated, attributable, and comparable. Document Workspaces applies the same machine to
writing and thinking: architecture notes, specs, ADRs, research. Several agents get the
same passage and the same base version. You read the alternatives and decide what enters
the document.

```
                    ┌──────────────  Claude Code  ──────────────●  accepted
                    │                                            \
   ────────●  base ─┤                                             ●──────
                    │                                            /
                    └──────────────  Codex  ───────────────○  discarded
```

## What is built

### Using it

1. Enable _Document workspaces_ under Settings → Experimental.
2. Every document lives in the **Documents** group at the foot of the sidebar's project tree,
   shown once there is one: one row per document you kept, newest open
   first, whatever folder it is in, with the document's status glyph, a hover title naming
   the file's path and the task whose terminal it uses, and Remove (asks first); its heading
   folds it. Clicking a row opens the document. **+** next to **Projects**, then **Open a
   document…**, picks a Markdown or HTML file and opens it as a document. Documents never
   appear among the projects themselves.
   A document opens as a **quick edit**, so nothing is committed beside the file: the
   workspace runs on a private
   copy in its own repository under the app's data folder (`quick-edits/`), and the copy and
   the original are kept in step both ways while the app runs, and brought level again on
   every open, so edits made while the app was closed carry over from either side.
   The sync polls every 700 ms while a view shows the document. Closing the view saves the last edits and then stops the polling; a write to the copy or the
   original starts it again until both are level. It keeps polling while an edit cannot
   reach the original, or where the system cannot watch the two folders. When the original's
   folder is gone and no edit is waiting, the sync rests until you open the document again.
   When both sides changed since the last sync, the original wins; the
   copy's version is saved beside the copy's repository as `<id>.conflict-<time>.<ext>`, one file per clash.
   The app shows a notification naming that file, whether the clash is found at open or while
   the copy is open, and logs a warning. Those files stay until you delete them. A missing
   original stays missing. The workspace shows the local copy, with **Retry sync** for
   when you restore the original.
   Removing the quick edit from **Documents** stops the syncing but keeps the copy, so opening the
   same file again picks up its history. Quick edits are also reachable from
   a task's canvas: the document button beside _Open in the default editor_ opens the file
   as one, and so does **Edit as document** when you right-click a Markdown or HTML path
   printed in a task's agent or shell terminal. Clicking a Markdown or HTML path in a task's
   terminal, chat or card opens it the same way, in place of the read-only Markdown dialog (which
   remains for when document workspaces are off). A document opened like this fills the
   workspace in focus mode; closing it returns to the view it covered. Cmd/Ctrl+click does the same, also for a
   file the task changed, whose diff stays under **Open in changes** in the link's menu;
   generated `.tour.md` files keep the read-only dialog. An HTML page (`.html` or `.htm`) that runs scripts, such as
   a chart or report an agent built, opens as a document too, where reading shows the real
   page: its scripts run in the page viewer's sandbox and reach only the files beside the page,
   not the app, other folders or the internet (`electron/html-page/`). Selecting text in
   the page offers **Comment** and **Ask**; the page reports the selection and its
   surroundings over its bridge, and the app finds the passage in the text layer. Text a
   script drew has no passage there: the comment keeps its quote and shows **Not in the
   text** in the Comments panel. **View source** in **More** shows the file's text, read-only
   (edit it in the external editor), and pauses the scripts; **View page** returns, and the page
   reloads when the file changes. **Open in browser** in **More** opens the file in the default
   browser (a quick edit's original, not its copy). **View page** in an HTML link's menu opens any page
   in the read-only page viewer, and **Open in browser** stays in the menu and the viewer's
   header. **Edit as document** in the viewer's header opens the page as a document. Escape closes the viewer. A quick edit opened from a task like this
   is not listed anywhere. Leaving it writes the last edit to the original and deletes
   the copy, unless the copy holds comments, proposals, tour notes, a version saved with
   **Save version**, or a request accepted for delivery to its agent; such a quick edit is kept
   and listed in **Documents** from then on. The copy stays even if you minimize it during
   delivery or take back a queued request. A file whose copy already exists from an earlier
   quick edit opens listed, so its history is never deleted. One left open when the app quit
   is settled at the next start. The open-in-editor and file-manager buttons point at the
   original. A link in a quick edit to another file beside it, or in a folder below it, opens
   that file as a document in the same view, the way a link opened from a task does; a link
   that climbs above the document's folder is not followed. Ask and sent comments point the
   task’s agent to the original file. Delivery waits for edits to save and sync. If the
   original is gone, reopen it in its new location, or restore it and press **Retry sync**.
   Isolated proposals work on the copy. A tour with **Check against the code** enabled reads
   the repository the original lies in and changes nothing there.
   **Document projects from older versions** (a folder with its own Git repository, added
   under Projects) load as before but are listed under **Documents** only: one row for each
   document opened there recently (the open one, up to five recent ones and the project's
   starting document). They open from their folder, with its commits as History and its
   comments as they were, and a link opens the linked file in the same folder. Opening one
   of those listed files from **Open a document…** or a task opens its row; any other file in the folder
   opens as a quick edit, since the folder may be a code repository with task worktrees
   inside. Remove takes a row off the list; on the last row it removes the folder from the
   app and leaves the folder and its `.git` untouched. Opening one of its files after that
   starts a quick edit with a new history, without the folder's comments. Nothing creates
   such projects any more.
3. The workspace opens full page, like a large dialog, and closing it returns to the view it covered. Opened beside the board or while a new-task draft is open, or after leaving focus mode with the header's focus button once it was used, it is a resizable panel alongside coding tasks, defaulting to 960px. The document gets the full panel until you open the side panel.
   The header's **Comments**, **Agent** and **History** toggles open the side panel on that view; pressing the open one closes it, and so does Esc inside the panel (focus returns to its toggle). The choice is remembered per project, and the panel starts closed. Comments and History show a muted count (open comments; runs waiting for a decision). **Agent** shows the terminal of the document's task, the task the document was opened from or one picked for it; the document has no agent of its own. A manually resized width is remembered.
   The single-row toolbar holds the filename. The header's **Tour** button starts and ends a
   tour; when the document can't have one it is greyed out, and clicking it says why (too
   short, or the editor, composer or review is open). The header's
   **More** menu holds **Compare agents' proposals…** and **Tour settings** with the tour **Model**, **Reasoning**
   level and **Check against the code**, the external editor, file manager and project
   settings, then **Full page**, **Full width** (Markdown) and zoom. After a comment is deleted,
   the Undo offer appears below the bar.
   **Minimize** (**−**) leaves the workspace; reopen it from **Documents** in the sidebar. Saved comments and
   unsaved comment drafts survive; an unsent proposal request or question and the selection do not.
   Selecting another
   task leaves it open; the title-bar switcher and task navigation shortcuts include it.
   One document workspace can be open at a time; opening another document
   replaces the one in that panel. Full page, the sidebar steps aside and a dimmed
   frame surrounds the document. **More** → **Full page**, a click on the frame or Esc
   returns to the view it covered, and the button brings the full page back. A
   document only read there closes instead of staying as a panel; one with an edit, comment,
   proposal, agent prompt or unsent draft stays open; Esc first puts away an open note,
   tour, review, selection or draft. Selecting a version in **History** shows its changes in place of the document; select it again, or press Esc, to return.
   Click the filename to open the document switcher. It has a filter
   field (focused), your most recent files (up to five, remembered per project, the open
   one left out) and the tree of every file of the project. Type to narrow the list to
   paths containing the text, use Up/Down and Enter to open one, or click a file. Esc or
   a click outside closes it without leaving the workspace. Ctrl+Shift+P (Cmd+Shift+P on
   macOS) opens it while the document agent's task is active. Click a relative link inside a
   document to follow it to the file (and heading) it points at. Web links open in the browser. The history, the composer and the runs
   follow the open document. Each project remembers its last successfully opened file,
   including across app restarts. Under **More**, **−**, the percentage reset button, and **+** scale
   Markdown, inline HTML and the sandboxed page preview from 50% to 200%. The scale is
   remembered per project and leaves the app controls and terminal unchanged.
4. A Markdown document is always the live editor (item 9); the rest of this item is the
   read view, which HTML pages and a running tour use. There is no Edit switch: no
   outlines, hover actions or margin handles, so an HTML page looks like itself.
   Click and drag through the prose to select and copy text; **Comment** and **Ask**
   appear beside the selection (in the Markdown editor too). With the passage selected
   and no field focused, `C` comments and `A` asks. On an HTML page, **Comment** and
   **Ask** also appear beside the block under the pointer, in the left margin when the
   page leaves room for them and above the block otherwise; they stay while the pointer
   crosses the margin to them, and each list item is a block of its own. Ask opens a question box on the passage: **Ask** or Enter has an
   agent, running once, read-only, separately from the task, answer it beside the
   passage (a picker appears when more than one agent can). A click elsewhere closes the
   question box while it is empty; a written question stays until asked or closed. A question about the whole
   document goes to the task's agent in the Agent panel.
   **Compare agents' proposals…** in **More** uses the selected passage, or the whole document when
   the selection is empty. The composer names its scope above the instruction field.
   If a selected passage cannot be located, select it again or choose **Use whole document**.
   **Generate proposal** drafts a change for review. In **Options**, choose one,
   two or three proposals and adjust agent, model and session settings. Generating
   proposals opens History. **×** or Esc closes the composer.
   Draft text and mode survive switching to History or temporarily editing Markdown.
   For Markdown, **More** → **Full width** expands the reading column. HTML pages
   fill the pane. Mermaid diagrams have an enlarge button.
5. The side panel shows one of Comments, Agent or History, chosen by the header toggles, and has a draggable seam. Below 800px panel width,
   it sits below the document; wider panels place it on the right with a default width
   of 360px. The stacked layout gives the document 60% of the space by default. Each
   layout remembers its own split; double-click the seam to reset it.
   A document opened from **Documents** has no task to borrow from until one is picked; the Agent view lists open tasks with an agent and **Start a task here**, which opens the New task form with the project that holds the file preselected (none when the file lies outside every project). The task created from it becomes the document's, unless one was picked meanwhile, and starts in the background: the document stays in view with the new task's terminal beside it.
   The Agent view borrows the task's own terminal: it moves beside the document while
   the view is up and goes back to the task when the view, the document or the task
   closes, so the session, scrollback and process stay the task's. Above it are the
   task's name, its agent's state (working, waiting for you, idle, exited) and **Open
   task**, which leaves the terminal with the task until the document is the active
   view again. You can type and switch agents without leaving the document. One request
   can wait below the terminal while the receiving agent is busy or has an unfinished input.
   Send or cancel that input first. Backspace and Ctrl+U can leave part of a line, so
   the request keeps waiting until you submit or cancel the line.
   **Take back** returns the question and its passage, or
   the optional message, to the original file. If you have switched files or started a new
   draft, reopen the original file to recover it. After a restart, delivery waits until
   the same session is verifiably ready. An unknown or changed session, a closed task or a
   failed delivery returns the request. A task that
   is closed or archived leaves the document without one until another is picked. The Agent toggle says _waiting for you_ to screen readers while an agent waits for an answer. **History** starts with **Waiting for you**: runs awaiting a decision (**Review** or **Compare n**, **Reject**) and running runs (progress, **Cancel**, per-proposal output); it is hidden when empty.
   What waits for you is also said in the document, as a compact line at the top of the
   reading column, since the panel starts collapsed: _n proposals ready · **Review**_ and
   _Agent is asking a question · **Show**_ (which opens the Agent view). Runs that wait for a
   decision are listed under **Waiting for you** in History. Opening a review clears that run’s
   extra Review prompts. Other ready runs remain available.
   A single proposal against the current clean document opens inline. Small prose
   edits show removed and added words in context. Larger or formatted edits keep
   their block-level marks. **Preview result** shows the proposed document.
   **Apply 1 change** (or **Apply n changes**) accepts the proposal. **Reject**,
   **Refine…** and **Open side by side** are also available. Escape returns
   to the document. The proposal stays in History. **Review** or **Compare**
   of a run with several proposals opens the compare view over the whole window: the original
   on the left and one proposal on the right. Proposal tabs support arrow keys, Home and End,
   and preserve notes, selected changes and reading position when switching. **Show all proposals**
   restores the resizable multi-column layout. Each proposal starts with a one-line summary;
   **Reasoning and notes** expands the full rationale and your review note. Warnings remain
   visible. The original and proposal start at the same height, even with details expanded.
   The **Apply** button shows the number of selected changes and stays below the scrolling document. Apply one,
   reject all, or choose **Refine this candidate** and describe what should change. With
   two or more proposals, **Merge with agent** hands the comparing to an agent: pick the
   proposals and the agent, adjust the guidance, and it drafts one merged proposal from
   the diffs and your notes on each candidate, saying which parts came from where. The
   merged version lands in History like any other proposal and still needs acceptance.
   In Markdown, a candidate with multiple changes has a checkbox beside each.
   A proposal flagged for editing outside the selected passage opens in Compare.
   When those edits can be selected independently, **Outside selected passage**
   labels them beside the affected text and they start unchecked. A change crossing
   the boundary opens in source view with **Accept entire change**. **Preview result**
   shows the complete document with the selected changes applied.
   **Back to changes** preserves your choices. Acceptance waits for the combination to be
   verified and is disabled if it cannot be combined cleanly. Refinement uses the same agent and model in a fresh isolated run,
   starts from that candidate's content, and leaves the original proposal available.
   The revision appears in History and still needs acceptance.
6. **History** lists document versions (subject, age, who). Its **⋯** menu offers **All files**, **Save version now**, which records all
   tracked file changes in the project, and **Restore last saved version…**, which confirms before discarding
   tracked changes since that version. Versions are also recorded automatically: closing
   the workspace or switching to another document commits any uncommitted tracked edits
   (after flushing the Markdown editor) without a notification; a failure is reported.
   The Markdown editor's **Saved** means written to disk. History retains
   older-version previews, diffs, and **Undo this change**, which saves a new version that
   reverses one. **All files** also lists versions that changed only other files of the project.
7. **Comments and questions.** A comment is a note on a passage, sent to the agent when
   you choose; a question is answered beside its passage (item 4). Select a passage and
   choose **Comment** or **Ask** beside it.
   Enter inserts a new line. Leaving the field or closing the popover saves it
   automatically, without an agent; Ctrl/Cmd+Enter saves too, and a failed save keeps the
   draft with a Retry action. A click outside the comment closes it at once and saves it
   behind; if that save fails, an error is shown and its text, with Retry, takes the
   place of the next comment; when that one has text of its own, the failed text waits
   for the comment after it (for this session). While "Saving…" or "Not saved" shows,
   the field's text makes way for it.
   Comments are numbered in document order; the number ends the commented passage and
   heads its entry in the **Comments** panel, which lists the open document's comments
   with their passage quotes. A question shows there as soon as it is asked, with a spinner
   for its number, and takes its number when the answer arrives; it is not sent with the
   comments. Clicking an entry returns to its passage; a comment whose
   passage is gone says **Not in the text**. For a scripted page, **Show in source** highlights
   the matching markup. The send button shows the number of comments and hands every comment
   on the document, each with its passage and after an optional message, to the task's
   terminal in one prompt. They leave the list once the agent has them; while the prompt
   waits for a busy agent they stay. Editing a comment after sending keeps its newer revision
   in the list. **Take back** returns the message to its field. Both the panel and the bubble
   have Edit and Remove buttons beside the text. Edit opens the text
   for editing in place, with Save and Cancel below: the text keeps its size, place and line breaks, and
   in the panel its number and quoted words stay above it. Unsaved edits survive panel switches and failed
   saves. Save or cancel them before sending the comments. A comment's numbered
   marker in Markdown focuses its entry on click, Enter or Space; resting the pointer on it,
   or focusing it, shows the comment, or the question and its answer, in a popup where it
   can be edited too. Remove, or Delete on a
   focused bubble, offers an Undo in the toolbar (several quick deletes come back one per
   Undo). Comments an earlier version of the app marked resolved stay in the file, hidden.
   While an agent answers a question, its bubble says _Waiting for the agent…_; then it
   shows the answer, or why there is none with **Ask again**.

8. **Editing.** Markdown is edited in its live editor (item 9). An HTML page or other file
   has no in-app editor: **View source** (HTML) shows its text, and **Open in external
   editor** edits it. Edits made in an outside editor are recorded as a version automatically
   or with **Save version now** in History, or discarded with **Restore last saved version…**. The file manager action under **More** opens
   the project folder.

9. **Markdown is always editable.** `.md` and `.markdown` files open in the live Markdown
   editor, with no Edit, Source or Preview switch. Images and Mermaid diagrams show off the
   cursor line and give way to their source on it. Cmd/Ctrl+click opens a link. The editor
   saves after a 1.5-second pause; Cmd/Ctrl+S saves immediately. Opening History, a
   proposal comparison or a tour saves first; a failed save keeps the text and offers
   **Retry save**. A tour shows the read view and gives the editor back when it ends.
   Comments show in the text as the number the Comments panel gives them, after the words
   selected; the text itself stays plain. Pointing at a number, or at the comment in the
   panel, shades the words it is on. The marks follow edits, a click on the number opens
   the comment, and a comment whose text is gone shows none. A comment made on whole
   blocks, an older comment, or one whose words were reworded shades its whole passage.
   The panel quotes the selected words, or the passage as it reads, without Markdown marks.
   Selecting text shows the **Comment** action beside it once the mouse button is released;
   Cmd/Ctrl+Alt+M comments and Cmd/Ctrl+Alt+A asks about the selection (plain `C` and `A`
   type). The comment is anchored to the whole blocks the selection touches, and the text
   is saved first. The text column keeps its place when a side panel
   opens, as far as the room left allows.
   Unsaved drafts are backed up in local app storage and restored when you reopen
   their document, including after switching files or closing the workspace. Reopening
   waits for an outstanding save so subsequent typing and undo remain recoverable. If an
   agent or external editor changes the file while a draft is unsaved, the draft is
   preserved and saving refuses to overwrite the changed file; the status row says so.
   Copy the draft before choosing **Reload from disk**, which asks again
   (**Discard my draft?**) before throwing it away. HTML pages are not edited here (item 8).

10. **Take a tour.** **Tour** in the document toolbar walks you through the document on
    the document itself. Each stop puts a spotlight on the passage it explains and a
    speech balloon beside it; the route along the right edge has a pin per stop, placed
    where its passage sits. **Next** and the arrow keys move along, a pin jumps to its
    stop, and Esc steps out one level at a time: a picked passage, the notes, then the
    tour (a note pinned open closes first). Ask about a stop from its balloon — a
    suggested question, **Go deeper**, or your own — and the answer opens as a balloon on
    the same passage. Click any other passage, or select words in it first, to ask about
    that instead; the answer then stays on the passage you picked. A stop can sit on a
    standalone Mermaid diagram in the document: the boxes it talks about light up and the rest
    dims, following the voice sentence by sentence while narration plays.
    **Walk through diagram** in its balloon explains the diagram one part at a time,
    and narration that was playing reads the walk card after card. Tours work on Markdown
    and HTML pages of 1,500 characters or more, are written by the provider under
    Settings → _Q&A and tours_, and are kept while the document view stays open:
    starting an ended tour again costs no new run, opening History or closing the
    workspace drops it. A tour ends when the editor, the composer or a review takes the
    document, or when the document itself changes; the next tour is then written from
    the new text. While a dialog such as Settings is open, the tour waits behind it.
    A task plays the same tour for its plan and for a Markdown document on its canvas:
    **Take tour** has it written in the background, and once it is ready opens the text
    in a read-only view for the tour. **Improve the document** there puts the notes into
    the task's prompt. A plan is toured whatever its length.
    **Model** in **Tour options** picks what tours run on; it is the same choice as the
    tour model menus elsewhere and Settings → _Q&A and tours_. **Reasoning** below it sets
    how hard that model thinks. It is remembered per provider, applies wherever the model
    does, and is greyed out for a model without levels, such as MiniMax.
    **Check against the code** in **Tour options** has the next tour read the project's
    files as well. It is off until you tick it, and a tour with it is a larger, costlier
    run. What the document says and the code contradicts is then listed in the notes as
    **Out of date**, with what the code says and the file and line. While it is on, an
    answer may also come from the code and names its file and line under the answer.
    Every file and line is looked up in the real file before it is shown: one that has
    moved is shown where it is now, one that is not there is left out, and the notes
    say how many findings were left out that way. It needs a Claude Code or Codex
    model. Ticking it has a tour that was
    written without the check written again; unticking it keeps the checked one.
    In a quick edit the code is read in the repository the original lies in, not in the
    private copy. Where no code lies beside the document (a folder of writing, or a
    quick edit of a file outside any repository) the box cannot be ticked, so a check
    that had nothing to read never reports the document as up to date. A repository
    that is your home folder, or holds it, is never read either.
    After a tour, its route stays along the right edge of the document. A pin there
    starts the tour again at that stop, at no new run, until the document changes.
    What the reading turns up about the document is collected as **notes**: a question
    you had to ask that no passage answers, one the document answers in another place,
    and every stop you mark **Unclear in the doc**. The notes button at the foot of the
    route lists them, each with a tick. The copy button copies the ticked notes as a
    brief for any agent; **Improve the document** opens **Compare agents' proposals** on the whole
    document with that brief, so the changes come back as proposals to review. Each note says who raised it: the guide, your question, or you. Notes, unclear
    marks and ticks are saved with the document and offered again on the next tour of the
    same text, also after closing the document or the app, marked **from an earlier
    tour**. A saved file and line is looked up again first. While the code cannot be
    found, saved notes that name a file and line are kept as they are and not offered,
    and what you mark meanwhile is not saved, so the kept notes are not written over.
    Once the document reads differently, its saved notes are no longer offered. A
    task's tour saves no notes.
    With **Voice tours** on (Settings › Q&A and tours; on by default), the balloon also has **Play**
    (or press P): the guide reads each stop aloud, pauses, and moves on to the next.
    Hold V or the mic button beside the Ask field to ask out loud; the question goes
    about the picked passage when there is one, as a typed question does, and its
    answer is read aloud before the guide waits. Picking a passage, typing, opening
    the notes, leaving the document or switching voice tours off stops the voice. Speech and listening
    run on this computer after a one-time download; see [features.md](features.md).

### How it works

- **Editing happens in the Markdown editor, your editor, or the task's terminal.** The app
  watches the open file and re-renders; an external change drops any active selection. The
  Agent view moves the document task's terminal element into the side panel
  (`src/lib/task-terminal-host.ts`): a task panel registers its terminal when it mounts, the
  document borrows it while the view is up and hands it back on release, so the PTY,
  scrollback and fit handling stay the task's. The task is saved on the project as
  `documentTaskId`; one closed or archived since counts as unset. A document opened from a
  task's terminal, chat, card or canvas uses that task, and a task started from the
  picker is adopted unless one was picked meanwhile. Each document still keeps a
  hidden task, id `doc-agent-<project>`, out of the task list, as the workspace's identity
  for tiling, focus and activation; no terminal mounts for it. A question or the comments
  go to the task's agent as a prompt with the file's absolute path (a quick edit's
  original): typed straight in when the agent looks idle (quiet output, no open question,
  and for Claude Code and Codex no hook turn in flight), else held by the document (`document-task.ts`) and typed in once the agent looks idle. It
  is kept apart from the task's own first prompt, which the prompt box holds back behind a
  draft or a resumed session and sends with the project memory; it lives only in memory,
  which is why comments leave the list only on delivery. A second instruction is refused
  while one waits. The agent edits the file directly, so its work is recorded in
  History like any outside edit (item 6).
- **Every file of the project is one click away.** The file tree is `git ls-files`
  (tracked and untracked, ignores respected) minus `.parallel/`, `.worktrees/` and `.git/`,
  capped at 5,000 entries, refreshed on every new head. Opening a file swaps the watcher
  and the snapshot; annotations are filtered to the open file's path, and runs against
  other documents say which. Links resolve against the open document's folder, never
  above the project root.
- **Output is kept.** Each candidate's readable log is appended to
  `.parallel/logs/<run>/<candidate>.log` as it streams (the rail shows the tail); the
  folder is git-excluded through `.git/info/exclude`. The output dialog reads it back,
  capped at the last 2 MB, and re-reads every second while the candidate runs.
- **Dispatch commits pending edits first** as a plain `Manual edits` commit so every run
  has a real base. Only tracked files count as pending edits: untracked scratch files
  and everything under `.parallel/` stay out of that commit.
- **Headless agents.** Each candidate runs the official CLI in print mode inside its own
  worktree under `.worktrees/parallel-doc/`: `claude -p --output-format stream-json`
  with tools limited to Read/Edit/Write/Glob/Grep, `codex exec --json --sandbox
workspace-write` (the sandbox blocks writes outside the worktree, and approval requests are
  off, so no reviewer set in the user's Codex config can allow one). Process exit means the
  proposal is ready. Cancelling kills the CLI's whole process group. OpenCode and Copilot
  expose an unrestricted shell in print mode and are not offered until they can be
  restricted. A model or reasoning level chosen in the composer goes to the CLI as
  `--model … --effort …` (Codex before 0.180.0 gets the level as `-c model_reasoning_effort=…`,
  see [codex-config-flag.md](codex-config-flag.md)), is kept on the candidate in the run record,
  and lands in the `Parallel-Model` and `Parallel-Effort` trailers of the proposal and
  integration commits.
- **The main session stays warm.** One agent owns the project's main session (choose it in
  the composer). Its worktree is persistent (`.worktrees/parallel-doc-main`) so the working
  directory, and with it the provider's prompt cache, never changes; each run resumes the
  session by id (`claude --resume`, `codex exec resume`). After the canonical document
  moves, the next prompt to that session carries the diff since it last saw the file.
  Other agents, and extra candidates from the main agent, are one-shot alternates. While
  the main session is working, a new run can only use alternates.
- **Scope is enforced, not trusted.** Files the agent touched or staged outside the
  document are reverted before the proposal commit and listed on the candidate; the
  proposal commit is verified to contain the document alone. Hunks inside the document
  but outside the selected passage are counted and flagged.
- **Structured rationale.** Every prompt asks the agent to end with a JSON block:
  summary, changes, assumptions, questions, warnings. It opens each candidate in the
  compare view and becomes the commit message.
- **One proposal commit per candidate** on a `parallel-doc/<run>-<label>` branch, carrying
  `Parallel-Run`, `Parallel-Agent`, `Parallel-Candidate`, `Parallel-Scope` and
  `Parallel-Base` trailers.
- **Refinement keeps the canonical base.** A new isolated worktree starts at the original
  run's base, then receives the selected candidate's document before the agent starts.
  The new proposal therefore includes both the original changes and the refinement;
  accepting it uses the existing three-way integration. The run records its source run
  and candidate in `refinement`. Refinement covers the whole proposal because passage
  line numbers may have changed. Dispatch does not commit pending canonical edits.
- **Merging is a run like any other.** One fresh candidate starts at the source run's
  base, the same content every proposal saw, and its prompt carries each chosen proposal
  as a diff against that base, with the candidate's own summary and the reviewer's note.
  The run records `merge` (source run and candidate ids), covers the whole document, and
  never resumes the main session, so a warm session is not moved onto unaccepted content.
  Refining and merging are mutually exclusive on one run.
- **Acceptance is one squashed integration commit** on the checked-out branch, containing
  the document and the run record `.parallel/runs/<id>.json`. A proposal whose base is
  behind HEAD is merged three-way on acceptance and marked stale if it no longer applies.
- **Partial acceptance composes rather than merges.** Changes are grouped into hunks — a
  run of base blocks and the run of candidate blocks replacing it, so an insertion has no
  base blocks and a deletion no candidate ones. The renderer splices the base and the
  candidate at their recorded block offsets, verifying each block still matches the text
  those offsets describe, and sends the result as content; the commit carries a
  `Parallel-Partial: n/m changes` trailer and the run records the counts. Splicing text is
  not the same as splicing structure — markdown separates blocks by a blank line but not
  always by two newlines, so a heading and its paragraph sit on consecutive lines — so each
  seam of a spliced passage is opened to a blank line and the result is parsed back and
  compared, block for block, against the passages the reader picked. A composition that
  does not re-read as those blocks is refused rather than written. Because the composition
  is made from the base, it is written only while the document itself has not moved since;
  otherwise the run is marked stale, as a hand-picked mix has no side for a three-way merge
  to take each declined passage from. Main verifies as well as trusts: it re-reads the base
  and the candidate from their commits and refuses content that is not a mix of the two, so
  a composition the renderer got wrong cannot reach the file. Two removals can want the same
  checkbox — the last block of a document takes every deletion that ends it — so a block
  carries a stack of them rather than dropping the second and leaving a change nobody can
  decline. Keeping every change is still the ordinary git path, untouched. HTML pages are
  accepted whole: their blocks are elements of a parsed page, not spans the composer can
  splice back together.
  Rejection commits the run record alone, so the history view (which excludes `.parallel/`)
  never shows it. Reverting from the history view (**Undo this change**) undoes a commit's content and keeps the
  run records, with a `Parallel-Revert` trailer.
- **Run records are checked on load.** They travel with the repository, so a clone can
  carry records written elsewhere. Worktree paths, branch names and commit hashes are
  validated against what this app would have produced before they reach git or the
  filesystem; a record that fails is ignored.
- **Tour notes stay on this machine.** They are kept in `.parallel/tour-notes.json`
  (`version: 1`), one entry per document with a fingerprint of the text they were raised
  on. Unlike the comments, the file is not committed with the document: it is listed in
  `.git/info/exclude`, like the run logs.
- **Compare view** renders base and candidates with the same renderer, marks changed,
  added and removed blocks at block granularity, navigates by changed block, and hides
  agent identity until you toggle _Show agents_. _Source diff_ swaps the rendering for the
  unified diff. Each candidate has a free-text note stored in the run record.
- **Anchors stay out of the prose.** An annotation records path, base commit, lines, the
  exact quote, the neighbouring text and the nearest heading in
  `.parallel/annotations.json` (`version: 1`). On every version the app relocates it by
  quote; failing that — the normal case here, since an accepted proposal rewords the very
  passage a note hangs on — by similarity, a Sørensen–Dice score over word bigrams, with
  neighbours, heading and the recorded lines breaking ties. The two recorded neighbours also
  bracket where the passage can be: a candidate reaching the block that followed the note
  has passed its end, one reaching back to the block that preceded it has not arrived at its
  start, and either way it is the section next door rather than the passage. That is what
  keeps a note detached when its own section is dropped and a sibling worded almost the same
  survives — and what lets the note follow its passage when the two sections swap places. A passage too unlike the quote, or no further ahead than an unrelated one, shows
  as **detached** rather than being attached to the wrong place. Annotations are committed
  along with the next content or metadata commit, never on their own.
- **Run records are versioned** (`version: 1`) so a format change is a migration.
- **Setup is part of the feature.** Starting a quick edit runs whatever its private copy
  is missing — the folder, `git init`, the starter document, the first commit — so the
  workspace never opens on a folder its own dispatch would reject. Every step is skipped when it is already true,
  and the commit takes the document alone, leaving anything you had staged staged.
  Workspace commits use your Git identity; where Git has none configured, the missing name
  or email falls back to `Parallel Code <parallel-code@localhost>` instead of failing.
- **HTML pages are worked on as pages.** A document that starts with a doctype or `<html>`
  is parsed with parse5 and rendered inline as itself: the body's markup stays whole, so
  its own layout holds, and the innermost block-level elements (a paragraph, a heading, a
  list, a table; not the `<main>` or `<div>` around them) are marked as the blocks. The
  page's stylesheet comes along, scoped to the viewer with `@scope`, `html`/`body` rules
  pointed at the page root, the app's annotation markers kept out of it, scripts and
  `@import` dropped. The block toolbar and an open note are not inside the page at all:
  they float over the window, placed from the block's on-screen position and moved with
  it on scroll, so a page element that clips its overflow cannot trap them and nothing
  in the workspace, the composer included, paints over them. The markdown viewer uses
  the same two overlays. Every block carries its source lines, so selection, the composer,
  annotations, compare marking and history work on the rendered page exactly as on
  Markdown; marks are outlines and markers hang out of the page's flow, so nothing the
  app adds moves the page's own elements. A comment's marker stands just past the end of
  its block's text, level with the block's first line, and keeps inside the block when
  the text runs to its edge. Its comments open on hover or a click; moving onto another
  marker shuts them at once, pinned or not, so one marker's comments show at a time,
  unless a comment in them is being edited. Scripts and external stylesheets do not run
  in this view; a page with scripts reads as the real page instead (`LivePage.tsx`), and
  a tour or review shows this view over it.
- **It lives in two folders.** `electron/documents/` holds the runs, agents, prompts,
  annotations, setup, IPC shapes and the registrar for every channel it owns;
  `src/documents/` holds the UI with its store, types and markdown helpers. The seams are
  `registerDocumentHandlers(win)` and `stopAllDocumentWork()` in main,
  `<DocumentWorkspaceColumn />` in `TilingLayout.tsx`, and the sidebar's Documents list
  (`src/documents/document-list.ts`).
  The one runtime module the renderer imports across the process boundary is
  `electron/documents/shared.ts`.

### How well does parallel work function without conflicts?

Proposal runs isolate their edits in separate worktrees. Dispatch, candidate completion,
manual block saves, comments and acceptance change the project's checkout one at a time, and
wait for a coding task that is merging into it. Dispatch and acceptance also wait for one that
is merging or rebasing elsewhere in the repository. The warm
main proposal session accepts one run at a time; alternates can run concurrently.

The integration test starts three revisions from the same base. Two change different
passages and are accepted concurrently: both edits survive. The third rewrites an already
changed passage: acceptance refuses it, marks it stale and leaves the accepted document
intact, with no unresolved Git conflicts. Existing tests also check that later manual edits
survive a conflicting acceptance. This verifies the Git mechanics with local fake agents;
it does not measure the quality or semantic compatibility of real agents' prose.

Interactive terminals are different: all agents in the document workspace edit the same
checkout, and their filesystem writes do not acquire the app's repository lock. Two agents
editing the same passage can overwrite each other, including while acceptance is underway.
Use isolated proposals for concurrent revisions of the same document, or give interactive
agents separate files and wait for their edits to finish before accepting proposals. A clean
Git merge still needs review for contradictions and duplicated ideas. Partial acceptance
requires the document itself to be unchanged since the proposal's base.

### Not in this slice

Evaluator agents, threaded annotations, rich-text editing,
external stylesheets in HTML pages, and their images set by `srcset` or CSS
backgrounds. Custom agents, OpenCode and
Copilot cannot be picked. Non-document files open in the viewer
as Markdown, so a source file renders as prose rather than as code. The interactive
session's edits are not proposals: they are not compared, and the compare view never sees
them.

---

## The plan

### The constraint that shapes the compare view

**Restructuring is the normal case, not the edge case.** Agents rewrite whole paragraphs by
default, so line diffs on prose are noise from the first day. The cheap answer is not
semantic diffing. It is requiring every proposal to return a structured account of itself:
what changed, why, what it assumed, what it could not resolve.

### Core concepts

- **Document project.** A Git repository holding one or more related documents plus
  sources, assets, annotations, and run metadata under `.parallel/`.
- **Canonical document.** The checked-out branch is the state you see. No agent changes it
  except through an explicit acceptance action. You change it whenever you like.
- **Scope.** Every task carries an explicit scope: a selection, a section, a document, the
  project. Scope is a guardrail; out-of-scope changes are flagged rather than trusted away.
- **Main session and alternates.** One long-lived main session per project holds context
  and is the default target. Other agents spawn alternates from the same base for one task.
  The main session has no special write rights, and after every accepted change it is
  handed the resulting diff.
- **Proposal.** A Git-backed result carrying its base commit, agent, instruction, scope,
  resulting commit, structured rationale, and open questions. A proposal whose base is no
  longer HEAD is stale.

### The loop

1. Open a document project. 2. Read the rendered document. 3. Select a passage, section,
   or document. 4. Write an instruction. 5. Pick agents. 6. Each candidate gets a worktree from
   the same base. 7. Agents return a proposal with rationale and questions. 8. Compare against
   the base and each other. 9. Accept one, refine, or reject everything. 10. The result lands as
   one readable commit, revertible through Git.

### Compare view

Judged on time-to-decision, not on how much it displays. Rationale first, rendered
candidates side by side, changed blocks marked at block granularity, source diff as a
toggle, navigation by changed passage, model-blind by default.

### Git and history

Git holds the content; Parallel Code adds provenance a person can read. One worktree and
branch per candidate, one proposal commit per result, one squashed integration commit per
acceptance, run metadata under `.parallel/runs/`. The history view is derived from Git plus
run records at read time. No separate event log.

### Security model

Official CLI processes, so subscriptions and local config keep working. Repositories,
prompts and diffs stay local except where the chosen provider receives them. Modifying
tasks run in isolated worktrees with explicit scopes and no shell tools. Nothing is
integrated without an explicit acceptance.

### After this slice

Further HTML work, research roles and evaluator agents are deferred until the Markdown
selection → proposals → comparison → acceptance loop proves useful in real writing tasks.
The items below are possibilities, not commitments for the next iteration.

1. Annotations: bubbles on anchors, agent-answered questions, single-keypress dismissal.
2. HTML: the page rendered inline as element blocks with source mapping.
3. Durable anchors and selective integration; research projects with sources and roles;
   semantic comparison by claim and decision.

### Kill criteria

Judging candidates takes longer than writing the passage yourself, or you find yourself
accepting the first candidate without reading the rest. Either means the comparison loop
does not hold for prose, and the answer is to stop rather than to add roles, formats, or
evaluator agents.
