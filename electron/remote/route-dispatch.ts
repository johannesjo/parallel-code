import type { ApiRequest } from './api-request.js';
import type { TokenRole } from './tokens.js';

/** One route of the server: who may call it, and what answers. */
export interface Route<Ctx> {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** `:name` stands for one path segment, handed to the handler as sent (still encoded). */
  path: string;
  roles: readonly TokenRole[];
  /** What else must hold for the caller, when its role alone does not decide. */
  only?: (ctx: Ctx) => boolean;
  /** What a caller hears that `roles` or `only` turns away; "forbidden" by default. */
  denied?: string;
  handler: (ctx: Ctx, param: string) => void;
}

type Caller = Pick<ApiRequest, 'req' | 'url' | 'role' | 'reply'>;

/** The `:name` segment's text, '' for a path without one, or null when the path differs. */
export function matchPath(path: string, pathname: string): string | null {
  const [before, after] = path.split(/:[^/]+/);
  if (after === undefined) return pathname === path ? '' : null;
  if (!pathname.startsWith(before) || !pathname.endsWith(after)) return null;
  const param = pathname.slice(before.length, pathname.length - after.length);
  return param && !param.includes('/') ? param : null;
}

/** The route for a method and path, whoever is asking. */
export function findRoute<R extends Pick<Route<never>, 'method' | 'path'>>(
  routes: readonly R[],
  method: string | undefined,
  pathname: string,
): { route: R; param: string } | undefined {
  for (const route of routes) {
    const param = route.method === method ? matchPath(route.path, pathname) : null;
    if (param !== null) return { route, param };
  }
  return undefined;
}

interface DispatchOptions {
  /** What a caller hears on a path that has no route for its method; without it, the path
   *  counts as unknown for that method. */
  wrongMethod?: string;
  /** Turns the `:taskId` segment into what the handler gets, or null for one that is no task ID. */
  decodeTaskId?: (param: string) => string | null;
}

/**
 * Answer a request whose path is in the table; false when it is not. A caller that
 * no route of the path accepts is refused before it learns anything else about the path.
 */
export function dispatch<Ctx extends Caller>(
  routes: readonly Route<Ctx>[],
  ctx: Ctx,
  { wrongMethod, decodeTaskId }: DispatchOptions,
): boolean {
  const { pathname } = ctx.url;
  const onPath = routes.filter((route) => matchPath(route.path, pathname) !== null);
  const route = onPath.find(({ method }) => method === ctx.req.method);
  if (onPath.length === 0 || (!route && wrongMethod === undefined)) return false;
  const accepted = onPath.filter(
    (route) => route.roles.includes(ctx.role) && (route.only?.(ctx) ?? true),
  );
  const refuse = ({ denied = 'forbidden' }: Route<Ctx>) => ctx.reply(403, { error: denied });
  const segment = matchPath(onPath[0].path, pathname) ?? '';
  const param = decodeTaskId ? decodeTaskId(segment) : segment;

  if (accepted.length === 0) refuse(onPath[0]);
  else if (param === null) ctx.reply(400, { error: 'invalid task id' });
  else if (!route) ctx.reply(405, { error: wrongMethod });
  else if (!accepted.includes(route)) refuse(route);
  else route.handler(ctx, param);
  return true;
}
