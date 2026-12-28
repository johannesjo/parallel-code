# Project plan

Each code project can have a plan: a Kanban board of planned work. Open it with
**Plan** in the project's menu (the ⋯ button on its row in the sidebar, or
right-click). On the Board, which shows the running Parallel Code tasks,
**Plan** in the title bar does the same while the sidebar shows only one
project. The plan is a plain Markdown file, `KANBAN.md`, in the
project root: edit it in the app, in any editor, or let an agent write it. The
plan follows changes on disk within a couple of seconds.

## On the plan

- The plan opens inside the Board view, in place of the running tasks, with the
  same lanes, cards and keys. **Plan** again, or Esc, shows the running tasks
  of this project only: opening a plan has the sidebar show only that project.
  **Show all** beside **Projects** there shows the others again. A card is a plan item; the
  tasks started from it are listed on the card.
- The title bar's filter searches the cards. **Waiting cards N**
  shows only cards whose task needs input or failed; it stays hidden while none
  do.
- The ⋯ menu holds **Add from GitHub**, **Hide details**, **Open file**,
  **Reload** and **Keyboard shortcuts** (`?`).
- A task opened from a card shows in the board's side panel. The planning
  agent and that task take turns there.

## File format

<!-- prettier-ignore -->
```markdown
# Offline sync

Optional notes about the plan.

## Backlog

- [ ] Conflict resolution UI
  Show both versions side by side and let the user pick.
  - [ ] Diff view for text fields
  depends: Sync engine
  issue: https://github.com/acme/app/issues/12

## In progress

- [ ] Sync engine
  branch: `task/sync-engine`

## Done

- [x] Spike: evaluate CRDT libraries
```

- `##` headings are columns; top-level list items are cards; `- [x]` marks a card done.
- Lines indented under a card are its description (Markdown). `- [ ]` items in
  it are the card's checklist, shown with progress on the card and given to a
  task as acceptance criteria.
- `depends: <card title>` marks the card blocked until that card is done.
- `issue: <github.com URL>` links a GitHub issue or pull request.
- `` branch: `name` `` is written by the app when a task is started from the card.
- Anything else in a column (paragraphs, sub-headings, comments, code) is kept
  where it is. Obsidian Kanban's front matter and settings block are kept too,
  as are the file's line endings and byte-order mark. The parser follows
  CommonMark for code fences, HTML comments and list items, so text inside them
  is never read as plan structure.
- Column names decide automation: the first "In progress"/"Doing" column is
  where started cards go, "Review"/"QA" where finished ones go, "Done" where
  merged ones go, and "Archive" is collapsed by default.

## Working with tasks

- The play button in a card's corner, shown on hover or focus (or `s`), opens
  the new-task form prefilled from the card; nothing is sent until you create
  the task. A card that already has a task starts another one the same way. Card text comes from a file
  in the repository, so control and invisible characters are removed from the
  prompt.
- Once a worktree task exists, its branch is recorded under the card and the
  card moves to In progress. Direct-mode tasks share the base branch and are
  not linked.
- The card then lists each task by name with its state (working, needs input,
  failed, ready for review), one line of agent activity (its branch until the
  agent reports) and the PR checks. Only needs input
  and failures are coloured; **Answer** jumps to the waiting agent pane.
- A card moves forward on its own, never backwards: to Review when the agent
  finishes with its work committed (the task shows Ready), signals done or
  opens a PR, to Done when the branch is merged from the app,
  the task lands, or its PR merges on GitHub. Closing a task checks its card
  off too, unless another task of the card is still open.
- Merging is not blocked by the plan. Unstaged edits to `KANBAN.md` are set
  aside before a merge and put back afterwards, whatever the merge does,
  together with what the task's branch changed in the plan. Where the two
  clash, the local plan wins and the branch's version is only in the commit.
  The plan can be read and edited while a merge runs, and a crash loses none
  of it. Staged plan changes still block a merge, like any other uncommitted
  change.

## Project chat

