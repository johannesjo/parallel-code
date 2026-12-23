import fs from 'fs';

/**
 * Node's own `fs`, for files that may be anything. Electron's takes an `.asar` file for a folder of
 * what is packed in it, and so cannot tell it from a folder, compare it or delete it.
 */
export const plainFs = (process.getBuiltinModule('original-fs') as typeof fs | undefined) ?? fs;
