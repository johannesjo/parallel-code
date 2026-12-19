import { describe, expect, it } from 'vitest';
import {
  COLLAPSED_SECTION_MIN_HEIGHT,
  notesFilesZoneFloor,
  SUPPORT_PANE_MIN_HEIGHT,
} from './layout-sizes';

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

  it('sums the header row with the expanded changed-files pane when notes is collapsed (#204)', () => {
    // The zone stacks vertically whenever a side is collapsed: the notes
    // header row sits above the changed-files pane, whose heading, banners
    // and footer cannot shrink (only the list scrolls).
    expect(
      notesFilesZoneFloor({
        notesCollapsed: true,
        filesCollapsed: false,
        gitUnavailable: false,
        expandedNotesFloor,
      }),
    ).toBe(COLLAPSED_SECTION_MIN_HEIGHT + SUPPORT_PANE_MIN_HEIGHT);
  });

  it('sums the expanded notes floor with the header row when only changed files is collapsed', () => {
    expect(
      notesFilesZoneFloor({
        notesCollapsed: false,
        filesCollapsed: true,
        gitUnavailable: false,
        expandedNotesFloor,
      }),
    ).toBe(expandedNotesFloor + COLLAPSED_SECTION_MIN_HEIGHT);
  });

  it('drops to two header rows when both panes are collapsed', () => {
    expect(
      notesFilesZoneFloor({
        notesCollapsed: true,
        filesCollapsed: true,
        gitUnavailable: false,
        expandedNotesFloor,
      }),
    ).toBe(2 * COLLAPSED_SECTION_MIN_HEIGHT);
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
    ).toBe(COLLAPSED_SECTION_MIN_HEIGHT);
  });

  it('floors an all-expanded zone at the notes pane floor even below the support floor', () => {
    // The expanded changed-files pane keeps its own support-pane min-height on
    // the section root, so the zone floor does not re-max it.
    expect(
      notesFilesZoneFloor({
        notesCollapsed: false,
        filesCollapsed: false,
        gitUnavailable: false,
        expandedNotesFloor: 40,
      }),
    ).toBe(40);
  });
});
