// The project page's Open tasks: the one list of its tasks and of what Project chat proposes and
// needs, as its page's tab. As the thread list beside the coordinator chat in Claude Projects,
// it keeps the detail out of Project chat: a click opens the task to the chat's right.

import { chatTabShown } from '../store/library-page';
import { threadReplacesPage } from '../store/project-thread-view';
import type { Project } from '../store/types';
import type { ProjectMemory } from './MemoryPanel';
import { ProjectThreadList } from './ProjectThreadList';

export function ProjectThreads(props: { project: Project; memory: ProjectMemory }) {
  return (
    <div
      class="threads-body"
      id="library-view"
      role="tabpanel"
      aria-labelledby="library-tab-threads"
    >
      <ProjectThreadList
        projectId={props.project.id}
        memory={props.memory}
        watching={!threadReplacesPage() && !chatTabShown()}
      />
    </div>
  );
}
