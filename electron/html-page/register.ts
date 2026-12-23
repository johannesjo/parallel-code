import { protocol } from 'electron';
import { HTML_PAGE_SCHEME } from '../shared/html-page.js';
import { createHtmlPageServer } from './server.js';

const server = createHtmlPageServer();

/** Resolves to the address a page is viewed at; see createHtmlPageServer. */
export const openHtmlPage = (filePath: string): Promise<string> => server.open(filePath);

/**
 * Call before the app is ready. A standard scheme resolves a page's relative
 * links against its folder and gives each folder an origin, with storage, of
 * its own; fetch lets pages load their data files.
 */
export function registerHtmlPageScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: HTML_PAGE_SCHEME,
      // stream lets video and audio play; corsEnabled lets module scripts and
      // workers load. Other origins still cannot read the files: no response
      // carries an Access-Control-Allow-Origin header.
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ]);
}

/** Call once the app is ready. */
export function registerHtmlPageProtocol(): void {
  protocol.handle(HTML_PAGE_SCHEME, server.handle);
}
