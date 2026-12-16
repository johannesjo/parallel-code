import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setStore } from '../store/core';
import { IPC } from '../../electron/ipc/channels';
import type { DocumentAnnotation } from './types';
import type { Project } from '../store/types';
import { RightPanel } from './RightPanel';
import { sendToDocumentAgent } from './agent-task';
import { closeDocumentWorkspace, loadDocumentAnnotations, openDocumentWorkspace } from './store';
import { resetWorkspaceUi, setRailTab } from './workspace-ui';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({
  invoke,
  Channel: class {
    dispose() {}
  },
}));
vi.mock('./agent-task', () => ({
  sendToDocumentAgent: vi.fn(() => Promise.resolve()),
  isDocumentAgentWaiting: () => false,
}));
vi.mock('./AgentTerminal', () => ({ AgentTerminal: () => <div /> }));

const project: Project = {
  id: 'docs',
  name: 'Docs',
  path: '/projects/docs',
  color: '',
  kind: 'document',
  documentPath: 'notes.md',
};

function note(id: string, path: string, resolved = false): DocumentAnnotation {
  return {
    id,
    kind: 'note',
    anchor: {
      path,
      baseSha: null,
      startLine: 1,
      endLine: 1,
      quote: `Passage ${id}`,
      prefix: '',
      suffix: '',
    },
    text: `Comment ${id}`,
    createdAt: '',
    updatedAt: '',
    resolved,
  };
}

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
  closeDocumentWorkspace();
  resetWorkspaceUi();
  setStore({ projects: [], activeDocumentProjectId: null, documentWorkspacesEnabled: false });
  vi.clearAllMocks();
});

async function mount(notes: DocumentAnnotation[]): Promise<HTMLElement> {
  invoke.mockImplementation(async (channel: string) => {
    if (channel === IPC.ReadDocument)
      return { content: '# Doc\n', headSha: 'abc1234', branch: 'main', dirty: false };
    if (channel === IPC.ListDocumentAnnotations) return notes;
    return [];
  });
  setStore({ documentWorkspacesEnabled: true, projects: [project] });
  await openDocumentWorkspace('docs');
  await loadDocumentAnnotations();
  setRailTab('notes');
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(render(() => <RightPanel project={project} />, host));
  return host;
}

function sendButton(host: HTMLElement): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('Send to agent'),
  );
}

describe('sending comments to the agent', () => {
  it("sends this document's open comments, not resolved ones or other documents'", async () => {
    const host = await mount([
      note('a', 'notes.md'),
      note('b', 'notes.md', true),
      note('c', 'other.md'),
      note('d', 'notes.md'),
      { ...note('e', 'notes.md'), kind: 'question', answerStatus: 'pending' },
    ]);

    sendButton(host)?.click();

    await vi.waitFor(() => expect(sendToDocumentAgent).toHaveBeenCalledTimes(1));
    const text = vi.mocked(sendToDocumentAgent).mock.calls[0][1];
    expect(text).toContain('Comment a');
    expect(text).toContain('Comment d');
    expect(text).not.toContain('Comment b');
    expect(text).not.toContain('Comment c');
    expect(text).not.toContain('Comment e');
  });

  it('offers nothing to send when every comment is resolved', async () => {
    const host = await mount([note('b', 'notes.md', true)]);
    expect(sendButton(host)).toBeUndefined();
  });
});
