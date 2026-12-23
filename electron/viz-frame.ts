import { protocol, type WebContents } from 'electron';
import {
  VIZ_FRAME_CSP,
  VIZ_SCHEME,
  isAllowedFrameUrl,
  vizFrameDocument,
} from './shared/viz-frame.js';

/**
 * Serves the page visualizations run in. Every address under the scheme gets
 * the same empty page: the visualization itself arrives from the renderer, so
 * nothing a visualization asks this scheme for can reach a file. Call once the
 * app is ready.
 */
export function registerVizFrameProtocol(): void {
  protocol.handle(
    VIZ_SCHEME,
    () =>
      new Response(vizFrameDocument(), {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': VIZ_FRAME_CSP,
          'cache-control': 'no-store',
        },
      }),
  );
}

/**
 * Keeps frames embedded in the app on the visualization page. The packaged
 * app's content policy already refuses anything else; the dev server sends no
 * policy, and a visualization that navigated its own frame to a website would
 * leave the page's no-network rule behind.
 */
export function guardFrameNavigation(contents: WebContents): void {
  contents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame && !isAllowedFrameUrl(event.url)) event.preventDefault();
  });
}
