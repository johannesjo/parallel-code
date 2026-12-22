import fs from 'fs';
import os from 'os';
import path from 'path';
import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let userData: string;
const electron = vi.hoisted(() => ({ showMessageBox: vi.fn(), showItemInFolder: vi.fn() }));

vi.mock('electron', () => ({
  dialog: { showMessageBox: electron.showMessageBox },
  shell: { showItemInFolder: electron.showItemInFolder },
}));
vi.mock('./user-data-dir.js', () => ({ getUserDataDir: () => userData }));
vi.mock('./log.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./log.js')>()),
  warn: vi.fn(),
}));

import { openSavedState, reportRestoredState } from './saved-state.js';

const STATE = JSON.stringify({ taskOrder: [], tasks: {} });
const statePath = () => path.join(userData, 'state.json');
/** Clicks the button with this label in the dialog that opens next. */
const answer = (label: string, before?: () => void) =>
  electron.showMessageBox.mockImplementationOnce(async (...args: unknown[]) => {
    before?.();
    const { buttons } = args[args.length - 1] as { buttons: string[] };
    expect(buttons).toContain(label);
    return { response: buttons.indexOf(label) };
  });
const detail = (call = 0) =>
  (electron.showMessageBox.mock.calls[call].slice(-1)[0] as { detail: string }).detail;

beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'saved-state-'));
  electron.showMessageBox.mockReset();
  electron.showItemInFolder.mockReset();
});

afterEach(() => {
  fs.rmSync(userData, { recursive: true, force: true });
});

it('asks nothing about a new install or a state it can open', async () => {
  expect(await openSavedState()).toEqual({ json: null });
  fs.writeFileSync(statePath(), STATE);
  expect(await openSavedState()).toEqual({ json: STATE });
  expect(electron.showMessageBox).not.toHaveBeenCalled();
});

it('names the file and the reason, and opens it once it can be read', async () => {
  fs.mkdirSync(statePath());
  answer('Try again', () => {
    fs.rmdirSync(statePath());
    fs.writeFileSync(statePath(), STATE);
  });
  expect(await openSavedState()).toEqual({ json: STATE });
  expect(electron.showMessageBox).toHaveBeenCalledTimes(1);
  expect(detail()).toContain(`${statePath()}\nEISDIR`);
});

it('starts without a damaged state only when asked to, and keeps the file', async () => {
  fs.writeFileSync(statePath(), 'damaged');
  answer('Start without them');
  expect(await openSavedState()).toEqual({ json: null });
  const [kept, ...others] = fs.readdirSync(userData);
  expect(others).toEqual([]);
  expect(fs.readFileSync(path.join(userData, kept), 'utf8')).toBe('damaged');
});

it('quits without touching the file', async () => {
  fs.writeFileSync(statePath(), 'damaged');
  answer('Quit');
  expect(await openSavedState()).toBeNull();
  expect(fs.readdirSync(userData)).toEqual(['state.json']);
  expect(fs.readFileSync(statePath(), 'utf8')).toBe('damaged');
});

it('says why a damaged file could not be set aside, and asks again', async () => {
  fs.writeFileSync(statePath(), 'damaged');
  const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
    throw new Error('EACCES: permission denied');
  });
  answer('Start without them');
  answer('Quit');
  expect(await openSavedState()).toBeNull();
  expect(detail(0)).not.toContain('EACCES');
  expect(detail(1)).toContain('They could not be renamed: EACCES: permission denied');
  expect(fs.readFileSync(statePath(), 'utf8')).toBe('damaged');
  rename.mockRestore();
});

it('tells which backup it opened and shows the file that was kept', async () => {
  fs.writeFileSync(statePath(), 'damaged');
  fs.writeFileSync(`${statePath()}.bak`, STATE);
  const savedAt = new Date('2026-05-04T10:20:30Z');
  fs.utimesSync(`${statePath()}.bak`, savedAt, savedAt);
  const restored = (await openSavedState())?.restored;
  if (!restored) throw new Error('No backup was opened');
  expect(electron.showMessageBox).not.toHaveBeenCalled();

  const win = {} as BrowserWindow;
  answer('Show file');
  await reportRestoredState(win, restored);
  expect(electron.showMessageBox).toHaveBeenCalledWith(win, expect.anything());
  expect(detail()).toContain(savedAt.toLocaleString());
  expect(detail()).toContain(restored.keptAs[0]);
  expect(electron.showItemInFolder).toHaveBeenCalledWith(restored.keptAs[0]);
});
