import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => undefined) }));

import { setStore, store } from '../store/core';
import {
  addProject,
  addQuickEditProject,
  codeProjects,
  markDocumentOpened,
} from '../store/projects';
import type { Project } from '../store/types';
import { documentEntries, folderProjectListing, forgetFolderDocument } from './document-list';

afterEach(() => {
  setStore('projects', []);
  vi.restoreAllMocks();
});

function quickEdit(file: string, transient = false): string {
  return addQuickEditProject(
    { projectRoot: `/data/quick-edits/${file}`, documentPath: file, sourcePath: `/work/${file}` },
    transient,
  );
}

/** A document project as older versions created it: the user's folder, its own Git repo. */
function folderProject(fields: Partial<Project> & { id: string; path: string }): string {
  setStore('projects', (projects) => [
    ...projects,
    { name: fields.id, color: '', kind: 'document', documentPath: 'notes.md', ...fields },
  ]);
  return fields.id;
}

const project = (id: string) => store.projects.find((p) => p.id === id) as Project;
const files = () => documentEntries().map((e) => e.filePath);

describe('documentEntries', () => {
  it('lists kept quick edits and older document projects, never code projects', () => {
    addProject('app', '/work/app');
    quickEdit('report.html');
    quickEdit('draft.html', true);
    folderProject({ id: 'notes', path: '/docs/notes' });

    expect(files().sort()).toEqual(['/docs/notes/notes.md', '/work/report.html']);
    expect(codeProjects().map((p) => p.name)).toEqual(['app']);
  });

  it('lists the documents an older project remembers, the one open last first', () => {
    folderProject({
      id: 'notes',
      path: '/docs/notes/',
      documentOpenPath: 'plan/q3.md',
      documentRecentPaths: ['plan/q3.md', 'ideas.md', 'notes.md'],
    });

    expect(documentEntries().map((e) => [e.documentPath, e.filePath, e.primary])).toEqual([
      ['plan/q3.md', '/docs/notes/plan/q3.md', true],
      ['ideas.md', '/docs/notes/ideas.md', false],
      ['notes.md', '/docs/notes/notes.md', false],
    ]);
  });

  it('puts the most recently opened first, never-opened ones last by name', () => {
    const b = quickEdit('b.html');
    quickEdit('a.html');
    folderProject({ id: 'notes', path: '/docs/notes' });
    const recent = quickEdit('recent.html');
    vi.spyOn(Date, 'now').mockReturnValueOnce(1_000).mockReturnValueOnce(2_000);
    markDocumentOpened(b);
    markDocumentOpened(recent);

    expect(files()).toEqual([
      '/work/recent.html',
      '/work/b.html',
      '/work/a.html',
      '/docs/notes/notes.md',
    ]);
  });
});

describe('folderProjectListing', () => {
  it('finds the older document project that lists a file', () => {
    folderProject({ id: 'docs', path: '/docs', documentRecentPaths: ['notes/plan.md'] });
    folderProject({ id: 'notes', path: '/docs/notes', documentOpenPath: 'plan/q3.md' });
    quickEdit('spec.md');

    expect(folderProjectListing('/docs/notes/plan/q3.md')).toMatchObject({
      project: project('notes'),
      documentPath: 'plan/q3.md',
    });
    expect(folderProjectListing('/docs/notes/plan.md')?.project.id).toBe('docs');
    expect(folderProjectListing('/docs-old/notes.md')).toBeUndefined();
    expect(folderProjectListing('/work/spec.md')).toBeUndefined();
  });

  it('leaves other files in its folder to open like any file', () => {
    // Older versions let a document project sit on a code repository, worktrees and all.
    folderProject({ id: 'app', path: '/code/app' });

    expect(folderProjectListing('/code/app/README.md')).toBeUndefined();
    expect(folderProjectListing('/code/app/.worktrees/task/x/notes.md')).toBeUndefined();
  });

  it('reads Windows separators', () => {
    folderProject({ id: 'notes', path: 'C:\\Users\\me\\notes\\', documentOpenPath: 'plan/q3.md' });

    expect(folderProjectListing('C:\\Users\\me\\notes\\plan\\q3.md')?.documentPath).toBe(
      'plan/q3.md',
    );
  });
});

describe('forgetFolderDocument', () => {
  it('drops one document and opens at the next one', () => {
    folderProject({
      id: 'notes',
      path: '/docs/notes',
      documentOpenPath: 'ideas.md',
      documentRecentPaths: ['ideas.md', 'plan.md'],
    });

    expect(forgetFolderDocument(project('notes'), 'ideas.md')).toBe(true);
    expect(documentEntries().map((e) => e.documentPath)).toEqual(['plan.md', 'notes.md']);

    expect(forgetFolderDocument(project('notes'), 'notes.md')).toBe(true);
    expect(project('notes')).toMatchObject({
      documentPath: 'plan.md',
      documentOpenPath: 'plan.md',
      documentRecentPaths: ['plan.md'],
    });
  });

  it('leaves the last document and quick edits to removing the project', () => {
    folderProject({ id: 'notes', path: '/docs/notes' });
    const quick = quickEdit('spec.md');

    expect(forgetFolderDocument(project('notes'), 'notes.md')).toBe(false);
    expect(forgetFolderDocument(project(quick), 'spec.md')).toBe(false);
    expect(files()).toEqual(['/docs/notes/notes.md', '/work/spec.md']);
  });
});
