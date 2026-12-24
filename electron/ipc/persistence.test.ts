import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let userData: string;
const atomic = vi.hoisted(() => ({ fail: undefined as Error | undefined }));

vi.mock('../user-data-dir.js', () => ({ getUserDataDir: () => userData }));
vi.mock('../log.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../log.js')>()),
  warn: vi.fn(),
}));
vi.mock('../mcp/atomic.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../mcp/atomic.js')>();
  return {
    ...actual,
    atomicWriteFileSync: (file: string, data: string) => {
      if (atomic.fail) throw atomic.fail;
      actual.atomicWriteFileSync(file, data);
    },
  };
});

import { loadAppState, openAppState, saveAppState, setAsideState } from './persistence.js';

/** A saved state whose one task tells it from the others. */
const state = (task: string) => JSON.stringify({ taskOrder: [task], tasks: { [task]: {} } });

const statePath = () => path.join(userData, 'state.json');
const lastBackup = () => `${statePath()}.bak`;
const daily = (day: string) => path.join(userData, 'state-backups', `state-${day}.json`);
const read = (file: string) => fs.readFileSync(file, 'utf8');
const put = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
/** Every file under the app's data directory, with its content. */
const files = () =>
  Object.fromEntries(
    fs
      .readdirSync(userData, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name))
      .map((file) => [path.relative(userData, file), read(file)]),
  );

beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'app-state-'));
  atomic.fail = undefined;
});

afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(userData, { recursive: true, force: true });
});

describe('opening the saved state', () => {
  it('finds nothing on a new install', () => {
    expect(openAppState()).toEqual({ json: null });
    expect(loadAppState()).toBeNull();
    expect(files()).toEqual({});
  });

  it('opens what was saved last and changes nothing', () => {
    saveAppState(state('one'));
    saveAppState(state('two'));
    const before = files();
    expect(openAppState()).toEqual({ json: state('two') });
    expect(files()).toEqual(before);
  });

  it.each([
    ['cut short', state('newest').slice(0, -5)],
    ['empty', ''],
    ['not a state', '{"projects":[]}'],
    ['null', 'null'],
  ])('goes back to the last backup when the file is %s, and keeps the file', (_what, content) => {
    put(lastBackup(), state('previous'));
    const savedAt = new Date('2026-05-04T10:20:30Z');
    fs.utimesSync(lastBackup(), savedAt, savedAt);
    put(statePath(), content);

    const opened = openAppState();
    expect(opened).toMatchObject({ json: state('previous'), restored: { savedAt } });
    expect(loadAppState()).toBe(state('previous'));

    // Later saves replace the state and its backup, but not the file that was set aside.
    saveAppState(state('next'));
    saveAppState(state('after that'));
    const [kept] = opened.unreadable ? [] : (opened.restored?.keptAs ?? []);
    expect(kept).toMatch(/state\.json\.unreadable-/);
    expect(read(kept)).toBe(content);
  });

  it('goes back to the newest daily backup that can be read, and keeps the damaged files', () => {
    put(statePath(), 'newest, damaged');
    put(lastBackup(), 'previous, damaged');
    put(daily('2026-05-04'), 'damaged too');
    put(daily('2026-05-03'), state('older'));
    put(daily('2026-05-02'), state('oldest'));

    expect(openAppState()).toMatchObject({ json: state('older') });
    expect(read(statePath())).toBe(state('older'));
    saveAppState(state('next'));
    expect(Object.values(files())).toEqual(
      expect.arrayContaining(['newest, damaged', 'previous, damaged', 'damaged too']),
    );
  });

  it('opens the backup of a state that is gone', () => {
    put(lastBackup(), state('previous'));
    expect(openAppState()).toMatchObject({
      json: state('previous'),
      restored: { reason: 'The file is missing', keptAs: [] },
    });
  });

  it('takes a state that was deleted with its backup for a new install', () => {
    put(daily('2026-05-04'), state('deleted'));
    expect(openAppState()).toEqual({ json: null });
  });

  it('leaves everything in place when nothing can be read', () => {
    // A folder in place of the file fails to read as a file without permission does.
    fs.mkdirSync(statePath());
    put(lastBackup(), '');
    put(daily('2026-05-04'), 'damaged');
    const before = files();

    expect(openAppState()).toEqual({
      unreadable: [
        { file: statePath(), reason: expect.stringContaining('EISDIR') },
        { file: lastBackup(), reason: expect.stringContaining('JSON') },
        { file: daily('2026-05-04'), reason: expect.stringContaining('JSON') },
      ],
    });
    expect(files()).toEqual(before);
    expect(() => loadAppState()).toThrow('EISDIR');
  });

  it('starts as a new install once the files that cannot be read are set aside', () => {
    put(statePath(), 'damaged');
    put(lastBackup(), '');
    const opened = openAppState();
    setAsideState(opened.unreadable ?? []);
    expect(openAppState()).toEqual({ json: null });
    saveAppState(state('fresh'));
    expect(Object.values(files())).toEqual(expect.arrayContaining(['damaged', '']));
  });

  it.each([
    ['damaged', ['previous, damaged']],
    ['missing', []],
  ])('is no new install after a restore that failed, the last backup being %s', (_, previous) => {
    put(statePath(), 'newest, damaged');
    for (const content of previous) put(lastBackup(), content);
    put(daily('2026-05-04'), state('older'));
    atomic.fail = new Error('ENOSPC: no space left on device');
    expect(openAppState()).toEqual({
      unreadable: [{ file: statePath(), reason: 'ENOSPC: no space left on device' }],
    });

    atomic.fail = undefined;
    expect(openAppState()).toMatchObject({ json: state('older') });
    expect(Object.values(files())).toEqual(
      expect.arrayContaining(['newest, damaged', ...previous]),
    );
  });
});

describe('saving the state', () => {
  it('keeps the state it replaces', () => {
    saveAppState(state('one'));
    expect(fs.existsSync(lastBackup())).toBe(false);
    saveAppState(state('two'));
    expect(read(statePath())).toBe(state('two'));
    expect(read(lastBackup())).toBe(state('one'));
  });

  it('keeps the state each of the last days began with', () => {
    vi.useFakeTimers();
    for (let day = 1; day <= 10; day++) {
      vi.setSystemTime(new Date(Date.UTC(2026, 4, day, 9)));
      saveAppState(state(`day ${day}, first save`));
      saveAppState(state(`day ${day}, last save`));
    }
    const backups = fs.readdirSync(path.join(userData, 'state-backups')).sort();
    expect(backups).toEqual(
      [4, 5, 6, 7, 8, 9, 10].map((day) => `state-2026-05-${String(day).padStart(2, '0')}.json`),
    );
    expect(read(daily('2026-05-10'))).toBe(state('day 9, last save'));
  });

  it('refuses what it could not open again', () => {
    saveAppState(state('one'));
    expect(() => saveAppState('{"tasks":')).toThrow();
    expect(() => saveAppState('{"tasks":{}}')).toThrow('It has no list of tasks');
    expect(read(statePath())).toBe(state('one'));
  });

  it('saves even when it cannot make a backup', () => {
    saveAppState(state('one'));
    put(path.join(userData, 'state-backups'), 'a file where the folder should be');
    saveAppState(state('two'));
    expect(read(statePath())).toBe(state('two'));
  });
});
