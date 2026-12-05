import { beforeEach, expect, it } from 'vitest';
import { setStore } from './core';
import {
  isPanelFocused,
  isPanelFocusedPrefix,
  isSoloTaskColumn,
  isTaskColumnHighlighted,
} from './focused-panel';
import { boardCoversWorkspace } from './project-pages';

beforeEach(() => {
  setStore({
    activeTaskId: 'task-1',
    newTaskPanelFocused: false,
    focusMode: false,
    showNewTaskPanel: false,
    boardView: false,
    boardPeek: false,
    boardFocused: false,
    focusedPanel: {},
    showVisualizations: false,
    vizSidePanel: false,
  });
});

it('highlights only the active task column', () => {
  expect(isTaskColumnHighlighted('task-1')).toBe(true);
  expect(isTaskColumnHighlighted('task-2')).toBe(false);
});

it('dims the active task column while the new-task draft holds focus', () => {
  setStore('newTaskPanelFocused', true);
  expect(isTaskColumnHighlighted('task-1')).toBe(false);
});

it('highlights nothing for a column without a task id', () => {
  setStore('activeTaskId', null);
  expect(isTaskColumnHighlighted(null)).toBe(false);
});

it('treats focus mode and the board side panel as a single column', () => {
  expect(isSoloTaskColumn()).toBe(false);
  setStore('focusMode', true);
  expect(isSoloTaskColumn()).toBe(true);
  setStore({ focusMode: false, boardView: true, boardPeek: true });
  expect(isSoloTaskColumn()).toBe(true);
});

it('shows the task beside the Visualizations view alone, over a board behind it', () => {
  setStore({ tasks: { 'task-1': { id: 'task-1' } } as never, boardView: true });
  expect(boardCoversWorkspace()).toBe(true);
  setStore({ showVisualizations: true, vizSidePanel: true });
  expect(isSoloTaskColumn()).toBe(true);
  expect(boardCoversWorkspace()).toBe(false);
});

it('keeps focus mode a single column while the draft shows', () => {
  setStore({ focusMode: true, showNewTaskPanel: true });
  expect(isSoloTaskColumn()).toBe(true);
});

it('marks no task pane focused while a board card has the keyboard', () => {
  setStore('focusedPanel', { 'task-1': 'shell:0' });
  expect(isPanelFocused('task-1', 'shell:0')).toBe(true);
  setStore('boardFocused', true);
  expect(isPanelFocused('task-1', 'shell:0')).toBe(false);
  expect(isPanelFocusedPrefix('task-1', 'shell:')).toBe(false);
});
