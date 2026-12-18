import type { TaskViewportVisibility } from '../store/types';

export function shouldPollTaskCommits(
  focusMode: boolean,
  isActive: boolean,
  viewportVisibility: TaskViewportVisibility | undefined,
): boolean {
  if (focusMode) return isActive;
  // An unmeasured tile waits the frame until the strip measures it: at startup
  // every task's panel mounts, most of them behind the board or off screen.
  return viewportVisibility === 'visible';
}
