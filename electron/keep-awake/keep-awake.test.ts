import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKeepAwake, readKeepAwakeSetting, writeKeepAwakeSetting } from './keep-awake.js';

function mockBlocker() {
  let next = 41;
  return {
    start: vi.fn((_type: 'prevent-app-suspension') => ++next),
    stop: vi.fn((_id: number) => undefined),
  };
}

describe('createKeepAwake', () => {
  it('never blocks sleep while the setting is off', () => {
    const blocker = mockBlocker();
    const keepAwake = createKeepAwake(blocker);
    keepAwake.update({ agentsRunning: true, phoneAccess: true });
    expect(blocker.start).not.toHaveBeenCalled();
  });

  it('does not block sleep when on but no agent runs and no phone is connected', () => {
    const blocker = mockBlocker();
    createKeepAwake(blocker).update({ enabled: true });
    expect(blocker.start).not.toHaveBeenCalled();
  });

  it('prevents app suspension while on and an agent runs', () => {
    const blocker = mockBlocker();
    createKeepAwake(blocker).update({ enabled: true, agentsRunning: true });
    expect(blocker.start).toHaveBeenCalledOnce();
    expect(blocker.start).toHaveBeenCalledWith('prevent-app-suspension');
  });

  it('prevents app suspension while on and phone access is enabled', () => {
    const blocker = mockBlocker();
    createKeepAwake(blocker).update({ enabled: true, phoneAccess: true });
    expect(blocker.start).toHaveBeenCalledOnce();
  });

  it('turning the setting off releases the blocker exactly once', () => {
    const blocker = mockBlocker();
    const keepAwake = createKeepAwake(blocker);
    keepAwake.update({ enabled: true, agentsRunning: true });
    keepAwake.update({ enabled: false });
    keepAwake.update({ enabled: false, agentsRunning: false });
    expect(blocker.stop).toHaveBeenCalledOnce();
    expect(blocker.stop).toHaveBeenCalledWith(42);
  });

  it('holds one blocker while either reason stays true', () => {
    const blocker = mockBlocker();
    const keepAwake = createKeepAwake(blocker);
    keepAwake.update({ enabled: true, agentsRunning: true });
    keepAwake.update({ phoneAccess: true });
    keepAwake.update({ agentsRunning: false });
    expect(blocker.start).toHaveBeenCalledOnce();
    expect(blocker.stop).not.toHaveBeenCalled();
    keepAwake.update({ phoneAccess: false });
    expect(blocker.stop).toHaveBeenCalledOnce();
  });

  it('releases on dispose and never starts again afterwards', () => {
    const blocker = mockBlocker();
    const keepAwake = createKeepAwake(blocker);
    keepAwake.update({ enabled: true, phoneAccess: true });
    keepAwake.dispose();
    keepAwake.dispose();
    keepAwake.update({ agentsRunning: true });
    expect(blocker.stop).toHaveBeenCalledOnce();
    expect(blocker.start).toHaveBeenCalledOnce();
  });
});

describe('keep-awake setting file', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'keep-awake-'));
    file = join(dir, 'keep-awake.json');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('is off when no file exists', () => {
    expect(readKeepAwakeSetting(file)).toBe(false);
  });

  it('is off when the file is unreadable JSON', () => {
    writeFileSync(file, '{not json');
    expect(readKeepAwakeSetting(file)).toBe(false);
  });

  it('round-trips the saved value', () => {
    writeKeepAwakeSetting(file, true);
    expect(readKeepAwakeSetting(file)).toBe(true);
    writeKeepAwakeSetting(file, false);
    expect(readKeepAwakeSetting(file)).toBe(false);
  });
});
