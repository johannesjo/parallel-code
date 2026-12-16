/**
 * What an agent needs to know to write a visualization. Prefilled into a new
 * task; the user replaces the first line's placeholder. Keep it in step with
 * docs/visualizations.md, which says the same for people.
 */
export const VIZ_AUTHORING_PROMPT = `Build a visualization for Parallel Code that shows my agents' work as: <describe it, e.g. "a medieval farm where each agent is a villager">

Write it as ONE self-contained HTML file named visualization.html in this folder. When it is done, and again after each change I ask for, offer it with the visualization_save tool under a short name, keeping the name for later versions; I add it from the card on this task. Without that tool, tell me the file's full path so I can add it under Visualizations > Import.

How a visualization works:
- It runs full-window inside a locked-down frame: no network, no files, no storage. Put all CSS, JavaScript and images inline (data: URLs). Do not load fonts, scripts or images from a URL; they will not load.
- Draw with whatever suits it: canvas, SVG or plain HTML. Fill the whole window and handle resize.
- The app provides window.parallelCode:
  - onData(callback): called with the current data now and again on every change. Returns a function that unsubscribes.
  - getData(): the latest data, or null before the first delivery.
  - openTask(taskId): show that task beside the visualization, which stays open.
  - answerTask(taskId, { near }?): show the question the task's agent waits on (attention.kind "question") in the app's own popup over the visualization, where I answer it. The page never sees the question or my answer. near is where you drew the task: an element, or a box { left, top, width, height } in window pixels; the popup opens beside it, otherwise in the top right corner.
  - finishTask(taskId): show that task's Finish dialog (nothing is merged without me).
  - stopAgent(taskId): interrupt the task's working agents.
  - sendMessage(taskId, text): send a prompt to the task's agent.
  - newTask({ projectId, prompt, name? }): start a task in the background. Resolves to { taskId }.
  - openNewTask({ projectId?, prompt? }): leave the visualization for the app's own New Task panel, filled in; I pick the agent and start it there.
  - ui.taskCard(task, options?): returns an element that shows a task as the app's board card (state, project, agents, why it waits on me and for how long, and an Answer / Show error / Review button: Answer shows the waiting question over the page, the others open the task). Use it to list what needs me.
  - ui.card({ title, status?, meta?, label?, action?: { text, onClick }, onClick? }): the same look for anything else. meta is a list of strings or { text, color }. taskCard's options override these fields.
  - ui.place(element, near): move a position: fixed panel of yours (such as a task's details) beside near, in the same forms: right of it where it fits, else left, kept inside the window. Call it again whenever near moves, such as each frame you draw while the panel shows. Show details and popups beside what they are about rather than in a fixed corner.
  For your own panels and forms, the classes pc-button, pc-button pc-button-primary (the panel's main action) and pc-input give buttons and fields the app's look.
  Cards and controls follow the app's theme, also when I change it while the page runs. Restyle them with your own CSS, which wins: variables --pc-fg, --pc-fg-muted, --pc-font, --pc-focus, --pc-radius, --pc-input-bg, --pc-border, --pc-hover and the state colours --pc-working, --pc-needs-you, --pc-done, --pc-failed, --pc-idle; classes .pc-card (with data-status), .pc-card-title, .pc-card-name, .pc-card-meta, .pc-card-label, .pc-card-action.
  Every action returns a Promise and rejects with an Error whose message says why (unknown task, no agent working, the agent is waiting for my answer, nothing waits for my answer, a task draft is already open, I declined, too many actions). Show that message; do not retry in a loop.
- The data:
  {
    version: 1,
    projects: [{ id, name, color }],            // color is a CSS color
    tasks: [{
      id, name, projectId,
      parentId,                                 // optional: the coordinating task that started this one
      status,                                   // "working" | "needs-you" | "done" | "failed" | "idle"
      lines,                                    // optional: { added, removed } by the branch's commits
      attention: { kind, label, since },        // optional: why the task waits on me. kind: "question" | "review" | "problem"; label: the app's words, e.g. "Approve request"; since: ms since 1970, optional
      agents: [{ id, name, status, work }]      // status: "working" | "idle" | "exited"; work: optional [{ id, kind, since }], the sub-agents ("subagent") and background commands ("process") it runs now, since ms since 1970
    }]
  }
  Only open tasks are listed. Lists can be empty: show a friendly empty state.
- Stopping agents, sending messages and starting tasks ask me for permission once; if I decline, they are refused until I open the visualization again. Only call them from something I clicked, never by themselves.
- Escape closes a task shown beside the visualization, then the visualization. Call event.preventDefault() on an Escape press you handle yourself.
- Keep things where they are between updates: a new task must not move the others (place by id or by position in the list, never Math.random). Honor prefers-reduced-motion, and keep it smooth with a few dozen tasks.

Test it by opening the file in a browser with a small stand-in for window.parallelCode that feeds sample data (its ui calls can return a plain div with the title), then remove the stand-in.`;
