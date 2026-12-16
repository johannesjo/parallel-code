import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setStore } from '../store/core';
import { IPC } from '../../electron/ipc/channels';
import * as ipc from '../lib/ipc';
import { DocumentWorkspacePanel } from './DocumentWorkspacePanel';
import { closeDocumentWorkspace, loadDocumentAnnotations, openDocumentWorkspace } from './store';
import { resetWorkspaceUi, setRailTab } from './workspace-ui';
import type { DocumentAnnotation } from './types';

const content = 'Alpha one.\n\nBeta two.\n\nGamma three.\n';

/** Created Gamma first, then Alpha, then Beta: creation order differs from document order. */
function comment(id: string, quote: string, line: number, createdAt: string): DocumentAnnotation {
  return {
    id,
    kind: 'note',
    anchor: {
      path: 'notes.md',
      baseSha: null,
      startLine: line,
      endLine: line,
      quote,
      prefix: '',
      suffix: '',
    },
    text: `About ${quote}`,
    createdAt,
    updatedAt: createdAt,
    resolved: false,
  };
}

const notes = [
  comment('c1', 'Gamma three.', 5, '2026-01-01T10:00:00Z'),
  comment('c2', 'Alpha one.', 1, '2026-01-01T10:01:00Z'),
  comment('c3', 'Beta two.', 3, '2026-01-01T10:02:00Z'),
];

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
  closeDocumentWorkspace();
  resetWorkspaceUi();
  setStore({ projects: [], activeDocumentProjectId: null, documentWorkspacesEnabled: false });
  vi.restoreAllMocks();
});

describe('comment numbers', () => {
  it('number the marks in the margin and the Comments list the same, in document order', async () => {
    vi.spyOn(ipc, 'invoke').mockImplementation(async (channel) => {
      if (channel === IPC.ReadDocument) return { content, missing: false };
      if (channel === IPC.ListDocumentAnnotations) return notes;
      return [];
    });
    setStore({
      documentWorkspacesEnabled: true,
      projects: [
        {
          id: 'docs',
          name: 'Docs',
          path: '/projects/docs',
          color: '',
          kind: 'document',
          documentPath: 'notes.md',
        },
      ],
      activeDocumentProjectId: 'docs',
    });
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(render(() => <DocumentWorkspacePanel />, host));
    await openDocumentWorkspace('docs');
    await loadDocumentAnnotations();
    setRailTab('comments');

    await vi.waitFor(() => expect(host.querySelectorAll('.docws-comment-row')).toHaveLength(3));
    const rows = [...host.querySelectorAll('.docws-comment-row')].map((r) => r.textContent);
    expect(rows[0]).toMatch(/^1.*Alpha one\./);
    expect(rows[1]).toMatch(/^2.*Beta two\./);
    expect(rows[2]).toMatch(/^3.*Gamma three\./);
    await vi.waitFor(() =>
      expect(
        [...host.querySelectorAll('.docws-marker-numbers')].map((m) => m.textContent?.trim()),
      ).toEqual(['1', '2', '3']),
    );
    const blockOfMark = (n: string) =>
      [...host.querySelectorAll('[data-block-index]')].find((b) =>
        [...b.querySelectorAll('.docws-marker-numbers')].some((m) => m.textContent?.trim() === n),
      )?.textContent;
    expect(blockOfMark('1')).toContain('Alpha one.');
    expect(blockOfMark('3')).toContain('Gamma three.');
  });
});
