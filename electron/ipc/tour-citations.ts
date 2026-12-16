import fs from 'fs';
import path from 'path';

import { TOUR_CODE_LIMITS } from '../shared/understanding-limits.js';
import { MAX_READ_BYTES, normalizeRelative, resolveInside } from './understanding-context.js';

/** A file and line a tour names as its source, with that line as the model quoted it. */
interface CitationClaim {
  filePath: string;
  line: number;
  code: string;
}

const squeeze = (text: string): string => text.replace(/\s+/g, ' ').trim();

function parseClaim(value: unknown): CitationClaim | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { filePath, line, code } = value as Record<string, unknown>;
  if (typeof filePath !== 'string' || typeof code !== 'string') return undefined;
  if (typeof line !== 'number' || !Number.isInteger(line) || line < 1) return undefined;
  return { filePath, line, code };
}

/** The file's lines, or undefined when it is missing, outside the worktree, too large or binary. */
async function readLines(worktreeReal: string, filePath: string): Promise<string[] | undefined> {
  try {
    const relative = normalizeRelative(filePath);
    const real = await resolveInside(worktreeReal, path.resolve(worktreeReal, relative));
    if (!real || (await fs.promises.stat(real)).size > MAX_READ_BYTES) return undefined;
    const raw = await fs.promises.readFile(real, 'utf8');
    return raw.includes('\0') ? undefined : raw.split(/\r?\n/);
  } catch {
    // A path the model made up is the expected case here, not a failure to report.
    return undefined;
  }
}

const inWord = (char: string): boolean => /[\w$]/.test(char);

/**
 * True where the line has the quoted code as whole words. A quote that stops
 * inside a name or a number says something else than the line does: `= 10` is
 * not what `= 100_000` reads.
 */
function hasWhole(line: string, needle: string): boolean {
  const startsInWord = inWord(needle.charAt(0));
  const endsInWord = inWord(needle.charAt(needle.length - 1));
  for (let at = line.indexOf(needle); at !== -1; at = line.indexOf(needle, at + 1)) {
    const cutsStart = startsInWord && inWord(line.charAt(at - 1));
    const cutsEnd = endsInWord && inWord(line.charAt(at + needle.length));
    if (!cutsStart && !cutsEnd) return true;
  }
  return false;
}

/** The line that holds the quoted code: the named one, else the nearest that does. */
function lineHolding(lines: readonly string[], claim: CitationClaim): number | null {
  const quoted = claim.code.split('\n').find((line) => line.trim()) ?? '';
  const needle = squeeze(quoted);
  if (needle.length < TOUR_CODE_LIMITS.minCode) return null;
  let best: number | null = null;
  lines.forEach((text, index) => {
    if (!hasWhole(squeeze(text), needle)) return;
    const line = index + 1;
    if (best === null || Math.abs(line - claim.line) < Math.abs(best - claim.line)) best = line;
  });
  return best;
}

/**
 * Checks what a tour cites against the real files. A model names files and
 * lines with the same confidence whether or not they exist, and a wrong one
 * shown beside a document reads as part of it. Each claim therefore quotes
 * its line, and it holds only when the file has that code.
 *
 * Returns one entry per claim: the line holding the quoted code, which is the
 * named line or the nearest one when the number was off, or null when the
 * claim does not hold. Only line numbers leave this function, never content.
 */
export async function verifyTourCitations(
  worktreePath: string,
  claims: unknown,
): Promise<(number | null)[]> {
  if (!Array.isArray(claims)) throw new Error('citations must be a list');
  if (claims.length > TOUR_CODE_LIMITS.maxCitations) throw new Error('Too many citations');
  const worktreeReal = await fs.promises.realpath(worktreePath);
  const files = new Map<string, Promise<string[] | undefined>>();
  const linesOf = (filePath: string) => {
    const known = files.get(filePath) ?? readLines(worktreeReal, filePath);
    files.set(filePath, known);
    return known;
  };
  return Promise.all(
    claims.map(async (value) => {
      const claim = parseClaim(value);
      const lines = claim && (await linesOf(claim.filePath));
      return claim && lines ? lineHolding(lines, claim) : null;
    }),
  );
}
