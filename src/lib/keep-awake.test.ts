import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('./ipc', () => ({ invoke }));
vi.mock('./log', () => ({ errMessage: String, warn: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  invoke.mockReset();
});

describe('keep-awake renderer state', () => {
  it('stays unloaded after a failed read and retries on the next load', async () => {
    const keepAwake = await import('./keep-awake');
    invoke.mockRejectedValueOnce(new Error('not ready'));
    await keepAwake.loadKeepAwake();
    expect(keepAwake.keepAwakeLoaded()).toBe(false);

    invoke.mockResolvedValueOnce(true);
    await keepAwake.loadKeepAwake();
    expect(keepAwake.keepAwakeLoaded()).toBe(true);
    expect(keepAwake.keepAwakeEnabled()).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('reads the saved value only once for both checkboxes', async () => {
    const keepAwake = await import('./keep-awake');
    invoke.mockResolvedValue(false);
    await Promise.all([keepAwake.loadKeepAwake(), keepAwake.loadKeepAwake()]);
    expect(invoke).toHaveBeenCalledOnce();
  });

  it('saves a change and flips back when the save fails', async () => {
    const keepAwake = await import('./keep-awake');
    invoke.mockResolvedValueOnce(true);
    await keepAwake.setKeepAwake(true);
    expect(invoke).toHaveBeenLastCalledWith(IPC.SetKeepAwake, { enabled: true });
    expect(keepAwake.keepAwakeEnabled()).toBe(true);

    invoke.mockRejectedValueOnce(new Error('disk full'));
    await keepAwake.setKeepAwake(false);
    expect(keepAwake.keepAwakeEnabled()).toBe(true);
  });
});
