// A minimal world for the bundled-page check: the bundled Worker behind a node http server, headless Chrome, one page.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const { loadPlaywright } = await import('../../../lib/editor/browser-check.mjs');
export default async function start({ workerModule }) {
  const srv = createServer(async (rq, rs) => { const r = await workerModule.default.fetch(new Request(`http://localhost${rq.url}`), {}, { waitUntil() {} }); rs.writeHead(r.status, Object.fromEntries(r.headers)); rs.end(Buffer.from(await r.arrayBuffer())); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const origin = `http://127.0.0.1:${srv.address().port}`;
  const browser = await (await loadPlaywright()).chromium.launch({ channel: 'chrome', headless: true });
  return {
    pages: [{ name: 'home', covers: [], open: ({ page }) => page.goto(origin) }],
    person: async ({ context = {} } = {}) => { const ctx = await browser.newContext({ ...context }); return { ctx, page: await ctx.newPage() }; },
    stop: async () => { await browser.close(); srv.close(); },
  };
}
