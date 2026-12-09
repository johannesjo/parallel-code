import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { readTourNotes, saveTourNotes } from './tour-notes.js';

const roots: string[] = [];
function project(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-tour-notes-'));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const asked = {
  kind: 'missing',
  heading: 'Sessions',
  question: 'When are sessions cleared?',
  claim: 'Nothing clears them',
  cite: { filePath: 'src/session.ts', line: 12, code: 'sessions.clear();' },
  block: 4,
  ticked: false,
};
const unclear = { kind: 'unclear', claim: 'Replay', quote: 'Every device replays.', ticked: true };
const file = (root: string) => path.join(root, '.parallel', 'tour-notes.json');
const stored = (root: string) => JSON.parse(fs.readFileSync(file(root), 'utf-8')) as unknown;

describe('the saved notes of a document tour', () => {
  it('are none before a tour left any', () => {
    expect(readTourNotes(project(), 'docs/spec.md')).toBeNull();
  });

  it('come back as they were saved, with the text they were made on', () => {
    const root = project();
    saveTourNotes(root, 'docs/spec.md', { textHash: 'k3-1x', notes: [asked, unclear] });
    expect(readTourNotes(root, 'docs/spec.md')).toEqual({
      textHash: 'k3-1x',
      notes: [asked, unclear],
    });
  });

  it('live in their own file beside the comments, one entry per document', () => {
    const root = project();
    saveTourNotes(root, './docs/spec.md', { textHash: 'a', notes: [unclear] });
    saveTourNotes(root, 'docs/other.md', { textHash: 'b', notes: [asked] });
    expect(stored(root)).toEqual({
      version: 1,
      documents: {
        'docs/spec.md': { textHash: 'a', notes: [unclear] },
        'docs/other.md': { textHash: 'b', notes: [asked] },
      },
    });
    expect(fs.existsSync(path.join(root, '.parallel', 'annotations.json'))).toBe(false);
  });

  it('replace the notes of an earlier text of the same document', () => {
    const root = project();
    saveTourNotes(root, 'docs/spec.md', { textHash: 'a', notes: [unclear] });
    saveTourNotes(root, 'docs/spec.md', { textHash: 'b', notes: [asked] });
    expect(readTourNotes(root, 'docs/spec.md')).toEqual({ textHash: 'b', notes: [asked] });
  });

  it('are forgotten once the last one is gone, the other documents kept', () => {
    const root = project();
    saveTourNotes(root, 'docs/spec.md', { textHash: 'a', notes: [unclear] });
    saveTourNotes(root, 'docs/other.md', { textHash: 'b', notes: [asked] });
    saveTourNotes(root, 'docs/spec.md', { textHash: 'a', notes: [] });
    expect(readTourNotes(root, 'docs/spec.md')).toBeNull();
    expect(readTourNotes(root, 'docs/other.md')).toEqual({ textHash: 'b', notes: [asked] });
  });

  it('write no file for a document that never had a note', () => {
    const root = project();
    saveTourNotes(root, 'docs/spec.md', { textHash: 'a', notes: [] });
    expect(fs.existsSync(file(root))).toBe(false);
  });

  it('stay out of what git sees of the project: they are not committed with the document', () => {
    const root = project();
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    saveTourNotes(root, 'docs/spec.md', { textHash: 'a', notes: [unclear] });
    const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(fs.existsSync(file(root))).toBe(true);
    expect(status).toBe('');
  });

  it('keep only what a note is made of', () => {
    const root = project();
    saveTourNotes(root, 'docs/spec.md', {
      textHash: 'a',
      notes: [{ ...unclear, stop: 3, earlier: true, id: 'x' }],
    });
    expect(readTourNotes(root, 'docs/spec.md')?.notes).toEqual([unclear]);
  });

  it('skip a note that was damaged in the file, and keep the rest', () => {
    const root = project();
    fs.mkdirSync(path.dirname(file(root)), { recursive: true });
    const notes = [{ ...asked, kind: 'rumour' }, { ...asked, cite: { filePath: 7 } }, unclear];
    fs.writeFileSync(
      file(root),
      JSON.stringify({ version: 1, documents: { 'docs/spec.md': { textHash: 'a', notes } } }),
    );
    expect(readTourNotes(root, 'docs/spec.md')?.notes).toEqual([unclear]);
  });

  it('leave a file they cannot read as it was, rather than save over it', () => {
    const root = project();
    fs.mkdirSync(path.dirname(file(root)), { recursive: true });
    const later = JSON.stringify({ version: 2, documents: { 'docs/other.md': { notes: [] } } });
    for (const content of [later, '{ "version": 1, "documents": [] }', 'not json', 'null']) {
      fs.writeFileSync(file(root), content);
      expect(() => readTourNotes(root, 'docs/spec.md')).toThrow('tour-notes.json');
      expect(() =>
        saveTourNotes(root, 'docs/spec.md', { textHash: 'a', notes: [unclear] }),
      ).toThrow('Fix or remove');
      expect(fs.readFileSync(file(root), 'utf-8')).toBe(content);
    }
  });

  it('refuse a document outside the project, before anything is written', () => {
    const root = project();
    const save = (documentPath: unknown) =>
      saveTourNotes(root, documentPath, { textHash: 'a', notes: [unclear] });
    expect(() => save('../spec.md')).toThrow('documentPath');
    expect(() => save('.parallel/runs/x.json')).toThrow('documentPath');
    expect(() => readTourNotes(root, '/etc/passwd')).toThrow('documentPath');
    expect(fs.existsSync(file(root))).toBe(false);
  });

  it('refuse a save that is not a list of notes, and leave what was saved', () => {
    const root = project();
    saveTourNotes(root, 'docs/spec.md', { textHash: 'a', notes: [unclear] });
    expect(() => saveTourNotes(root, 'docs/spec.md', { textHash: 'a' })).toThrow('notes');
    expect(() => saveTourNotes(root, 'docs/spec.md', { textHash: '', notes: [] })).toThrow(
      'textHash',
    );
    expect(() =>
      saveTourNotes(root, 'docs/spec.md', { textHash: 'a', notes: [{ kind: 'unclear' }] }),
    ).toThrow('note');
    const many = Array.from({ length: 201 }, () => unclear);
    expect(() => saveTourNotes(root, 'docs/spec.md', { textHash: 'a', notes: many })).toThrow(
      'Too many',
    );
    expect(readTourNotes(root, 'docs/spec.md')).toEqual({ textHash: 'a', notes: [unclear] });
  });
});
