import type { Highlighter, BundledLanguage, BundledTheme, SpecialLanguage } from 'shiki';

const THEME: BundledTheme = 'github-dark';

/**
 * The theme's colours as CSS variables, so code on screen follows the look when
 * it changes. The values here suit the dark looks and the phone, which sets no
 * look; styles.css sets the variables for the light looks. Comments, keywords
 * and functions are lighter than in the theme, to stay readable on added and
 * removed diff lines.
 */
const CODE_COLORS: Record<string, string> = {
  '#e1e4e8': 'var(--code-text, #e1e4e8)',
  '#6a737d': 'var(--code-comment, #abb5bf)',
  '#f97583': 'var(--code-keyword, #ff959d)',
  '#b392f0': 'var(--code-function, #c3a3ff)',
  '#79b8ff': 'var(--code-constant, #79b8ff)',
  '#9ecbff': 'var(--code-string, #9ecbff)',
  '#dbedff': 'var(--code-regexp, #dbedff)',
  '#ffab70': 'var(--code-variable, #ffab70)',
  '#85e89d': 'var(--code-tag, #85e89d)',
  '#fdaeb7': 'var(--code-invalid, #fdaeb7)',
};

/** Map file extensions to Shiki language identifiers. */
const EXT_TO_LANG: Record<string, BundledLanguage> = {
  ts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  jsx: 'jsx',
  rs: 'rust',
  json: 'json',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  xml: 'xml',
  svg: 'xml',
  md: 'markdown',
  py: 'python',
  rb: 'ruby',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  sql: 'sql',
  sh: 'shellscript',
  bash: 'shellscript',
  zsh: 'shellscript',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  ini: 'ini',
  dockerfile: 'dockerfile',
  lua: 'lua',
  cpp: 'cpp',
  c: 'c',
  h: 'c',
  hpp: 'cpp',
};

/** Basenames that map to a language regardless of extension. */
const BASENAME_TO_LANG: Record<string, BundledLanguage> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
};

/** The languages code is highlighted in; anything else shows as plain text. */
const SUPPORTED_LANGS = new Set<string>([
  ...Object.values(EXT_TO_LANG),
  ...Object.values(BASENAME_TO_LANG),
  // Came along with ruby and cpp when every grammar loaded up front; their fences stay coloured.
  ...['graphql', 'regexp', 'glsl', 'haml'],
]);

interface Grammars {
  highlighter: Highlighter;
  /** The grammar id each name or alias stands for (`ts` → `typescript`, `dockerfile` → `docker`). */
  idOf: ReadonlyMap<string, string>;
  /** Supported grammars by id: some supported names are aliases. */
  supportedIds: ReadonlySet<string>;
}

let grammarsPromise: Promise<Grammars> | undefined;

/** Lazy singleton — creates the highlighter on first call, with no grammars yet. */
function getGrammars(): Promise<Grammars> {
  grammarsPromise ??= import('shiki').then(async (shiki) => {
    const idOf = new Map(
      shiki.bundledLanguagesInfo.flatMap((info) =>
        [info.id, ...(info.aliases ?? [])].map((name) => [name, info.id] as const),
      ),
    );
    const supportedIds = new Set([...SUPPORTED_LANGS].flatMap((name) => idOf.get(name) ?? []));
    // Grammars load as code needs them: compiling all supported ones up front
    // held the first Markdown document with a code block back by about a second.
    const highlighter = await shiki.createHighlighter({ themes: [THEME], langs: [] });
    return { highlighter, idOf, supportedIds };
  });
  return grammarsPromise;
}

/** One load per grammar, shared by the blocks that ask for it at the same time. */
const grammarLoads = new Map<string, Promise<void>>();

/**
 * Loads the grammar `lang` names; false when it is not supported. Gated on the
 * supported set alone, not on what is loaded: Markdown and HTML bring in other
 * grammars too, and highlighting must not depend on which opened first.
 */
async function loadGrammar(grammars: Grammars, lang: string): Promise<boolean> {
  const id = grammars.idOf.get(lang);
  if (!id || !grammars.supportedIds.has(id)) return false;
  let load = grammarLoads.get(id);
  if (!load) {
    load = grammars.highlighter.loadLanguage(id as BundledLanguage);
    grammarLoads.set(id, load);
    // A failed load is tried again next time, not kept failing for the session.
    load.catch(() => grammarLoads.delete(id));
  }
  await load;
  return true;
}

const FENCE_LANG = /^[ \t]*(?:`{3,}|~{3,})[ \t]*([\w#+.-]+)/gm;

/** Markdown loads the grammars of its fences lazily; it colours fenced code only with them loaded. */
async function loadFenceGrammars(grammars: Grammars, markdown: string): Promise<void> {
  const langs = new Set(Array.from(markdown.matchAll(FENCE_LANG), (m) => m[1] ?? ''));
  await Promise.all([...langs].map((lang) => loadGrammar(grammars, lang)));
}

/**
 * Detect a Shiki language identifier from a file path.
 * Checks special basenames first, then file extension. Falls back to 'plaintext'.
 */
export function detectLang(filePath: string): string {
  const basename = filePath.split('/').pop()?.toLowerCase() ?? '';
  const match = BASENAME_TO_LANG[basename];
  if (match) return match;

  const ext = basename.split('.').pop()?.toLowerCase() ?? '';
  return EXT_TO_LANG[ext] ?? 'plaintext';
}

const ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (ch) => ESCAPE_MAP[ch] ?? ch);
}

let warm = false;

/**
 * True once code has been highlighted: the engine is loaded, so another
 * highlight costs milliseconds rather than the first one's half second.
 */
export function isHighlighterWarm(): boolean {
  return warm;
}

/**
 * Highlight `code` with Shiki and return one HTML string per line.
 * Each token is wrapped in `<span style="color:…">…</span>`.
 * Falls back to 'plaintext' when the requested language is not supported.
 */
export async function highlightLines(code: string, lang: string): Promise<string[]> {
  const grammars = await getGrammars();

  const effectiveLang: BundledLanguage | SpecialLanguage =
    lang !== 'plaintext' && (await loadGrammar(grammars, lang))
      ? (lang as BundledLanguage)
      : 'plaintext';
  if (grammars.idOf.get(effectiveLang) === 'markdown') await loadFenceGrammars(grammars, code);

  const { tokens } = grammars.highlighter.codeToTokens(code, {
    lang: effectiveLang,
    theme: THEME,
    colorReplacements: CODE_COLORS,
  });
  warm = true;

  return tokens.map((line) =>
    line
      .map((token) => {
        const escaped = escapeHtml(token.content);
        if (token.color) {
          return `<span style="color:${token.color}">${escaped}</span>`;
        }
        return escaped;
      })
      .join(''),
  );
}
