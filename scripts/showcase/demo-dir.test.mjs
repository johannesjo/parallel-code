import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// Showcase runs are Linux-only, and on Windows os.tmpdir() ignores TMPDIR, so
// the tests would claim the real temp directory.
describe.skipIf(process.platform === 'win32')('claimDemoDir', () => {
  // DEMO_DIR comes from os.tmpdir() at import, so each test imports it under its own TMPDIR.
  let tmp;
  let demo;

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-dir-test-'));
    vi.stubEnv('TMPDIR', tmp);
    vi.resetModules();
    demo = await import('./demo-dir');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const lockFile = () => path.join(tmp, 'pc-showcase.lock');

  test('a second claim waits until the first run removes the directory', async () => {
    const first = await demo.claimDemoDir();
    expect(first.dir).toBe(path.join(tmp, 'pc-showcase'));
    fs.writeFileSync(path.join(first.dir, 'first-run.txt'), 'x');

    let secondClaimed = false;
    const second = demo.claimDemoDir().then((claim) => {
      secondClaimed = true;
      return claim;
    });
    await sleep(1_200);
    expect(secondClaimed).toBe(false);
    expect(fs.existsSync(path.join(first.dir, 'first-run.txt'))).toBe(true);

    first.remove();
    const claim = await second;
    expect(fs.readdirSync(claim.dir)).toEqual(['.parallel-code-showcase']);
    claim.remove();
    expect(fs.existsSync(lockFile())).toBe(false);
  });

  test('a lock nobody refreshed for over 30 seconds is taken over', async () => {
    fs.writeFileSync(lockFile(), 'crashed-run');
    const minuteAgo = new Date(Date.now() - 60_000);
    fs.utimesSync(lockFile(), minuteAgo, minuteAgo);

    const claim = await demo.claimDemoDir();
    expect(fs.readFileSync(lockFile(), 'utf8')).not.toBe('crashed-run');
    claim.remove();
  });

  test('remove leaves the directory to a run that took the lock over', async () => {
    const claim = await demo.claimDemoDir();
    fs.writeFileSync(lockFile(), 'other-run');

    claim.remove();
    expect(fs.existsSync(claim.dir)).toBe(true);
    expect(fs.readFileSync(lockFile(), 'utf8')).toBe('other-run');
  });

  test('a second remove does not delete the next run’s directory', async () => {
    const first = await demo.claimDemoDir();
    first.remove();
    const next = await demo.claimDemoDir();

    first.remove();
    expect(fs.existsSync(next.dir)).toBe(true);
    next.remove();
  });

  test('a run that just released waits its turn behind a run already waiting', async () => {
    const first = await demo.claimDemoDir();
    const order = [];
    const waiting = demo.claimDemoDir().then((claim) => {
      order.push('waiting');
      return claim;
    });
    await sleep(100);
    first.remove();
    const again = demo.claimDemoDir().then((claim) => {
      order.push('again');
      return claim;
    });

    (await waiting).remove();
    (await again).remove();
    expect(order).toEqual(['waiting', 'again']);
  });

  test('a held lock stays fresh well past the stale limit', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      const claim = await demo.claimDemoDir();
      vi.advanceTimersByTime(60_000);
      expect(Date.now() - fs.statSync(lockFile()).mtimeMs).toBeLessThan(30_000);
      claim.remove();
    } finally {
      vi.useRealTimers();
    }
  });
});
