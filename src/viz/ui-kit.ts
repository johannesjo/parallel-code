import kitCss from './ui-kit.css?raw';

/** Each card variable a page may override, and the app's theme variable it starts from. */
const FROM_APP: Readonly<Record<string, string>> = {
  '--pc-font': '--font-ui',
  '--pc-fg': '--fg',
  '--pc-fg-muted': '--fg-muted',
  '--pc-focus': '--border-focus',
  '--pc-radius': '--radius-md',
  '--pc-radius-sm': '--radius-sm',
  '--pc-working': '--accent',
  '--pc-needs-you': '--warning',
  '--pc-failed': '--error',
  '--pc-done': '--review',
  '--pc-idle': '--fg-subtle',
};

/**
 * The stylesheet a visualization's cards use, with the app's theme written in
 * after the defaults so the cards look as they do on the board.
 *
 * shortcut: read once, when the page opens; a theme switched while the view is
 * open shows on its next opening. Upgrade path: send it again on a change.
 */
export function vizUiCss(appStyle: Pick<CSSStyleDeclaration, 'getPropertyValue'>): string {
  const theme = Object.entries(FROM_APP).flatMap(([name, from]) => {
    const value = appStyle.getPropertyValue(from).trim();
    return value ? [`  ${name}: ${value};`] : [];
  });
  return `${kitCss}\n:root {\n${theme.join('\n')}\n}\n`;
}
