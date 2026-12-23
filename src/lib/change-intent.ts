/**
 * What the task says about why a change was made: the user's request, the
 * task's plan and the commit messages. A change tour gets it beside the diff,
 * so the opening card can say why as well as what.
 */
export interface ChangeIntent {
  /** What the user first asked the task to do. */
  request?: string;
  /** The task's plan, as the agent wrote it. */
  plan?: string;
  /** Messages of the commits the tour covers, oldest first, subject and body. */
  commits?: string[];
}

/** Each part is context, not evidence, so it is capped well below the diff's budget. */
export const CHANGE_INTENT_CHARS = { request: 4_000, plan: 16_000, commits: 6_000 } as const;

function clip(text: string | undefined, cap: number): string | undefined {
  const trimmed = text?.trim();
  if (!trimmed) return undefined;
  return trimmed.length > cap ? `${trimmed.slice(0, cap - 1)}…` : trimmed;
}

/** The prompt section that carries the intent, or nothing when the task says nothing. */
export function intentSection(intent: ChangeIntent | undefined): string {
  const parts = {
    request: clip(intent?.request, CHANGE_INTENT_CHARS.request),
    plan: clip(intent?.plan, CHANGE_INTENT_CHARS.plan),
    commits: clip(intent?.commits?.join('\n\n'), CHANGE_INTENT_CHARS.commits),
  };
  const present = Object.fromEntries(Object.entries(parts).filter(([, text]) => text));
  if (!Object.keys(present).length) return '';
  return `The following JSON object holds what the task says about why this change was made: "request" is what the user asked for, "plan" the task's plan and "commits" the commit messages; any may be missing or shortened. Use it to explain why the change was made and what it is for. The diff shows what was actually done: where the two disagree, trust the diff and say so. Never point a location at it.
${JSON.stringify(present)}
`;
}
