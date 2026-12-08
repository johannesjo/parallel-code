import { describe, expect, it } from 'vitest';
import { markdownClasses, textOnlyStyle } from './sanitize';

describe('textOnlyStyle', () => {
  it('keeps the colour spans code highlighting is made of', () => {
    expect(textOnlyStyle('color:#F97583')).toBe('color:#F97583');
  });

  it('keeps text styling and drops everything that places or sizes markup', () => {
    expect(
      textOnlyStyle(
        'position: fixed; inset: 0; z-index: 99999; color: rgb(255, 0, 0); font-weight: bold; transform: scale(9)',
      ),
    ).toBe('color:rgb(255, 0, 0);font-weight:bold');
  });

  it('drops a style that only lays out', () => {
    expect(textOnlyStyle('position:absolute;top:0;left:0;pointer-events:none')).toBe('');
  });

  it('drops values that could load or escape a declaration', () => {
    expect(textOnlyStyle('background-color: url(https://example.com/x)')).toBe('');
    expect(textOnlyStyle('color: red !important')).toBe('');
    expect(textOnlyStyle('color: "red"')).toBe('');
    expect(textOnlyStyle('color: burlywood')).toBe('color:burlywood');
  });

  it('does not read a property name spelled with escapes as a colour', () => {
    expect(textOnlyStyle('\\63 olor: red; \\70 osition: fixed')).toBe('');
  });
});

describe('markdownClasses', () => {
  it("keeps the renderers' own classes and drops the app's", () => {
    expect(markdownClasses('dialog-overlay mermaid-lightbox shiki-block')).toBe('shiki-block');
    expect(markdownClasses(' mermaid-block\tmd-table-scroll ')).toBe(
      'mermaid-block md-table-scroll',
    );
    expect(markdownClasses('viz-overlay task-board language-sh')).toBe('');
  });
});
