import { joinFolderPath } from '../lib/path';
import { store } from '../store/core';
import { isDocumentProject, updateProject } from '../store/projects';
import type { Project } from '../store/types';

/** One row of the sidebar's Documents list. */
export interface DocumentEntry {
  project: Project;
  /** The file the row opens, relative to the project. */
  documentPath: string;
  /** Where the file lives on disk. */
  filePath: string;
  /** The project's first row, the document it opens at: the one its status and age belong to. */
  primary: boolean;
}

/** A document project of an older version: the user's own folder, not a quick edit's copy. */
function isFolderProject(project: Project): boolean {
  return isDocumentProject(project) && !project.quickEditSource;
}

const recentPaths = (project: Project): string[] =>
  Array.isArray(project.documentRecentPaths) ? project.documentRecentPaths : [];

/**
 * Files an older version's document project lists, as it last remembered
 * them: the one open last, the recent ones, then the one it was created for.
 */
export function folderDocumentPaths(project: Project): string[] {
  const paths = [project.documentOpenPath, ...recentPaths(project), project.documentPath];
  return [...new Set(paths.filter((p): p is string => typeof p === 'string' && p !== ''))];
}

function entriesOf(project: Project): DocumentEntry[] {
  if (project.quickEditSource) {
    const documentPath = project.documentPath ?? '';
    return [{ project, documentPath, filePath: project.quickEditSource, primary: true }];
  }
  return folderDocumentPaths(project).map((documentPath, index) => ({
    project,
    documentPath,
    filePath: joinFolderPath(project.path, documentPath),
    primary: index === 0,
  }));
}

/**
 * Every document with work of its own, newest open first; ones never opened
 * since the list existed follow by name. Files opened just to read stay out
 * until they hold work.
 */
export function documentEntries(): DocumentEntry[] {
  return store.projects
    .filter((project) => isDocumentProject(project) && !project.quickEditTransient)
    .sort(
      (a, b) =>
        (b.quickEditOpenedAt ?? 0) - (a.quickEditOpenedAt ?? 0) || a.name.localeCompare(b.name),
    )
    .flatMap(entriesOf);
}

const normalize = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '');

/**
 * The older version's document project that lists `filePath` as a row, so the
 * file opens there with its history instead of as a second copy. Other files
 * in its folder open like any file: that folder may be a code repository,
 * worktrees and all.
 *
 * shortcut: compares paths as written — case-insensitive file systems could
 * miss a match, which then opens as a quick edit beside it.
 */
export function folderProjectListing(filePath: string): DocumentEntry | undefined {
  const file = normalize(filePath);
  return store.projects
    .filter(isFolderProject)
    .flatMap(entriesOf)
    .find((entry) => normalize(entry.filePath) === file);
}

/**
 * Drops one row of an older version's document project. Returns false when it
 * was its last row, so the caller removes the project instead. Nothing on disk changes.
 */
export function forgetFolderDocument(project: Project, documentPath: string): boolean {
  const rest = folderDocumentPaths(project).filter((p) => p !== documentPath);
  if (!isFolderProject(project) || rest.length === 0) return false;
  updateProject(project.id, {
    documentOpenPath: rest[0],
    documentRecentPaths: recentPaths(project).filter((p) => p !== documentPath),
    documentPath: project.documentPath === documentPath ? rest[0] : project.documentPath,
  });
  return true;
}
