import { beforeEach, describe, expect, it, vi } from 'vitest';
import { popDialog, pushDialog } from '../lib/dialog-stack';
import { composerMemoryFor } from './chat/composer-memory';
import { imageDestinationForTask } from './send-image-to-agent';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  sendPrompt: vi.fn(async () => undefined),
  isAgentChat: vi.fn(() => false),
  setTaskFocusedPanel: vi.fn(),
  task: { id: 'task', agentIds: ['agent'] },
  agent: { chatState: { threadId: 'live-thread' as string | undefined } },
}));
vi.mock('../lib/ipc', () => ({ invoke: mocks.invoke }));
vi.mock('../store/core', () => ({
  store: { activeTaskId: 'task', tasks: { task: mocks.task }, agents: { agent: mocks.agent } },
}));
vi.mock('../store/tasks', () => ({ sendPrompt: mocks.sendPrompt }));
vi.mock('../store/agent-chat', () => ({
  isAgentChat: mocks.isAgentChat,
  agentChatProvider: () => 'codex',
}));
vi.mock('../store/focused-panel', () => ({
  aiTerminalPanelId: () => 'ai-terminal:agent',
  setTaskFocusedPanel: mocks.setTaskFocusedPanel,
}));
vi.mock('../lib/terminalDrop', () => ({ escapePath: (path: string) => `'${path}'` }));

const shot = { name: 'shot.png', mediaType: 'image/png' as const, data: 'TUFSSw==' };

describe('imageDestinationForTask', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isAgentChat.mockReturnValue(false);
    mocks.agent.chatState.threadId = 'live-thread';
    composerMemoryFor(mocks.task, 'Codex', 'live-thread').setImages([]);
  });

  it('gives a terminal agent the image as a saved file it can open', async () => {
    mocks.invoke.mockResolvedValue('/tmp/parallel-code-drop-1-shot.png');
    const destination = imageDestinationForTask('task', 'agent');
    expect(destination?.kind).toBe('agent');
    await destination?.deliver(shot);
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

  it('puts the message for a terminal agent before the image path', async () => {
    mocks.invoke.mockResolvedValue('/tmp/shot.png');
    await imageDestinationForTask('task', 'agent')?.deliver(shot, '  Match the header to this  ');
    expect(mocks.sendPrompt).toHaveBeenCalledWith(
      'task',
      'agent',
      "Match the header to this\n\n'/tmp/shot.png'",
    );
  });

  it('adds the image to the task chat draft without sending and reveals the chat', async () => {
    mocks.isAgentChat.mockReturnValue(true);
    const memory = composerMemoryFor(mocks.task, 'Codex', 'live-thread');
    const previous = { ...shot, name: 'previous.png' };
    memory.setImages([previous]);
    const destination = imageDestinationForTask('task');
    expect(destination?.kind).toBe('chat');
    await destination?.deliver(shot);
    expect(memory.images()).toEqual([previous, shot]);
    expect(memory.images()[1]).toBe(shot);
    expect(mocks.setTaskFocusedPanel).not.toHaveBeenCalled();
    destination?.reveal?.();
    await Promise.resolve();
    expect(mocks.setTaskFocusedPanel).toHaveBeenCalledWith('task', 'ai-terminal:agent');
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.sendPrompt).not.toHaveBeenCalled();
  });

  it('leaves focus with Finish when a card image is added from that dialog', async () => {
    mocks.isAgentChat.mockReturnValue(true);
    const destination = imageDestinationForTask('task');
    pushDialog('finish');
    try {
      await destination?.deliver(shot);
      destination?.reveal?.();
      await Promise.resolve();
      expect(mocks.setTaskFocusedPanel).not.toHaveBeenCalled();
      expect(composerMemoryFor(mocks.task, 'Codex', 'live-thread').images()).toEqual([shot]);
    } finally {
      popDialog('finish');
    }
  });

  it('rejects adding to a full draft without changing its attachments', async () => {
    mocks.isAgentChat.mockReturnValue(true);
    const memory = composerMemoryFor(mocks.task, 'Codex', 'live-thread');
    const previous = Array.from({ length: 4 }, (_, index) => ({
      ...shot,
      name: `shot-${index}.png`,
    }));
    memory.setImages(previous);
    await expect(imageDestinationForTask('task')?.deliver(shot)).rejects.toThrow(
      'Attach at most four images.',
    );
    expect(memory.images()).toBe(previous);
  });

  it('lets the viewer retry once a starting chat has a conversation for the attachment', async () => {
    mocks.isAgentChat.mockReturnValue(true);
    mocks.agent.chatState.threadId = undefined;
    const destination = imageDestinationForTask('task');
    await expect(destination?.deliver(shot)).rejects.toThrow('hasn’t opened a conversation');
    mocks.agent.chatState.threadId = 'live-thread';
    await destination?.deliver(shot);
    expect(composerMemoryFor(mocks.task, 'Codex', 'live-thread').images()).toEqual([shot]);
  });
});
