// Serves the demo shop on your own computer, for trying the widget and for
// the end-to-end tests. Vercel serves the same files without this script.
//
// It listens on 127.0.0.1 while the app runs on localhost. To a browser those
// are two different websites, like a real shop and citedesk-ai.vercel.app.
// Two ports on localhost would count as the same one, and hide problems.
//
//   WIDGET_KEY=wk_... pnpm --filter @citedesk/demo-store dev

import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";

const LIVE = "https://citedesk-ai.vercel.app";
const app = process.env.CITEDESK_URL ?? "http://localhost:3000";
const key = process.env.WIDGET_KEY;
const port = Number(process.env.PORT ?? 4000);
const root = path.join(import.meta.dirname, "public");
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };

// The same headers as on Vercel, so the tests run under the same rules.
const { headers } = JSON.parse(await readFile(path.join(import.meta.dirname, "vercel.json"), "utf8"));
const sent = Object.fromEntries(headers[0].headers.map((header) => [header.key, header.value.replaceAll(LIVE, app)]));

const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, "http://127.0.0.1");
  const name = pathname === "/" ? "/index.html" : path.extname(pathname) ? pathname : `${pathname}.html`;
  const file = path.join(root, path.normalize(name));
  const type = types[path.extname(file)];
  try {
    if (!file.startsWith(root + path.sep) || !type) throw new Error("not one of ours");
    let content = await readFile(file);
    if (name.endsWith(".html")) {
      const page = content.toString().replaceAll(`${LIVE}/widget.js`, `${app}/widget.js`);
      content = key ? page.replace(/data-key="wk_[0-9a-f]{32}"/, `data-key="${key}"`) : page;
    }
    response.writeHead(200, { ...sent, "content-type": type, "cache-control": "no-store" }).end(content);
  } catch {
    response.writeHead(404, { "content-type": "text/plain" }).end("Not found");
  }
});

server.listen(port, "127.0.0.1", () => console.log(`Demo shop on http://127.0.0.1:${port}`));
