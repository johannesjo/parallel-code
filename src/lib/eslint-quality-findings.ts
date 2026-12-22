import { IPC } from '../../electron/ipc/channels';
import type { EslintQualityResult } from '../ipc/types';
import { invoke } from './ipc';
import type {
  QualityFinding,
  QualityFindingProvider,
  QualityFindingRequest,
} from './quality-findings';

const RUN_PULL_REQUEST_ESLINT: QualityFindingRequest = {
  label: 'Run ESLint',
  title:
    "Lint this diff. The config comes from the pull request, so its author's code runs on your computer.",
};

/**
 * Lints with the worktree's own ESLint config, so loading runs that config on the host.
 * While `holdsPullRequestCode` says it may be someone else's, that waits for a click.
 */
export function createEslintQualityFindingProvider(
  getWorktreePath: () => string,
  holdsPullRequestCode: () => boolean,
): QualityFindingProvider {
  return {
    get request() {
      return holdsPullRequestCode() ? RUN_PULL_REQUEST_ESLINT : undefined;
    },
    async loadFindings({ files }): Promise<QualityFinding[]> {
      const result = await invoke<EslintQualityResult>(IPC.GetEslintQualityFindings, {
        worktreePath: getWorktreePath(),
        filePaths: files
          .filter((file) => file.status !== 'D' && !file.binary)
          .map((file) => file.path),
      });
      if (result.status === 'not-applicable') return [];
      if (result.status === 'unavailable') throw new Error(result.message);
      return result.findings.map((finding) => ({
        ...finding,
        state: 'open' as const,
        freshness: 'pending' as const,
      }));
    },
  };
}