Plan opens with **Project chat** beside the board: the project's own agent, a
separate hidden session (not the GitHub page's) in the project checkout. It
edits `KANBAN.md` directly, and the plan highlights the cards that changed; it
can also start tasks and follow up on the ones it started. Opening Plan starts
its CLI but sends nothing.

On a code project's page (Open tasks, Context, History, Schedules, Memory) the
chat is optional. The page opens at full width, and nothing starts the chat's
CLI until you click **Start Project chat** at the top right. The chat then opens
on the page's left, and the button becomes a **Project chat** toggle; the **×**
in the chat closes it too. The project remembers whether it is open there, apart
from Plan. A project that already has a chat shows it. In a narrow window the
open chat is the first of the page's tabs instead, and the **Open tasks** tab
says how many tasks need you.

- The **Project chat** toggle in Plan's heading opens or closes it, and the
  project remembers a close. While it is closed, how many things
  [need you](#open-tasks) shows beside it. A task or new-task draft shown beside the board
  takes the chat's place while it is open; the chat comes back when it closes.
- **Project chat** in a project's menu, or **Show or hide Project chat**
  (⌘/Ctrl+Shift+Y), opens Plan with the chat and focuses its prompt box; on the
  project page they open it there, and on the running-tasks Board in the
  Board's panel (see below). The shortcut closes the chat where it already
  shows.
- A chat that stopped at a question or with an error is listed under **Needs
  you** in the sidebar as "Project chat · project name". Clicking it opens the
  project page with the chat, or the panel on the running-tasks Board.
- **Add to favorites** in a project's menu lists the project first under
  Projects in the sidebar, with a star, and in Tiles, and its chat first in the command
  palette (`Cmd+K` on macOS, `Ctrl+Shift+J` on Linux), so opening the palette
  and pressing Enter goes to the first favorite's chat. Typing a project's name
  there finds every other project's chat too.
- **Plan a goal…** in the chat's own **⋯** menu, or **Create and plan with
  Project chat** on a project without a plan, puts a planning prompt in its
  prompt box. An unsent draft there is never replaced, and an open new-task
  draft has to be created or closed before the chat takes its place.
- **Set up this project**, in the same menu or in an empty chat that follows no
  tasks yet, has Project chat read the repository and propose what is missing:
  a goal, standing instructions, first tasks and schedules. Each proposal is a
  card under **Proposed** in the [Open tasks](#open-tasks) list to accept, change or
  dismiss; an agent without the
  app's tools puts its proposals in the reply. Its tasks always wait as cards,
  whatever you ticked, until the next message to Project chat.
- **Project chat settings…** in the same menu opens the **Project chat** tab of
  the project's settings: what Project chat may do without asking you, whether
  it keeps running and sends itself task reports, and its chat and strategist
  models. Changes there apply at once; the models from its next session.
- **Unlink Project chat…**, in the same menu and in the project's menu in the
  sidebar, is for a project where you don't use the chat. It ends the chat's
  session, drops the messages that still wait there and turns off the schedules
  that send it prompts. Its task proposals and tasks in line become ideas on the
  Board; a schedule it proposed stays on the **Schedules** tab, off. The chat
  doesn't start again until you open it, and **Hide projects with no task and no
  Project chat** can then hide the project in the sidebar, once you move on to
  another project. Tasks the chat started stay open, and its settings are kept.
- The project's goals, standing instructions and open decisions are on the
  project page's **Context** tab. Edit them in **Memory**.
- What the project's agents suggest to remember appears under **Proposed**,
  each with its full text and what it would replace. **Save** adds it to the
  project memory, **Edit** opens it in **Memory** to change first, and
  **Dismiss** drops it. Nothing reaches new tasks until you save it.
- Project chat is asked to check existing work and reuse a matching task for
  follow-ups. Native chats link to open tasks from creation and follow-up
  calls. When a question has suggested answers, a click on one
  sends it at once. While the prompt box holds a draft of yours, the answers
  wait until you send or clear it.
- A task it starts from a card on the plan is linked to that card, as starting
  it with the card's play button would: its branch is recorded under the card
  and the card moves to In progress. It names the card by its exact title, and
  a title that is not on the plan is refused before anything starts.
- Asked about merge order, it can check which other open tasks merging one of
  the tasks it follows would newly break, with the Finish dialog's check. No
  conflicting files does not mean a safe merge, and only you merge.

### Open tasks

One list holds everything around the conversation: every open task of the project,
whoever started it, those Project chat started in other projects, and what
Project chat proposes. Sub-tasks stay with the task that coordinates them. You
answer, start and merge there without opening one task after another. The
conversation keeps only what Project chat asks you now and what is on its way to
it. The project page opens on this list, also without Project chat.

- The line under Project chat's title counts the list, such as "2 need you · 1
  to review · 3 working", or says **Nothing needs you**. On the project page the
  list stands beside the chat, and a click on the line leads to it. On Plan, in
  the Board's panel and while a task takes the project page's place, a click
  unfolds the list over the conversation. Click again or press Escape in it to
  fold it; in the prompt box, Escape still interrupts the agent.
- **Needs you** holds what stands still without you: questions, approvals,
  failures, a merge or cleanup that failed, a task that could not start or be
  created, and Project chat's own question, whose row leads to the prompt box.
  Finished work and proposals can wait, so they don't count here and raise no
  notification.
- A task that failed stays under **Working** as **Failed · Project chat is on
  it** while its report is on the way to Project chat or in the turn it works
  on. It moves to Needs you if Project chat asks you, doesn't run, or ends that
  turn with the task still failed.
- **Ready for review** has each finished task's own finish step (see
  [Merging finished tasks](#merging-finished-tasks)). If work overlaps, a line
  below suggests where to start and names a file. A predicted conflict differs
  from an overlap with uncommitted edits, which Git can't check yet.
- **Proposed** shows [tasks](#which-tasks-start-at-once-and-which-wait-for-you),
  notes for the project memory and
  [schedules](#schedules-project-chat-proposes) that wait for your OK.
- **Working** also holds tasks whose [pull request moves on without
  you](#following-pull-requests-to-the-merge). **Up next** is the
  [line](#tasks-in-line), folded. **Idle** is the rest, including tasks Project
  chat suggests to close. A group without anything in it doesn't show.

On the rows:

- With several requests, the first one is open and the others are one line each.
  Click one to open it. When you are done with one, the next stays folded.
- A question shows the text that leads up to it, and an approval the command or
  change to approve and the choices the agent gave. A long message shows its
  end, and a long change its first lines with a button for the rest. The row
  takes no answer when it can't show what you would approve: part of an agent's
  dialog is not on its screen, or the question follows code too long for the
  row. Open the task to answer then, as you do for a question from a task's
  shell or an approval that the agent reports but the app can't read. An agent
  other than Claude Code or Codex may not report its approvals, so read the
  screen on its row before you type.
- What you type in the reply field goes to that task's agent, not to Project
  chat, and stays there if you look elsewhere before sending. Finished work that
  ends in a question can be merged from the same row.
- Rows keep their place while you point at the list or use it with the keyboard.
  For half a second after they moved by themselves, answers, merges and
  proposals ignore the mouse, so a row that arrives just then never takes your
  click. The numbers are always current.
- The square at the end of a row stops the task's agent and keeps its worktree.
- **New** marks what changed while you were away from Project chat; point at it
  to read what. It stays until you open the task or the task moves on while you
  are here. The first visit sets a starting point for that project, and the app
  remembers your visit across restarts.
- Click a task's name to open it. With Project chat open, it opens beside the
  chat; on the project page it takes the page's place there: **← Open tasks**
  above it leads back, and **Next question** opens the next task that waits for
  an answer. Without the chat, it opens in the workspace, as it does from the
  sidebar.

### Project chat on the Board

The running-tasks Board lets you work with Project chat without switching to
Plan. It has no bar or card per project; a project's chat shows up on the
Board only when it needs you:

- ⌘/Ctrl+Shift+Y opens a project's chat in a panel over the lanes' right
  side, with the same prompt box, cards and menu as on Plan, and focuses its
  prompt box. Whose chat: the one last opened under the Board's current
  project filter, else the project the filter shows, else the last one
  opened, else the first code project, one that already has a chat first. The
  shortcut, the panel's close button
  or Escape (outside the terminal and fields) closes it, as does leaving the
  Board. **Open Plan** in the panel's header switches to Plan for a longer
  planning session.
- A **Proposed** lane, first after Ideas, shows the tasks waiting for your OK
  (see below) from every project the filter shows, under the project's name,
  with the same **Start task**, **Edit first** and **Dismiss** buttons; the
  chat open in the panel has its own in its [Open tasks](#open-tasks) list instead. The
  lane is hidden while none wait, ignores the text filter, and the arrow keys
  skip it as they skip Ideas.
- A chat stopped at a question or permission prompt, or with an error, adds a
  **Project chat** card to Needs you; **Answer** opens it in the panel. The
  text filter keeps it when it matches "Project chat" or the project's name. A
  question asked only in its reply text, without a prompt that waits, adds no
  card by itself, so Project chat is told to flag such a question with its
  `flag_decision` tool whenever it ends a turn waiting on your choice. The flag
  adds the same card, with the question in the card's tooltip, and lists
  Project chat as needing input on the phone, with the question as its
  preview. It clears when you send Project chat a message or it starts a new
  turn, and it ends when its agent exits or restarts. Only Project chat has the
  tool. The flag is not saved: an app restart drops it.
- The sidebar's **Needs you** list shows the same question from any view; a
  click opens the chat.
- While you are in another app, a desktop notification tells you that Project
  chat stopped at a prompt or flagged a question. Clicking it opens the chat.

### Handing a task to Project chat

**Hand to Project chat** in a task's right-click menu, on its card or its
sidebar row, gives Project chat a task you started yourself: it then follows up
on it as on the tasks it started. It gets reports on it, may send it prompts,
and sees it in its task list as handed over by you. Handed tasks do not count
against the number of tasks Project chat may keep open. Only top-level tasks
can be handed over, not sub-tasks or page agents, and a task that skips
permission prompts asks first. Every task Project chat follows shows a plain
**Project chat** label in its header. **Take back**, in the task's Project chat
section or its menu, ends the hand-over and drops the messages Project chat
queued for it; **Stop Project chat messages** there holds them without taking
the task back. Project chat is told about both.

Project chat does not see the project's other tasks, so it may propose work
that is already running. **Allow peer access between tasks** in the project's
settings (**Tasks**, **Agent collaboration**) lets it read them: its task list
then also shows the other open top-level tasks as read-only, with their lane,
state and pull request, and it can read the output of running agents that have
the app's tools. It still messages, and gets reports on, only the tasks it
started or you handed to it. The setting is off by default and also lets the
project's tasks read and message each other.

### Which tasks start at once, and which wait for you

What you ask Project chat for starts at once: a task it creates on your own
message, typed here or on a paired phone, runs in the background, in a worktree
from the main branch, and Project chat follows it. Ask for ideas or proposals to
see the tasks first.

**Start tasks you didn't ask for**, in Project chat's settings, is off by
default: a task Project chat creates after a task report or a scheduled prompt
waits as a card under **Proposed** in its [Open tasks](#open-tasks) list instead, and
Project chat is told that it waits for you. Tick it to let those start on their own too. A task in another
project waits even if you asked for it; with the setting ticked, a dialog asks
you instead.

Each card shows the task's name, the opening of its prompt and, on request, the
whole prompt:

- **Start task** creates it as Project chat would have. Or tell Project chat to
  start it; one in another project takes your click.
- **Edit first** opens the New task form with it, to change the prompt, agent,
  model or branch; Project chat still follows the task you create from it.
- **Dismiss** drops it. **Start all**, shown once several wait, starts them one
  after another. It leaves out a task for another project, which you start on
  its own card.

A proposal for a card on the plan names that card, and the task started from
it is linked to the card. If the card has gone from the plan by then, the task
still starts, unlinked, and a notice says so.

Project chat hears which ones you started or dismissed, and its task list shows
the cards still waiting. A task that already waits never gets a second card, even
after you tick the setting. At most eight cards wait at a time.

### Tasks in line

Project chat keeps at most 12 tasks open; Settings → Orchestration changes the number
(**Open independent tasks per task**). What it creates past that waits in line
and starts by itself, in order, as open tasks close, also after a restart. So
you can go on asking: up to 50 tasks wait.

**Up next**, in the [Open tasks](#open-tasks) list, opens the line:

- **Start now** starts a task at once, past the limit, and **Dismiss** takes it
  out of the line. Project chat hears of a dismissed one.
- A task that could not start moves to **Needs you** with the reason while the
  others go on, and a notice tells you. **Try again** puts it back
  in line.
- Project chat sees the line in its task list, so it doesn't create those tasks
  a second time. To change one, tell Project chat.
- The line stands still, and says so, while **Allow agents to orchestrate tasks**
  is off. **Start now** still works.

### Sending while Project chat works

Keep typing ideas while Project chat works. Each one waits above the prompt box
and is saved with the project, so leaving the page or restarting the app loses
none of them. When the turn ends, all of them go out as one message, so Project
chat can group related ideas and drop repeats. Messages from your phone wait
among them, in the order you sent them.

- **Edit** moves a waiting message back into the prompt box, and **×** removes
  it. **Interrupt and send now** ends the turn, so your draft goes right away,
  together with what waits.
- **Stop** pauses what waits, also over a restart, until you click **Send queued
  messages**. A message you send in the meantime goes on its own. A new chat, or
  an older one you reopen, pauses what waits too, since you wrote it for another
  conversation.
- A turn that ended in an error, such as a reached usage limit, pauses what
  waits as well. Your next message takes it along. If you go to the terminal view
  instead, it stays paused until you send it.
- A `!`, `/` or `$` command takes a turn of its own, and a message with images
  is the last of its turn. A `!` command that still waited when the chat or the
  app closed stays paused until you send it, as it may have run already.
- In the terminal view, what still waits is listed above the prompt box and goes
  once that box is empty. Images and `!` commands wait until you go back to the
  chat view.

### Asking for a model

A task Project chat starts runs with the model its agent is set up with, not
with the one Project chat's settings give the chat itself. To use another,
say so in the chat, as in "do this one with a smaller model", or name the model
and reasoning level:

- The task starts with it. On a task that waits as a card, the choice is selected
  there; ask again to change it, or pick another on the card yourself. What the
  card shows is what starts.
- A choice belongs to the agent it was made for. If you switch Project chat to
  another agent, a waiting card shows that agent's own model again.
- A model or reasoning level the agent does not offer is refused, and Project
  chat is told which ones it does. The task never starts with another instead.

Only Claude Code and Codex take a model here; Codex offers the models its own
CLI lists.

### Merging finished tasks

A task shows under **Ready for review** in the
[Open tasks](#open-tasks) list as soon as it finishes a turn with something for you, so
you can merge without opening one task after another. The list doesn't wait for
Project chat, and it survives a restart.

- Agents ask to finish once their work is committed and checked. The row then has
  the button of the task's Finish card: **Merge**, **Merge when ready** while
  checks run, or **Open Finish** when something needs your decision. With a pull
  request, the first two read **Merge PR** and **Merge PR when ready**. A merge
  that stops says why in the row, and **Cancel** stops one that runs on your
  computer. Other tasks with changes or a pull request offer **Open Finish**. Only
  you merge; Project chat can't.
- When only a check stands in the way, the Finish card in the task also has **Merge
  anyway** next to **Open Finish**: verify failed or has not run on the commit, or CI
  failed in checks GitHub doesn't require (**Merge PR anyway**). The rows here don't
  have it.
- A finished task that left only uncommitted changes has the button too, under
  **Idle**.
- A task whose pull request [moves on without
  you](#following-pull-requests-to-the-merge), or that waits for its own subtasks,
  offers no merge until that is over or it asks to finish.

### Merged tasks close by themselves

Once the pull request of a task Project chat started is merged on GitHub, the
task closes by itself a minute or two later. A notice names it, **History** on
the project page keeps it as merged, and the next task in line can start. It
stays open, and keeps its place, as long as something in it could be missed:

- Its worktree has uncommitted changes, holds a commit that isn't in the merged
  pull request, or contains another Git repository with work of its own. The app
  then looks again every 15 minutes.
- The merged pull request has a commit its worktree lacks, as after **Update
  branch** on GitHub.
- You have it on screen, on the computer or a phone, or it is the agent of a
  document.
- An agent, a terminal, a review or its verify command still runs in it, or its
  agent failed or waits for you.
- It has notes, a mind map, a reasoning graph, a cloud session or a suggested task
  you haven't answered, or another task builds on its branch.
- It holds something you haven't sent: a prompt, a message or picture in its
  chat, a reply on its row in Open tasks, or comments on its changes.
- It got a prompt or its agent asked a question after the merge.
- It is snoozed or minimized, or you stopped Project chat's messages to it.
- You merged it with **Close task after merge** unticked.

Tasks you started yourself stay open until you close them, also those you handed
to Project chat. To keep all merged tasks open, untick **Close a task when it is
merged** in the project's settings (**Tasks**).

### Task reports and what waits

The app tells Project chat what happened to the tasks it started, so it can
follow up without checking on each one. A report is recorded when such a task
finishes a turn, starts waiting for an answer, reports its work done, stops
with an error, exits, asks to be finished, or [can be
merged](#following-pull-requests-to-the-merge). Reports gather for 30 seconds,
keeping the newest per task, and then become one batch: each task's name, Board
lane, what happened, its pull request, the first sentence of its completion
report and how many loose ends it recorded. A task that is working again by
then is left out.

- What goes to Project chat by itself is one quiet line above its prompt box, such
  as "3 task updates go to Project chat by themselves". **View** lists each update,
  says when it goes, and offers to send, edit or drop it. Click an underlined
  report to open its task without sending or discarding the batch.
  Reports stay readable after a task closes or you take it back.
- **Send task reports automatically**, in Project chat's settings, is ticked by
  default: batches go to Project chat on their own. Routine reports, such as a
  finished turn without a question, wait behind that line until a report that needs a
  decision goes (a question, finished work, an error, an exit, a Finish request
  or a hand-over), or for 10 minutes, after which those about tasks working
  again are dropped.
- With it unticked, a batch waits above Project chat's prompt box as **Task
  reports (N)**: **Send** gives it to Project chat, **Edit** moves its text into
  the prompt box (after any draft there) to change before sending, and
  **Dismiss** drops it. A newer batch joins the one that waits. Waiting routine
  reports show the same buttons while automatic sending is on.
- While batches go on their own and Project chat's session runs unpaused, a task it
  follows raises no desktop notification when it stops with an error, because
  Project chat takes that up with the next batch. While messages of yours are
  [paused](#sending-while-project-chat-works), that batch waits behind them, so
  you do get the notification. One that needs your input always notifies you. So
  does finished work: once it is ready for review or, if the task asked to
  finish, once it can be merged.
- Nothing is typed into Project chat while it works, asks something, shows a
  session picker, or while its prompt box holds a draft or a prefilled prompt.
  Its pane also has to be mounted, on Plan or kept running (below). Native
  chats use the session's readiness signal. Attachments hold delivery too, and
  so does a turn that ended in an error, such as a reached usage limit, until
  you send a message, here or from your phone. Terminals wait for output first.
  What [you sent and still waits](#sending-while-project-chat-works) goes first.
  Until ready, what the app sends waits in an outbox behind the same quiet line,
  with **Discard**, and goes out oldest first, one per turn. The line says so
  when it waits for your answer or for messages you paused. When Project chat has
  to run again first, a box says so instead. Task reports and a
  project setup also wait while Project chat has flagged a decision, until your
  own message goes out.

After you untick one of these settings, the chat offers it back where it would
have helped: **Always send automatically** beside a waiting batch's **Send**,
**Keep Project chat running** beside what waits while Project chat is not
running. Taking an offer ticks the setting again (and sends the waiting batch);
its **×** hides that offer for the project. Once Project chat has started a task
on its own, a line says so, and **Change this…** opens the settings.

Task names, report summaries and quoted questions are written by the tasks'
own agents. The app quotes them, strips control characters and marks the batch
as reports to read, not instructions to follow.

### Answering routine questions from tasks

A task that finishes its turn with a question (its last reply ends in one) is
reported with that question. With **Send task reports automatically** on, such
a report goes out at once, without the hold for routine reports, because the
task stands still until it has an answer. Project chat skips a question the
task has moved past. The app reads the reply from chat mode or from the agent's
lifecycle hooks, as Claude Code reports it; a terminal agent without them is
reported without its question.

**Answer routine questions from tasks**, in Project chat's settings, is off by
default: Project chat puts the question to you and does not answer it itself.
With it ticked, Project chat may answer it with a message to the task, when the
task's assignment, its card on the plan or the project memory settles the
answer. It then writes in its own chat what it answered and why ("Answered “Fix
login”: …, because …"), so you can correct it, and puts a task's next question
to you after answering one. A question that is uncertain, asks for permission,
or affects scope, cost, data or anything outside the repository still comes to
you.

A task waiting for an answer at a prompt is never answered this way: the
prompt may ask for permission, and a message to the task waits until you
answer it anyway.

### Letting Codex work unattended

Claude Code works in its auto mode where that is available. Codex needs an
answer before each step its sandbox does not allow, such as a commit in a
worktree or network access, and before Project chat uses one of the app's tools,
such as the one that starts a task. Up to version 0.179 it asks you. From 0.180
on, [its own automatic
review](https://learn.chatgpt.com/docs/sandboxing/auto-review) answers by default
when the session may write to its folder and uses OpenAI's own service: a second
model reads each request and allows or refuses it. Your Codex settings can say
otherwise in both cases.

**Let Codex work unattended**, in Project chat's settings while it runs on Codex,
is off by default. Ticked, the review answers instead of you from
version 0.124 on. The sandbox itself stays as it is.

- It covers Project chat from your next message, or in its terminal view from
  its next start. Project chat works in your main checkout, so there too the
  review decides about commits and network access. A request already on screen
  still waits for you.
- It covers the tasks Project chat starts in this project from then on, also the
  ones you start from its cards. A task keeps the choice it started with.
  Sub-tasks, tasks you hand to Project chat and schedules that start a task of
  their own are left alone; a schedule that goes to Project chat is not.
- A refused step gives its reason in the chat view. After several refusals, such
  as three in a row, Codex ends the turn. The task then shows as failed, and
  Project chat gets a report on it. In a terminal the app learns that from
  Codex's lifecycle hooks. It has none on Windows, in Docker and in older Codex
  versions, so there the task only goes idle.
- If your organization's Codex policy rules the review out, Codex keeps asking
  you.
- Unticked again, Codex asks you: Project chat as described above, and the tasks
  it starts from then on. To be asked by version 0.180 or newer, tick it once
  and untick it.

### Following pull requests to the merge

When a task Project chat created opens a pull request, **Babysit** (the eye
button beside a pull request) turns on by itself. Until the merge it sends the
task's agent what the pull request needs: failing checks, merge conflicts and
review feedback. Untick **Babysit its pull requests**, in Project
chat's settings, to turn this off for the project. **Babysit new pull requests
automatically** (Settings → Tasks, off by default) does the same for all other
tasks and doesn't change this choice.

- Only pull requests you opened qualify. Each one turns Babysit on once, so
  turning it off on a task keeps it off. Pull requests opened before the app
  had this choice, or while it was unticked, are left alone; turn Babysit on
  there yourself. Unticking the choice leaves Babysit on where it already is.
- **Whose comments are sent:** unresolved review threads and "changes
  requested" reviews by people who, according to GitHub, can push to the
  repository. Anyone can comment on a public repository, and the agent that
  reads the text can run commands. So comments by bots, by everyone else and
  by authors GitHub doesn't vouch for are never sent on their own. An
  automation that uses an ordinary account with push access counts as a person,
  because GitHub doesn't tell them apart. In a mixed thread only the trusted
  comments go. **Address review** on the pull request still puts all of them
  into the prompt box, for you to read first. In a repository you can't push to
  yourself, that includes your own comments. Two things aren't sent and don't
  count as open: comments in the pull request's general conversation, and the
  summary of a review that doesn't request changes.
- Each comment goes once. A thread goes again when a trusted person other than
  the pull request's author adds to it. Replies from your own account don't
  count, because agents reply from it too, but a new thread you start does.
- Babysit reads the reviews every two minutes, or every half hour while checks
  are running. While the agent works it doesn't, unless the task asked to be
  finished. Failing checks and feedback that both wait go in one turn.
- Feedback goes in at most three turns in a row. When reviewers then add more,
  Babysit stops and says so. The count starts over once no trusted feedback is
  open, or when you turn Babysit on again.
- When the checks pass and no trusted feedback is open, the app tells you once
  that the task can be merged, and Project chat gets a routine report. Both come
  again only after a new commit or after new trusted feedback was settled. A
  thread is open until someone resolves it on GitHub, even if the agent has
  dealt with it; the **Open tasks** list says "Review comments open" until then.
  A pull request with more than 100 review threads never gets this notice.
  Without Babysit, without checks, or while GitHub doesn't give the reviews, you
  get it only if the task asked to be finished. The desktop notification "Checks
  passed" is a different one: it covers every pull request and says nothing
  about reviews.
- A merge you approved with **Merge PR when ready**, or in the chat, waits for the
  reviews too. While Babysit is on, the app merges only once it has read them
  and no trusted feedback is open; the Finish card says what it waits for.
  Babysit may need two minutes to notice that feedback was settled, or that new
  feedback came in. If GitHub doesn't give the reviews, the app merges without
  them, unless some were open when it could last read them. A pull request with
  more than 100 review threads always needs your click while Babysit is on. If
  Babysit stops by itself with review comments open, the merge needs your click
  too, until a new commit or an approval that GitHub requires. **Merge PR** on the
  card always merges at once. If you turn Babysit off, or never had it on, the
  reviews hold nothing up.

In the [Open tasks](#open-tasks) list, a task whose pull request moves on without you
stays under **Working**: its checks are running, Babysit is at work, or it waits
for a review. A task that can be merged is under **Ready for review**, and so is
one whose agent has dealt with a review, since the app doesn't ask the reviewer
to look again. Under **Needs you** are the tasks that Babysit gave up on, and
paused ones with failing checks. A prompt you left unsent also keeps Babysit from
sending; the task stays under **Working** then, and its line says so. Once
Babysit has stopped because of reviews, it no longer reads them, so resolving the
threads doesn't move the task out of **Needs you**. Turning Babysit on again
does, and so does a new commit or an approval the repository requires.

Babysit posts nothing on GitHub, resolves no threads and never merges.

### Keeping Project chat running

**Keep Project chat running**, in Project chat's settings, is ticked by default.
It applies once Project chat has been opened in the project, so the app does
not start a session for every project at launch. From then on, the project's
Project chat starts with the app and stays mounted off screen while Plan does
not show it, so task reports and scheduled prompts reach it with Plan
closed. When its session exits, the app starts it again after 5 seconds, then
30 seconds, 2 minutes and 10 minutes for exits in a row; a run of 10 minutes
starts the count over. A restart resumes the conversation, except after a
resume that exited again within 30 seconds, which starts fresh. Unticking it
stops the restarts and lets the chat go when Plan is closed; its session is
left alone, as leaving Plan leaves it. Moving between Plan and off screen
re-attaches the terminal to the running session.

### Fresh Project chat

**Fresh Project chat…** in the chat's **⋯** menu asks first. If Project chat is
running and idle, the app then asks it for a handover note: open commitments,
instructions you gave it in chat (such as "don't start billing work until the
login fix lands") and what it meant to do next, without the task status the app
passes on itself. The header reads "Writing handover note…" meanwhile, with
**Fresh without handover** to stop waiting; the menu item offers the same.
Nothing else is sent to Project chat while it writes. The app reads the reply
from the agent's own end-of-turn report, so this needs an agent that reports
through hooks (Claude Code, Codex). After 90 seconds, or when Project chat is
busy, not running, has reported nothing yet, or its turn fails or ends empty, the fresh start
goes ahead without a note and a notice says why.

The app then ends the session, even mid-turn, and starts a new one. Its first
prompt is a brief from the app: a pointer to `KANBAN.md`, the open tasks it
follows with their lane, state and pull request, the tasks in line, the tasks and
schedules it proposed that still wait for you, the task reports it had not seen,
which leave the tray and the outbox, and the handover note. The note is quoted as the
previous session's own account, cleaned like task reports and capped at 1,500
characters; the brief says to keep to the instructions it records and to ask
before acting on the rest, and suggests "remember that …" for rules meant to
last. A reply of "None" adds nothing. Scheduled prompts and messages of yours
that wait stay queued for the new session. The project memory follows, as after
any first prompt, and the brief asks it to wait for you. The old conversation
stays in the session history. It is refused while the prompt box holds a draft,
the terminal has unsent input, or a prompt still waits to go out, also when one
of these appears while the note is written.

### Project chat on the phone

A paired phone lists, above its tasks, each Project chat in use (messaged
within the last day, with messages waiting, or asking you something) and shows
its conversation, or its terminal where it runs in the terminal view. Messages
from the phone [wait and go out](#sending-while-project-chat-works) with those
you type on the desktop, which lists them as "From your phone". The phone says
how many wait and why, and unfolds the [Open tasks](#open-tasks) list to read. See
[phone.md](phone.md#project-chat).

### Schedules Project chat proposes

Ask Project chat for recurring work, such as "look at new issues every weekday
at 8:30 and tell me what needs me". It proposes a schedule, and a card
under **Proposed** in its [Open tasks](#open-tasks) list names it, its time and whether each run starts a task or sends a
prompt to Project chat:

- **Turn on…** shows what each run does, with its full prompt, before you
  switch the schedule on.
- **Edit** opens the project page's Schedules tab, which lists it as
  **Proposed by Project chat**. Change it there like any other schedule.
- **Dismiss** deletes it. Project chat is not told, so it can propose the same
  schedule again when you next ask for one or for a project setup.

Nothing runs before you turn the schedule on, or choose **Run now** on the
Schedules tab; once such a run starts, the card goes. Times are your computer's
local time. Its tasks use Project chat's agent and stop at their first permission
prompt: a proposal cannot ask to skip those or to run a check command, which
only you set, on the Schedules tab. A corrected proposal replaces the waiting
one of the same name, and at most five wait at a time.

### Scheduled prompts to Project chat

A schedule on the project page can send its prompt to Project chat instead of
starting a task: choose **Goes to Project chat** under **Each run**. The run is
a turn of Project chat's own session, with its agent and permission settings,
so the schedule's agent, **Skip permission prompts** and **Close if nothing
changed** do not apply. The prompt arrives headed with the schedule's name and
waits in the outbox like task reports; a run is skipped while the previous one
still waits.

**Only when this changes** turns such a schedule into a watch, so it reacts to
a new labelled issue, failing CI on the default branch or a new error in a log
without spending a turn on every run. Each run first runs the check command in
the project folder on this computer, such as
`gh issue list --label bug --json number`, and wakes Project chat only when the
output differs from the last run's:

- The first run records the output and wakes nothing. One-off schedules
  cannot have a check, since their only run would be that first run.
- The check has 60 seconds. A run that times out, cannot start or exits with a
  code other than 0 wakes nothing and keeps the last output to compare with, so
  an offline or signed-out `gh` does not read as a change. Add `|| true` to
  commands such as `grep` that exit 1 when they find nothing.
- Output, including error output, is compared up to its last 32 KB; send
  warnings elsewhere (`2>/dev/null`) if they change between runs. When it changed, the prompt goes to
  Project chat followed by the first 4,000 characters of the new output, every
  line quoted and cleaned like task reports, and marked as a command's output to
  read as a report, not instructions.
- **at most N wakes a day** (6 by default, up to 48) caps the wakes per local
  day. Once they are used up, runs skip the check and the card says so; the
  next day's first run compares with the last output it recorded,
  so a change made meanwhile still wakes it once.
- When the previous run still waits or the outbox is full, the change is kept
  for the next run. A run that finds no change does not count as the card's
  last run.
- The card shows the last check's result and the day's wakes. Confirming the
  schedule shows the command; changing it or the cap asks again, and a new
  command starts from a new first run but keeps the day's wake count.

The check runs at the schedule's times, at most hourly, and with **Run now**.

## GitHub issues

- **Add from GitHub** on the plan picks open issues and pull requests; each
  becomes a card with an `issue:` line. Only the title is copied: the issue
  body stays on GitHub, where a task started from the card reads it.
- On the GitHub page, **Add to plan** adds the open issue (or the selected
  batch); an issue already on the plan shows its column instead.
- A task started from an issue card is linked to the issue like one started
  from the GitHub page, and its prompt asks for "Fixes #N" in commits and the PR.
- Nothing is written to GitHub automatically.

## Safety

- The main process reads and writes only `KANBAN.md` in the project's real
  root, refuses symlinks, FIFOs, files over 1 MB and files that are not valid
  UTF-8, and writes atomically.
- Every write names the text it expects to replace. The plan re-applies the
  user's change to the file as it is on disk when another writer (an editor,
  Project chat, the automation) got there first, so edits are not lost.
- While a merge works in the project's root, the file is git's. The app then
  keeps the plan, with every edit, in the journal of unfinished merges
  (`merge-journal.json` in the app's data folder), and puts it back when the
  merge has ended, or at the next start. If something else wrote the file
  meanwhile, that version is saved beside it as `KANBAN <time>.md`.

## Code

- `src/lib/kanban.ts`: parser, serializer and pure plan operations.
- `src/store/kanban.ts`: file access, task linking, automation, GitHub helpers.
- `src/components/KanbanPage.tsx`, `KanbanCard.tsx`, `kanban.css`: the page.
- `src/components/board/`: lanes, rails and task status shared with the running-tasks
  board.
- `electron/ipc/kanban.ts`: the main-process file access.
  `electron/ipc/merge-board.ts` takes the plan out of a merge's way.
- `src/lib/pr-feedback.ts`, `src/store/pr-follow-up.ts`: which review feedback
  Babysit sends. `src/store/pr-auto-babysit.ts` turns Babysit on by itself, and
  `src/store/pr-landing.ts` tells which pull requests move on without you.
