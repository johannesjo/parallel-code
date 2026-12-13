/**
 * A `gh` that answers the Finish dialog's pull request lookups for one demo
 * task, so its Pull request section loads without GitHub. Every `pr view` gets
 * the same open, mergeable PR with five passing checks: the PR watcher polls
 * with `pr view` too, and its answer must agree with what `publishPrState`
 * showed. Anything else exits with an error, as an unreachable `gh` would.
 */
import * as path from 'node:path';
import { DEMO_DIR } from './electron-app';
import { CHECK_NAMES } from './pr-state';

// As GitHub reports finished check runs; five, as `publishPrState` announces.
const PASSING_CHECKS = JSON.stringify(
  CHECK_NAMES.map((name) => ({
    __typename: 'CheckRun',
    name,
    status: 'COMPLETED',
    conclusion: 'SUCCESS',
  })),
);

export const ghStub = (options: { slug: string; number: number; title: string }): string => {
  const worktree = path.join(DEMO_DIR, 'weather-app', '.worktrees', 'task', options.slug);
  const url = `https://github.com/example/weather-app/pull/${options.number}`;
  return [
    '#!/bin/sh',
    'case "$*" in',
    `  *"pr view"*) printf '{"number":${options.number},"title":"${options.title}","url":"${url}","state":"OPEN","mergedAt":null,"isDraft":false,"reviewDecision":null,"mergeable":"MERGEABLE","mergeStateStatus":"CLEAN","baseRefName":"main","headRefName":"task/${options.slug}","headRefOid":"%s","author":{"login":"demo"},"statusCheckRollup":${PASSING_CHECKS}}' "$(git -C '${worktree}' rev-parse HEAD)"; exit 0 ;;`,
    `  *"repo view"*) echo '{"squashMergeAllowed":true,"mergeCommitAllowed":true,"rebaseMergeAllowed":false,"viewerDefaultMergeMethod":"SQUASH"}'; exit 0 ;;`,
    `  *"api user"*) echo '{"login":"demo"}'; exit 0 ;;`,
    'esac',
    'echo "gh: not available in showcase runs" >&2',
    'exit 1',
    '',
  ].join('\n');
};
