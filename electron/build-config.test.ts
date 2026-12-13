import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..');
const fuses = (
  JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    build: { electronFuses?: Record<string, boolean> };
  }
).build.electronFuses;

describe("the packaged app's Electron fuses", () => {
  it('keep anyone who can start the app from running it as Node or debugging it', () => {
    expect(fuses).toMatchObject({ runAsNode: false, enableNodeCliInspectArguments: false });
  });

  it('leave NODE_OPTIONS on, which also governs the NODE_EXTRA_CA_CERTS a proxy may need', () => {
    expect(fuses).not.toHaveProperty('enableNodeOptionsEnvironmentVariable');
  });

  it('re-sign an unsigned macOS build ad hoc, which Apple Silicon needs after the flip', () => {
    expect(fuses?.resetAdHocDarwinSignature).toBe(true);
  });

  it('leave run-as-node on in the Windows build, where node-pty forks to close a terminal', () => {
    const workflow = readFileSync(join(root, '.github', 'workflows', 'release.yml'), 'utf8');
    const windows = workflow.slice(workflow.indexOf('  build-windows:'));
    expect(windows).toContain(
      'npm run build -- --publish always --config.electronFuses.runAsNode\n',
    );
  });
});
