export interface TaskCpuCommand {
  command: string;
  args: string[];
}

/** Keeps the app's native task workloads from crowding out everything else. */
export interface TaskCpuBackend {
  /** Each root pid with the group it belongs to, normally the id of its task. */
  setRoots(roots: ReadonlyMap<number, string>): void;
  /** One budget for all groups together. `null` is no limit. */
  setPercent(percent: number | null): Promise<void>;
  wrapCommand?(command: string, args: string[]): TaskCpuCommand;
  waitForLaunch?(): Promise<void> | undefined;
  dispose(): void;
}
