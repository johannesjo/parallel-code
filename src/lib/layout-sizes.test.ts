import { describe, expect, it } from 'vitest';
import { notesFilesZoneFloor, SUPPORT_PANE_MIN_HEIGHT } from './layout-sizes';

describe('notesFilesZoneFloor', () => {
  const expandedNotesFloor = 271; // e.g. focus-mode editor floor + tour footer

  it('floors an all-expanded zone at the notes pane floor', () => {
    expect(
      notesFilesZoneFloor({
        notesCollapsed: false,
        filesCollapsed: false,
        gitUnavailable: false,
        expandedNotesFloor,
      }),
    ).toBe(expandedNotesFloor);
  });

  it('floors a notes-collapsed zone at the expanded changed-files pane (#339 follow-up)', () => {
    // The changed-files heading, banners and footer cannot shrink; only the
    // list scrolls. The 31px notes header must not clip them.
    expect(
      notesFilesZoneFloor({
        notesCollapsed: true,
        filesCollapsed: false,
        gitUnavailable: false,
        expandedNotesFloor,
      }),
    ).toBe(SUPPORT_PANE_MIN_HEIGHT);
  });

  it('keeps the notes floor when only changed files is collapsed', () => {
    expect(
      notesFilesZoneFloor({
        notesCollapsed: false,
        filesCollapsed: true,
        gitUnavailable: false,
        expandedNotesFloor,
      }),
    ).toBe(expandedNotesFloor);
  });

  it('drops to the header floor when both panes are collapsed', () => {
    expect(
      notesFilesZoneFloor({
        notesCollapsed: true,
        filesCollapsed: true,
        gitUnavailable: false,
        expandedNotesFloor,
      }),
    ).toBe(31);
  });

  it('ignores the changed-files floor without git', () => {
    expect(
      notesFilesZoneFloor({
        notesCollapsed: false,
        filesCollapsed: false,
        gitUnavailable: true,
        expandedNotesFloor,
      }),
    ).toBe(expandedNotesFloor);
    expect(
      notesFilesZoneFloor({
        notesCollapsed: true,
        filesCollapsed: false,
        gitUnavailable: true,
        expandedNotesFloor,
      }),
    ).toBe(31);
  });

  it('uses the larger of the two floors when both panes need space', () => {
    expect(
      notesFilesZoneFloor({
        notesCollapsed: false,
        filesCollapsed: false,
        gitUnavailable: false,
        expandedNotesFloor: 40,
      }),
    ).toBe(SUPPORT_PANE_MIN_HEIGHT);
  });
});
