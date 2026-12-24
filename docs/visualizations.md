# Visualizations

Status: first version built. The engine, the full-window view, five built-in pages (**Star map**, **Star map 3D**, **Skyline**, **Garden** and **Village**), import of your own pages and agents offering a page from their task are in. History and per-task detail come later (see [Not yet](#not-yet)).

A **visualization** is one small web page that draws your agents' live work any way you like: a star map, a farm, a control room. The app hands the page a snapshot of every open task across all projects and tells it again on every change. The page can also act: open a task, start one, message an agent, stop it, or show you an agent's question to answer without leaving the view. It can borrow the app's own parts too: the Board's task cards and the New task panel.

## Using it

The **Visualizations** button (the orbit icon) in the title bar opens the view over the whole window; `Esc` or **Close** leaves it.

- Pick a page from the list in the header. The app remembers the one you looked at last.
- **Import…** adds an `.html` file as a page, named after the file. Importing a file with a name you already have replaces that page. A file cannot take the name of a built-in page.
- **Build with an agent** opens a new task with the instructions below already filled in; describe what you want in its first line. The agent writes `visualization.html` and offers it: a card on its task names the page and its size, and says which of your pages it would replace. **Add to Visualizations** saves it, and the notice after that has **Open**; **Dismiss** drops it. The agent is not told which you chose. An agent without the app's tools tells you where the file is instead, and you add it with **Import…**.
- A page an agent offers waits until you answer, at most one per task: a newer version replaces the waiting one. Offers are not kept when the app restarts. A page added this way asks before it acts on agents, like an imported one.
- **Remove** deletes one of your pages. The built-in pages stay.
- **Shift-click Visualizations** to open the view without running the page. Use it to remove a page that closes the view or misbehaves as soon as it runs; **Run** starts it after all.

**Answer** on a card in a page's list of what needs you, or **Answer…** in a task's details on the built-in pages, shows the agent's question over the page, beside that card or that planet or building, and the view stays open. It is the Board's question popup, and a chat agent's request cards as in its chat. It does not take the keyboard by itself: click it, or `Tab` past the page's last control. Then a number key picks a choice, `Tab` moves to the next waiting question in the same place, `O` shows the task beside the page and `Esc` closes the popup before the view. It closes by itself once the question is answered, here or elsewhere.

Click a task on a built-in page, or **Open** in its details, and the whole task shows beside the page as it does in the workspace: its agents' terminals or chat, its changes and its actions. The view stays open and the page makes room; click another task to switch. `Esc` in the page, or the tab on the edge between them, closes the task before the view, and **Close** leaves the view for that task. Once that task closes or moves to Later, the page shows alone again. The task's side has a fixed width.

You can keep up to 12 pages of up to 250 KB each. They are stored with the app's state, not in a project.

While the view is open, the app's other shortcuts wait, so nothing changes behind it. Zoom still works, and so do shortcuts that open on top of the view, such as Help and Settings. Once you click into the page itself, the page gets the keys: `Esc` still closes the view, and the app's other shortcuts work again after a click on the bar above the page. In the task beside the page, keys work as in the workspace: `Esc` there goes to its agent.

### The Star map

Each project is a sun, each task a planet on its own orbit, a subtask a moon, and each agent a small ship around its task. Each sub-agent or background command an agent runs, such as a test run, is a small pale moon beside the ships that grows the longer it runs, full size from an hour; dev servers and other commands that never end are left out. Only Claude Code reports these. A planet or moon grows with the lines its branch's commits changed, smallest while nothing is committed, full size from 3,000 lines; uncommitted work does not count yet. Colour shows a task's state; the key is in the bottom right. A working task travels along its orbit, except while it is picked. One that needs you sends out a ring. Projects sit close together, and when one grows, its neighbours glide aside.

The top left lists what the app's Needs you list has, as cards like the Board's, with their count: questions first, then problems, reviews last, and the longest wait first among each. Pointing at a card, or tabbing to it, rings its planet on the map. The map fits itself beside the list rather than under it.

- Drag to pan, scroll to zoom, double-click to fit everything again.
- Click a planet to show its task beside the map. Click a sun, or step onto a planet with the keys, for its details and actions, which open beside it and move with the map. A task's details say why it waits on you and which agents it has; a sun's details count its tasks by state. A sun's **Start** starts a task at once; **More options…** opens the app's New task panel with what you typed, to pick the agent and the rest first.
- With the keyboard, once the map has focus: the arrow keys step through suns and planets, `Enter` opens the picked task or starts typing a new one in the picked project, `+` and `-` zoom, `0` fits everything.
- `Esc` or the details' close button closes the details; `Esc` again closes the task beside the map, then the view.

### The Star map 3D

The same map as a lit scene you look into from above: suns that glow, planets with a day and a night side, and an orbit drawn for every planet. It lists what needs you, opens details and takes the mouse and the keys exactly as the Star map does; the arrow keys also step onto moons.

- A sun and its planets wear their **project's colour**, so you can tell projects apart at a glance. A subtask is a small grey, cratered moon.
- Because colour says which project, a task's state is told by shape and light, as the key in the bottom right repeats: a working planet draws a bright wake along its orbit, one that needs you stands in an amber beam and sends out rings, a finished one wears a green ring, a failed one is charred with glowing cracks, and an idle one is dim.
- A planet travels only while its task is working; one waiting on you pulses where it stands. With nothing going on the picture rests and costs nothing; with **reduced motion** set on your system it never moves by itself.
- A task that leaves the map explodes where its planet was: a flash, a shock ring and burning shards, gone within a second and a half. That is one you finish or close, or one put away while the map is open, such as a subtask its coordinating agent archives. With reduced motion it just disappears.
- **−**, **Fit** and **+** in the bottom right zoom, as scrolling and the `+`, `-` and `0` keys do.

It needs a graphics card. On a computer where 3D would be drawn by the processor alone, the page says so and leaves the map dark rather than slow the whole app; its names, list and details still work, and the Star map shows the same in 2D.

### The Skyline

Each project is a district along a street at night, each task a building, a subtask an annex joined to its parent by a walkway, and each agent a drone. A building grows with the lines its branch's commits changed, from two storeys while nothing is committed to nineteen from 3,000 lines, as a planet does on the Star map. Its lit windows show the task's state in the colours of the key in the bottom right. A working building has a crane on its roof and lights that switch on and off. One that needs you sweeps a searchlight across the sky and is listed in the top left, as a card like the Board's; the city keeps clear of that corner, so it stays put when the list comes and goes. In a narrow window the list may still cover the first buildings. A finished building flies a flag, and a failed one shows a red light. A drone circles while its agent works and rests on the roof otherwise.

A new task is built at the end of its district, and the districts after it slide along to make room. Names are written under the street; where they would run into each other, what needs you is named first.

- Click a building to show its task beside the city, or a district's band for its details and actions, the same as on the Star map.
- A city wider than the window scrolls: drag it, or use the scroll wheel. The arrow keys step through districts and buildings and bring the one picked into view.
- `Esc` closes the details first, then the task beside the page, then the view.

### The Garden

A garden at sunset: each project is a raised bed, each task a plant, a subtask a seedling in a pot beside its parent, and each agent a bee. A plant grows with the lines its branch's commits changed, from a sprout while nothing is committed to full height from 3,000 lines, as a building does on the Skyline. Its flower shows the task's state, in the project's colour: a closed bud while idle, opening while its agent works, half open while it waits for you, a full bloom with a golden heart once done, and a wilted head hanging once failed. A working plant sways. One that needs you hangs a lantern whose warm light breathes, and is listed in the top left, as a card like the Board's; the garden keeps clear of that corner, as the city does. In a narrow window the list may still cover the first beds. A bee flies round its flower while its agent works, rests on it otherwise, and dozes on the soil, or on its pot's rim, once the agent has exited. The key in the bottom right shows each state.

A new task is planted at the end of its bed, and the beds after it slide along to make room. Names are written under the beds, as on the Skyline.

- Click a plant to show its task beside the garden, or a bed's board for its details and actions, the same as on the Star map. Step onto a plant in bloom with the keys and **Finish…** leads its details: it is ready to harvest.
- A garden wider than the window scrolls: drag it, or use the scroll wheel. The arrow keys step through beds and plants and bring the one picked into view.
- `Esc` closes the details first, then the task beside the page, then the view.

### The Village

A village in pixel art, seen from above as in an old role-playing game: each project is a hamlet on a road, with a market square and a well behind it, and on the first street a bridge over the river; each task is a house on the street, a subtask a smaller house beside its parent's, and each agent a villager. Fields, pastures with sheep, woods and now and then a chapel fill the land beyond. A house grows with the lines its branch's commits changed: a tent while nothing is committed, a hut, a cottage or a stone croft from 50 lines, a farmhouse from 500 and a town house from 3,000. Its windows are lit while someone is home: while its agent works, waits for you, or has finished. A working house's chimney smokes, and a working tent's campfire burns. A villager walks to and fro before the house and hammers while its agent works, stands by the door otherwise, and sits on a bench once the agent has exited. A house that needs you shows a speech bubble with a question mark over its roof and is listed in the top left, as a card like the Board's; the village keeps clear of that corner. In a narrow window the list may still cover the first hamlet. A finished house has a haystack beside it, and a failed one is a burnt-out shell with embers. The key in the bottom right shows each state.

A new house is built at the end of its hamlet, and the hamlets after it slide along to make room. Each hamlet has a sign under the road with the project's name, and the tasks are named under the signs, as on the Skyline.

- Click a house to show its task beside the village, or a hamlet's sign for its details and actions, the same as on the Star map. Step onto a finished house with the keys and **Finish…** leads its details.
- The hamlets line streets as wide as the window, one under the other; a hamlet too long for what is left of a street goes on in the next one, under its own sign. The village is drawn as large as the window allows, bigger while it is small, and shrinks to show every street at once; beyond the smallest size it scrolls up and down: drag it, or use the scroll wheel. The arrow keys step through hamlets and houses and bring the one picked into view.
- `Esc` closes the details first, then the task beside the page, then the view.

## Writing one

A page is a single self-contained HTML file: all CSS, JavaScript and images inline. Draw with canvas, SVG or plain HTML. This is a complete page:

```html
<!doctype html>
<meta charset="utf-8" />
<style>
  body {
    font: 14px system-ui;
    background: #10131c;
    color: #e6e9f2;
    padding: 24px;
  }
  button {
    display: block;
    margin: 6px 0;
  }
</style>
<div id="tasks"></div>
<script>
  const pc = window.parallelCode;
  pc.onData((data) => {
    document.getElementById('tasks').replaceChildren(
      ...data.tasks.map((task) => {
        const button = document.createElement('button');
        button.textContent = `${task.name}: ${task.status}`;
        button.onclick = () =>
          pc.openTask(task.id).catch((error) => (button.textContent = error.message));
        return button;
      }),
    );
  });
</script>
```

`src/viz/star-map.html`, `src/viz/skyline.html`, `src/viz/garden.html` and `src/viz/village.html` are the built-in pages and longer examples: a detail panel and every action, with pan and zoom in the first and a scrolling scene with eased changes in the others. The Star map 3D is not a single file to copy from: it is written as modules with a library and bundled into one page when the app is built (see [How it is built](#how-it-is-built)).

### `window.parallelCode`

| Call                                   | What it does                                                                          |
| -------------------------------------- | ------------------------------------------------------------------------------------- |
| `onData(callback)`                     | Calls back with the data now and on every change. Returns a function to unsubscribe.  |
| `getData()`                            | The latest data, or `null` before the first delivery.                                 |
| `openTask(taskId)`                     | Shows that task beside the visualization, which stays open.                           |
| `answerTask(taskId, { near })`         | Shows the question the task's agent waits on over the visualization, to answer there. |
| `finishTask(taskId)`                   | Shows that task's Finish dialog. Nothing is merged without you.                       |
| `stopAgent(taskId)`                    | Interrupts the task's working agents, like pressing `Esc` in them.                    |
| `sendMessage(taskId, text)`            | Sends a prompt to the task's agent, unless it is waiting for your answer.             |
| `newTask({ projectId, prompt, name })` | Starts a task in the background; `name` is optional. Resolves to `{ taskId }`.        |
| `openNewTask({ projectId, prompt })`   | Leaves the visualization for the app's New task panel, filled in; you start it there. |
| `ui.taskCard(task, options)`           | A Board card for a task from the data. See [Cards](#cards).                           |
| `ui.card(options)`                     | A card of the page's own, in the same look. See [Cards](#cards).                      |
| `ui.place(element, near)`              | Moves a panel of the page's own beside what it is about. See [Beside](#beside).       |

For a page's own panels and forms, the classes `pc-button`, `pc-button pc-button-primary` and `pc-input` give buttons and fields the app's look. See [Controls](#controls).

Every action returns a Promise. It rejects with an `Error` whose message says why: the task is gone, no agent is working, the agent is waiting for your answer, nothing waits for your answer, you declined, or the page acted too often. Show the message and do not retry in a loop.

`openNewTask` needs neither field: without `projectId`, or with `null`, the panel picks its usual project. It is refused before you have added a project, and while you have a task draft open, so that draft is never replaced; the page stays open and can show why.

### Cards

`window.parallelCode.ui` builds the cards the Board shows, so a list of what needs you looks like the app's. Each call returns an element to put anywhere in the page.

- `ui.taskCard(task, options)` shows a task from the data as the Board does: its state, project and agents, and what it waits for (**Answer**, **Show error**, **Review**). Where the app knows why and since when, the card says so in its words, such as **Approve request**, with an age that keeps counting (`4m`, `2h`). **Answer**, when an agent waits on a question (`attention.kind` is `"question"`), shows that question over the page; any other click opens the task. If that fails, the card says why. `options` is optional and replaces any field of `ui.card`, such as `{ label: 'Waiting 2 h' }` or `{ action: undefined }`.
- `ui.card({ title, status, meta, label, action, onClick })` shows anything else. Only `title` is required. `status` is one of the task states and colours the dot. `meta` is a list of short texts, `{ text, color }` for one with a colour bar, or `{ since }` (milliseconds since 1970) for an age that keeps counting. `label` and `action: { text, onClick }` make the bottom row, and `onClick` makes the whole card clickable.

Text is always shown as text, never read as HTML. A card's details stay on one line and end in an ellipsis when it is narrow; in a grid or flex list, let it shrink (`minmax(0, 1fr)` columns, or `min-width: 0` on its item) or the list scrolls sideways instead. The cards follow the app's theme, also when it changes while the page runs; the page restyles them with its own rules, which win over the cards' own:

```css
:root {
  --pc-fg: #e6e9f2; /* text; the card's background is mixed from it */
  --pc-needs-you: #ffb347; /* and --pc-working, --pc-done, --pc-failed, --pc-idle */
}
.pc-card {
  background: #1b2033;
}
```

The other variables are `--pc-font`, `--pc-fg-muted`, `--pc-focus`, `--pc-radius` and `--pc-radius-sm`. The parts are `.pc-card` (with `data-status`, and `data-task-id` on a task's card), `.pc-card-title`, `.pc-card-glyph`, `.pc-card-name`, `.pc-card-meta`, `.pc-card-meta-item`, `.pc-card-color`, `.pc-card-age`, `.pc-card-ask`, `.pc-card-label`, `.pc-card-action` and `.pc-card-error`.

### Controls

The same stylesheet gives a page's own panels the app's buttons and fields, so a form of its own sits well next to the cards:

```html
<input class="pc-input" placeholder="What should it do?" />
<button class="pc-button">Cancel</button>
<button class="pc-button pc-button-primary">Start</button>
```

`pc-button` is a routine action: quiet text, a plain border. Add `pc-button-primary` to the panel's main action, which gets full-strength text rather than a colour, as in the app. They use `--pc-input-bg`, `--pc-border` and `--pc-hover` besides the card variables, and follow the theme as the cards do. Rules of the page's own win here too.

### The data

```js
{
  version: 1,
  projects: [{ id, name, color }], // color is a CSS color
  tasks: [
    {
      id,
      name,
      projectId,
      parentId, // optional: the coordinating task that started this one
      status, // "working" | "needs-you" | "done" | "failed" | "idle"
      lines, // optional: { added, removed }, lines the branch's commits changed
      attention: { kind, label, since }, // optional: why the task waits on you
      agents: [{ id, name, status, work }], // status: "working" | "idle" | "exited"
    },
  ],
}
```

Only open tasks are listed, in sidebar order. Both lists can be empty, so show an empty state.

`work` is there while an agent runs sub-agents or background commands beside its turn: `[{ id, kind, since }]`, where `kind` is `"subagent"` or `"process"` and `since` is when the app first saw it run, in milliseconds since 1970. Only Claude Code reports it.

`attention` is there while a task waits on you, for its most pressing reason: `kind` is `"question"`, `"review"` or `"problem"`, `label` is the sidebar's words for it, such as `"Approve request"`, and `since` is when it began, in milliseconds since 1970, where the app knows. It carries no question text, error output or paths.

### Beside

Popups and panels go next to what they are about, as the Board's question popup sits beside its card. `near` says where that is: an element of the page, or a box `{ left, top, width, height }` in the window's CSS pixels, such as where a canvas drew a task.

- `answerTask(taskId, { near })` opens the question beside it; without `near`, in the top right corner. A task card's **Answer** passes the card. The question stays where it opened when the page moves on.
- `ui.place(element, near)` moves a `position: fixed` panel beside it: to the right where it fits, else to the left, level with its top and kept inside the window, the same way the app places the question. Call it again whenever `near` moves, such as on each frame drawn while the panel shows.

Anything that is not a box or an element is ignored, as is a hidden element, which has no size: the question opens in its corner and the panel stays where it is. An element whose position cannot be read makes `answerTask` reject with that error.

### Good manners

- Keep things where they are between updates: a new task must not move the others. Place by id or by position in the list, never by `Math.random`.
- Honour `prefers-reduced-motion`, and stop drawing when nothing moves.
- Call the three actions that need permission only from something the user clicked.
- `Esc` closes the view. Call `event.preventDefault()` on an `Esc` press you handle yourself.
- Test in a browser with a small stand-in for `window.parallelCode` that feeds sample data. Its `ui` calls can return a plain `<div>` with the title; the real cards exist only in the app.

## Safety

A page is code, often written by an agent, so it runs locked down.

- **What it sees:** the names and colours of your projects, and the names, states, agent names and changed-line counts of open tasks, why and since when one waits on you, in the sidebar's short words, and since when each sub-agent or background command of an agent runs, without its name or command. A task the app named itself carries the first words of its prompt as its name. No agent output, code or file paths, and no more of a prompt than that.
- **What it cannot do:** load or send anything over the network, read files, keep storage, open windows or dialogs, or leave its frame. Fonts, scripts and images from a URL do not load.
- **Acting on agents:** opening a task, its Finish dialog, an agent's question or a filled-in New task panel needs no permission, since each only shows you something and you decide there. The first time a page wants to start a task, message an agent or stop one, the app asks whether to let it. Allowing covers all three for that page until its file changes; importing a new version asks again. Declining holds until you open the page again: its actions are rejected and it cannot ask a second time.
- **What allowing means:** the page can give agents instructions of its own, in any project, without you seeing them first. Tasks it starts use your default agent and your usual new-task settings, including skipped permission prompts if that is your default. Allow a page as you would run a script.
- **Answering:** an agent's question shows in the app's own popup over the page, where the page asks. The page never sees the question or your answer, so it cannot answer for you. The popup ignores clicks and presses for half a second after a page opens it, so a page cannot slip it under a click you meant for the page, and it never takes the keyboard by itself.
- **Limits:** one of your pages can run 20 such actions a minute and start 10 tasks in 10 minutes; both counts start afresh when the page is opened again. A message is refused while the agent waits for your answer to a question, so a page cannot answer for you. A page that sends the app more than 200 messages a second is stopped and replaced by a notice with **Run**.
- **What a page can still do:** take keyboard focus, close the view, or open a task, its Finish dialog, an agent's question or a filled-in New task panel without a click. None of that changes your work. Shift-click **Visualizations** to get to a page that will not let you stay.
- **Known gap:** Chromium has no content rule for peer connections (WebRTC), so a page written to leak could still signal the names it sees to the outside. Whether a page can make the browser look up a domain name it chose was not tested. Import only pages you or your agents wrote.

## How it is built

- `electron/shared/viz-frame.ts`, `electron/viz-frame.ts`: the `pc-viz:` scheme serves one fixed, empty page with its own content policy and the bridge that defines `window.parallelCode`. A guard in the main process keeps embedded frames from navigating anywhere else but there and the page viewer's `pc-page:` scheme (`electron/html-page/`).
- `src/viz/VizFrame.tsx`, `frame-host.ts`, `messages.ts`: the renderer embeds that page in a sandboxed frame with no origin of its own, writes the visualization into it and talks to it by `postMessage`. Messages are read only from that frame's window, counted, and checked field by field.
- `src/viz/snapshot.ts`, `live-snapshot.ts`: the data a page receives.
- `src/viz/star-map-3d/`, `electron/vite.viz-page.ts`: the one built-in page written as TypeScript modules, drawn with three.js. Importing `page.html?viz-page` bundles `main.ts` and everything it imports into the page's one script, since a page may load nothing; the result is a page like any other and runs under the same lock. `model.ts` lays the map out, `stage.ts`, `nodes.ts`, `signals.ts`, `explosion.ts` and `shaders.ts` draw it, `labels.ts` and `overlay.ts` write the names over it.
- `electron/shared/viz-ui-kit.ts`, `src/viz/ui-kit.css`, `ui-kit.ts`: the cards and controls. The stylesheet copies the Board card's look by hand and is sent with the page, with the app's theme; `VizFrame.tsx` sends it again when the theme changes.
- `electron/shared/visualization.ts`, `src/store/visualization-offers.ts`, `src/components/VisualizationOfferCard.tsx`: the `visualization_save` MCP tool, the offer waiting on its task, and the card that adds it.
- `src/viz/VizAnswerPanel.tsx`, `answer-state.ts`: the popup that answers an agent over the page, built from the Board's question popup (`src/components/PromptPeek.tsx`) and the chat's request card. `place.ts` puts it beside what the page drew; `ui.place` in the kit repeats that rule inside the frame.
- `src/viz/action-gate.ts`, `actions.ts`: the permission (stored as a SHA-256 of the page's text), the action limits, and what each action does.
- `src/store/visualizations.ts`: the saved pages and their limits, and whether the active task shows beside the page. `src/App.tsx` moves the app's own workspace there rather than mounting the task a second time, so its terminals keep running; `visualizations.css` makes room for it. `src/viz/authoring-prompt.ts` is what **Build with an agent** hands the agent; keep it in step with this file.

## Not yet

- History (finished tasks, time spent) and more per-task detail (files changed, last message) in the data.
- Pages kept in a repository and shared with a team.
- Visualizations on the phone.
