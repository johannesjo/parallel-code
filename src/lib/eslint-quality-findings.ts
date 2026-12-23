import { IPC } from '../../electron/ipc/channels';
import type { EslintQualityResult } from '../ipc/types';
import { invoke } from './ipc';
import type {
  QualityFinding,
  QualityFindingProvider,
  QualityFindingRequest,
} from './quality-findings';

const RUN_FOREIGN_ESLINT: QualityFindingRequest = {
  label: 'Run ESLint',
  title:
    "Lint this diff with the ESLint config in the task's worktree. That may be someone else's code, and it runs on your computer.",
};

/**
 * Lints with the worktree's own ESLint config, so loading runs that config on the host.
 * While `holdsForeignCode` says it may be someone else's, that waits for a click.
 */
export function createEslintQualityFindingProvider(
  getWorktreePath: () => string,
  holdsForeignCode: () => boolean,
): QualityFindingProvider {
  return {
    get request() {
      return holdsForeignCode() ? RUN_FOREIGN_ESLINT : undefined;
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
