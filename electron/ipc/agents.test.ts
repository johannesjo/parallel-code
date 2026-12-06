import { execFile } from 'child_process';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('child_process', () => ({ execFile: vi.fn() }));

import { listAgents } from './agents.js';

describe('OMH agent discovery', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.mocked(execFile).mockImplementation((...args: unknown[]) => {
      const callback = args[args.length - 1] as (error: Error | null, output: string) => void;
      callback(null, '/home/user/.local/bin/' + (args[1] as string[])[0]);
      return undefined as never;
    });
  });

  it('launches OMH without unsupported permission or prompt flags', async () => {
    const agents = await listAgents();
    const agent = agents.find((candidate) => candidate.id === 'omh');
    expect(agent).toMatchObject({
      command: 'omh',
      args: [],
      resume_args: ['--resume'],
      skip_permissions_args: [],
      available: true,
    });
    expect(agents[0]?.id).toBe('claude-code');
    expect(agents.find((candidate) => candidate.id === 'claude-code')?.command).toBe('claude');
  });
});
