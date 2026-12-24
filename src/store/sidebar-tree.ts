// The sidebar's one tree: projects with their tasks below them. What it lists,
// in which order, and the row the keyboard moves to. Kept apart from
// sidebar-order.ts, which the task stores import, because the tree folds away
// snoozed tasks and asks the snooze store for them.

import { isTaskBackgrounded } from './background-tasks';
import { store } from './core';
import { isDocumentProject } from './projects';
import { getCoordinatorChildren, isCoordinatedChild, orderedProjects } from './sidebar-order';
import { matchesTaskProjectFilter, taskProjectFilter } from './task-project-filter';
import type { Project } from './types';

/** A project's tasks: the ones at hand, and the snoozed and minimized ones, folded into one row. */
export interface SidebarGroup {
  active: string[];
  resting: string[];
}

export interface SidebarTree {
  projects: { project: Project; tasks: SidebarGroup }[];
  /** Tasks whose project is gone. */
  orphans: SidebarGroup;
}

/** A row the arrow keys reach. */
export interface SidebarRow {
  kind: 'project' | 'task';
  id: string;
}

const emptyGroup = (): SidebarGroup => ({ active: [], resting: [] });

/**
 * Every code project, favorites first, with or without tasks. A document project is listed under
 * Documents, and here only while it holds tasks. Coordinated children are left out: they nest
 * under their coordinator.
 */
export function computeSidebarTree(): SidebarTree {
  const groups = new Map(store.projects.map((project) => [project.id, emptyGroup()]));
  const orphans = emptyGroup();
  const add = (taskId: string, resting: boolean) => {
    if (!matchesTaskProjectFilter(taskId) || isCoordinatedChild(taskId)) return;
    const group = groups.get(store.tasks[taskId].projectId) ?? orphans;
    group[resting ? 'resting' : 'active'].push(taskId);
  };
  for (const taskId of store.taskOrder) {
    if (store.tasks[taskId]) add(taskId, isTaskBackgrounded(taskId));
  }
  for (const taskId of store.collapsedTaskOrder) {
    if (store.tasks[taskId]?.collapsed) add(taskId, true);
  }
  const filter = taskProjectFilter();
  const projects = orderedProjects().flatMap((project) => {
    const tasks = groups.get(project.id) ?? emptyGroup();
    if (filter && filter !== project.id) return [];
    if (isDocumentProject(project) && !groupSize(tasks)) return [];
    return [{ project, tasks }];
  });
  return { projects, orphans };
}

export const groupSize = (group: SidebarGroup): number =>
  group.active.length + group.resting.length;

/** Top-level rows that drag to reorder, as shown: folded tasks stay where they are. */
export function draggableTaskOrder(tree: SidebarTree): string[] {
  return [
    ...tree.projects.flatMap(({ project, tasks }) => (project.tasksCollapsed ? [] : tasks.active)),
    ...tree.orphans.active,
  ];
}

/** The rows on show, top to bottom, as the arrow keys walk them. */
export function sidebarRows(tree: SidebarTree): SidebarRow[] {
  const rows: SidebarRow[] = [];
  const addTask = (id: string) => {
    rows.push({ kind: 'task', id });
    const children = getCoordinatorChildren(id);
    // Archived children are folded away until the user opens their row.
    const shown = store.tasks[id]?.archivedChildrenShown ? children.collapsed : [];
    for (const child of [...children.active, ...shown]) rows.push({ kind: 'task', id: child });
  };
  for (const { project, tasks } of tree.projects) {
    rows.push({ kind: 'project', id: project.id });
    if (project.tasksCollapsed) continue;
    tasks.active.forEach(addTask);
    if (project.restingTasksShown) tasks.resting.forEach(addTask);
  }
  [...tree.orphans.active, ...tree.orphans.resting].forEach(addTask);
  return rows;
}
