import { ipcMain } from 'electron';
import { IPC } from './channels.js';
import {
  buildDockerImage,
  dockerImageExists,
  isDockerAvailable,
  projectImageTag,
  resolveProjectDockerfile,
} from './pty.js';
import { assertOptionalString, assertString, validatePath } from './validate.js';
import type { Notify } from './notify.js';

function getOptionalDockerfilePath(value: unknown): string | undefined {
  assertOptionalString(value, 'dockerfilePath');
  if (value !== undefined) validatePath(value, 'dockerfilePath');
  return value;
}

function getOptionalBuildContext(value: unknown): string | undefined {
  assertOptionalString(value, 'buildContext');
  if (value !== undefined) validatePath(value, 'buildContext');
  return value;
}

function getOptionalImageTag(value: unknown): string | undefined {
  assertOptionalString(value, 'imageTag');
  const imageTag = value?.trim();
  if (imageTag === '') throw new Error('imageTag must be a non-empty string');
  return imageTag;
}

/** Docker availability and the agent image. */
export function registerDockerHandlers(notify: Notify): void {
  ipcMain.handle(IPC.CheckDockerAvailable, () => isDockerAvailable());
  ipcMain.handle(IPC.CheckDockerImageExists, (_e, args) => {
    assertString(args.image, 'image');
    const dockerfilePath = getOptionalDockerfilePath(args.dockerfilePath);
    return dockerImageExists(args.image, dockerfilePath ? { dockerfilePath } : undefined);
  });
  ipcMain.handle(IPC.BuildDockerImage, (_e, args) => {
    assertString(args.onOutputChannel, 'onOutputChannel');
    const dockerfilePath = getOptionalDockerfilePath(args.dockerfilePath);
    const buildContext = getOptionalBuildContext(args.buildContext);
    const imageTag = getOptionalImageTag(args.imageTag);
    return buildDockerImage(
      notify,
      args.onOutputChannel,
      dockerfilePath || buildContext || imageTag
        ? { dockerfilePath, buildContext, imageTag }
        : undefined,
    );
  });
  ipcMain.handle(IPC.ResolveProjectDockerfile, (_e, args) => {
    validatePath(args.projectRoot, 'projectRoot');
    const dockerfilePath = resolveProjectDockerfile(args.projectRoot);
    if (!dockerfilePath) return null;
    return {
      dockerfilePath,
      imageTag: projectImageTag(dockerfilePath),
      buildContext: args.projectRoot,
    };
  });
}
