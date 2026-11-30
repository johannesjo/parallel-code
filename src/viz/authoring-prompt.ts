/**
 * What an agent needs to know to write a visualization. Prefilled into a new
 * task; the user replaces the first line's placeholder. Keep it in step with
 * docs/visualizations.md, which says the same for people.
 */
export const VIZ_AUTHORING_PROMPT = `Build a visualization for Parallel Code that shows my agents' work as: <describe it, e.g. "a medieval farm where each agent is a villager">

Write it as ONE self-contained HTML file named visualization.html in this folder. When it is done, tell me the file's full path so I can add it under Visualizations > Import.

How a visualization works:
- It runs full-window inside a locked-down frame: no network, no files, no storage. Put all CSS, JavaScript and images inline (data: URLs). Do not load fonts, scripts or images from a URL; they will not load.
- Draw with whatever suits it: canvas, SVG or plain HTML. Fill the whole window and handle resize.
- The app provides window.parallelCode:
  - onData(callback): called with the current data now and again on every change. Returns a function that unsubscribes.
  - getData(): the latest data, or null before the first delivery.
  - openTask(taskId): leave the visualization and show that task.
  - finishTask(taskId): show that task's Finish dialog (nothing is merged without me).
  - stopAgent(taskId): interrupt the task's working agents.
  - sendMessage(taskId, text): send a prompt to the task's agent.
  - newTask({ projectId, prompt, name? }): start a task in the background. Resolves to { taskId }.
  Every action returns a Promise and rejects with an Error whose message says why (unknown task, no agent working, the agent is waiting for my answer, I declined, too many actions). Show that message; do not retry in a loop.
- The data:
  {
    version: 1,
    projects: [{ id, name, color }],            // color is a CSS color
    tasks: [{
      id, name, projectId,
      parentId,                                 // optional: the coordinating task that started this one
      status,                                   // "working" | "needs-you" | "done" | "failed" | "idle"
      lines,                                    // optional: { added, removed } by the branch's commits
      agents: [{ id, name, status }]            // status: "working" | "idle" | "exited"
    }]
  }
  Only open tasks are listed. Lists can be empty: show a friendly empty state.
- Stopping agents, sending messages and starting tasks ask me for permission once; if I decline, they are refused until I open the visualization again. Only call them from something I clicked, never by themselves.
- Escape closes the visualization. Call event.preventDefault() on an Escape press you handle yourself.
- Keep things where they are between updates: a new task must not move the others (place by id or by position in the list, never Math.random). Honor prefers-reduced-motion, and keep it smooth with a few dozen tasks.

Test it by opening the file in a browser with a small stand-in for window.parallelCode that feeds sample data, then remove the stand-in.`;
