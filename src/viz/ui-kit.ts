import kitCss from './ui-kit.css?raw';

/** Each kit variable a page may override, and the app's theme variable it starts from. */
const FROM_APP: Readonly<Record<string, string>> = {
  '--pc-font': '--font-ui',
  '--pc-fg': '--fg',
  '--pc-fg-muted': '--fg-muted',
  '--pc-focus': '--border-focus',
  '--pc-radius': '--radius-md',
  '--pc-radius-sm': '--radius-sm',
  '--pc-input-bg': '--bg-input',
  '--pc-border': '--border',
  '--pc-hover': '--bg-hover',
  '--pc-working': '--accent',
  '--pc-needs-you': '--warning',
  '--pc-failed': '--error',
  '--pc-done': '--review',
  '--pc-idle': '--fg-subtle',
};

/**
 * The stylesheet a visualization's cards and controls use, with the app's
 * theme written in after the defaults so they look as they do in the app.
 */
export function vizUiCss(appStyle: Pick<CSSStyleDeclaration, 'getPropertyValue'>): string {
  const theme = Object.entries(FROM_APP).flatMap(([name, from]) => {
    const value = appStyle.getPropertyValue(from).trim();
    return value ? [`  ${name}: ${value};`] : [];
  });
  return `${kitCss}\n:root {\n${theme.join('\n')}\n}\n`;
}
