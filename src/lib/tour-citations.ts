/**
 * What a tour that read the repository says about the code. A model names
 * files and lines with the same confidence whether or not they exist, and on
 * the document's own page a wrong one reads as part of the document. So every
 * claim quotes the line it cites, and nothing here is shown until the real
 * file was found to hold that code.
 */

import { IPC } from '../../electron/ipc/channels';
import {
  TOUR_CARD_LIMITS,
  TOUR_CODE_LIMITS,
  toleratedCap,
} from '../../electron/shared/understanding-limits';
import { invoke } from './ipc';
import { normalizeForMatch, quoteAppearsIn } from './markdown-outline';
import { readSingleJsonObject } from './tour-json';
import {
  isWorktreePath,
  type TourCard,
  type TourCited,
  type TourOutdated,
} from './understanding-tour';

/** A file and line, with that line as the model quoted it. Unverified. */
interface CitationClaim {
  filePath: string;
  line: number;
  code: string;
}

type OutdatedClaim = TourOutdated & CitationClaim;

function boundedText(value: unknown, cap: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\s+/g, ' ').trim();
  return text && text.length <= toleratedCap(cap) ? text : undefined;
}

/** A citation as the model wrote it; undefined when it names no usable file, line or code. */
function parseCitationClaim(record: Record<string, unknown>): CitationClaim | undefined {
  const { filePath, line, code } = record;
  if (typeof filePath !== 'string' || !isWorktreePath(filePath.trim())) return undefined;
  if (typeof line !== 'number' || !Number.isInteger(line) || line < 1) return undefined;
  // Kept as written: the file is compared with it, indentation and all.
  if (typeof code !== 'string' || !code.trim()) return undefined;
  if (code.length > toleratedCap(TOUR_CODE_LIMITS.code)) return undefined;
  return { filePath: filePath.trim(), line, code };
}

function parseOutdatedClaim(value: unknown): OutdatedClaim | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const quote = boundedText(record.quote, TOUR_CARD_LIMITS.source);
  const actual = boundedText(record.actual, TOUR_CODE_LIMITS.actual);
  const citation = parseCitationClaim(record);
  return quote && actual && citation ? { quote, actual, ...citation } : undefined;
}

/**
 * The passages a code-checking tour reported as out of date, as the model
 * wrote them. A bad report is dropped, never fatal: the tour itself is paid for.
 */
export function parseOutdatedClaims(response: string): OutdatedClaim[] {
  const data = readSingleJsonObject(response, 'gist');
  const reported =
    data && typeof data === 'object' ? (data as { outdated?: unknown }).outdated : [];
  if (!Array.isArray(reported)) return [];
  const claims = new Map<string, OutdatedClaim>();
  for (const entry of reported) {
    if (claims.size >= TOUR_CODE_LIMITS.outdated) break;
    const claim = parseOutdatedClaim(entry);
    // One note per passage; a second report of it would be ticked and briefed twice.
    if (claim && !claims.has(claim.quote)) claims.set(claim.quote, claim);
  }
  return [...claims.values()];
}

/** For each claim the line that really holds its code, or null when the file does not have it. */
function verifyCitations(
  worktreePath: string,
  claims: readonly CitationClaim[],
): Promise<(number | null)[]> {
  if (claims.length === 0) return Promise.resolve([]);
  return invoke<(number | null)[]>(IPC.VerifyTourCitations, {
    worktreePath,
    citations: claims.map(({ filePath, line, code }) => ({ filePath, line, code })),
  });
}

/**
 * Citations checked before, checked again: each on the line its code is on
 * now, or undefined when the file no longer has it. For what was saved and is
 * shown at a later time, when the code may have moved on.
 */
export async function citationsThatHold(
  worktreePath: string,
  cites: readonly TourCited[],
): Promise<(TourCited | undefined)[]> {
  // One request takes a bounded list, and a document may keep more cited notes than that.
  const batches: (readonly TourCited[])[] = [];
  for (let from = 0; from < cites.length; from += TOUR_CODE_LIMITS.maxCitations) {
    batches.push(cites.slice(from, from + TOUR_CODE_LIMITS.maxCitations));
  }
  const checked = await Promise.all(batches.map((batch) => verifyCitations(worktreePath, batch)));
  const lines = checked.flat();
  return cites.map((cite, index) => {
    const line = lines[index];
    return typeof line === 'number' ? { ...cite, line } : undefined;
  });
}

/**
 * The reports of a tour's response that hold: the passage is in the document,
 * and the cited file has the quoted code, at the line given back.
 */
export async function verifiedOutdated(
  response: string,
  against: { text: string; worktreePath: string },
): Promise<TourOutdated[]> {
  const text = normalizeForMatch(against.text);
  const claims = parseOutdatedClaims(response).filter((claim) => quoteAppearsIn(claim.quote, text));
  const lines = await verifyCitations(against.worktreePath, claims);
  return claims.flatMap((claim, index) => {
    const line = lines[index];
    return typeof line === 'number' ? [{ ...claim, line }] : [];
  });
}

/** The place in the code each card of an answer names, as the model wrote it. */
function parseAnswerCitations(response: string): (CitationClaim | undefined)[] {
  const data = readSingleJsonObject(response, 'cards');
  const cards = data && typeof data === 'object' ? (data as { cards?: unknown }).cards : [];
  if (!Array.isArray(cards)) return [];
  return cards.map((card: unknown) => {
    const cite = card && typeof card === 'object' ? (card as { cite?: unknown }).cite : undefined;
    if (!cite || typeof cite !== 'object' || Array.isArray(cite)) return undefined;
    return parseCitationClaim(cite as Record<string, unknown>);
  });
}

/**
 * An answer's cards, each with the file and line it rests on where the real
 * file bears that out. `cards` are the ones parsed from `response`, in its order.
 */
export async function withVerifiedCitations(
  response: string,
  cards: readonly TourCard[],
  worktreePath: string,
): Promise<TourCard[]> {
  const claims = parseAnswerCitations(response).slice(0, cards.length);
  const named = claims.flatMap((claim, index) => (claim ? [{ claim, index }] : []));
  const lines = await verifyCitations(
    worktreePath,
    named.map(({ claim }) => claim),
  );
  const cited = new Map<number, TourCited>();
  named.forEach(({ claim, index }, at) => {
    const line = lines[at];
    if (typeof line === 'number') cited.set(index, { ...claim, line });
  });
  return cards.map((card, index) => {
    const found = cited.get(index);
    return found ? { ...card, cited: found } : card;
  });
}
