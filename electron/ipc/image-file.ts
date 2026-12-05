import fs from 'fs';
import { MAX_VIEWER_IMAGE_BYTES, imageMimeType } from '../shared/image-file.js';

/** Reads an image file as a data URL for the in-app viewer; refuses other files and huge ones. */
export async function readImageDataUrl(filePath: string): Promise<string> {
  const mimeType = imageMimeType(filePath);
  if (!mimeType) throw new Error('Only image files can be viewed');
  const stat = await fs.promises.stat(filePath).catch((err: unknown) => {
    // A wrapped or mistyped terminal path is the common case; the raw ENOENT reads as a crash.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT')
      throw new Error(`File not found: ${filePath}`);
    throw err;
  });
  if (!stat.isFile()) throw new Error('Not a file');
  if (stat.size > MAX_VIEWER_IMAGE_BYTES) {
    throw new Error(`Image too large to view (max ${MAX_VIEWER_IMAGE_BYTES / 1024 / 1024} MB)`);
  }
  const bytes = await fs.promises.readFile(filePath);
  return `data:${mimeType};base64,${bytes.toString('base64')}`;
}
