import DOMPurify, { type DOMPurify as Purifier } from 'dompurify';

/**
 * One sanitize policy for markup the app did not write: document files, the
 * pages they render, and everything an agent prints. `style` is not confined
 * to the element it sits in, and the form controls can navigate the window the
 * app itself runs in, so neither survives. `data-lang` is the code renderer's
 * own attribute, which DOMPurify would otherwise drop.
 */
export const SANITIZE_UNTRUSTED = {
  ADD_ATTR: ['data-lang'],
  FORBID_TAGS: ['style', 'title', 'form', 'input', 'button', 'textarea', 'select'],
};

/**
 * What an inline `style` in rendered Markdown may keep: how text looks, never
 * where anything sits. Fixed or transformed markup could otherwise lay its own
 * text over the app, an approval button included. Highlighted code is colour
 * spans, so it keeps its colours.
 */
const TEXT_STYLE_PROPERTIES = new Set([
  'color',
  'background-color',
  'font-style',
  'font-weight',
  'text-decoration',
  'text-decoration-line',
  'text-decoration-color',
  'text-decoration-style',
]);
const PLAIN_STYLE_VALUE = /^[#\w\s.,%()+-]*$/;

/** The declarations of an inline style that only colour or weight text, or ''. */
export function textOnlyStyle(style: string): string {
  return style
    .split(';')
    .map((declaration) => {
      const colon = declaration.indexOf(':');
      const property = declaration.slice(0, colon).trim().toLowerCase();
      const value = declaration.slice(colon + 1).trim();
      return colon > 0 &&
        TEXT_STYLE_PROPERTIES.has(property) &&
        PLAIN_STYLE_VALUE.test(value) &&
        !/url\s*\(/i.test(value)
        ? `${property}:${value}`
        : '';
    })
    .filter(Boolean)
    .join(';');
}

let markdownPurifier: Purifier | undefined;

/** Sanitizes rendered Markdown under SANITIZE_UNTRUSTED, keeping only text styling inline. */
export function sanitizeUntrustedMarkdown(html: string): string {
  if (!markdownPurifier) {
    // Its own instance, so the HTML pages of document workspaces keep their layout styles.
    markdownPurifier = DOMPurify(typeof window === 'undefined' ? undefined : window);
    markdownPurifier.addHook('uponSanitizeAttribute', (_node, data) => {
      if (data.attrName !== 'style') return;
      data.attrValue = textOnlyStyle(data.attrValue);
      if (!data.attrValue) data.keepAttr = false;
    });
  }
  return markdownPurifier.sanitize(html, SANITIZE_UNTRUSTED);
}
