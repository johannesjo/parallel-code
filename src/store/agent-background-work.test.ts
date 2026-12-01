import { describe, expect, it } from 'vitest';

import { IPC } from '../../electron/ipc/channels';
import { agentBackgroundWork, startAgentBackgroundWorkListener } from './agent-background-work';

const listeners = new Map<string, (data: unknown) => void>();
(globalThis as unknown as { window: unknown }).window = {
  electron: {
    ipcRenderer: {
      on: (channel: string, listener: (data: unknown) => void) => {
        listeners.set(channel, listener);
        return () => listeners.delete(channel);
      },
    },
  },
};
const send = (data: unknown) => listeners.get(IPC.AgentBackgroundWork)?.(data);

describe('agent background work', () => {
  it('keeps what each agent last reported, ignores odd messages and forgets all on stop', () => {
    const stop = startAgentBackgroundWorkListener();
    const tests = { id: 'b1', kind: 'process', since: 5 };
    send({ agentId: 'a', work: [tests] });
    send({ agentId: 'b', work: [{ id: 's1', kind: 'subagent', since: 6 }] });
    send({ agentId: 'a', work: [{ id: 'x', kind: 'shell', since: 1 }] });
    send('garbage');
    expect(agentBackgroundWork('a')).toEqual([tests]);
    send({ agentId: 'b', work: [] });
    expect(agentBackgroundWork('b')).toEqual([]);
    stop();
    expect(agentBackgroundWork('a')).toEqual([]);
    expect(listeners.has(IPC.AgentBackgroundWork)).toBe(false);
  });
});
