export interface TaskCpuCommand {
  command: string;
  args: string[];
}

/** One CPU budget shared by the app's native task workloads. */
export interface TaskCpuBackend {
  setRoots(pids: readonly number[]): void;
  setPercent(percent: number | null): Promise<void>;
  wrapCommand?(command: string, args: string[]): TaskCpuCommand;
  waitForLaunch?(): Promise<void> | undefined;
  dispose(): void;
}
