import { describe, expect, it } from 'vitest';
import { parseFrameMessage } from './messages';

const action = (fields: Record<string, unknown>) =>
  parseFrameMessage({ pcViz: 1, type: 'action', id: 7, action: fields });

describe('messages from a visualization', () => {
  it('reads the handshake and the close request', () => {
    expect(parseFrameMessage({ pcViz: 1, type: 'ready' })).toEqual({ type: 'ready' });
    expect(parseFrameMessage({ pcViz: 1, type: 'close', extra: 'ignored' })).toEqual({
      type: 'close',
    });
  });

  it('reads each action, keeping only the fields that action has', () => {
    expect(action({ action: 'openTask', taskId: 't1', text: 'dropped' })).toEqual({
      type: 'action',
      id: 7,
      action: { action: 'openTask', taskId: 't1' },
    });
    expect(action({ action: 'answerTask', taskId: 't1', text: 'dropped' })).toEqual({
      type: 'action',
      id: 7,
      action: { action: 'answerTask', taskId: 't1' },
    });
    expect(action({ action: 'sendMessage', taskId: 't1', text: 'run the tests' })?.type).toBe(
      'action',
    );
    expect(action({ action: 'newTask', projectId: 'p1', prompt: 'Fix the build' })).toEqual({
      type: 'action',
      id: 7,
      action: { action: 'newTask', projectId: 'p1', prompt: 'Fix the build' },
    });
    expect(
      action({ action: 'newTask', projectId: 'p1', prompt: 'Fix the build', name: ' Build ' }),
    ).toEqual({
      type: 'action',
      id: 7,
      action: { action: 'newTask', projectId: 'p1', prompt: 'Fix the build', name: 'Build' },
    });
  });

  it('reads where the page drew the task it asks to answer, as a box in its window', () => {
    expect(
      action({
        action: 'answerTask',
        taskId: 't1',
        near: { left: 10, top: -20.5, width: 30, height: 0, x: 'dropped' },
      }),
    ).toEqual({
      type: 'action',
      id: 7,
      action: {
        action: 'answerTask',
        taskId: 't1',
        near: { left: 10, top: -20.5, width: 30, height: 0 },
      },
    });
    expect(action({ action: 'answerTask', taskId: 't1', near: undefined })).toEqual({
      type: 'action',
      id: 7,
      action: { action: 'answerTask', taskId: 't1' },
    });
    for (const near of [
      null,
      'here',
      { left: 1, top: 2, width: 3 },
      { left: Number.NaN, top: 2, width: 3, height: 4 },
      { left: 1, top: Number.POSITIVE_INFINITY, width: 3, height: 4 },
      { left: 1, top: 2, width: -3, height: 4 },
      { left: '1', top: 2, width: 3, height: 4 },
    ])
      expect(action({ action: 'answerTask', taskId: 't1', near })).toBeNull();
  });

  // Both fields are optional: the panel opens empty, or on the user's default project.
  it('reads a request for the New Task panel, with or without a project and a prompt', () => {
    expect(action({ action: 'openNewTask' })).toEqual({
      type: 'action',
      id: 7,
      action: { action: 'openNewTask', prompt: '' },
    });
    expect(action({ action: 'openNewTask', projectId: 'p1', prompt: 'Fix the build' })).toEqual({
      type: 'action',
      id: 7,
      action: { action: 'openNewTask', projectId: 'p1', prompt: 'Fix the build' },
    });
    // A page that clears its project choice to null means "no project chosen".
    expect(action({ action: 'openNewTask', projectId: null, prompt: 'x' })).toEqual({
      type: 'action',
      id: 7,
      action: { action: 'openNewTask', prompt: 'x' },
    });
    expect(action({ action: 'openNewTask', projectId: 7 })).toBeNull();
    expect(action({ action: 'openNewTask', projectId: '' })).toBeNull();
    expect(action({ action: 'openNewTask', prompt: 7 })).toBeNull();
    expect(action({ action: 'openNewTask', prompt: 'x'.repeat(20_001) })).toBeNull();
  });

  it('drops anything that is not one of the known messages', () => {
    expect(parseFrameMessage(null)).toBeNull();
    expect(parseFrameMessage('ready')).toBeNull();
    expect(parseFrameMessage({ type: 'ready' })).toBeNull();
    expect(parseFrameMessage({ pcViz: 1, type: 'load', html: '<p>' })).toBeNull();
    expect(parseFrameMessage({ pcViz: 1, type: 'action', id: '7', action: {} })).toBeNull();
    expect(action({ action: 'deleteTask', taskId: 't1' })).toBeNull();
    expect(action({ action: 'openTask' })).toBeNull();
    expect(action({ action: 'openTask', taskId: 42 })).toBeNull();
    expect(action({ action: 'answerTask' })).toBeNull();
  });

  it('drops empty and oversized text', () => {
    expect(action({ action: 'sendMessage', taskId: 't1', text: '   ' })).toBeNull();
    expect(action({ action: 'sendMessage', taskId: 't1', text: 'x'.repeat(20_001) })).toBeNull();
    expect(action({ action: 'sendMessage', taskId: 'x'.repeat(201), text: 'hi' })).toBeNull();
    expect(action({ action: 'newTask', projectId: 'p1', prompt: '' })).toBeNull();
    expect(action({ action: 'newTask', projectId: 'p1', prompt: 'ok', name: 7 })).toBeNull();
  });
});
