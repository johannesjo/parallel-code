// Shared collapse-store mock for the section collapse client suites.
//
// Each suite mocks '../store/store' with a REAL Solid store so toggle clicks
// round-trip through panelUserSize reactively, exactly like ui.ts does. The
// store instance lives at this module's scope: vitest gives every test file
// its own module registry, so suites stay isolated while the vi.mock factory
// and the test body share the same instance (both import this module).
import { createStore, produce } from 'solid-js/store';

const [panelUserSize, setPanelUserSize] = createStore<Record<string, number>>({});

const keyFor = (taskId: string, section: string) => `task:${taskId}:collapsed:${section}`;

export const collapseStoreMock = {
  panelUserSize,
  setPanelUserSize,
  isTaskSectionCollapsed: (taskId: string, section: string) =>
    panelUserSize[keyFor(taskId, section)] !== undefined,
  setTaskSectionCollapsed: (taskId: string, section: string, collapsed: boolean) => {
    if (collapsed) setPanelUserSize(keyFor(taskId, section), 1);
    else
      setPanelUserSize(
        produce((sizes: Record<string, number>) => {
          Reflect.deleteProperty(sizes, keyFor(taskId, section));
        }),
      );
  },
  /** Clear every collapse entry between tests. */
  reset: () =>
    setPanelUserSize(
      produce((sizes: Record<string, number>) => {
        for (const key of Object.keys(sizes)) Reflect.deleteProperty(sizes, key);
      }),
    ),
};
