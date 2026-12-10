import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  sendPrompt: vi.fn(async () => undefined),
  isAgentChat: vi.fn(() => false),
}));
vi.mock('../lib/ipc', () => ({ invoke: mocks.invoke }));
vi.mock('../store/store', () => ({ store: { tasks: {} }, sendPrompt: mocks.sendPrompt }));
vi.mock('../store/agent-chat', () => ({ isAgentChat: mocks.isAgentChat }));
vi.mock('../lib/terminalDrop', () => ({ escapePath: (path: string) => `'${path}'` }));

import { sendImageToAgent } from './send-image-to-agent';

const shot = { name: 'shot.png', mediaType: 'image/png' as const, data: 'TUFSSw==' };

describe('sendImageToAgent', () => {
  beforeEach(() => vi.clearAllMocks());

  it('gives a terminal agent the image as a saved file it can open', async () => {
    mocks.invoke.mockResolvedValue('/tmp/parallel-code-drop-1-shot.png');
    await sendImageToAgent('task', 'agent', shot);
    expect(mocks.invoke).toHaveBeenCalledWith('save_dropped_image', {
      name: 'shot.png',
      data: 'TUFSSw==',
    });
    expect(mocks.sendPrompt).toHaveBeenCalledWith(
      'task',
      'agent',
      "Please look at the attached image.\n\n'/tmp/parallel-code-drop-1-shot.png'",
    );
  });

  it('attaches the image itself in a chat', async () => {
    mocks.isAgentChat.mockReturnValue(true);
    await sendImageToAgent('task', 'agent', shot);
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.sendPrompt).toHaveBeenCalledWith(
      'task',
      'agent',
      'Please look at the attached image.',
      { images: [shot] },
    );
  });
});
