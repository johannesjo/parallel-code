/**
 * The weather-app page and the task the `browser-preview` scene opens: a
 * 5-day forecast served on the task's own port, shown in the canvas browser.
 */
import * as http from 'node:http';
import { FIVE_DAY_HELPER, FIVE_DAY_VIEW, FORECAST_CHAT, FORECAST_SOURCE } from './chats';
import { type DemoTask, writeFiles } from './demo-workspace';

/** Inside the range the app gives task port blocks (src/lib/task-ports.ts), as a dev server's would be. */
export const PREVIEW_PORT = 20010;
export const PREVIEW_URL = `http://localhost:${PREVIEW_PORT}/`;

const ICONS = {
  sun: '<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="9" fill="#fbbf24"/><g stroke="#fbbf24" stroke-width="3" stroke-linecap="round"><path d="M24 5v6M24 37v6M5 24h6M37 24h6M10.6 10.6l4.2 4.2M33.2 33.2l4.2 4.2M10.6 37.4l4.2-4.2M33.2 14.8l4.2-4.2"/></g></svg>',
  part: '<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="18" cy="18" r="8" fill="#fbbf24"/><path d="M16 38a8 8 0 0 1 1-16 11 11 0 0 1 21 3 6.5 6.5 0 0 1-1 13z" fill="#e2e8f0"/></svg>',
  rain: '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M14 30a8 8 0 0 1 1-16 11 11 0 0 1 21 3 6.5 6.5 0 0 1-1 13z" fill="#94a3b8"/><g stroke="#60a5fa" stroke-width="3" stroke-linecap="round"><path d="M17 36l-2 6M26 36l-2 6M35 36l-2 6"/></g></svg>',
};

const DAYS = [
  { day: 'Mon', icon: 'sun', hi: 24, lo: 14, rain: 5 },
  { day: 'Tue', icon: 'part', hi: 22, lo: 13, rain: 20 },
  { day: 'Wed', icon: 'rain', hi: 19, lo: 12, rain: 80 },
  { day: 'Thu', icon: 'rain', hi: 18, lo: 11, rain: 65 },
  { day: 'Fri', icon: 'sun', hi: 23, lo: 12, rain: 10 },
] as const;

const card = (d: (typeof DAYS)[number]): string =>
  `<li class="day"><h3>${d.day}</h3>${ICONS[d.icon]}<p class="temp"><b>${d.hi}°</b> <span>${d.lo}°</span></p><p class="rain">${d.rain}% rain</p></li>`;

export const PREVIEW_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Weather</title>
<style>
  * { box-sizing: border-box; margin: 0; }
  body { font: 15px/1.4 system-ui, sans-serif; color: #e8edf5; min-height: 100vh; padding: 24px 16px;
    background: linear-gradient(160deg, #1e3a5f, #0f172a 70%); }
  header { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 22px; }
  h1 { font-size: 22px; font-weight: 600; }
  header span { color: #9fb3cc; font-size: 13px; }
  .now { display: flex; align-items: center; gap: 16px; margin-bottom: 22px; }
  .now svg { width: 64px; }
  .now strong { font-size: 52px; font-weight: 300; line-height: 1; }
  .now p { color: #9fb3cc; }
  ol { list-style: none; padding: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(60px, 1fr)); gap: 6px; }
  .day { background: rgba(255,255,255,.07); border: 1px solid rgba(255,255,255,.1); border-radius: 14px;
    padding: 12px 4px; text-align: center; }
  .day h3 { font-size: 13px; font-weight: 500; color: #9fb3cc; text-transform: uppercase; letter-spacing: .06em; }
  .day svg { width: 34px; margin: 8px auto; display: block; }
  .temp b { font-size: 16px; } .temp span { color: #7c8da6; }
  .rain { margin-top: 8px; font-size: 11px; color: #7dd3fc; }
  .facts { list-style: none; padding: 0; margin-top: 22px; display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
  .facts li { background: rgba(255,255,255,.05); border-radius: 12px; padding: 12px; font-size: 15px; }
  .facts span { display: block; font-size: 11px; color: #9fb3cc; text-transform: uppercase; letter-spacing: .06em; margin-bottom: 2px; }
</style></head><body>
<header><h1>Sydney</h1><span>Updated 9:41</span></header>
<div class="now">${ICONS.part}<div><strong>21°</strong><p>Partly cloudy</p></div></div>
<ol class="forecast">${DAYS.map(card).join('')}</ol>
<ul class="facts"><li><span>Wind</span>14 km/h</li><li><span>Humidity</span>62%</li><li><span>UV index</span>6</li></ul>
</body></html>`;

/** Serves the page; resolves once it listens. Close it in the scene's `finally`. */
export const servePreview = (): Promise<http.Server> =>
  new Promise((resolve, reject) => {
    const server = http.createServer((_req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(PREVIEW_HTML);
    });
    server.once('error', reject);
    server.listen(PREVIEW_PORT, '127.0.0.1', () => resolve(server));
  });

export const PREVIEW_TASK: DemoTask = {
  slug: 'five-day-forecast',
  name: 'Add a 5-day forecast view',
  chat: FORECAST_CHAT,
  prepare: (worktree) => {
    // The files the seeded chat says it changed, plus the page the preview serves.
    writeFiles(worktree, {
      'src/components/FiveDay.tsx': FIVE_DAY_VIEW,
      'src/forecast.ts': FORECAST_SOURCE + FIVE_DAY_HELPER,
      'public/index.html': PREVIEW_HTML,
    });
  },
  state: {
    browserUrl: PREVIEW_URL,
    canvasTabs: [{ kind: 'browser', path: 'preview' }],
    canvasActiveTab: 'browser:preview',
    canvasOpen: true,
  },
};
