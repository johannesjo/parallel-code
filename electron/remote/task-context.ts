import type { RemotePrStatusKind, RemoteTaskPr, RemoteThreads } from './protocol.js';

const PR_KINDS: ReadonlySet<RemotePrStatusKind> = new Set([
  'merged',
  'ready',
  'blocked',
  'running',
  'failed',
]);

/** Phones open this link, so only https pull request pages pass; enterprise hosts can have any name. */
function isPrUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 500) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      /^\/[\w.-]+\/[\w.-]+\/pull\/\d+(?:\/|$)/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

/** The renderer's PR row for a task, or undefined unless it names a GitHub pull request. */
export function sanitizeRemotePr(value: unknown): RemoteTaskPr | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const pr = value as Record<string, unknown>;
  if (!isPrUrl(pr.url)) return undefined;
  return {
    url: pr.url,
    ...(typeof pr.label === 'string' && pr.label && { label: pr.label.slice(0, 80) }),
    ...(PR_KINDS.has(pr.kind as RemotePrStatusKind) && { kind: pr.kind as RemotePrStatusKind }),
    ...(pr.babysit === true && { babysit: true }),
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object';
const cut = (value: unknown, length: number): string =>
  typeof value === 'string' ? value.slice(0, length) : '';

/** The renderer's Open tasks list for a Project chat, cut to what a phone can show. */
export function sanitizeRemoteThreads(value: unknown): RemoteThreads | undefined {
  if (!isObject(value) || !Array.isArray(value.groups)) return undefined;
  const { needYou } = value;
  return {
    needYou: typeof needYou === 'number' && Number.isInteger(needYou) ? Math.max(needYou, 0) : 0,
    others: cut(value.others, 200),
    groups: value.groups
      .slice(0, 10)
      .filter(isObject)
      .map((group) => ({
        name: cut(group.name, 40),
        threads: (Array.isArray(group.threads) ? group.threads : [])
          .slice(0, 100)
          .filter(isObject)
          .map((thread) => ({
            ...(typeof thread.taskId === 'string' && { taskId: thread.taskId.slice(0, 200) }),
            name: cut(thread.name, 200),
            line: cut(thread.line, 300),
          })),
      })),
  };
}
