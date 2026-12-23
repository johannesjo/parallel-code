import { render } from 'solid-js/web';
import { expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import type { AgentDef } from '../ipc/types';
import { NewTaskModelPicker } from './NewTaskModelPicker';

vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(async (channel: string) =>
    channel === IPC.ListCodexModels
      ? [{ slug: 'gpt-5.5-mini', displayName: 'GPT-5.5 mini', efforts: ['low'] }]
      : [],
  ),
}));

it('names a Codex model chosen before the menu was ever opened', async () => {
  const agent = { id: 'codex', name: 'Codex CLI', command: 'codex', args: [] as string[] };
  const host = document.createElement('div');
  const dispose = render(
    () => (
      <NewTaskModelPicker
        agent={agent as AgentDef}
        provider="codex"
        model="gpt-5.5-mini"
        effort="low"
        onChange={vi.fn()}
      />
    ),
    host,
  );
  await vi.waitFor(() => expect(host.textContent).toBe('GPT-5.5 mini · Low'));
  dispose();
});
