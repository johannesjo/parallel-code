import type { ReviewAnnotation } from '../components/review-types';
import type { FileDiff } from './unified-diff-parser';

export interface ReviewDiffIdentity {
  reviewIdentity: string;
  diffIdentity: string;
}

export interface ReviewDiffSnapshot extends ReviewDiffIdentity {
  files: FileDiff[];
}

export interface RequestGenerationGuard {
  begin: () => number;
  invalidate: () => void;
  isCurrent: (generation: number) => boolean;
}

export function createRequestGenerationGuard(): RequestGenerationGuard {
  let current = 0;
  return {
    begin: () => ++current,
    invalidate: () => {
      current++;
    },
    isCurrent: (generation) => generation === current,
  };
}

export function createReviewIdentity(parts: {
  taskId?: string;
  worktreePath: string;
  projectRoot?: string;
  branchName?: string | null;
}): string {
  return JSON.stringify([
    parts.taskId ?? null,
    parts.worktreePath,
    parts.projectRoot ?? null,
    parts.branchName ?? null,
  ]);
}

export async function createDiffIdentity(reviewIdentity: string, rawDiff: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${reviewIdentity}\0${rawDiff}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function annotationContentAnchor(annotation: ReviewAnnotation, files: FileDiff[]): string[] | null {
  const file = files.find((candidate) => candidate.path === annotation.filePath);
  if (!file || file.binary || file.status === 'D') return null;

  const contentByLine = new Map<number, string>();
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      if (line.newLine !== null) contentByLine.set(line.newLine, line.content);
    }
  }

  const content: string[] = [];
  for (let line = annotation.startLine; line <= annotation.endLine; line++) {
    if (!contentByLine.has(line)) return null;
    content.push(contentByLine.get(line) ?? '');
  }
  return content;
}

function sameContentAnchor(previous: string[], next: string[]): boolean {
  return previous.length === next.length && previous.every((line, index) => line === next[index]);
}

/** A comment set aside because the diff on screen does not show its lines. */
export interface ParkedReviewAnnotation {
  annotation: ReviewAnnotation;
  /** The lines it was written on, so it comes back only where they are unchanged. */
  anchor: string[];
}

export interface ReviewAnnotationTransition {
  annotations: ReviewAnnotation[];
  parked: ParkedReviewAnnotation[];
}

/**
 * Carries comments from one loaded diff to the next. A comment whose lines the
 * next diff does not show unchanged is set aside rather than dropped, and comes
 * back once a diff shows those lines again: looking at a single commit, then at
 * all changes, keeps every comment. Another review starts with none.
 */
export function transitionReviewAnnotations(
  annotations: ReviewAnnotation[],
  parked: ParkedReviewAnnotation[],
  previous: ReviewDiffSnapshot | null,
  next: ReviewDiffSnapshot,
): ReviewAnnotationTransition {
  if (!previous) return { annotations, parked };
  if (previous.reviewIdentity !== next.reviewIdentity) return { annotations: [], parked: [] };
  if (previous.diffIdentity === next.diffIdentity) return { annotations, parked };

  const showsUnchanged = (annotation: ReviewAnnotation, anchor: string[]) => {
    const nextAnchor = annotationContentAnchor(annotation, next.files);
    return nextAnchor !== null && sameContentAnchor(anchor, nextAnchor);
  };
  const shown: ReviewAnnotation[] = [];
  const setAside: ParkedReviewAnnotation[] = [];
  let moved = false;
  for (const annotation of annotations) {
    const anchor = annotationContentAnchor(annotation, previous.files);
    if (anchor && showsUnchanged(annotation, anchor)) {
      shown.push(annotation);
      continue;
    }
    moved = true;
    // A comment the previous diff could not place either has nothing to match later.
    if (anchor) setAside.push({ annotation, anchor });
  }
  for (const entry of parked) {
    if (showsUnchanged(entry.annotation, entry.anchor)) {
      moved = true;
      shown.push(entry.annotation);
    } else {
      setAside.push(entry);
    }
  }
  return moved ? { annotations: shown, parked: setAside } : { annotations, parked };
}
