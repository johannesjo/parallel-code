import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  _resetForTests,
  closeShownDialogs,
  dialogsOver,
  isTopmost,
  isUnderFullWindow,
  popDialog,
  pushDialog,
  topDialog,
} from './dialog-stack';

afterEach(() => {
  _resetForTests();
});

describe('dialog-stack', () => {
  it('topmost is the most-recently-pushed id', () => {
    pushDialog('a');
    expect(topDialog()).toBe('a');
    expect(isTopmost('a')).toBe(true);

    pushDialog('b');
    expect(topDialog()).toBe('b');
    expect(isTopmost('a')).toBe(false);
    expect(isTopmost('b')).toBe(true);
  });

  it('popping the topmost restores the previous as topmost', () => {
    pushDialog('a');
    pushDialog('b');
    pushDialog('c');
    expect(topDialog()).toBe('c');
    popDialog('c');
    expect(topDialog()).toBe('b');
    popDialog('b');
    expect(topDialog()).toBe('a');
  });

  it('popping a non-topmost id leaves the topmost as topmost', () => {
    pushDialog('a');
    pushDialog('b');
    pushDialog('c');
    popDialog('b'); // remove the middle
    expect(topDialog()).toBe('c');
    expect(isTopmost('a')).toBe(false);
    expect(isTopmost('b')).toBe(false);
    expect(isTopmost('c')).toBe(true);
  });

  it('skips a hidden dialog and gives it its rank back when shown again', () => {
    let backgrounded = false;
    const hidden = () => backgrounded;
    pushDialog('task-a-finish', hidden);
    pushDialog('task-a-confirm', hidden);
    backgrounded = true;
    expect(topDialog()).toBe(null);
    pushDialog('task-b-close');
    expect(topDialog()).toBe('task-b-close');
    popDialog('task-b-close');
    backgrounded = false;
    expect(topDialog()).toBe('task-a-confirm');
  });

  it('pushing the same id twice does not double it', () => {
    pushDialog('a');
    pushDialog('a');
    expect(topDialog()).toBe('a');
    popDialog('a');
    expect(topDialog()).toBe(null);
  });

  it('counts the dialogs on screen that were opened over one', () => {
    pushDialog('finish');
    pushDialog('of another task', () => true);
    pushDialog('settings');
    pushDialog('confirm');
    expect(['finish', 'settings', 'confirm', 'absent'].map(dialogsOver)).toEqual([2, 1, 0, 0]);
  });

  it('isTopmost on an unknown id returns false', () => {
    expect(isTopmost('absent')).toBe(false);
    pushDialog('a');
    expect(isTopmost('absent')).toBe(false);
  });

  it('knows which dialogs lie under one that fills the window, while it shows', () => {
    let backgrounded = false;
    pushDialog('finish');
    pushDialog('viewer', () => backgrounded, true);
    pushDialog('confirm');
    expect(isUnderFullWindow('finish')).toBe(true);
    expect(isUnderFullWindow('viewer')).toBe(false);
    expect(isUnderFullWindow('confirm')).toBe(false);
    backgrounded = true;
    expect(isUnderFullWindow('finish')).toBe(false);
    backgrounded = false;
    popDialog('viewer');
    expect(isUnderFullWindow('finish')).toBe(false);
  });

  it('closes the shown dialogs from the top, and each one only once', () => {
    const closed: string[] = [];
    const closes = (id: string, ...ids: string[]) => {
      const giveWay = () => {
        closed.push(id);
        ids.forEach(popDialog);
        return true;
      };
      return giveWay;
    };
    pushDialog('settings', () => false, false, closes('settings', 'settings'));
    // Finish takes the form opened from it along when it closes.
    pushDialog('form', () => false, false, closes('form', 'form'));
    pushDialog('finish', () => false, false, closes('finish', 'finish', 'form'));
    pushDialog('another task', () => true, false, closes('another task', 'another task'));
    expect(closeShownDialogs()).toBe(true);
    expect(closed).toEqual(['finish', 'settings']);
    expect(topDialog()).toBe(null);
  });

  it('stops at a dialog that stays for its work, and passes one that cannot close by itself', () => {
    const below = vi.fn(() => true);
    const drawing = vi.fn(() => false);
    pushDialog('finish', () => false, false, below);
    pushDialog('drawing', () => false, false, drawing);
    pushDialog('plain');
    expect(closeShownDialogs()).toBe(false);
    expect(drawing).toHaveBeenCalledOnce();
    expect(below).not.toHaveBeenCalled();
    expect(topDialog()).toBe('plain');
  });

  it('topDialog is null when empty', () => {
    expect(topDialog()).toBe(null);
  });
});
