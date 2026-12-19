/** Image types the in-app viewer shows, by extension; `<img>` renders each without scripts. */
const IMAGE_MIME_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
};

/** The MIME type of an image the viewer can show, or undefined for any other file. */
export function imageMimeType(filePath: string): string | undefined {
  const extension = /\.([a-z0-9]+)$/i.exec(filePath)?.[1]?.toLowerCase();
  // Own keys only: an extension such as ".constructor" must not find Object.prototype members.
  return extension && Object.prototype.hasOwnProperty.call(IMAGE_MIME_TYPES, extension)
    ? IMAGE_MIME_TYPES[extension]
    : undefined;
}

/** True for image files the in-app viewer can show. */
export function isImagePath(filePath: string): boolean {
  return imageMimeType(filePath) !== undefined;
}

/** Every image crosses IPC as a data URL and stays in the renderer's memory. */
export const MAX_VIEWER_IMAGE_BYTES = 25 * 1024 * 1024;
