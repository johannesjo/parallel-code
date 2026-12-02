/// <reference types="vite/client" />

/** A visualization page built into one HTML text; see electron/vite.viz-page.ts. */
declare module '*?viz-page' {
  const html: string;
  export default html;
}

interface ImportMetaEnv {
  readonly VITE_QUALITY_FINDING_FIXTURE?: string;
  readonly VITE_QUALITY_FINDING_FIXTURE_PATH?: string;
  readonly VITE_QUALITY_FINDING_FIXTURE_LINE?: string;
}
